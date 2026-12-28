package com.rhbroberg.poolstatus.ui

import androidx.core.net.toUri
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics

import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Pool
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.WaterDrop
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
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
import com.rhbroberg.poolstatus.core.PanelKey
import com.rhbroberg.poolstatus.core.PanelModel
import com.rhbroberg.poolstatus.core.PasswordRules
import com.rhbroberg.poolstatus.core.PoolTask
import com.rhbroberg.poolstatus.core.ReadingName
import com.rhbroberg.poolstatus.core.ServerAddress
import com.rhbroberg.poolstatus.core.SignInChoices
import com.rhbroberg.poolstatus.core.SiteStore
import com.rhbroberg.poolstatus.core.WaterBody
import com.rhbroberg.poolstatus.core.WaterMode
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

@Composable
fun SiteTitleMenu(session: SiteSession) {
    var open by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { open = true }, modifier = Modifier.testTag("pool-menu")) {
            Text(session.openSite?.name ?: "Pool", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onBackground)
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
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Sites") },
                actions = {
                    IconButton(onClick = { session.setAddingSite(true) }) {
                        Icon(Icons.Default.QrCodeScanner, contentDescription = "Scan QR Code")
                    }
                    TextButton(onClick = onAdd) { Text("Add Site") }
                }
            )
        }
    ) { padding ->
        if (session.sites.sites.isEmpty()) {
            Column(
                Modifier.padding(padding).fillMaxSize().padding(32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center
            ) {
                Icon(Icons.Default.Pool, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(56.dp))
                Spacer(Modifier.height(16.dp))
                Text("No Pools Yet", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.testTag("no-pools"))
                Spacer(Modifier.height(8.dp))
                Text(
                    "Add the server attached to your pool controller to get started, or scan the guest QR code an admin shared with you.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center
                )
                Spacer(Modifier.height(20.dp))
                PrimaryWideButton("Add Site", onAdd, Modifier.testTag("add-site"))
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { session.setAddingSite(true) }, modifier = Modifier.fillMaxWidth().testTag("scan-guest")) {
                    Icon(Icons.Default.QrCodeScanner, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("Scan a Guest QR Code")
                }
            }
        } else {
            Column(
                Modifier.padding(padding).padding(horizontal = 16.dp, vertical = 12.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                session.sites.sites.forEach { site ->
                    val signed = session.sites.signIns[site.id]
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(CardCorner))
                            .background(poolCardColor())
                            .clickable { session.open(site) }
                            .padding(14.dp)
                            .testTag("site-${site.name}"),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(Icons.Default.Pool, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(28.dp))
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(site.name, style = MaterialTheme.typography.titleMedium)
                            Text(ServerAddress.display(site.address), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                Icon(
                                    if (signed != null) Icons.Default.CheckCircle else Icons.Default.Lock,
                                    contentDescription = null,
                                    tint = if (signed != null) LocalPoolPalette.current.success else MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.size(14.dp)
                                )
                                Text(
                                    if (signed != null) "Signed in as ${signed.name}" else "Signed out",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (signed != null) LocalPoolPalette.current.success else MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            TextButton(onClick = { editing = site }) { Text("Edit") }
                            TextButton(onClick = { session.sites.remove(site) }) { Text("Remove") }
                        }
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Text(
                    "Each pool keeps its own sign-in until you sign out of it or remove it.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 4.dp)
                )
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
        }, dismissButton = { TextButton(onClick = { editing = null }) { Text("Cancel") } }, title = { Text("Edit Pool") }, text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(name, { name = it }, label = { Text("Name") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(address, { address = it }, label = { Text("Address") }, modifier = Modifier.fillMaxWidth())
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
        containerColor = MaterialTheme.colorScheme.background,
        topBar = { PoolTopBar(title = { Text("Add a pool") }, navigationIcon = { TextButton(onClick = onCancel) { Text("Cancel") } }) },
        bottomBar = {
            PrimaryWideButton(
                if (busy) "Connecting…" else "Connect",
                onClick = { connect() },
                enabled = !busy && address.isNotBlank(),
                modifier = Modifier.padding(16.dp).navigationBarsPadding().imePadding().testTag("connect")
            )
        }
    ) { padding ->
        Column(
            Modifier.padding(padding).padding(16.dp).imePadding().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            PoolCard(Modifier.fillMaxWidth()) {
                Icon(Icons.Default.Pool, contentDescription = null, modifier = Modifier.size(40.dp), tint = MaterialTheme.colorScheme.primary)
                Spacer(Modifier.height(8.dp))
                Text("Add a pool", style = MaterialTheme.typography.headlineSmall)
                Text(
                    "Find the server attached to the pool controller on this phone’s Wi‑Fi network, or enter its address.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            GroupedBlock {
                OutlinedButton(onClick = { scanningCode = true }, enabled = !busy, modifier = Modifier.fillMaxWidth().testTag("scan-qr")) {
                    Icon(Icons.Default.QrCodeScanner, contentDescription = null)
                    Spacer(Modifier.width(8.dp))
                    Text("Scan a Guest QR Code")
                }
                Text("An admin’s guest QR code adds the pool and signs you in, all at once.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                OutlinedTextField(guestLink, { guestLink = it }, label = { Text("Guest QR / join link") }, modifier = Modifier.fillMaxWidth().testTag("guest-link"))
                Button(onClick = { openGuest(guestLink) }, enabled = !busy && guestLink.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text("Open Guest Link") }
            }
            GroupedBlock {
                OutlinedTextField(name, { name = it }, label = { Text("Name") }, placeholder = { Text(SiteStore.DEFAULT_NAME) }, modifier = Modifier.fillMaxWidth().testTag("site-name"))
                Text("What to call this pool in the app, like Home or Lake House.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            GroupedBlock {
                OutlinedButton(onClick = { scanningNetwork = true }, enabled = !busy, modifier = Modifier.fillMaxWidth().testTag("search-network")) {
                    Icon(Icons.Default.Search, contentDescription = null)
                    Spacer(Modifier.width(8.dp))
                    Text("Search My Network")
                }
                OutlinedTextField(address, { address = it }, label = { Text("Address") }, placeholder = { Text("192.168.1.20:3000") }, modifier = Modifier.fillMaxWidth().testTag("site-address"))
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("add-error")) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SignInScreen(session: SiteSession) {
    val store = session.store ?: return
    val state by store.state.collectAsState()
    var name by remember { mutableStateOf(session.openSite?.accountName.orEmpty()) }
    var password by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var choices by remember { mutableStateOf(SignInChoices.passwordOnly) }
    var guest by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    LaunchedEffect(store) { choices = store.auth.signInChoices() ?: SignInChoices.passwordOnly }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(title = { SiteTitleMenu(session) }, navigationIcon = {
                TextButton(onClick = { session.close() }) { Text("Pools") }
            })
        }
    ) { padding ->
        Column(
            Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            PoolCard(Modifier.fillMaxWidth()) {
                Icon(Icons.Default.Pool, contentDescription = null, modifier = Modifier.size(40.dp), tint = MaterialTheme.colorScheme.primary)
                Spacer(Modifier.height(8.dp))
                Text(session.openSite?.name ?: "Pool", style = MaterialTheme.typography.headlineSmall)
                Text(ServerAddress.display(state.serverAddress), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (store.auth.signInExpired) {
                ErrorCard("Your sign-in is no longer valid. Sign in again.")
            }
            GroupedBlock {
                OutlinedTextField(guest, { guest = it }, label = { Text("Guest QR / join link") }, modifier = Modifier.fillMaxWidth())
                OutlinedButton(onClick = {
                    val link = GuestLink.parse(guest) ?: return@OutlinedButton
                    scope.launch {
                        if (link.code != null) runCatching { store.auth.signInAsGuest(link.name, link.code) }.onFailure { error = it.message }
                        else name = link.name
                    }
                }, modifier = Modifier.fillMaxWidth()) {
                    Icon(Icons.Default.QrCodeScanner, contentDescription = null)
                    Spacer(Modifier.width(8.dp))
                    Text("Sign In with QR Code")
                }
            }
            if (choices.passwordSignIn) {
                GroupedBlock {
                    OutlinedTextField(name, { name = it }, label = { Text("Account Name") }, modifier = Modifier.fillMaxWidth().testTag("account-name"))
                    OutlinedTextField(password, { password = it }, label = { Text("Password") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth().testTag("password"))
                    PrimaryWideButton("Sign In", onClick = {
                        scope.launch {
                            error = null
                            runCatching { store.auth.signIn(name.trim(), password) }.onFailure { error = it.message }
                        }
                    }, modifier = Modifier.testTag("sign-in"))
                }
            }
            choices.providers.forEach { provider ->
                OutlinedButton(onClick = {
                    CustomTabsIntent.Builder().build().launchUrl(context, store.client.signInUrl(provider.id).toUri())
                }, modifier = Modifier.fillMaxWidth()) { Text("Sign in with ${provider.displayName}") }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Text(
                "Sign in to see and control this pool. You stay signed in on this phone until you sign out.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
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
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = { PoolTopBar(title = { Text(if (guest != null) "Choose a Password" else "Set Up Admin") }) }
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            PoolCard(Modifier.fillMaxWidth()) {
                Text(
                    if (guest != null) "Signed in as $guest. Choose a password for this account."
                    else "This server still has its default admin account. Choose your own account name and password.",
                    style = MaterialTheme.typography.bodyMedium
                )
            }
            GroupedBlock {
                if (guest == null) OutlinedTextField(name, { name = it }, label = { Text("Account Name") }, modifier = Modifier.fillMaxWidth())
                else Text("Signed in as $guest", style = MaterialTheme.typography.titleSmall)
                OutlinedTextField(password, { password = it }, label = { Text("Password") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(confirmation, { confirmation = it }, label = { Text("Confirm Password") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
                problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                PrimaryWideButton("Save", onClick = {
                    scope.launch {
                        runCatching { store.auth.commission(guest ?: name.trim(), password) }.onFailure { error = it.message }
                    }
                }, enabled = PasswordRules.acceptable(password, confirmation) && problem == null)
            }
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
    var weatherOpen by remember { mutableStateOf(false) }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Column {
                PoolTopBar(
                    title = { SiteTitleMenu(session) },
                    navigationIcon = { TextButton(onClick = { session.close() }) { Text("Pools") } },
                    actions = {
                        if (state.readings.isNotEmpty()) {
                            TextButton(onClick = { weatherOpen = true }) {
                                Icon(weatherIcon(state.weather?.summary?.condition), contentDescription = "Weather", modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(state.measurement(ReadingName.airTemperature).value)
                            }
                        }
                        IconButton(onClick = { nav.navigate("settings") }, modifier = Modifier.testTag("settings")) {
                            Icon(Icons.Default.AccountCircle, contentDescription = "Settings")
                        }
                    }
                )
                if (state.needsAttention) CheckSystemBar()
            }
        }
    ) { padding ->
        Column(
            Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(Modifier.pageWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                if (state.connection == Connection.DISCONNECTED) {
                    OfflineBanner(
                        host = ServerAddress.display(state.serverAddress),
                        reason = state.connectionFailure,
                        retrying = state.isLoading,
                        onRetry = { scope.launch { store.refresh() } },
                        onChange = { nav.navigate("settings") }
                    )
                }
                state.errorMessage?.let { if (state.isConnected) ErrorCard(it) }
                if (state.readings.isEmpty() && state.connection == Connection.CONNECTING) {
                    Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator()
                        Spacer(Modifier.height(12.dp))
                        Text("Connecting…", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                } else if (state.readings.isEmpty() && state.isConnected) {
                    Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Icon(Icons.Outlined.WaterDrop, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(40.dp))
                        Spacer(Modifier.height(8.dp))
                        Text("No Readings", style = MaterialTheme.typography.titleMedium)
                        Text("The server hasn’t recorded any status yet.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                } else if (state.readings.isNotEmpty()) {
                    TemperatureCard(state, nav)
                    ControlSection(
                        title = "Tasks",
                        trailing = {
                            state.heating?.estimate?.takeIf { it.isShown }?.let { estimate ->
                                TextButton(onClick = { estimateOpen = true }) {
                                    Icon(Icons.Default.Schedule, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text(estimate.summary() ?: "Heating estimate", maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                    ) {
                        if (!store.auth.canControl) AccessNote()
                        val tasks = state.tasks
                        if (tasks == null) {
                            PoolCard(Modifier.fillMaxWidth()) {
                                Text("This server doesn’t offer tasks yet. Use Equipment below.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        } else {
                            PoolTask.entries.forEach { task ->
                                TaskRow(
                                    task = task,
                                    tasksOn = tasks.isOn(task),
                                    pending = state.pendingTasks[task],
                                    scheduled = if (task == PoolTask.SPA_PREHEAT && !tasks.isOn(task)) tasks.scheduledPreheat else null,
                                    canControl = store.auth.canControl && state.isConnected,
                                    onToggle = { on -> scope.launch { store.setTask(task, on) } },
                                    onSchedule = if (task == PoolTask.SPA_PREHEAT) ({ scheduleOpen = true }) else null
                                )
                            }
                            if (tasks.dark || state.isOn(EquipmentControl.named(ReadingName.lights)!!) || state.isOn(EquipmentControl.named(ReadingName.yardLights)!!)) {
                                listOf(ReadingName.lights, ReadingName.yardLights).mapNotNull { EquipmentControl.named(it) }.forEach { control ->
                                    if (tasks.dark || state.isOn(control)) {
                                        LightTaskRow(
                                            control = control,
                                            isOn = state.pending[control.name] ?: state.isOn(control),
                                            pending = state.pending[control.name],
                                            canControl = store.auth.canControl && state.isConnected,
                                            onToggle = { scope.launch { store.setControl(control, it) } }
                                        )
                                    }
                                }
                            }
                        }
                    }
                    state.lastSwitchChange?.let {
                        Text(
                            "Equipment last changed ${DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(it)}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.fillMaxWidth(),
                            textAlign = TextAlign.Center
                        )
                    }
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
        }, dismissButton = { TextButton(onClick = { scheduleOpen = false }) { Text("Cancel") } },
            title = { Text("Spa Preheat") }, text = { Text("Start so the spa is ready later.") })
    }
    if (weatherOpen) {
        val weather = state.weather?.summary
        val air = state.measurement(ReadingName.airTemperature)
        AlertDialog(
            onDismissRequest = { weatherOpen = false },
            confirmButton = { TextButton(onClick = { weatherOpen = false }) { Text("Close") } },
            title = { Text(weather?.title ?: "Weather") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    weather?.let {
                        Text("High ${it.high} · Low ${it.low}")
                        it.rainChance?.let { rain -> Text("$rain% chance of rain") }
                        it.place?.let { place -> Text(place, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    }
                    Text("Air at the pool ${air.value}")
                }
            }
        )
    }
}

@Composable
private fun TemperatureCard(state: com.rhbroberg.poolstatus.core.StatusUi, nav: NavController) {
    PoolCard(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            WaterBody.entries.forEachIndexed { index, body ->
                if (index > 0) VerticalDivider(Modifier.fillMaxHeight(), color = LocalPoolPalette.current.separator)
                val reading = state.measurement(body.temperatureName)
                val heating = state.heating?.heating(body)
                Column(
                    Modifier.weight(1f).clickable { nav.navigate("thermostat/${body.name.lowercase()}") }.testTag("temp-${body.name.lowercase()}")
                ) {
                    Row(
                        Modifier.fillMaxWidth().clickable { nav.navigate("history/${body.name.lowercase()}") }.testTag("history-${body.name.lowercase()}"),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(reading.title, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall)
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.weight(1f))
                        heating?.sources?.forEach { source ->
                            val control = EquipmentControl.named(source.device.controlName)
                            if (control != null) {
                                Icon(control.icon(source.isHeating), contentDescription = source.device.title, tint = control.tint(), modifier = Modifier.size(16.dp).padding(start = 2.dp))
                            }
                        }
                    }
                    Text(
                        reading.value,
                        fontSize = 40.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (reading.isDimmed) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface
                    )
                    val estimating = state.isEstimating(body)
                    if (heating?.setpoint != null) {
                        Text(
                            "→ ${heating.setpoint}°" + (heating.readyText?.let { "  by $it" }
                                ?: if (estimating) "  Estimating…" else ""),
                            style = MaterialTheme.typography.bodySmall,
                            color = PoolTint.orange,
                            fontWeight = FontWeight.SemiBold
                        )
                    } else if (estimating) {
                        Text(
                            "Estimating…",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    } else {
                        Text(
                            "Pump off",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.then(if (reading.isDimmed) Modifier else Modifier.height(0.dp))
                        )
                    }
                }
            }
        }
        if (!(state.isConnected && state.isLive) && state.lastRefresh != null) {
            Spacer(Modifier.height(8.dp))
            Text(
                if (state.isConnected) "Updated ${state.lastRefresh}" else "Last reading ${state.lastRefresh}",
                style = MaterialTheme.typography.bodySmall,
                color = if (state.isConnected) MaterialTheme.colorScheme.onSurfaceVariant else LocalPoolPalette.current.warning
            )
        }
    }
}

@Composable
private fun TaskRow(
    task: PoolTask,
    tasksOn: Boolean,
    pending: Boolean?,
    scheduled: com.rhbroberg.poolstatus.core.TaskStatus.ScheduledPreheat?,
    canControl: Boolean,
    onToggle: (Boolean) -> Unit,
    onSchedule: (() -> Unit)?
) {
    val shownOn = pending ?: (tasksOn || scheduled != null)
    val tint = if (scheduled != null) PoolTint.blue else task.tint()
    val status = when {
        pending != null -> if (pending) "Turning on…" else "Turning off…"
        scheduled != null -> "Scheduled · ${scheduled.readyText()}"
        tasksOn -> "On"
        else -> task.summary
    }
    val statusColor = when {
        pending != null -> MaterialTheme.colorScheme.onSurfaceVariant
        scheduled != null -> PoolTint.blue
        tasksOn -> LocalPoolPalette.current.success
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(TileCorner)).background(poolCardColor()).padding(12.dp).testTag("task-${task.rawValue}"),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconBadge(if (scheduled != null) Icons.Default.Schedule else task.icon(), tint, tasksOn || scheduled != null)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(task.title, style = MaterialTheme.typography.titleMedium)
                Text(status, style = MaterialTheme.typography.bodySmall, color = statusColor, fontWeight = if (tasksOn || scheduled != null) FontWeight.SemiBold else FontWeight.Normal)
                scheduled?.let { Text(it.startText(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            Switch(
                checked = shownOn,
                onCheckedChange = onToggle,
                enabled = canControl && pending == null,
                colors = SwitchDefaults.colors(checkedTrackColor = tint)
            )
        }
        if (onSchedule != null && !tasksOn) {
            TextButton(onClick = onSchedule, enabled = canControl && pending == null) {
                Icon(Icons.Default.Schedule, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(if (scheduled == null) "Ready At…" else "Change Time…")
            }
        }
    }
}

@Composable
private fun LightTaskRow(
    control: EquipmentControl,
    isOn: Boolean,
    pending: Boolean?,
    canControl: Boolean,
    onToggle: (Boolean) -> Unit
) {
    val status = when {
        pending != null -> if (pending) "Turning on…" else "Turning off…"
        isOn -> "On"
        else -> "It’s dark out"
    }
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(TileCorner)).background(poolCardColor()).padding(12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        IconBadge(control.icon(isOn), control.tint(), isOn)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(control.title, style = MaterialTheme.typography.titleMedium)
            Text(status, style = MaterialTheme.typography.bodySmall, color = if (isOn) LocalPoolPalette.current.success else MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked = isOn, onCheckedChange = onToggle, enabled = canControl && pending == null, colors = SwitchDefaults.colors(checkedTrackColor = control.tint()))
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
    var showChlorinator by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Equipment") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(
            Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(Modifier.pageWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                if (!store.auth.canControl) AccessNote()
                EquipmentControl.Area.entries.forEach { area ->
                    ControlSection(area.title) {
                        if (area == EquipmentControl.Area.CIRCULATION) {
                            WaterFlowCard(
                                current = state.pendingWaterMode ?: state.waterMode,
                                pending = state.pendingWaterMode,
                                enabled = store.auth.canControl,
                                onPick = { confirmWater = it }
                            )
                        }
                        EquipmentControl.controls(area).chunked(2).forEach { pair ->
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                pair.forEach { control ->
                                    EquipmentTile(
                                        control = control,
                                        isOn = state.pending[control.name] ?: state.isOn(control),
                                        pending = state.pending[control.name],
                                        enabled = store.auth.canControl && state.isConnected,
                                        modifier = Modifier.weight(1f),
                                        chlorinatorStore = if (control.name == ReadingName.superchlorinate && state.chlorinator != null) store else null,
                                        onChlorinator = { showChlorinator = true },
                                        onToggle = { wanted ->
                                            if (wanted && control.confirmOnTitle != null) confirmControl = control to true
                                            else scope.launch { store.setControl(control, wanted) }
                                        }
                                    )
                                }
                                if (pair.size == 1) Spacer(Modifier.weight(1f))
                            }
                        }
                    }
                }
                DashboardLinkRow(
                    icon = Icons.Outlined.WaterDrop,
                    title = "Salt",
                    subtitle = if (state.chlorinator != null)
                        ChlorinatorSaves.value(store)?.let { "Chlorinator target $it%" } ?: "Chlorinator target unknown"
                    else "The chlorinator’s salt over time",
                    value = state.measurement(ReadingName.salt).value,
                    onClick = { nav.navigate("salt") }
                )
            }
        }
    }
    if (showChlorinator) {
        ChlorinatorDialog(store, onClose = { showChlorinator = false })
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

@Composable
private fun WaterFlowCard(current: WaterMode?, pending: WaterMode?, enabled: Boolean, onPick: (WaterMode) -> Unit) {
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(TileCorner)).background(poolCardColor()).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Water flow", style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
            pending?.let { Text("Switching to ${it.title}…", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            WaterMode.entries.forEach { mode ->
                FilterChip(
                    selected = current == mode,
                    onClick = { onPick(mode) },
                    label = { Text(mode.title) },
                    enabled = enabled && pending == null,
                    colors = FilterChipDefaults.filterChipColors(selectedContainerColor = MaterialTheme.colorScheme.primaryContainer)
                )
            }
        }
    }
}

@Composable
private fun EquipmentTile(
    control: EquipmentControl,
    isOn: Boolean,
    pending: Boolean?,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    chlorinatorStore: com.rhbroberg.poolstatus.core.StatusStore? = null,
    onChlorinator: () -> Unit = {},
    onToggle: (Boolean) -> Unit
) {
    val tint = control.tint()
    TileSurface(on = isOn, running = isOn && pending == null, tint = tint, modifier = modifier) {
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f).clickable(enabled = enabled && pending == null) { onToggle(!isOn) }.padding(10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(control.icon(isOn), contentDescription = null, tint = if (isOn) tint else MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(22.dp))
            Spacer(Modifier.width(8.dp))
            Column(Modifier.weight(1f)) {
                Text(control.title, style = MaterialTheme.typography.titleSmall, maxLines = if (chlorinatorStore != null) 2 else 1, overflow = TextOverflow.Ellipsis)
                Text(
                    pending?.let { control.pendingText(it) } ?: control.stateText(isOn),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1
                )
            }
            if (pending != null) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
        }
        if (chlorinatorStore != null) {
            val chlorinatorState by chlorinatorStore.state.collectAsState()
            val value = ChlorinatorSaves.value(chlorinatorStore)
            val saving = ChlorinatorSaves.pending(chlorinatorStore) != null
            Column(
                Modifier.padding(end = 6.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(LocalPoolPalette.current.fill)
                    .clickable(enabled = chlorinatorState.isConnected, onClickLabel = "Chlorinator Setpoint", role = androidx.compose.ui.semantics.Role.Button, onClick = onChlorinator)
                    .chlorinatorSemantics(value)
                    .widthIn(min = 36.dp)
                    .padding(horizontal = 4.dp, vertical = 6.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                if (saving) {
                    CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                } else {
                    Icon(Icons.Outlined.WaterDrop, contentDescription = null, tint = if (isOn) tint else MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(14.dp))
                }
                Text(value?.let { "$it%" } ?: "—", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, maxLines = 1)
            }
        }
      }
    }
}

private fun Modifier.chlorinatorSemantics(value: Int?): Modifier =
    semantics(mergeDescendants = true) {
        contentDescription = if (value == null) "Chlorinator Setpoint" else "Chlorinator Setpoint, $value%"
    }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ThermostatScreen(session: SiteSession, water: WaterBody, nav: NavController) {
    val store = session.store ?: return
    val state by store.state.collectAsState()
    val heating = state.heating
    val range = heating?.range ?: 65..104
    var linked by androidx.compose.runtime.saveable.rememberSaveable(store, water) { mutableStateOf(true) }
    var device by androidx.compose.runtime.saveable.rememberSaveable(store, water) { mutableStateOf(HeatingDevice.HEATER1) }
    var drafts by androidx.compose.runtime.saveable.rememberSaveable(store, water) { mutableStateOf<Map<String, Int>>(hashMapOf()) }
    var draftToken by androidx.compose.runtime.saveable.rememberSaveable(store, water) { mutableStateOf<String?>(null) }
    val context = LocalContext.current
    val reading = state.measurement(water.temperatureName)

    fun deviceValue(d: HeatingDevice): Int? = drafts[d.name] ?: SetpointSaves.value(store, water, d)
    val draft = if (linked) {
        HeatingDevice.entries.mapNotNull { deviceValue(it) }.maxOrNull() ?: 80
    } else {
        deviceValue(device) ?: 80
    }

    fun apply(degrees: Int) {
        if (!store.auth.canControl) return
        if (drafts.isEmpty()) draftToken = store.auth.credentials?.token
        val next = HashMap(drafts)
        val targets = if (linked) HeatingDevice.entries else listOf(device)
        targets.forEach { next[it.name] = degrees.coerceIn(range) }
        drafts = next
    }

    fun commit() {
        if (drafts.isEmpty()) return
        val changes = drafts.mapKeys { HeatingDevice.valueOf(it.key) }
        drafts = hashMapOf()
        SetpointSaves.submit(store, water, changes, draftToken)
        draftToken = null
    }

    val currentCommit by androidx.compose.runtime.rememberUpdatedState(::commit)
    androidx.compose.runtime.DisposableEffect(nav, store, water) {
        val entry = nav.currentBackStackEntry
        val listener = NavController.OnDestinationChangedListener { controller, _, _ ->
            if (controller.currentBackStackEntry?.id != entry?.id) currentCommit()
        }
        nav.addOnDestinationChangedListener(listener)
        onDispose {
            nav.removeOnDestinationChangedListener(listener)
            var ctx: android.content.Context = context
            while (ctx is android.content.ContextWrapper && ctx !is android.app.Activity) {
                ctx = ctx.baseContext
            }
            val changingConfiguration = (ctx as? android.app.Activity)?.isChangingConfigurations == true
            if (!changingConfiguration) currentCommit()
        }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("${water.title} Thermostat") },
                navigationIcon = { IconButton(onClick = { commit(); nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } },
                actions = { TextButton(onClick = { commit(); nav.navigate("history/${water.name.lowercase()}") }) { Text("History") } }
            )
        }
    ) { padding ->
        Column(
            Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            PoolCard(Modifier.fillMaxWidth(), contentPadding = PaddingValues(16.dp)) {
                ThermostatDial(
                    value = draft,
                    current = reading.value.filter { it.isDigit() }.toIntOrNull(),
                    range = range,
                    waterLabel = if (reading.isDimmed) "${water.title} ${reading.value}" else "Now ${reading.value}",
                    enabled = store.auth.canControl,
                    onChange = { apply(it) }
                )
                Row(
                    Modifier.clip(RoundedCornerShape(20.dp)).background(LocalPoolPalette.current.fill).align(Alignment.CenterHorizontally)
                ) {
                    TextButton(onClick = { apply(draft + 1) }, enabled = store.auth.canControl) { Text("+", fontSize = 22.sp) }
                    VerticalDivider(Modifier.height(28.dp).align(Alignment.CenterVertically))
                    TextButton(onClick = { apply(draft - 1) }, enabled = store.auth.canControl) { Text("−", fontSize = 22.sp) }
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Keep heater and heat pump together", modifier = Modifier.weight(1f))
                Switch(linked, { linked = it }, enabled = store.auth.canControl)
            }
            if (!linked) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    HeatingDevice.entries.forEach { d ->
                        FilterChip(selected = device == d, onClick = { device = d }, label = { Text(d.title) })
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                HeatingDevice.entries.forEach { d ->
                    val value = if (linked) draft else deviceValue(d) ?: 80
                    Column(
                        Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).background(poolCardColor()).padding(12.dp)
                    ) {
                        Text(d.title, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("$value°F", style = MaterialTheme.typography.titleLarge)
                    }
                }
            }
            if (store.auth.canControl) {
                Text("Changes are saved when you leave this page.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            }
            if (heating?.setpointsReachController == false) {
                Text("These setpoints stay on the server until it can send them to the controller.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            } else if (SetpointSaves.isPending(store, water)) {
                Text("Writing to the controller’s Settings menu; this can take up to a minute per heat source.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            }
        }
    }
}

@Composable
private fun ThermostatDial(
    value: Int,
    current: Int?,
    range: IntRange,
    waterLabel: String,
    enabled: Boolean,
    onChange: (Int) -> Unit
) {
    val start = 135f
    val sweep = 270f
    fun progress(degrees: Int): Float {
        val span = (range.last - range.first).coerceAtLeast(1)
        return ((degrees - range.first).toFloat() / span).coerceIn(0f, 1f)
    }
    Box(Modifier.fillMaxWidth().aspectRatio(1f).padding(8.dp), contentAlignment = Alignment.Center) {
        Canvas(
            Modifier.fillMaxSize().pointerInput(enabled, range) {
                if (!enabled) return@pointerInput
                detectDragGestures { change, _ ->
                    val center = Offset(size.width / 2f, size.height / 2f)
                    val dx = change.position.x - center.x
                    val dy = change.position.y - center.y
                    var delta = Math.toDegrees(atan2(dy.toDouble(), dx.toDouble())).toFloat() - start
                    while (delta < 0) delta += 360f
                    while (delta > 360f) delta -= 360f
                    val t = (delta / sweep).coerceIn(0f, 1f)
                    onChange((range.first + t * (range.last - range.first)).roundToInt())
                }
            }
        ) {
            val diameter = min(size.width, size.height)
            val stroke = diameter * 0.065f
            val radius = diameter * 0.39f
            val topLeft = Offset((size.width - radius * 2) / 2f, (size.height - radius * 2) / 2f)
            drawArc(Color(0x338E8E93), start, sweep, false, topLeft, Size(radius * 2, radius * 2), style = Stroke(stroke, cap = StrokeCap.Round))
            drawArc(PoolTint.orange, start, sweep * progress(value), false, topLeft, Size(radius * 2, radius * 2), style = Stroke(stroke, cap = StrokeCap.Round))
            val cx = size.width / 2f
            val cy = size.height / 2f
            fun point(p: Float): Offset {
                val angle = Math.toRadians((start + sweep * p).toDouble())
                return Offset(cx + radius * cos(angle).toFloat(), cy + radius * sin(angle).toFloat())
            }
            current?.let { drawCircle(PoolTint.blue, radius = 6.dp.toPx(), center = point(progress(it))) }
            val knob = point(progress(value))
            drawCircle(Color.White, radius = diameter * 0.05f, center = knob)
            drawCircle(PoolTint.orange, radius = diameter * 0.05f, center = knob, style = Stroke(4.dp.toPx()))
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text("$value°", fontSize = 48.sp, fontWeight = FontWeight.SemiBold)
            Text("SET TO", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(waterLabel, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HistoryScreen(session: SiteSession, water: String, nav: NavController) {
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
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text(if (water == "salt") "Salt" else "${water.replaceFirstChar { it.uppercase() }} Temperature") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("day", "week", "month").forEach { choice ->
                    FilterChip(selected = range == choice, onClick = { range = choice }, label = { Text(choice.replaceFirstChar { it.uppercase() }) })
                }
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            val series = history?.series.orEmpty()
            PoolCard(Modifier.fillMaxWidth()) {
                Canvas(Modifier.fillMaxWidth().height(240.dp).pointerInput(Unit) {
                    detectTransformGestures { _, _, zoom, _ -> scale = (scale * zoom).coerceIn(0.5f, 8f) }
                }.testTag("history-chart")) {
                    val allValues = series.flatMap { s -> s.points.mapNotNull { it.value } }
                    if (allValues.size < 2) return@Canvas
                    val minV = allValues.min()
                    val maxV = allValues.max().coerceAtLeast(minV + 1)
                    series.forEachIndexed { seriesIndex, item ->
                        val points = item.points.mapNotNull { p -> p.value }
                        if (points.size < 2) return@forEachIndexed
                        val path = Path()
                        points.forEachIndexed { i, v ->
                            val x = size.width * i / (points.size - 1) * scale
                            val y = size.height - ((v - minV) / (maxV - minV) * size.height).toFloat()
                            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                        }
                        drawPath(path, if (seriesIndex == 0) PoolTint.blue else Color.Gray, style = Stroke(if (seriesIndex == 0) 4f else 3f, cap = StrokeCap.Round))
                    }
                }
            }
            history?.series?.forEach { s ->
                val last = s.points.lastOrNull()?.value
                Text("${s.name.displayName}: ${s.name.format(last)}", style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PanelScreen(session: SiteSession, nav: NavController) {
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
    val palette = LocalPoolPalette.current
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Panel Control") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(
            Modifier.padding(padding).fillMaxSize().padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            if (!store.auth.canControl) AccessNote("View only. Your account can watch the panel but not press its keys.")
            Column(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(palette.lcdBackground).padding(16.dp)
            ) {
                (model.display?.lines ?: listOf("—", "—")).forEach {
                    Text(it.padEnd(20), fontFamily = FontFamily.Monospace, fontSize = 22.sp, color = palette.lcdLit, fontWeight = FontWeight.Medium)
                }
            }
            model.display?.let {
                Text(
                    "Updated ${DateTimeFormatter.ofLocalizedTime(FormatStyle.MEDIUM).withZone(ZoneId.systemDefault()).format(it.timestamp)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 8.dp)
                )
            }
            Spacer(Modifier.weight(1f))
            Box(Modifier.size(260.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(260.dp).clip(CircleShape).background(poolCardColor()))
                PanelPadKey("Menu", Modifier.align(Alignment.Center).size(96.dp), filled = true, enabled = store.auth.canControl) {
                    scope.launch { model.press(PanelKey.MENU, store); tick++ }
                }
                PanelPadKey("+", Modifier.align(Alignment.TopCenter).padding(top = 18.dp).size(64.dp), enabled = store.auth.canControl) {
                    scope.launch { model.press(PanelKey.PLUS, store); tick++ }
                }
                PanelPadKey("−", Modifier.align(Alignment.BottomCenter).padding(bottom = 18.dp).size(64.dp), enabled = store.auth.canControl) {
                    scope.launch { model.press(PanelKey.MINUS, store); tick++ }
                }
                PanelPadKey("<", Modifier.align(Alignment.CenterStart).padding(start = 18.dp).size(64.dp), enabled = store.auth.canControl) {
                    scope.launch { model.press(PanelKey.LEFT, store); tick++ }
                }
                PanelPadKey(">", Modifier.align(Alignment.CenterEnd).padding(end = 18.dp).size(64.dp), enabled = store.auth.canControl) {
                    scope.launch { model.press(PanelKey.RIGHT, store); tick++ }
                }
            }
            Text("Hold + or − to step a value.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 12.dp))
            model.errorMessage?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (model.recentPresses.isNotEmpty()) {
                Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Keys", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    model.recentPresses.takeLast(6).forEach { Text(it.first.label, style = MaterialTheme.typography.labelMedium) }
                }
            }
            Spacer(Modifier.height(8.dp))
        }
    }
}

@Composable
private fun PanelPadKey(label: String, modifier: Modifier, filled: Boolean = false, enabled: Boolean, onClick: () -> Unit) {
    Box(
        modifier
            .clip(CircleShape)
            .background(if (filled) MaterialTheme.colorScheme.primary else LocalPoolPalette.current.fill)
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Text(label, color = if (filled) Color.White else MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.SemiBold, fontSize = if (filled) 16.sp else 22.sp)
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun EventLogScreen(session: SiteSession, nav: NavController) {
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
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Event Log") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).padding(horizontal = 16.dp, vertical = 10.dp)) {
                Text("Show", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(8.dp))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    EventKind.entries.forEach { kind ->
                        val on = kind in model.kinds
                        FilterChip(
                            selected = on,
                            onClick = {
                                model.kinds = if (kind in model.kinds) model.kinds - kind else model.kinds + kind
                                scope.launch { model.reload(store.client); tick++ }
                            },
                            label = { Text(kind.title) },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = kind.tint(),
                                selectedLabelColor = Color.White
                            )
                        )
                    }
                }
            }
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
                model.errorMessage?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                model.events.forEach { event ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.Top) {
                        Column(Modifier.width(78.dp)) {
                            Text(DateTimeFormatter.ofPattern("MMM d").withZone(ZoneId.systemDefault()).format(event.timestamp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(DateTimeFormatter.ofLocalizedTime(FormatStyle.MEDIUM).withZone(ZoneId.systemDefault()).format(event.timestamp), style = MaterialTheme.typography.bodySmall)
                        }
                        Box(Modifier.padding(top = 6.dp).size(8.dp).clip(CircleShape).background(event.kind?.tint() ?: MaterialTheme.colorScheme.onSurfaceVariant))
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(event.summary, style = MaterialTheme.typography.bodyMedium)
                            Text(event.user ?: "Controller", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    HorizontalDivider(color = LocalPoolPalette.current.separator.copy(alpha = 0.5f))
                }
                if (!model.reachedEnd) {
                    Button(onClick = { scope.launch { model.loadMore(store.client); tick++ } }, modifier = Modifier.padding(vertical = 12.dp)) { Text("More") }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    val state by store.state.collectAsState()
    var info by remember { mutableStateOf<com.rhbroberg.poolstatus.core.SystemInfo?>(null) }
    LaunchedEffect(store) { info = store.systemInfo() }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Settings") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionLabel("Pool")
            GroupedBlock {
                Text(session.openSite?.name ?: "Pool", style = MaterialTheme.typography.titleMedium)
                Text(ServerAddress.display(state.serverAddress), color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = { nav.navigate("site-editor") }) { Text("Edit Pool") }
            }
            SectionLabel("Account")
            GroupedBlock {
                store.auth.credentials?.let { creds ->
                    Text("Signed In  ${creds.name} · ${creds.role?.title ?: ""}")
                    if (store.auth.hasPassword) TextButton(onClick = { nav.navigate("change-password") }) { Text("Change Password") }
                    TextButton(onClick = { store.auth.signOut() }, modifier = Modifier.testTag("sign-out")) {
                        Text("Sign Out", color = MaterialTheme.colorScheme.error)
                    }
                }
            }
            Text("You stay signed in to this pool on this phone until you sign out.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(com.rhbroberg.poolstatus.core.SystemInfo.aboutLine(BuildConfig.GIT_COMMIT, info), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SiteEditorScreen(session: SiteSession, nav: NavController) {
    val site = session.openSite ?: return
    var name by remember { mutableStateOf(site.name) }
    var address by remember { mutableStateOf(site.address) }
    var error by remember { mutableStateOf<String?>(null) }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Pool") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            GroupedBlock {
                OutlinedTextField(name, { name = it }, label = { Text("Name") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(address, { address = it }, label = { Text("Address") }, modifier = Modifier.fillMaxWidth())
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            PrimaryWideButton("Save", onClick = {
                runCatching { session.sites.update(site.copy(name = name, address = address)) }
                    .onFailure { error = it.message }
            })
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChangePasswordScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    var current by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var confirmation by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Change Password") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            GroupedBlock {
                OutlinedTextField(current, { current = it }, label = { Text("Current Password") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(password, { password = it }, label = { Text("New Password") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(confirmation, { confirmation = it }, label = { Text("Confirm") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
            }
            PasswordRules.problem(password, confirmation)?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            PrimaryWideButton("Save", onClick = {
                scope.launch { runCatching { store.auth.changePassword(current, password) }.onFailure { error = it.message } }
            }, enabled = PasswordRules.acceptable(password, confirmation))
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
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Server Maintenance") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (store.auth.isAdmin) {
                GroupedBlock {
                    TextButton(onClick = { nav.navigate("accounts") }, modifier = Modifier.fillMaxWidth()) {
                        Text("Accounts", modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
                    }
                    Text("Who can sign in, what each may do, and how they sign in.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (store.auth.isAdmin) {
                GroupedBlock {
                    TextButton(onClick = { nav.navigate("maintenance/logs") }, modifier = Modifier.fillMaxWidth()) {
                        Text("Server Logs", modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
                    }
                    Text("Search the server’s log and choose how it rotates.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (store.auth.isAdmin) {
                GroupedBlock {
                    TextButton(onClick = { nav.navigate("maintenance/backups") }, modifier = Modifier.fillMaxWidth()) {
                        Text("Database Backups", modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
                    }
                    Text("Back up and restore the database, and schedule daily backups.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            settings?.let { s ->
                SectionLabel("Location")
                GroupedBlock {
                    OutlinedTextField(zip, { zip = it }, label = { Text("ZIP Code") }, modifier = Modifier.fillMaxWidth())
                    Button(onClick = {
                        scope.launch {
                            runCatching { settings = store.updateServerSettings("""{"zipCode":"$zip"}""") }.onFailure { message = it.message }
                        }
                    }) { Text("Save ZIP") }
                    Text("Time Zone  ${s.timeZone}")
                }
                SectionLabel("History")
                GroupedBlock {
                    Text("Keep Raw History  ${s.rawRetentionDays} days")
                }
            }
            SectionLabel("Jobs")
            GroupedBlock {
                jobs.forEach { job ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(job.title)
                        TextButton(onClick = { scope.launch { val _ = runCatching { store.runJob(job.name); jobs = store.maintenanceJobs() } } }) { Text("Run") }
                    }
                }
            }
            GroupedBlock {
                TextButton(onClick = { nav.navigate("estimates") }, modifier = Modifier.fillMaxWidth()) { Text("Heating Estimates", modifier = Modifier.weight(1f)); Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null) }
                TextButton(onClick = { nav.navigate("reprocess") }, modifier = Modifier.fillMaxWidth()) { Text("Reprocess History", modifier = Modifier.weight(1f)); Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null) }
                TextButton(onClick = { nav.navigate("signin-settings") }, modifier = Modifier.fillMaxWidth()) { Text("Sign-In Settings", modifier = Modifier.weight(1f)); Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null) }
            }
            GroupedBlock {
                TextButton(onClick = { confirmRestart = true }) { Text("Restart Server") }
                TextButton(onClick = { confirmReset = true }) { Text("Factory Reset", color = MaterialTheme.colorScheme.error) }
                Text("Factory Reset erases history and accounts.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            message?.let { Text(it) }
        }
    }
    if (confirmRestart) AlertDialog(onDismissRequest = { confirmRestart = false }, confirmButton = {
        TextButton(onClick = { scope.launch { val _ = runCatching { store.restartServer() }; confirmRestart = false } }) { Text("Restart") }
    }, dismissButton = { TextButton(onClick = { confirmRestart = false }) { Text("Cancel") } },
        title = { Text("Restart the server?") }, text = { Text("The server will go away for a moment.") })
    if (confirmReset) AlertDialog(onDismissRequest = { confirmReset = false }, confirmButton = {
        TextButton(onClick = { scope.launch { val _ = runCatching { message = store.factoryReset() }; confirmReset = false } }) { Text("Factory Reset") }
    }, dismissButton = { TextButton(onClick = { confirmReset = false }) { Text("Cancel") } },
        title = { Text("Factory reset?") }, text = { Text("This erases history and accounts.") })
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountsScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    var accounts by remember { mutableStateOf(listOf<com.rhbroberg.poolstatus.core.AccountInfo>()) }
    var name by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var role by remember { mutableStateOf(AccountRole.USER) }
    var guestQr by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(store) { runCatching { accounts = store.auth.listAccounts() }.onFailure { error = it.message } }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Accounts") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            accounts.forEach { account ->
                PoolCard(Modifier.fillMaxWidth()) {
                    Text("${account.name} · ${account.role.title}${if (account.isGuest) " · Guest" else ""}", style = MaterialTheme.typography.titleSmall)
                    Row {
                        AccountRole.entries.forEach { r ->
                            TextButton(onClick = { scope.launch { store.auth.updateAccount(account.name, r, null, null); accounts = store.auth.listAccounts() } }) { Text(r.title) }
                        }
                        TextButton(onClick = { scope.launch { store.auth.deleteAccount(account.name); accounts = store.auth.listAccounts() } }) { Text("Remove") }
                    }
                }
            }
            GroupedBlock {
                OutlinedTextField(name, { name = it }, label = { Text("Account Name") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(password, { password = it }, label = { Text("Password") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
                Row { AccountRole.entries.forEach { r -> FilterChip(selected = role == r, onClick = { role = r }, label = { Text(r.title) }, modifier = Modifier.padding(end = 4.dp)) } }
                PrimaryWideButton("Add Account", onClick = {
                    scope.launch {
                        runCatching { store.auth.createAccount(name, password, role, null); accounts = store.auth.listAccounts() }.onFailure { error = it.message }
                    }
                })
                OutlinedButton(onClick = {
                    scope.launch {
                        runCatching {
                            val guest = store.auth.createGuest(AccountExpiry.Never)
                            guestQr = GuestLink.url(store.state.value.serverAddress, guest)
                            accounts = store.auth.listAccounts()
                        }.onFailure { error = it.message }
                    }
                }, modifier = Modifier.fillMaxWidth()) { Text("Add Guest") }
            }
            guestQr?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HeatingEstimatesScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    var state by remember { mutableStateOf<com.rhbroberg.poolstatus.core.HeatingModelState?>(null) }
    var settings by remember { mutableStateOf<com.rhbroberg.poolstatus.core.ServerSettings?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(store) {
        runCatching { settings = store.serverSettings() }.onFailure { message = it.message }
        runCatching { state = store.heatingModel() }.onFailure { message = it.message }
    }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Heating Estimates") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            settings?.heatingEstimateDisplay?.let {
                GroupedBlock {
                    Text("Show Heating As  ${it.title}")
                    Text("How every app shows when the water will be warm: the time left, or the time of day it will be ready.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Text("How the Pool Is Timed", style = MaterialTheme.typography.titleMedium)
            GroupedBlock {
                WaterBody.entries.forEach { body ->
                    HeatingDevice.entries.forEach { device ->
                        when (val basis = HeatingRules.basis(device, body, state?.model)) {
                            is HeatingRules.Basis.Learned -> Text("${body.title} ${device.title}: Learned from history (${basis.perHour} °F/h)")
                            is HeatingRules.Basis.Rule -> Text("${body.title} ${device.title}: By rule · ${basis.why}")
                        }
                    }
                }
            }
            settings?.heatingRules?.let { rules ->
                Text("Heating rules: pool heater ${rules.pool.heater}, spa heater ${rules.spa.heater}", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            PrimaryWideButton("Find Windows", onClick = {
                scope.launch {
                    val range = state?.defaultRange ?: return@launch
                    runCatching { store.startHeatingScan(range.from, range.to) }.onFailure { message = it.message }
                }
            })
            message?.let { Text(it) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReprocessScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    var message by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Reprocess History") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Read stored controller frames again. Preview counts changes without making them.", color = MaterialTheme.colorScheme.onSurfaceVariant)
            PrimaryWideButton("Preview", onClick = {
                scope.launch {
                    runCatching { store.startReprocess(Instant.now().minusSeconds(30L * 86400), Instant.now(), listOf("failed", "unrecognized"), true) }
                        .onSuccess { message = "Preview started" }
                        .onFailure { message = it.message }
                }
            })
            OutlinedButton(onClick = {
                scope.launch {
                    runCatching { store.startReprocess(Instant.now().minusSeconds(30L * 86400), Instant.now(), listOf("failed", "unrecognized"), false) }
                        .onSuccess { message = "Reprocessing started" }
                        .onFailure { message = it.message }
                }
            }, modifier = Modifier.fillMaxWidth()) { Text("Reprocess") }
            message?.let { Text(it) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SignInSettingsScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    var settings by remember { mutableStateOf<com.rhbroberg.poolstatus.core.SignInSettings?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(store) { runCatching { settings = store.auth.signInSettings() }.onFailure { message = it.message } }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Sign-In Settings") },
                navigationIcon = { IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            settings?.let { s ->
                GroupedBlock {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("Password Sign-In", Modifier.weight(1f))
                        Switch(s.passwordSignIn, {
                            scope.launch { runCatching { settings = store.auth.updateSignInSettings(it, null) }.onFailure { e -> message = e.message } }
                        })
                    }
                    Text("Newcomers: ${s.signInRequests}")
                    s.providers.forEach { Text("${it.displayName} (${it.id})") }
                }
            }
            message?.let { Text(it) }
        }
    }
}
