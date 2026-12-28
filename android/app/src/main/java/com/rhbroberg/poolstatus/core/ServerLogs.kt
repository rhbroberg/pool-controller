package com.rhbroberg.poolstatus.core

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.Serializable

val SERVER_LOG_LEVELS = listOf("trace", "debug", "info", "warn", "error", "fatal")

data class ServerLogQuery(
    val limit: Int = 50,
    val before: String? = null,
    val after: String? = null,
    val search: String = "",
    val levels: Set<String> = emptySet()
)

@Serializable
data class ServerLogEntry(val id: String, val timestamp: String, val level: String, val message: String)

@Serializable
data class ServerLogPage(
    val entries: List<ServerLogEntry>,
    val next: String? = null,
    val follow: String,
    val hasMore: Boolean = false,
    val reset: Boolean = false
)

@Serializable
data class ServerLogRotation(
    val maxSizeMB: Int,
    val maxFiles: Int,
    val minimumSizeMB: Int = 1,
    val maximumSizeMB: Int = 100,
    val minimumFiles: Int = 1,
    val maximumFiles: Int = 20
) {
    fun accepts(size: String, files: String): Boolean {
        val s = size.trim().toIntOrNull() ?: return false
        val f = files.trim().toIntOrNull() ?: return false
        return s in minimumSizeMB..maximumSizeMB && f in minimumFiles..maximumFiles
    }
}

private suspend fun <T> StatusStore.serverLogRequest(request: suspend (StatusClient, String) -> T): T {
    if (!auth.isAdmin) throw AuthError("Only an administrator can view or manage server logs.")
    client // keep the authenticated client on the current server
    return auth.authorized(AuthAction.CONFIGURE, request)
}

suspend fun StatusStore.serverLogs(query: ServerLogQuery = ServerLogQuery()): ServerLogPage =
    serverLogRequest { c, t -> c.fetchServerLogs(query, t) }

suspend fun StatusStore.serverLogRotation(): ServerLogRotation =
    serverLogRequest { c, t -> c.fetchServerLogRotation(t) }

suspend fun StatusStore.updateServerLogRotation(maxSizeMB: Int, maxFiles: Int): ServerLogRotation =
    serverLogRequest { c, t -> c.updateServerLogRotation(maxSizeMB, maxFiles, t) }

fun StatusStore.serverLogIdentity(): String =
    "${state.value.serverAddress}\n${auth.isAdmin}\n${auth.credentials?.token.orEmpty()}"

/** The Server Logs screen: batches of entries, newest first, with search, levels, following and rotation. */
class ServerLogsModel(private val store: StatusStore) {
    companion object {
        const val PAGE_SIZE = 50
        const val MAXIMUM_DISPLAYED = 500
    }

    var entries by mutableStateOf<List<ServerLogEntry>>(emptyList()); private set
    var next by mutableStateOf<String?>(null); private set
    var followCursor by mutableStateOf<String?>(null); private set
    var search by mutableStateOf(""); private set
    var levels by mutableStateOf<Set<String>>(emptySet()); private set
    var colored by mutableStateOf(false)
    var following by mutableStateOf(false); private set
    var loading by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    var denied by mutableStateOf(false); private set

    var rotation by mutableStateOf<ServerLogRotation?>(null); private set
    var sizeDraft by mutableStateOf("")
    var filesDraft by mutableStateOf("")
    var savingRotation by mutableStateOf(false); private set
    var rotationError by mutableStateOf<String?>(null); private set
    var rotationSaved by mutableStateOf(false); private set

    private var generation = 0
    private var rotationGeneration = 0
    private var identity = store.serverLogIdentity()
    private var followingRequest = false
    private var loadedOlder = false

    val canView get() = store.auth.isAdmin && !denied
    val rotationValid get() = rotation?.accepts(sizeDraft, filesDraft) == true
    val reducesRetention get() = rotation?.let { r -> filesDraft.trim().toIntOrNull()?.let { it < r.maxFiles } } == true

    fun clear() {
        generation++
        rotationGeneration++
        entries = emptyList()
        next = null
        followCursor = null
        loading = false
        followingRequest = false
        error = null
        rotation = null
        sizeDraft = ""
        filesDraft = ""
        savingRotation = false
        rotationError = null
        rotationSaved = false
    }

    fun close() {
        following = false
        clear()
    }

    private fun synchronize() {
        val current = store.serverLogIdentity()
        if (identity != current) {
            clear()
            following = false
            denied = false
            identity = current
        }
    }

    private fun current(started: Int) = started == generation && canView && identity == store.serverLogIdentity()

    private fun query(before: String? = null, after: String? = null) =
        ServerLogQuery(PAGE_SIZE, before, after, search, levels)

