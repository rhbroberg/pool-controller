package com.rhbroberg.poolstatus.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.URLEncoder
import java.time.Instant
import java.util.concurrent.TimeUnit

sealed class StatusClientError(message: String) : Exception(message) {
    class InvalidAddress(address: String) : StatusClientError("“$address” is not a valid server address.")
    class BadResponse : StatusClientError("The server sent a response that isn’t HTTP.")
    class Unauthorized(message: String?) : StatusClientError(message?.replaceFirstChar { it.uppercase() } ?: "The server wants you to sign in.")
    class Server(val code: Int, message: String?) : StatusClientError(message?.replaceFirstChar { it.uppercase() } ?: "The server returned HTTP $code.")
}

class StatusClient(
    val serverAddress: String,
    val http: OkHttpClient = defaultClient,
    var token: String? = null
) {
    private val clientToken: String? get() = token

    companion object {
        const val API_PATH = "rhbroberg/pool-api/1.0.0"
        val JSON = "application/json".toMediaType()
        val defaultClient: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .build()

        fun defaultScheme(address: String): String {
            val host = address.takeWhile { it != '/' && it != ':' }.lowercase()
            val isLocal = IPv4Network.parse(host) != null || host.endsWith(".local") || !host.contains(".")
            return if (isLocal) "http" else "https"
        }
    }

    fun url(path: String, query: Map<String, String> = emptyMap()): String {
        var base = serverAddress.trim()
        if (!base.contains("://")) {
            base = "${defaultScheme(base)}://$base"
        }
        base = base.trimEnd('/')
        val builder = "$base/$API_PATH/$path".toHttpUrlOrNull()?.newBuilder()
            ?: throw StatusClientError.InvalidAddress(serverAddress)
        query.forEach { (k, v) ->
            if (path == "maintenance/logs" && k == "levels") {
                builder.addEncodedQueryParameter(k, URLEncoder.encode(v, "UTF-8").replace("+", "%20"))
            } else {
                builder.addQueryParameter(k, v)
            }
        }
        return builder.build().toString()
    }

    fun liveUrl(): String {
        val httpUrl = url("status").toHttpUrlOrNull() ?: throw StatusClientError.InvalidAddress(serverAddress)
        val scheme = if (httpUrl.isHttps) "wss" else "ws"
        return httpUrl.newBuilder()
            .scheme(if (httpUrl.isHttps) "https" else "http")
            .encodedPath("/socket.io/")
            .addQueryParameter("EIO", "4")
            .addQueryParameter("transport", "websocket")
            .build()
            .toString()
            .replaceFirst(if (httpUrl.isHttps) "https" else "http", scheme)
    }

    suspend fun fetchStatus(): List<StatusReading> = get("status")
    suspend fun fetchSystemInfo(timeoutSeconds: Long = 10): SystemInfo = get("system/info", timeoutSeconds)
    suspend fun fetchHeating(): HeatingStatus = get("heating")
    suspend fun fetchChlorinator(): ChlorinatorStatus = get("chlorinator")
    suspend fun setChlorinator(percent: Int, token: String): ChlorinatorStatus =
        send("PUT", "chlorinator/setpoint/$percent", token, timeoutSeconds = 150)
    suspend fun fetchWeather(): WeatherReport = get("weather")
    suspend fun fetchPanelDisplay(): PanelDisplay = get("panel/display")
    suspend fun fetchTasks(): TaskStatus = get("tasks")
    suspend fun fetchSignInChoices(timeoutSeconds: Long = 10): SignInChoices = get("auth/providers", timeoutSeconds)

    suspend fun fetchHistory(
        names: List<ReadingName>,
        from: Instant,
        to: Instant,
        maxPoints: Int? = null,
        resolution: Int? = null
    ): HistoryResponse {
        val query = mutableMapOf(
            "names" to names.joinToString(",") { it.rawValue },
            "from" to from.toIso(),
            "to" to to.toIso()
        )
        maxPoints?.let { query["maxPoints"] = it.toString() }
        resolution?.let { query["resolution"] = it.toString() }
        return get("history", query = query)
    }

    suspend fun fetchAvailability(from: Instant, to: Instant, names: List<ReadingName> = emptyList()): HistoryAvailability {
        val query = mutableMapOf("from" to from.toIso(), "to" to to.toIso())
        if (names.isNotEmpty()) query["names"] = names.joinToString(",") { it.rawValue }
        return get("history/availability", query = query)
    }

    suspend fun fetchEvents(types: List<String>, user: String?, cursor: String?, ascending: Boolean, limit: Int): EventPage {
        val query = mutableMapOf(
            "types" to types.joinToString(","),
            "order" to if (ascending) "asc" else "desc",
            "limit" to limit.toString()
        )
        user?.let { query["user"] = it }
        cursor?.let { query["cursor"] = it }
        return get("events", query = query)
    }

    suspend fun fetchEventUsers(): List<String> = get("events/users")

    suspend fun setDevice(name: ReadingName, on: Boolean, token: String) {
        perform("PUT", "devices/${path(name.rawValue)}/$on", token)
    }

    suspend fun setWaterMode(mode: WaterMode, token: String) {
        perform("PUT", "water/mode/${mode.rawValue}", token)
    }

    suspend fun setTask(task: PoolTask, on: Boolean, readyAt: Instant?, token: String): TaskStatus {
        val body = buildJsonObject {
            put("on", on)
            if (readyAt != null) put("readyAt", readyAt.toIso())
        }
        return send("PUT", "tasks/${task.rawValue}", token, body.toString())
    }

    suspend fun setSetpoint(degrees: Int, device: HeatingDevice, body: WaterBody, token: String) {
        fetch("PUT", "heating/setpoints/${body.name.lowercase()}/${deviceSerial(device)}/$degrees", token, timeoutSeconds = 150)
    }

    suspend fun pressPanelKey(key: PanelKey, token: String) {
        perform("PUT", "panel/keys/${key.rawValue}", token)
    }

    suspend fun signIn(name: String, password: String): SignInResult =
        send("POST", "users/login", body = PoolJson.encodeToString(CredentialsBody(name, password)))

    suspend fun changeCredentials(name: String, password: String, token: String): SignInResult =
        send("PUT", "users/me/credentials", token, PoolJson.encodeToString(CredentialsBody(name, password)))

    suspend fun fetchAccount(token: String): AccountInfo = get("users/me", token = token)
    suspend fun signOut(token: String) = perform("DELETE", "users/me/token", token)

    suspend fun listAccounts(token: String): List<AccountInfo> =
        get("users", query = mapOf("archived" to "include"), token = token)

    suspend fun createAccount(name: String, password: String, role: AccountRole, expiresAt: Instant?, token: String): AccountInfo {
        val body = buildJsonObject {
            put("email", name)
            put("password", password)
            put("role", role.name.lowercase())
            if (expiresAt != null) put("expiresAt", expiresAt.toIso())
        }
        return send("POST", "users", token, body.toString())
    }

    suspend fun createGuest(expiry: AccountExpiry, token: String): AccountInfo {
        val body = buildJsonObject {
            if (expiry.serverValue == null) put("expiresAt", kotlinx.serialization.json.JsonNull)
            else put("expiresAt", expiry.serverValue!!)
        }
        return send("POST", "users/guests", token, body.toString())
    }

    suspend fun updateAccount(name: String, role: AccountRole?, password: String?, expiry: AccountExpiry?, token: String): AccountInfo {
        val body = buildJsonObject {
            role?.let { put("role", it.name.lowercase()) }
            password?.let { put("password", it) }
            if (expiry != null) {
                if (expiry.serverValue == null) put("expiresAt", kotlinx.serialization.json.JsonNull)
                else put("expiresAt", expiry.serverValue!!)
            }
        }
        return send("PUT", "users/${path(name)}", token, body.toString())
    }

    suspend fun deleteAccount(name: String, token: String) = perform("DELETE", "users/${path(name)}", token)
    suspend fun deleteArchivedAccounts(token: String) = perform("DELETE", "users/archived", token)

    suspend fun signInAsGuest(name: String, code: String): SignInResult =
        send("POST", "users/login/guest", body = PoolJson.encodeToString(GuestCodeBody(name, code)))

    fun signInUrl(provider: String): String =
        url("auth/${path(provider)}/start", mapOf("client" to "android"))

    suspend fun signInTicket(ticket: String): SignInResult =
        send("POST", "users/login/external", body = """{"ticket":${jsonString(ticket)}}""")

    suspend fun linkIdentityUrl(provider: String, token: String): String {
        val response: LinkResponse = send("POST", "users/me/identities/${path(provider)}", token, """{"client":"android"}""")
        return response.url
    }

    suspend fun unlinkIdentity(provider: String, token: String): AccountInfo =
        send("DELETE", "users/me/identities/${path(provider)}", token)

    suspend fun listRequests(token: String): List<AccessRequest> = get("users/requests", token = token)
    suspend fun approveRequest(id: String, role: AccountRole, token: String): AccountInfo =
        send("POST", "users/requests/${path(id)}/approve", token, """{"role":"${role.name.lowercase()}"}""")
    suspend fun denyRequest(id: String, token: String): AccessRequest =
        send("POST", "users/requests/${path(id)}/deny", token)
    suspend fun forgetRequest(id: String, token: String) = perform("DELETE", "users/requests/${path(id)}", token)
    suspend fun listInvitations(token: String): List<Invitation> = get("users/invitations", token = token)
    suspend fun createInvitation(email: String, role: AccountRole, provider: String?, token: String): Invitation {
        val body = buildJsonObject {
            put("email", email)
            put("role", role.name.lowercase())
            if (provider == null) put("provider", kotlinx.serialization.json.JsonNull) else put("provider", provider)
        }
        return send("POST", "users/invitations", token, body.toString())
    }
    suspend fun deleteInvitation(id: String, token: String) = perform("DELETE", "users/invitations/${path(id)}", token)
    suspend fun fetchSignInSettings(token: String): SignInSettings = get("system/sign-in", token = token)
    suspend fun updateSignInSettings(passwordSignIn: Boolean?, newcomers: SignInSettings.Newcomers?, token: String): SignInSettings {
        val body = buildJsonObject {
            passwordSignIn?.let { put("passwordSignIn", it) }
            newcomers?.let { put("signInRequests", it.name.lowercase()) }
        }
        return send("PUT", "system/sign-in", token, body.toString())
    }
    suspend fun createSignInService(body: String, token: String): SignInService =
        send("POST", "system/sign-in/providers", token, body, timeoutSeconds = 20)
    suspend fun updateSignInService(id: String, body: String, token: String): SignInService =
        send("PUT", "system/sign-in/providers/${path(id)}", token, body, timeoutSeconds = 20)
    suspend fun deleteSignInService(id: String, token: String) =
        perform("DELETE", "system/sign-in/providers/${path(id)}", token)

    suspend fun factoryReset(token: String): String {
        val data = fetch("POST", "system/factory-reset", token)
        return runCatching { PoolJson.decodeFromString<ServerMessage>(data).message }.getOrDefault("Factory reset complete.")
    }

    suspend fun restartServer(token: String) = perform("POST", "system/restart", token)
    suspend fun fetchSettings(token: String): ServerSettings = get("system/settings", token = token)
    suspend fun updateSettings(body: String, token: String): ServerSettings =
        send("PUT", "system/settings", token, body, timeoutSeconds = 20)
    suspend fun fetchJobs(token: String): List<MaintenanceJob> = get("system/jobs", token = token)
    suspend fun runJob(name: String, token: String): MaintenanceJob =
        send("POST", "system/jobs/${path(name)}/run", token, timeoutSeconds = 120)

    suspend fun startReprocess(from: Instant, to: Instant, eventTypes: List<String>, dryRun: Boolean, token: String): ReprocessRun {
        val body = buildJsonObject {
            put("from", from.toIso())
            put("to", to.toIso())
            if (eventTypes.isNotEmpty()) put("eventTypes", kotlinx.serialization.json.JsonArray(eventTypes.map { kotlinx.serialization.json.JsonPrimitive(it) }))
            put("dryRun", dryRun)
        }
        return send("POST", "system/reprocess", token, body.toString())
    }

    suspend fun fetchReprocess(token: String): ReprocessRun? = try {
        get("system/reprocess", token = token)
    } catch (e: StatusClientError.Server) {
        if (e.code == 404) null else throw e
    }

    suspend fun fetchServerLogs(request: ServerLogQuery, token: String): ServerLogPage {
        val query = mutableMapOf("limit" to request.limit.toString())
        request.before?.let { query["before"] = it }
        request.after?.let { query["after"] = it }
        if (request.search.isNotEmpty()) query["search"] = request.search
        if (request.levels.isNotEmpty()) {
            query["levels"] = SERVER_LOG_LEVELS.filter { it in request.levels }.joinToString(",")
        }
        return get("maintenance/logs", query = query, token = token)
    }

    suspend fun fetchServerLogRotation(token: String): ServerLogRotation =
        get("maintenance/logs/rotation", token = token)

    suspend fun updateServerLogRotation(maxSizeMB: Int, maxFiles: Int, token: String): ServerLogRotation =
        send("PUT", "maintenance/logs/rotation", token, """{"maxSizeMB":$maxSizeMB,"maxFiles":$maxFiles}""")

    suspend fun fetchDatabaseBackups(token: String): DatabaseBackupStatus =
        get("maintenance/backups", token = token)

    suspend fun createDatabaseBackup(token: String): DatabaseBackupCreated =
        send("POST", "maintenance/backups", token, timeoutSeconds = 180)

    suspend fun updateDatabaseBackupSettings(scheduled: Boolean, time: String, keep: Int, token: String): DatabaseBackupStatus {
        val body = buildJsonObject {
            put("scheduled", scheduled)
            put("time", time)
            put("keep", keep)
        }
        return send("PUT", "maintenance/backups/settings", token, body.toString(), timeoutSeconds = 30)
    }

    suspend fun restoreDatabaseBackup(id: String, token: String): DatabaseRestoreResult =
        send("POST", "maintenance/backups/restore", token,
            buildJsonObject { put("id", id) }.toString(), timeoutSeconds = 180)

    suspend fun restoreUploadedDatabaseBackup(file: DatabaseBackupFile, token: String): DatabaseRestoreResult {
        val body = object : okhttp3.RequestBody() {
            override fun contentType() = "application/octet-stream".toMediaType()
            override fun contentLength() = file.sizeBytes
            override fun isOneShot() = true
            override fun writeTo(sink: okio.BufferedSink) {
                file.open().use { input ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        sink.write(buffer, 0, count)
                    }
                }
            }
        }
        return backupTransfer("POST", "maintenance/backups/upload", token, body) { response ->
            PoolJson.decodeFromString<DatabaseRestoreResult>(response.body.string())
        }
    }

    suspend fun downloadDatabaseBackup(id: String, token: String, openOutput: () -> java.io.OutputStream) {
        backupTransfer("GET", "maintenance/backups/${path(id)}/download", token, null) { response ->
            val input = response.body.byteStream()
            openOutput().use { output -> input.copyTo(output) }
        }
    }

    private suspend fun <T> backupTransfer(
        method: String,
        path: String,
        token: String,
        body: okhttp3.RequestBody?,
        receive: (okhttp3.Response) -> T
    ): T = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
        val client = http.newBuilder()
            .callTimeout(30, TimeUnit.MINUTES)
            .readTimeout(180, TimeUnit.SECONDS)
            .writeTimeout(180, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()
        val request = Request.Builder()
            .url(url(path))
            .header("x-auth", token)
            .method(method, body)
            .build()
        client.newCall(request).execute().use { response ->
            when (response.code) {
                in 200..299 -> receive(response)
                else -> {
                    val data = response.body.string()
                    val message = runCatching { PoolJson.decodeFromString<ServerMessage>(data).message }.getOrNull()
                    if (response.code == 401) throw StatusClientError.Unauthorized(message)
                    throw StatusClientError.Server(response.code, message)
                }
            }
        }
    }

    suspend fun fetchHeatingModel(): HeatingModelState = get("heating/model")
    suspend fun startHeatingScan(from: Instant, to: Instant, token: String): HeatingScan =
        send("POST", "heating/model/scan", token, """{"from":"${from.toIso()}","to":"${to.toIso()}"}""")
    suspend fun fetchHeatingScan(token: String): HeatingScan? = try {
        get("heating/model/scan", token = token)
    } catch (e: StatusClientError.Server) {
        if (e.code == 404) null else throw e
    }
    suspend fun fetchHeatingWindows(token: String): HeatingWindows =
        get("heating/model/scan/windows", token = token, timeoutSeconds = 60)
    suspend fun previewHeatingModel(scanId: String, exclude: List<String>, sources: List<HeatingWindowKind>, token: String): HeatingModelPreview {
        val body = buildJsonObject {
            put("scanId", scanId)
            put("excludeWindowIds", kotlinx.serialization.json.JsonArray(exclude.map { kotlinx.serialization.json.JsonPrimitive(it) }))
            put("includeSources", kotlinx.serialization.json.JsonArray(sources.map { kotlinx.serialization.json.JsonPrimitive(it.name.lowercase()) }))
        }
        return send("POST", "heating/model/preview", token, body.toString(), timeoutSeconds = 30)
    }
    suspend fun saveHeatingModel(previewId: String, token: String): HeatingModelState =
        send("PUT", "heating/model", token, """{"previewId":${jsonString(previewId)}}""")

    private suspend inline fun <reified T> get(
        path: String,
        timeoutSeconds: Long = 10,
        query: Map<String, String> = emptyMap(),
        token: String? = this.token
    ): T = PoolJson.decodeFromString(fetch("GET", path, token, query, timeoutSeconds = timeoutSeconds))

    private suspend inline fun <reified T> send(
        method: String,
        path: String,
        token: String? = this.token,
        body: String? = null,
        timeoutSeconds: Long = 10
    ): T = PoolJson.decodeFromString(fetch(method, path, token, body = body, timeoutSeconds = timeoutSeconds))

    private suspend fun perform(method: String, path: String, token: String? = this.token) {
        fetch(method, path, token)
    }

    private suspend fun fetch(
        method: String,
        path: String,
        token: String? = this.token,
        query: Map<String, String> = emptyMap(),
        body: String? = null,
        timeoutSeconds: Long = 10
    ): String = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
        val client = http.newBuilder()
            .callTimeout(timeoutSeconds, TimeUnit.SECONDS)
            .readTimeout(timeoutSeconds, TimeUnit.SECONDS)
            .build()
        val request = Request.Builder()
            .url(url(path, query))
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .apply {
                val auth = token ?: clientToken
                if (auth != null) header("x-auth", auth)
            }
            .method(method, body?.toRequestBody(JSON) ?: if (method == "GET" || method == "DELETE") null else "{}".toRequestBody(JSON))
            .build()
        try {
            client.newCall(request).execute().use { response ->
                val data = response.body.string()
                val message = runCatching { PoolJson.decodeFromString<ServerMessage>(data).message }.getOrNull()
                when (response.code) {
                    in 200..299 -> data
                    401 -> throw StatusClientError.Unauthorized(message)
                    else -> throw StatusClientError.Server(response.code, message)
                }
            }
        } catch (e: StatusClientError) {
            throw e
        } catch (e: IOException) {
            throw e
        }
    }

    private fun path(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
    private fun deviceSerial(device: HeatingDevice) = if (device == HeatingDevice.HEATER1) "heater1" else "heatpump"
    private fun jsonString(value: String) = PoolJson.encodeToString(value)

    @Serializable
    private data class ServerMessage(val message: String)
    @Serializable
    private data class CredentialsBody(val email: String, val password: String)
    @Serializable
    private data class GuestCodeBody(val email: String, val code: String)
    @Serializable
    private data class LinkResponse(val url: String)
}

