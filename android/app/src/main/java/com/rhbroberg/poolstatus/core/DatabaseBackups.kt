package com.rhbroberg.poolstatus.core

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Serializable
data class DatabaseBackup(val id: String, val createdAt: String, val kind: String, val sizeBytes: Long) {
    val kindTitle get() = if (kind == "scheduled") "Scheduled" else "Manual"
}

@Serializable
data class DatabaseBackupSettings(
    val scheduled: Boolean,
    val time: String,
    val keep: Int,
    val timeZone: String,
    val minimumKeep: Int = 1,
    val maximumKeep: Int = 365
)

@Serializable
data class DatabaseBackupStatus(
    val settings: DatabaseBackupSettings,
    val nextRunAt: String? = null,
    val running: String? = null,
    val lastError: String? = null,
    val backups: List<DatabaseBackup>
)

@Serializable
data class DatabaseBackupCreated(val backup: DatabaseBackup, val removed: List<String> = emptyList())

@Serializable
data class DatabaseRestoreResult(val restored: String, val signInRequired: Boolean)

class DatabaseBackupFile(
    val name: String,
    val sizeBytes: Long = -1,
    val open: () -> InputStream
)

enum class DatabaseRestoreSource(val title: String) {
    SERVER("On the Server"),
    FILE("On This Device")
}

suspend fun <T> StatusStore.databaseBackupRequest(request: suspend (StatusClient, String) -> T): T {
    if (!auth.isAdmin) throw AuthError("Only an administrator can manage database backups.")
    client // keep the authenticated client on the current server
    return auth.authorized(AuthAction.CONFIGURE, request)
}

/** Administrator controls for backing up and restoring the server's database. */
class DatabaseBackupsModel(private val store: StatusStore) {
    var status by mutableStateOf<DatabaseBackupStatus?>(null); private set
    var source by mutableStateOf(DatabaseRestoreSource.SERVER)
    var selectedID by mutableStateOf<String?>(null)
    var localFile by mutableStateOf<DatabaseBackupFile?>(null); private set
    var scheduled by mutableStateOf(true)
    var time by mutableStateOf("04:00")
    var keep by mutableStateOf("14")
    var working by mutableStateOf<String?>(null); private set
    var error by mutableStateOf<String?>(null); private set
    var message by mutableStateOf<String?>(null); private set
    var denied by mutableStateOf(false); private set
    var restoredAndSignedOut by mutableStateOf(false); private set

    private var generation = 0
    private var identity = store.serverLogIdentity()

    val canView get() = store.auth.isAdmin && !denied
    val selectedBackup get() = status?.backups?.firstOrNull { it.id == selectedID }
    val canRestore get() = canView && working == null && status != null &&
        (if (source == DatabaseRestoreSource.SERVER) selectedBackup != null else localFile != null)

    val settingsValid: Boolean
        get() {
            val settings = status?.settings ?: return false
            val count = keep.trim().toIntOrNull() ?: return false
            return Regex("([01][0-9]|2[0-3]):[0-5][0-9]").matches(time) &&
                count in settings.minimumKeep..settings.maximumKeep
        }

    val deletesBackups: Boolean
        get() {
            val count = keep.trim().toIntOrNull() ?: return false
            return status?.let { count < it.backups.size } == true
        }

