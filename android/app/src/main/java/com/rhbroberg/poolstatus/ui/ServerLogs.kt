package com.rhbroberg.poolstatus.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.NavController
import com.rhbroberg.poolstatus.SiteSession
import com.rhbroberg.poolstatus.core.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

@Composable
fun ServerLogsScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    ServerLogsContent(store, onBack = { nav.popBackStack() })
}

@Composable
fun ServerLogsContent(store: StatusStore, onBack: () -> Unit) {
    val revision by store.auth.revision.collectAsState()
    val storeState by store.state.collectAsState()
    val identity = "${storeState.serverAddress}|${store.auth.isAdmin}|${store.auth.credentials?.token}"
    @Suppress("UNUSED_VARIABLE") val observed = revision
    val model = remember(store) { ServerLogsModel(store) }
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val listState = rememberLazyListState()
    val focus = LocalFocusManager.current
    var search by remember(store) { mutableStateOf("") }
    var showRotation by remember(store) { mutableStateOf(false) }

    LaunchedEffect(model, identity) {
        model.open()
    }
    DisposableEffect(model) {
        onDispose { model.close() }
    }
    LaunchedEffect(model, search) {
        if (search != model.search) {
            delay(300)
            model.changeSearch(search)
        }
    }
    LaunchedEffect(model, model.following, lifecycle) {
        if (model.following) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                model.runFollowing()
            }
        }
    }
    LaunchedEffect(model, listState) {
        snapshotFlow {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            Triple(last >= info.totalItemsCount - 2 && info.totalItemsCount > 0,
                model.next, model.entries.size)
        }.distinctUntilChanged().collect { (atEnd, next, _) ->
            if (atEnd && next != null && (!model.loading || model.following) &&
                model.error == null && model.entries.isNotEmpty()) {
                scope.launch { model.loadOlder() }
            }
        }
    }
    var stickToTop by remember(model) { mutableStateOf(true) }
    LaunchedEffect(model, listState) {
        var wasScrolling = false
        snapshotFlow {
            Triple(listState.firstVisibleItemIndex, listState.firstVisibleItemScrollOffset, listState.isScrollInProgress)
        }.collect { (index, offset, scrolling) ->
            if (scrolling || wasScrolling) {
                stickToTop = index == 0 || (index == 1 && offset <= 40)
            } else if (index == 0 && offset == 0) {
                stickToTop = true
            }
            wasScrolling = scrolling
        }
    }
    LaunchedEffect(model.following) {
        if (model.following) {
            stickToTop = true
            listState.scrollToItem(0)
        }
    }
    LaunchedEffect(model.entries.firstOrNull()?.id) {
        if (model.following && stickToTop) listState.scrollToItem(0)
    }

    val allowed = model.canView
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Server Logs") },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") }
                },
                actions = {
                    if (allowed) {
                        IconButton(onClick = { scope.launch { model.reload() } }) {
                            Icon(Icons.Default.Refresh, contentDescription = "Refresh")
                        }
                        TextButton(onClick = { showRotation = true }) { Text("Log Rotation") }
                    }
                }
            )
        }
    ) { padding ->
        if (!allowed) {
            Column(Modifier.padding(padding).padding(16.dp)) {
                Text("Administrator Access Required", style = MaterialTheme.typography.titleMedium)
                Text("Only an administrator can view or manage server logs.")
            }
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier.padding(padding).fillMaxSize().testTag("server-logs-list"),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                item(key = "controls") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = search,
                            onValueChange = { if (it.length <= 500) search = it },
                            label = { Text("Search server logs") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth().testTag("server-logs-search"),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                            keyboardActions = KeyboardActions(onSearch = {
                                focus.clearFocus()
                                scope.launch { model.changeSearch(search) }
                            })
                        )
                        Row(
                            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            FilterChip(
                                selected = model.levels.isEmpty(),
                                onClick = { scope.launch { model.changeLevels(emptySet()) } },
                                label = { Text("All Levels") }
                            )
                            SERVER_LOG_LEVELS.forEach { level ->
                                FilterChip(
                                    selected = level in model.levels,
                                    onClick = {
                                        val selected = if (level in model.levels) model.levels - level else model.levels + level
                                        scope.launch { model.changeLevels(selected) }
                                    },
                                    label = { Text(level.uppercase()) }
                                )
                            }
                        }
                        LogToggle("Color Code", model.colored, "server-logs-colors") { model.colored = it }
                        LogToggle("Follow", model.following, "server-logs-follow") { model.changeFollowing(it) }
                        Text("Newest First", style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                items(model.entries, key = { "log-${it.id}" }) { entry ->
                    Column(Modifier.fillMaxWidth()) {
                        val line = buildAnnotatedString {
                            append(logTime(entry.timestamp))
                            append(" ")
                            withStyle(SpanStyle(fontSize = 10.sp, fontWeight = FontWeight.SemiBold)) {
                                append(entry.level.uppercase())
                            }
                            append(" ")
                            append(entry.message.replace(Regex("\\r\\n|[\\n\\r\\u2028\\u2029]"), " "))
                        }
                        Box(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                            Text(
                                line,
                                style = MaterialTheme.typography.bodySmall,
                                fontFamily = FontFamily.Monospace,
                                maxLines = 1,
                                softWrap = false,
                                color = if (model.colored) logColor(entry.level) else MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.testTag("server-log-level-${entry.id}").semantics {
                                    stateDescription = if (model.colored) "Color coded" else "Plain"
                                }
                            )
                        }
                        HorizontalDivider(Modifier.padding(top = 4.dp))
                    }
                }
                item(key = "end") {
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        model.error?.let { message ->
                            Text(message, color = MaterialTheme.colorScheme.error)
                            if (model.next == null) {
                                TextButton(onClick = { scope.launch { model.reload() } }) { Text("Retry") }
                            }
                        }
                        if (model.loading && !model.following) {
                            CircularProgressIndicator(Modifier.size(24.dp))
                        }
                        if (!model.loading && model.entries.isEmpty() && model.error == null) {
                            Text(if (model.next == null) "No server logs match." else "No matching entries in this batch.")
                        }
                        if (model.next != null) {
                            OutlinedButton(
                                onClick = { scope.launch { model.loadOlder() } },
                                enabled = !model.loading,
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("Load Older Logs") }
                        } else if (!model.loading && model.entries.isNotEmpty()) {
                            Text("Beginning of retained logs.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }

    if (showRotation && allowed) {
        RotationDialog(model, onDismiss = { showRotation = false })
    }
}

@Composable
private fun LogToggle(label: String, checked: Boolean, tag: String, change: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().testTag(tag)
            .toggleable(value = checked, role = Role.Switch, onValueChange = change)
            .semantics { contentDescription = label }
            .padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(label)
        Switch(checked = checked, onCheckedChange = null)
    }
}

@Composable
private fun RotationDialog(model: ServerLogsModel, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    var confirming by remember { mutableStateOf(false) }
    val rotation = model.rotation
    val saveAndDismiss = {
        scope.launch {
            if (model.saveRotation()) onDismiss()
        }
        Unit
    }
    AlertDialog(
        onDismissRequest = { if (!model.savingRotation) onDismiss() },
        title = { Text("Log Rotation") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (rotation != null) {
                    OutlinedTextField(
                        value = model.sizeDraft,
                        onValueChange = { model.sizeDraft = it },
                        label = { Text("Maximum Size (MB)") },
                        singleLine = true,
                        enabled = !model.savingRotation,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.fillMaxWidth().testTag("server-logs-size")
                    )
                    OutlinedTextField(
                        value = model.filesDraft,
                        onValueChange = { model.filesDraft = it },
                        label = { Text("Log Files to Keep") },
                        singleLine = true,
                        enabled = !model.savingRotation,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.fillMaxWidth().testTag("server-logs-files")
                    )
                    Text(
                        "The server starts a new log when the current one reaches this size (${rotation.minimumSizeMB}–${rotation.maximumSizeMB} MB). " +
                            "It keeps ${rotation.minimumFiles}–${rotation.maximumFiles} logs, including the current one, and deletes older ones.",
                        style = MaterialTheme.typography.bodySmall
                    )
                } else if (model.rotationError == null) {
                    CircularProgressIndicator(Modifier.size(24.dp))
                }
                model.rotationError?.let {
                    Text(it, color = MaterialTheme.colorScheme.error)
                    if (rotation == null) {
                        TextButton(onClick = { scope.launch { model.loadRotation() } }) { Text("Retry") }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    when {
                        model.savingRotation -> Unit
                        rotation == null -> onDismiss()
                        model.rotationValid &&
                            model.sizeDraft.trim().toIntOrNull() == rotation.maxSizeMB &&
                            model.filesDraft.trim().toIntOrNull() == rotation.maxFiles -> onDismiss()
                        model.rotationValid && model.reducesRetention -> confirming = true
                        else -> saveAndDismiss()
                    }
                },
                enabled = !model.savingRotation
            ) { Text(if (model.savingRotation) "Saving…" else "Done") }
        }
    )
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text("Keep fewer log files?") },
            text = { Text("The server will delete the oldest log files beyond the new limit.") },
            confirmButton = {
                TextButton(onClick = {
                    confirming = false
                    saveAndDismiss()
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text("Cancel") } }
        )
    }
}

@Composable
private fun logColor(level: String): Color {
    val dark = MaterialTheme.colorScheme.background.let { (it.red + it.green + it.blue) / 3f < 0.5f }
    return when (level) {
        "trace", "debug" -> MaterialTheme.colorScheme.onSurfaceVariant
        "info" -> if (dark) Color(0xFF82B1FF) else Color(0xFF1558B0)
        "warn" -> if (dark) Color(0xFFFFC266) else Color(0xFF9A5800)
        "error" -> if (dark) Color(0xFFFF8A80) else Color(0xFFC62828)
        "fatal" -> if (dark) Color(0xFFE1A6FF) else Color(0xFF7B1FA2)
        else -> MaterialTheme.colorScheme.onSurface
    }
}

private val logTimeFormat = DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.ROOT)
    .withZone(ZoneOffset.UTC)

private fun logTime(timestamp: String): String = runCatching {
    logTimeFormat.format(Instant.parse(timestamp))
}.getOrDefault(timestamp)