    private fun fail(e: Exception, forRotation: Boolean = false) {
        if (e is AuthError) {
            clear()
            denied = true
            following = false
            return
        }
        val message = e.message ?: "Couldn’t load server logs."
        if (forRotation) rotationError = message else error = message
    }

    suspend fun open() {
        clear()
        identity = store.serverLogIdentity()
        denied = false
        following = false
        if (!canView) return
        reload()
        loadRotation()
    }

    suspend fun reload() {
        synchronize()
        generation++
        entries = emptyList()
        next = null
        followCursor = null
        error = null
        loading = false
        followingRequest = false
        if (!canView) return
        val started = generation
        loading = true
        try {
            val page = store.serverLogs(query())
            if (current(started)) {
                entries = page.entries
                loadedOlder = false
                next = page.next
                followCursor = page.follow
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (started == generation && (identity == store.serverLogIdentity() || e is AuthError)) fail(e)
        } finally {
            if (started == generation) loading = false
        }
    }

    suspend fun changeSearch(text: String) {
        if (text == search) return
        search = text
        reload()
    }

    suspend fun changeLevels(selected: Set<String>) {
        if (selected == levels) return
        levels = selected
        reload()
    }

    suspend fun loadOlder() {
        synchronize()
        if (next == null || !canView) return
        val initial = generation
        while (loading && followingRequest) {
            delay(50)
            if (initial != generation) return
        }
        val cursor = next ?: return
        if (!canView) return
        if (loading) return
        val started = generation
        loading = true
        try {
            val page = store.serverLogs(query(before = cursor))
            if (current(started)) {
                val known = entries.map { it.id }.toSet()
                entries = entries + page.entries.filter { it.id !in known }
                loadedOlder = true
                next = page.next
                error = null
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (started == generation && (identity == store.serverLogIdentity() || e is AuthError)) fail(e)
        } finally {
            if (started == generation) loading = false
        }
    }

    fun changeFollowing(on: Boolean) {
        synchronize()
        if (on) {
            loadedOlder = false
            following = canView
        } else stopFollowing()
    }

    private fun stopFollowing() {
        following = false
        if (loading && followingRequest) {
            generation++
            loading = false
            followingRequest = false
        }
    }

    /** Reads one batch of newer entries; true when more are already waiting. */
    suspend fun poll(): Boolean {
        synchronize()
        if (!following || !canView || loading) return false
        val cursor = followCursor
        if (cursor == null) {
            reload()
            return false
        }
        val started = generation
        loading = true
        followingRequest = true
        try {
            val page = store.serverLogs(query(after = cursor))
            if (!current(started) || !following) return false
            if (page.reset) {
                loading = false
                followingRequest = false
                reload()
                return false
            }
            val known = entries.map { it.id }.toSet()
            val added = page.entries.filter { it.id !in known }
            if (added.isNotEmpty()) entries = added + entries
            if (entries.size > MAXIMUM_DISPLAYED && !loadedOlder) {
                entries = entries.take(MAXIMUM_DISPLAYED)
                next = entries.last().id
            }
            followCursor = page.follow
            error = null
            return page.hasMore
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (started == generation && (identity == store.serverLogIdentity() || e is AuthError)) fail(e)
            return false
        } finally {
            if (started == generation) {
                loading = false
                followingRequest = false
            }
        }
    }

    suspend fun runFollowing() {
        while (following && canView) {
            val more = poll()
            if (!following) return
            delay(if (more) 100 else 2000)
        }
    }

    suspend fun loadRotation() {
        synchronize()
        if (!canView) return
        val started = rotationGeneration
        try {
            val result = store.serverLogRotation()
            if (started == rotationGeneration && canView && identity == store.serverLogIdentity()) show(result)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (started == rotationGeneration && (identity == store.serverLogIdentity() || e is AuthError)) fail(e, true)
        }
    }

    suspend fun saveRotation(): Boolean {
        synchronize()
        if (!canView || savingRotation) return false
        if (!rotationValid) {
            rotationError = "Enter a size from 1 to 100 MB and 1 to 20 log files."
            return false
        }
        val started = rotationGeneration
        savingRotation = true
        rotationError = null
        rotationSaved = false
        try {
            val result = store.updateServerLogRotation(sizeDraft.trim().toInt(), filesDraft.trim().toInt())
            if (started == rotationGeneration && canView && identity == store.serverLogIdentity()) {
                show(result)
                rotationSaved = true
                reload()
                return started == rotationGeneration
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (started == rotationGeneration && (identity == store.serverLogIdentity() || e is AuthError)) fail(e, true)
        } finally {
            if (started == rotationGeneration) savingRotation = false
        }
        return false
    }

    private fun show(result: ServerLogRotation) {
        rotation = result
        sizeDraft = result.maxSizeMB.toString()
        filesDraft = result.maxFiles.toString()
        rotationError = null
    }
}
