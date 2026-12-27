package com.rhbroberg.poolstatus.ui

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import com.rhbroberg.poolstatus.SiteSession
import com.rhbroberg.poolstatus.core.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException

@Composable
fun DatabaseBackupsScreen(session: SiteSession, nav: NavController) {
    val store = session.store ?: return
    DatabaseBackupsContent(store, onBack = { nav.popBackStack() })
}

/** Replaces the system document pickers in tests. */
class DatabaseBackupPickers(
    val choose: () -> Uri?,
    val create: (String) -> Uri?
)

val LocalDatabaseBackupPickers = staticCompositionLocalOf<DatabaseBackupPickers?> { null }

@Composable
fun DatabaseBackupsContent(store: StatusStore, onBack: () -> Unit) {
    val revision by store.auth.revision.collectAsState()
    val storeState by store.state.collectAsState()
    val identity = "${storeState.serverAddress}|${store.auth.isAdmin}|${store.auth.credentials?.token}"
    @Suppress("UNUSED_VARIABLE") val observed = revision
    val model = remember(store) { DatabaseBackupsModel(store) }
    val scope = rememberCoroutineScope()
    val listState = androidx.compose.foundation.lazy.rememberLazyListState()
    val context = LocalContext.current
    val resolver = context.contentResolver
    val pickers = LocalDatabaseBackupPickers.current
    var confirmRestore by remember(model, identity) { mutableStateOf(false) }
    var confirmRetention by remember(model, identity) { mutableStateOf(false) }
    var downloadID by rememberSaveable { mutableStateOf<String?>(null) }
    var pickerIdentity by rememberSaveable { mutableStateOf<String?>(null) }

    LaunchedEffect(model, identity) { model.open() }
    DisposableEffect(model) { onDispose { model.clear() } }
    LaunchedEffect(model.message, model.error) {
        if (model.message != null || model.error != null) {
            listState.scrollToItem(0)
        }
    }

    fun chosen(uri: Uri?) {
        if (uri == null || !model.canView) return
        if (pickerIdentity != backupPickerIdentity(store)) {
            model.report(IOException("The server or account changed. Choose the file again."))
            return
        }
        scope.launch {
            try {
                val file = withContext(Dispatchers.IO) { describeBackupFile(resolver, uri) }
                if (pickerIdentity == backupPickerIdentity(store)) model.selectFile(file)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                model.report(e)
            }
        }
    }

    fun saveTo(uri: Uri?) {
        val id = downloadID
        downloadID = null
        if (uri == null || id == null || !model.canView) return
        if (pickerIdentity != backupPickerIdentity(store)) {
            model.report(IOException("The server or account changed. Choose the backup again."))
            return
        }
        val backup = model.status?.backups?.firstOrNull { it.id == id }
        if (backup == null) {
            model.report(IOException("That backup is no longer available."))
            return
        }
        scope.launch {
            model.download(backup) {
                resolver.openOutputStream(uri, "wt") ?: throw IOException("Couldn’t write to the selected file.")
            }
        }
    }

    val openLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { chosen(it) }
    val createLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/octet-stream")
    ) { saveTo(it) }

    val allowed = model.canView
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(
                title = { Text("Database Backups") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    if (allowed) {
                        IconButton(
                            onClick = { scope.launch { model.load() } },
                            enabled = model.working == null
                        ) { Icon(Icons.Default.Refresh, contentDescription = "Refresh") }
                    }
                }
            )
        }
    ) { padding ->
        if (model.restoredAndSignedOut) {
            Column(Modifier.padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Database Restored", style = MaterialTheme.typography.titleMedium)
                Text("Sign in with an account from the restored backup.")
            }
        } else if (!allowed) {
            Column(Modifier.padding(padding).padding(16.dp)) {
                Text("Administrator Access Required", style = MaterialTheme.typography.titleMedium)
                Text("Only an administrator can manage database backups.")
            }
        } else {
            val idle = model.working == null
            LazyColumn(
                state = listState,
                modifier = Modifier.padding(padding).fillMaxSize().testTag("database-backups-list"),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                item(key = "messages") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        model.working?.let {
                            Row(verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                CircularProgressIndicator(Modifier.size(24.dp))
                                Text(it)
                            }
                        }
                        model.message?.let { Text(it, modifier = Modifier.testTag("database-backups-message")) }
                        model.error?.let {
                            Text(it, color = MaterialTheme.colorScheme.error)
                            if (model.status == null) {
                                TextButton(onClick = { scope.launch { model.load() } }) { Text("Retry") }
                            }
                        }
                        model.status?.lastError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    }
                }
                val status = model.status
                if (status != null) {
                    item(key = "backup") {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Backup", style = MaterialTheme.typography.titleMedium)
                            Button(
                                onClick = { scope.launch { model.backupNow() } },
                                enabled = idle,
                                modifier = Modifier.fillMaxWidth().testTag("database-backup-now")
                            ) { Text("Backup Now") }
                            Text("Backs up all history, settings and accounts on the server.",
                                style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    item(key = "restore") {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            HorizontalDivider()
                            Text("Restore", style = MaterialTheme.typography.titleMedium)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                DatabaseRestoreSource.entries.forEach { source ->
                                    FilterChip(
                                        selected = model.source == source,
                                        onClick = { model.source = source },
                                        enabled = idle,
                                        label = { Text(source.title) }
                                    )
                                }
                            }
                            if (model.source == DatabaseRestoreSource.SERVER) {
                                if (status.backups.isEmpty()) {
                                    Text("No backups on the server.")
                                } else {
                                    var expanded by remember { mutableStateOf(false) }
                                    Box {
                                        OutlinedButton(
                                            onClick = { expanded = true },
                                            enabled = idle,
                                            modifier = Modifier.fillMaxWidth().testTag("database-restore-backup")
                                        ) {
                                            Text(model.selectedBackup?.let { model.formatted(it.createdAt) } ?: "Choose a Backup")
                                        }
                                        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                                            status.backups.forEach { backup ->
                                                DropdownMenuItem(
                                                    text = { Text("${model.formatted(backup.createdAt)} · ${backup.kindTitle}") },
                                                    onClick = {
                                                        model.selectedID = backup.id
                                                        expanded = false
                                                    },
                                                    modifier = Modifier.testTag("database-choice-${backup.id}")
                                                )
                                            }
                                        }
                                    }
                                }
                            } else {
                                OutlinedButton(
                                    onClick = {
                                        pickerIdentity = backupPickerIdentity(store)
                                        if (pickers != null) chosen(pickers.choose())
                                        else openLauncher.launch(arrayOf("*/*"))
                                    },
                                    enabled = idle,
                                    modifier = Modifier.fillMaxWidth().testTag("database-restore-file")
                                ) { Text(model.localFile?.name ?: "Choose Backup File") }
                            }
                            OutlinedButton(
                                onClick = { confirmRestore = true },
                                enabled = model.canRestore,
                                modifier = Modifier.fillMaxWidth().testTag("database-restore-now")
                            ) { Text("Restore Now", color = if (model.canRestore) MaterialTheme.colorScheme.error else LocalContentColor.current) }
                            Text("Restoring replaces the current database.", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    item(key = "settings") {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            HorizontalDivider()
                            Text("Schedule and Retention", style = MaterialTheme.typography.titleMedium)
                            Row(
                                Modifier.fillMaxWidth().testTag("database-backup-scheduled")
                                    .toggleable(
                                        value = model.scheduled,
                                        enabled = idle,
                                        role = Role.Switch,
                                        onValueChange = { model.scheduled = it }
                                    )
                                    .semantics { contentDescription = "Back Up Daily" },
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text("Back Up Daily")
                                Switch(checked = model.scheduled, onCheckedChange = null, enabled = idle)
                            }
                            OutlinedTextField(
                                value = model.time,
                                onValueChange = { if (it.length <= 5) model.time = it },
                                label = { Text("Daily Time (HH:mm)") },
                                singleLine = true,
                                enabled = idle && model.scheduled,
                                modifier = Modifier.fillMaxWidth().testTag("database-backup-time")
                            )
                            OutlinedTextField(
                                value = model.keep,
                                onValueChange = { if (it.length <= 3) model.keep = it },
                                label = { Text("Backups to Keep") },
                                singleLine = true,
                                enabled = idle,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                modifier = Modifier.fillMaxWidth().testTag("database-backup-keep")
                            )
                            Text(
                                "Daily backups use the server’s time zone (${status.settings.timeZone}). " +
                                    "Keep ${status.settings.minimumKeep}–${status.settings.maximumKeep} backups; the oldest are deleted beyond that number.",
                                style = MaterialTheme.typography.bodySmall
                            )
                            Text("Next Backup: ${status.nextRunAt?.let(model::formatted) ?: "Off"}")
                            Button(
                                onClick = {
                                    if (model.deletesBackups) confirmRetention = true
                                    else scope.launch { model.saveSettings() }
                                },
                                enabled = idle && model.settingsValid,
                                modifier = Modifier.fillMaxWidth().testTag("database-backup-save")
                            ) { Text("Save Backup Settings") }
                        }
                    }
                    item(key = "saved") {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            HorizontalDivider()
                            Text("Saved Backups (${status.backups.size})", style = MaterialTheme.typography.titleMedium)
                            if (status.backups.isEmpty()) Text("No backups yet.")
                            Text("Downloaded backups contain account information; store them securely.",
                                style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    items(status.backups, key = { it.id }) { backup ->
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(model.formatted(backup.createdAt))
                                Text(
                                    "${backup.kindTitle} · ${Formatter.formatShortFileSize(context, backup.sizeBytes)}",
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                            TextButton(
                                onClick = {
                                    downloadID = backup.id
                                    pickerIdentity = backupPickerIdentity(store)
                                    if (pickers != null) saveTo(pickers.create(backup.id))
                                    else createLauncher.launch(backup.id)
                                },
                                enabled = idle,
                                modifier = Modifier.testTag("database-download-${backup.id}").semantics {
                                    contentDescription = "Download backup from ${model.formatted(backup.createdAt)}"
                                }
                            ) { Text("Download") }
                        }
                    }
                }
            }
        }
    }

    if (confirmRestore && allowed) {
        val label = if (model.source == DatabaseRestoreSource.FILE) {
            model.localFile?.name ?: "the selected file"
        } else {
            model.selectedBackup?.let { "the backup from ${model.formatted(it.createdAt)}" } ?: "the selected backup"
        }
        AlertDialog(
            onDismissRequest = { confirmRestore = false },
            title = { Text("Restore the database?") },
            text = { Text("This replaces all current history, settings and accounts with $label. You may need to sign in again.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRestore = false
                        scope.launch { model.restoreNow() }
                    },
                    enabled = model.canRestore,
                    modifier = Modifier.testTag("database-restore-confirm")
                ) { Text("Restore Now", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmRestore = false }) { Text("Cancel") } }
        )
    }

    if (confirmRetention && allowed) {
        AlertDialog(
            onDismissRequest = { confirmRetention = false },
            title = { Text("Keep fewer backups?") },
            text = { Text("The server will delete the oldest backups beyond the new limit.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmRetention = false
                    scope.launch { model.saveSettings() }
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { confirmRetention = false }) { Text("Cancel") } }
        )
    }
}

private fun backupPickerIdentity(store: StatusStore): String =
    java.security.MessageDigest.getInstance("SHA-256")
        .digest(store.serverLogIdentity().toByteArray())
        .joinToString("") { "%02x".format(it) }

private fun describeBackupFile(resolver: ContentResolver, uri: Uri): DatabaseBackupFile {
    var name = uri.lastPathSegment ?: "Backup file"
    var size = -1L
    if (uri.scheme == ContentResolver.SCHEME_CONTENT) {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIndex >= 0 && !cursor.isNull(nameIndex)) name = cursor.getString(nameIndex)
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex)
            }
        }
    } else if (uri.scheme == ContentResolver.SCHEME_FILE) {
        uri.path?.let { size = java.io.File(it).length() }
    }
    return DatabaseBackupFile(name, size) {
        resolver.openInputStream(uri) ?: throw IOException("Couldn’t read the selected file.")
    }
}