class IPv4Network(address: Long, val prefix: Int) {
    val network: Long = address and mask(prefix)

    constructor(text: String) : this(
        parse(text.substringBefore("/")) ?: throw IllegalArgumentException(text),
        text.substringAfter("/").toInt()
    )

    override fun toString() = "${format(network)}/$prefix"

    val hosts: List<String>
        get() {
            val broadcast = network or mask(prefix).inv() and 0xFFFF_FFFF
            val range = if (prefix >= 31) network..broadcast else (network + 1) until broadcast
            return range.map { format(it) }
        }

    val hostCount: Int get() = hosts.size

    data class Interface(val name: String, val address: Long, val prefix: Int)

    companion object {
        const val MAX_HOSTS = 1024

        fun device(): IPv4Network? = choose(interfaces())

        fun choose(interfaces: List<Interface>): IPv4Network? {
            val candidates = interfaces.filter { iface ->
                val local = iface.name.startsWith("wlan") || iface.name.startsWith("eth") || iface.name.startsWith("en")
                local && iface.address shr 16 != 0xA9FEL
            }
            val chosen = candidates.firstOrNull { it.name == "wlan0" || it.name == "en0" } ?: candidates.firstOrNull()
                ?: return null
            val network = IPv4Network(chosen.address, chosen.prefix)
            return if (network.hostCount > MAX_HOSTS) IPv4Network(chosen.address, 24) else network
        }

        fun interfaces(): List<Interface> = try {
            java.net.NetworkInterface.getNetworkInterfaces()?.toList().orEmpty().flatMap { nic ->
                if (!nic.isUp || nic.isLoopback) emptyList()
                else nic.interfaceAddresses.mapNotNull { addr ->
                    val inet = addr.address as? java.net.Inet4Address ?: return@mapNotNull null
                    val bytes = inet.address
                    val value = ((bytes[0].toLong() and 0xFF) shl 24) or
                        ((bytes[1].toLong() and 0xFF) shl 16) or
                        ((bytes[2].toLong() and 0xFF) shl 8) or
                        (bytes[3].toLong() and 0xFF)
                    Interface(nic.name, value, addr.networkPrefixLength.toInt())
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
        fun parse(text: String): Long? {
            val parts = text.split(".")
            if (parts.size != 4) return null
            var value = 0L
            for (part in parts) {
                val octet = part.toIntOrNull() ?: return null
                if (octet !in 0..255) return null
                value = (value shl 8) or octet.toLong()
            }
            return value
        }

        fun format(address: Long) =
            listOf(24, 16, 8, 0).joinToString(".") { ((address shr it) and 0xFF).toString() }

        fun mask(prefix: Int) = if (prefix == 0) 0L else (0xFFFF_FFFFL shl (32 - prefix)) and 0xFFFF_FFFFL

        fun parseCidr(text: String): IPv4Network? {
            val parts = text.trim().split("/")
            if (parts.size != 2) return null
            val address = parse(parts[0]) ?: return null
            val prefix = parts[1].toIntOrNull() ?: return null
            if (prefix !in 0..32) return null
            return IPv4Network(address, prefix)
        }
    }
}