    fun formatted(timestamp: String): String = runCatching {
        val zone = status?.settings?.timeZone?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: ZoneId.systemDefault()
        DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM).withZone(zone).format(Instant.parse(timestamp))
    }.getOrDefault(timestamp)

    fun clear() {
        generation++
        status = null
        source = DatabaseRestoreSource.SERVER
        selectedID = null
        localFile = null
        working = null
        error = null
        message = null
    }

    fun report(e: Exception) {
        if (e !is CancellationException) error = e.message ?: "Couldn’t manage database backups."
    }

    suspend fun open() {
        if (restoredAndSignedOut && !store.auth.isAdmin) return
        clear()
        denied = false
        restoredAndSignedOut = false
        identity = store.serverLogIdentity()
        load()
    }

    private fun current(started: Int) =
        started == generation && canView && identity == store.serverLogIdentity()

    private fun synchronize(): Boolean {
        val now = store.serverLogIdentity()
        if (identity == now) return true
        clear()
        identity = now
        return false
    }

    private suspend fun run(label: String, loading: Boolean = false, action: suspend (Int) -> Unit) {
        if (!canView || working != null) return
        if (!synchronize() && !loading) {
            error = "The server or account changed. Refresh the backups and try again."
            return
        }
        val started = generation
        working = label
        error = null
        message = null
        try {
            action(started)
        } catch (e: CancellationException) {
            throw e
        } catch (e: AuthError) {
            if (started == generation) {
                clear()
                denied = true
            }
        } catch (e: Exception) {
            if (started == generation) report(e)
        } finally {
            if (started == generation) working = null
        }
    }

    private fun apply(result: DatabaseBackupStatus, resetDrafts: Boolean) {
        status = result
        if (resetDrafts) {
            scheduled = result.settings.scheduled
            time = result.settings.time
            keep = result.settings.keep.toString()
        }
        if (result.backups.none { it.id == selectedID }) {
            selectedID = result.backups.firstOrNull()?.id
        }
    }

    suspend fun load() = run("Loading…", loading = true) { started ->
        val result = store.databaseBackupRequest { c, t -> c.fetchDatabaseBackups(t) }
        if (current(started)) apply(result, resetDrafts = true)
    }

    suspend fun backupNow() = run("Creating backup…") { started ->
        val (created, result) = store.databaseBackupRequest { c, t ->
            val created = c.createDatabaseBackup(t)
            created to c.fetchDatabaseBackups(t)
        }
        if (current(started)) {
            apply(result, resetDrafts = false)
            selectedID = created.backup.id
            val removed = created.removed.size
            message = if (removed == 0) "Backup created."
            else "Backup created. Removed $removed old backup${if (removed == 1) "" else "s"}."
        }
    }

    suspend fun selectFile(file: DatabaseBackupFile) = run("Reading file…") { started ->
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            if (file.sizeBytes == 0L) throw IOException("The selected backup file is empty.")
            file.open().use { input ->
                if (input.read() < 0) throw IOException("The selected backup file is empty.")
            }
        }
        if (current(started)) {
            localFile = file
            source = DatabaseRestoreSource.FILE
        }
    }

    suspend fun restoreNow() {
        if (!canRestore) return
        val chosenSource = source
        val chosenID = selectedID
        val chosenFile = localFile
        run("Restoring database…") { started ->
            val result = store.databaseBackupRequest { c, t ->
                if (chosenSource == DatabaseRestoreSource.FILE && chosenFile != null) {
                    c.restoreUploadedDatabaseBackup(chosenFile, t)
                } else {
                    c.restoreDatabaseBackup(chosenID.orEmpty(), t)
                }
            }
            if (started != generation) return@run
            if (result.signInRequired) {
                if (identity == store.serverLogIdentity()) {
                    clear()
                    restoredAndSignedOut = true
                    store.auth.forget()
                }
                return@run
            }
            if (!current(started)) return@run
            localFile = null
            message = "Database restored."
            val refreshed = store.databaseBackupRequest { c, t -> c.fetchDatabaseBackups(t) }
            if (!current(started)) return@run
            apply(refreshed, resetDrafts = true)
            store.refresh()
        }
    }

    suspend fun saveSettings() {
        if (!canView || working != null) return
        if (!settingsValid) {
            error = "Enter a daily time as HH:mm and a whole number of backups from 1 to 365."
            return
        }
        val enabled = scheduled
        val daily = time
        val count = keep.trim().toInt()
        run("Saving settings…") { started ->
            val result = store.databaseBackupRequest { c, t ->
                c.updateDatabaseBackupSettings(enabled, daily, count, t)
            }
            if (current(started)) {
                apply(result, resetDrafts = true)
                message = "Backup settings saved."
            }
        }
    }

    suspend fun download(backup: DatabaseBackup, openOutput: () -> OutputStream) =
        run("Downloading backup…") { started ->
            store.databaseBackupRequest { c, t -> c.downloadDatabaseBackup(backup.id, t, openOutput) }
            if (current(started)) message = "Backup saved to this device."
        }
}
