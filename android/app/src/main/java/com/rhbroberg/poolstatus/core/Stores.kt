package com.rhbroberg.poolstatus.core

import androidx.core.content.edit
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit

interface CredentialStore {
    fun load(): Credentials?
    fun save(credentials: Credentials)
    fun delete()
}

class MemoryCredentialStore(private var saved: Credentials? = null) : CredentialStore {
    override fun load() = saved
    override fun save(credentials: Credentials) { saved = credentials }
    override fun delete() { saved = null }
}

class PrefsCredentialStore(private val prefs: SharedPreferences, private val key: String) : CredentialStore {
    override fun load(): Credentials? {
        val token = prefs.getString("$key.token", null) ?: return null
        val name = prefs.getString("$key.name", null) ?: return null
        val role = prefs.getString("$key.role", null)?.let { runCatching { AccountRole.valueOf(it) }.getOrNull() }
        return Credentials(name, token, role)
    }
    override fun save(credentials: Credentials) {
        prefs.edit {
            putString("$key.token", credentials.token)
                .putString("$key.name", credentials.name)
                .putString("$key.role", credentials.role?.name)
        }
    }
    override fun delete() {
        prefs.edit { remove("$key.token").remove("$key.name").remove("$key.role") }
    }
}

enum class AuthAction {
    CHANGE_EQUIPMENT, CHANGE_WATER, CHANGE_SETPOINTS, PANEL, ACCOUNTS, MAINTAIN, CONFIGURE;

    fun signedOut() = when (this) {
        CHANGE_EQUIPMENT -> "Sign in to change equipment."
        CHANGE_WATER -> "Sign in to change the water flow."
        CHANGE_SETPOINTS -> "Sign in to change setpoints."
        PANEL -> "Sign in to use the panel keys."
        ACCOUNTS -> "Sign in to manage accounts."
        MAINTAIN -> "Sign in to restart or reset the server."
        CONFIGURE -> "Sign in to change the server’s settings."
    }
    fun expired() = "Your sign-in is no longer valid. Sign in again."
    fun forbidden() = "Your account can’t do that."
}

class AuthError(message: String) : Exception(message)

class AuthSession(
    var client: StatusClient,
    private val store: CredentialStore
) {
    private val _revision = MutableStateFlow(0)
    val revision: StateFlow<Int> = _revision
    var credentials: Credentials? = store.load()
        private set
    var commissioning: Credentials? = null
        private set
    var commissioningGuest = false
        private set
    var methods: List<String>? = null
        private set
    var signInExpired = false
        private set
    private var accountChecked = false

    private fun bump() {
        _revision.value = _revision.value + 1
    }

    fun expireSignIn() = expire()

    val role get() = credentials?.role
    val canControl get() = role?.canControl ?: false
    val isAdmin get() = role?.isAdmin ?: false
    val hasPassword get() = methods?.contains("password") ?: true
    val needsAccountCheck get() = credentials != null && !accountChecked

    suspend fun <T> authorized(action: AuthAction, request: suspend (StatusClient, String) -> T): T {
        val current = credentials ?: throw AuthError(action.signedOut())
        return try {
            request(client, current.token)
        } catch (e: StatusClientError.Unauthorized) {
            expire()
            throw AuthError(action.expired())
        } catch (e: StatusClientError.Server) {
            if (e.code == 403) {
                refreshAccount()
                throw AuthError(action.forbidden())
            }
            throw e
        }
    }

    suspend fun signIn(name: String, password: String) {
        val result = client.signIn(name, password)
        val signedIn = Credentials(result.name, result.token, result.role)
        if (result.mustChangeCredentials == true) {
            commissioning = signedIn
            commissioningGuest = false
            bump()
            return
        }
        save(signedIn, result.methods)
    }

    suspend fun signInAsGuest(name: String, code: String) {
        val result = client.signInAsGuest(name, code)
        commissioning = Credentials(result.name, result.token, result.role)
        commissioningGuest = true
        bump()
    }

    suspend fun signInChoices(): SignInChoices? = runCatching { client.fetchSignInChoices() }.getOrNull()

    suspend fun completeSignIn(callback: String): SignInOutcome {
        val outcome = SignInOutcome.fromCallback(callback)
        when (outcome) {
            is SignInOutcome.Ticket -> {
                val result = client.signInTicket(outcome.ticket)
                save(Credentials(result.name, result.token, result.role), result.methods)
            }
            is SignInOutcome.Linked -> refreshAccount()
            else -> {}
        }
        return outcome
    }

    suspend fun commission(name: String, password: String) {
        val current = commissioning ?: return
        val result = client.changeCredentials(name, password, current.token)
        save(Credentials(result.name, result.token, result.role), result.methods)
        commissioning = null
        commissioningGuest = false
        bump()
    }

    fun cancelCommissioning() {
        commissioning = null
        commissioningGuest = false
        bump()
    }

    suspend fun changePassword(current: String, password: String) {
        val signedIn = credentials ?: throw AuthError(AuthAction.ACCOUNTS.signedOut())
        val verified = try {
            client.signIn(signedIn.name, current)
        } catch (_: StatusClientError.Unauthorized) {
            throw AuthError("Your current password isn’t correct.")
        }
        val result = client.changeCredentials(signedIn.name, password, verified.token)
        save(Credentials(result.name, result.token, result.role ?: signedIn.role), result.methods)
    }

    suspend fun refreshAccount() {
        val current = credentials ?: return
        try {
            val account = client.fetchAccount(current.token)
            save(Credentials(account.name, current.token, account.role), account.methods)
        } catch (_: StatusClientError.Unauthorized) {
            expire()
        } catch (_: Exception) {
        }
    }

    fun signOut() {
        credentials?.token?.let { token ->
            CoroutineScope(Dispatchers.IO).launch { val _ = runCatching { client.signOut(token) } }
        }
        forget()
        signInExpired = false
        bump()
    }

    fun forget() {
        store.delete()
        credentials = null
        methods = null
        accountChecked = false
        bump()
    }

    private fun expire() {
        forget()
        signInExpired = true
        bump()
    }

    private fun save(signedIn: Credentials, methods: List<String>?) {
        store.save(signedIn)
        credentials = signedIn
        this.methods = methods
        accountChecked = signedIn.role != null
        signInExpired = false
        client.token = signedIn.token
        bump()
    }

    suspend fun listAccounts() = authorized(AuthAction.ACCOUNTS) { c, t -> c.listAccounts(t) }
    suspend fun createAccount(name: String, password: String, role: AccountRole, expiresAt: Instant?) =
        authorized(AuthAction.ACCOUNTS) { c, t -> c.createAccount(name, password, role, expiresAt, t) }
    suspend fun createGuest(expiry: AccountExpiry) = authorized(AuthAction.ACCOUNTS) { c, t -> c.createGuest(expiry, t) }
    suspend fun updateAccount(name: String, role: AccountRole?, password: String?, expiry: AccountExpiry?) =
        authorized(AuthAction.ACCOUNTS) { c, t -> c.updateAccount(name, role, password, expiry, t) }
    suspend fun deleteAccount(name: String) = authorized(AuthAction.ACCOUNTS) { c, t -> c.deleteAccount(name, t) }
    suspend fun deleteArchivedAccounts() = authorized(AuthAction.ACCOUNTS) { c, t -> c.deleteArchivedAccounts(t) }
    suspend fun listRequests() = authorized(AuthAction.ACCOUNTS) { c, t -> c.listRequests(t) }
    suspend fun approveRequest(request: AccessRequest, role: AccountRole) =
        authorized(AuthAction.ACCOUNTS) { c, t -> c.approveRequest(request.id, role, t) }
    suspend fun denyRequest(request: AccessRequest) = authorized(AuthAction.ACCOUNTS) { c, t -> c.denyRequest(request.id, t) }
    suspend fun forgetRequest(request: AccessRequest) = authorized(AuthAction.ACCOUNTS) { c, t -> c.forgetRequest(request.id, t) }
    suspend fun listInvitations() = authorized(AuthAction.ACCOUNTS) { c, t -> c.listInvitations(t) }
    suspend fun invite(email: String, role: AccountRole, provider: String?) =
        authorized(AuthAction.ACCOUNTS) { c, t -> c.createInvitation(email, role, provider, t) }
    suspend fun withdraw(invitation: Invitation) = authorized(AuthAction.ACCOUNTS) { c, t -> c.deleteInvitation(invitation.id, t) }
    suspend fun signInSettings() = authorized(AuthAction.CONFIGURE) { c, t -> c.fetchSignInSettings(t) }
    suspend fun updateSignInSettings(password: Boolean?, newcomers: SignInSettings.Newcomers?) =
        authorized(AuthAction.CONFIGURE) { c, t -> c.updateSignInSettings(password, newcomers, t) }
    suspend fun linkUrl(provider: String) = authorized(AuthAction.ACCOUNTS) { c, t -> c.linkIdentityUrl(provider, t) }
    suspend fun unlink(provider: String) {
        val account = authorized(AuthAction.ACCOUNTS) { c, t -> c.unlinkIdentity(provider, t) }
        methods = account.methods
    }
}

enum class Connection { CONNECTING, CONNECTED, DISCONNECTED }

@Serializable
data class ChlorinatorStatus(
    val setpoint: Int? = null,
    val minimum: Int = 0,
    val maximum: Int = 100,
    val step: Int = 5,
    val reachesController: Boolean = false
)

data class StatusUi(
    val chlorinator: ChlorinatorStatus? = null,
    val serverAddress: String = "",
    val readings: List<StatusReading> = emptyList(),
    val heating: HeatingStatus? = null,
    val weather: WeatherReport? = null,
    val tasks: TaskStatus? = null,
    val pendingTasks: Map<PoolTask, Boolean> = emptyMap(),
    val lastRefresh: Instant? = null,
    val errorMessage: String? = null,
    val connection: Connection = Connection.CONNECTING,
    val connectionFailure: String? = null,
    val nextAttempt: Instant? = null,
    val pending: Map<ReadingName, Boolean> = emptyMap(),
    val pendingWaterMode: WaterMode? = null,
    val confirmedChanges: Int = 0,
    val isLive: Boolean = false,
    val latestLiveEvent: EventEntry? = null,
    val liveEventsReceived: Int = 0,
    val isLoading: Boolean = false
) {
    val isConnected get() = connection == Connection.CONNECTED
    val needsAttention get() = readings.find { it.name == ReadingName.checkSystem }?.isOn == true
    val lastSwitchChange get() = readings.firstOrNull { it.category == StatusCategory.STATUS }?.timestamp
    fun reading(name: ReadingName) = readings.find { it.name == name }
    val waterMode: WaterMode?
        get() = when {
            reading(ReadingName.spillover)?.isOn == true -> WaterMode.SPILLOVER
            reading(ReadingName.spa)?.isOn == true -> WaterMode.SPA
            reading(ReadingName.pool) == null -> null
            else -> WaterMode.POOL
        }
    fun pumpRunning(body: WaterBody) = reading(body.pump)?.isOn == true
    /** Whether a pump sends water to [body] and its heating estimate hasn't arrived yet. */
    fun isEstimating(body: WaterBody): Boolean {
        val on = { name: ReadingName -> reading(name)?.isOn == true }
        val target = when {
            on(ReadingName.spaFilter) -> WaterBody.SPA
            on(ReadingName.filter) -> if (waterMode == WaterMode.SPA) WaterBody.SPA else WaterBody.POOL
            else -> null
        }
        if (target != body) return false
        val estimate = heating?.estimate
        if (estimate != null && estimate.body == body) {
            if ((estimate.status == HeatingEstimate.Status.READY && estimate.readyAt != null) ||
                estimate.status == HeatingEstimate.Status.UNREACHABLE) return false
        }
        if (body == WaterBody.SPA) {
            val preheating = pendingTasks[PoolTask.SPA_PREHEAT] == true &&
                (tasks?.scheduledPreheat == null || tasks.spaPreheat.on)
            if (preheating || pendingTasks[PoolTask.SPA_PARTY] == true) return true
        }
        val temperatureReading = reading(body.temperatureName)
        return HeatingDevice.entries.any { source ->
            val device = heating?.device(source)
            val mode = if (source == HeatingDevice.HEATER1) reading(ReadingName.heaterMode)
                else reading(ReadingName.heatPumpMode) ?: reading(ReadingName.heatPump)
            val enabled = device?.enabled ?: mode?.isOn
            if (enabled == false) return@any false
            val current = device?.body == body
            val temperature = if (temperatureReading != null) {
                temperatureReading.value.takeIf { it > 0 }
            } else if (current) device.temperature else null
            val setpoint = (if (current) device.setpoint else null) ?: heating?.setpoint(source, body)
            temperature == null || setpoint == null || temperature < setpoint
        }
    }

    fun measurement(name: ReadingName): DashboardReading {
        val body = WaterBody.entries.find { it.temperatureName == name }
        return DashboardReading(name, name.displayName, name.format(reading(name)?.value), body?.let { !pumpRunning(it) } ?: false)
    }
    fun isOn(control: EquipmentControl): Boolean {
        if (control.name == ReadingName.heatPump) {
            return (reading(control.stateName) ?: reading(control.name))?.isOn ?: false
        }
        return reading(control.stateName)?.isOn ?: false
    }
}

class StatusStore(
    serverAddress: String,
    val auth: AuthSession,
    private val http: OkHttpClient = StatusClient.defaultClient,
    private val enableLive: Boolean = true
) {
    private val _state = MutableStateFlow(StatusUi(serverAddress = serverAddress))
    val state: StateFlow<StatusUi> = _state
    private var pollJob: Job? = null
    private var liveJob: Job? = null
    private var weatherCheckedAt: Instant? = null
    private val listeners = mutableListOf<(EventEntry) -> Unit>()

    val client: StatusClient
        get() = StatusClient(_state.value.serverAddress, http, auth.credentials?.token).also { auth.client = it }

    fun onLiveEvent(listener: (EventEntry) -> Unit) { listeners += listener }

    suspend fun connect(address: String) {
        StatusClient(address, http).fetchSignInChoices()
        _state.update { it.copy(serverAddress = address) }
        auth.client = client
    }

    private var activeScope: CoroutineScope? = null
    private var activeReconnectSeconds = 30

    fun start(scope: CoroutineScope, reconnectSeconds: Int) {
        activeScope = scope
        activeReconnectSeconds = reconnectSeconds
        pollJob?.cancel()
        liveJob?.cancel()
        pollJob = scope.launch { poll(reconnectSeconds) }
        if (enableLive) liveJob = scope.launch { listen() }
    }

    fun reconnect() {
        val scope = activeScope ?: return
        if (scope.isActive) start(scope, activeReconnectSeconds)
    }

    fun stop() {
        activeScope = null
        pollJob?.cancel()
        liveJob?.cancel()
        _state.update { it.copy(isLive = false) }
    }

    private suspend fun poll(reconnectSeconds: Int) {
        while (true) {
            refresh()
            if (_state.value.isConnected && auth.needsAccountCheck) auth.refreshAccount()
            val wait = when {
                !_state.value.isConnected -> reconnectSeconds
                _state.value.isLive -> 60
                else -> 15
            }
            if (_state.value.connection == Connection.DISCONNECTED) {
                _state.update { it.copy(nextAttempt = Instant.now().plusSeconds(wait.toLong())) }
            }
            delay(wait * 1000L)
        }
    }

    suspend fun refresh() {
        if (auth.credentials?.token == null) return
        _state.update { it.copy(isLoading = true, nextAttempt = null) }
        val client = client
        try {
            val heating = runCatching { client.fetchHeating() }.getOrNull()
            val checkWeather = weatherCheckedAt?.let { Instant.now().epochSecond - it.epochSecond >= 300 } ?: true
            val weather = if (checkWeather) runCatching { client.fetchWeather() }.getOrNull() else _state.value.weather
            val tasks = runCatching { client.fetchTasks() }.getOrNull()
            val chlorinator = runCatching { client.fetchChlorinator() }.getOrNull()
            val readings = client.fetchStatus()
            if (checkWeather) weatherCheckedAt = Instant.now()
            _state.update {
                it.copy(
                    readings = readings,
                    heating = heating,
                    weather = weather ?: it.weather,
                    tasks = tasks,
                    chlorinator = chlorinator,
                    lastRefresh = Instant.now(),
                    errorMessage = null,
                    connection = Connection.CONNECTED,
                    connectionFailure = null,
                    isLoading = false
                )
            }
        } catch (e: StatusClientError.Unauthorized) {
            auth.expireSignIn()
            _state.update { it.copy(isLoading = false, errorMessage = e.message) }
        } catch (e: Exception) {
            handle(e)
            _state.update { it.copy(isLoading = false) }
        }
    }

    suspend fun setControl(control: EquipmentControl, on: Boolean) {
        _state.update { it.copy(pending = it.pending + (control.name to on)) }
        try {
            requestChange(AuthAction.CHANGE_EQUIPMENT, 45_000, "The controller hasn’t switched ${control.title} to ${control.stateText(on)} yet.",
                send = { c, t -> c.setDevice(control.name, on, t) },
                confirmed = { _state.value.reading(control.stateName)?.isOn == on })
        } finally {
            _state.update { it.copy(pending = it.pending - control.name) }
        }
    }

    suspend fun setWaterMode(mode: WaterMode) {
        if (mode == _state.value.waterMode) return
        _state.update { it.copy(pendingWaterMode = mode) }
        try {
            requestChange(AuthAction.CHANGE_WATER, 45_000, "The controller hasn’t switched to ${mode.title} yet.",
                send = { c, t -> c.setWaterMode(mode, t) },
                confirmed = { _state.value.waterMode == mode })
        } finally {
            _state.update { it.copy(pendingWaterMode = null) }
        }
    }

    suspend fun setTask(task: PoolTask, on: Boolean, readyAt: Instant? = null) {
        _state.update { it.copy(pendingTasks = it.pendingTasks + (task to on)) }
        try {
            val title = task.title
            val message = if (on) "The controller hasn’t finished turning on $title yet." else "The controller hasn’t finished turning off $title yet."
            requestChange(AuthAction.CHANGE_EQUIPMENT, if (task == PoolTask.POOL) 45_000 else 45_000, message,
                send = { c, t -> _state.update { s -> s.copy(tasks = c.setTask(task, on, readyAt, t)) } },
                confirmed = {
                    val tasks = _state.value.tasks
                    tasks?.isOn(task) == on || (on && task == PoolTask.SPA_PREHEAT && tasks?.scheduledPreheat != null)
                })
        } finally {
            _state.update { it.copy(pendingTasks = it.pendingTasks - task) }
        }
    }

    suspend fun setSetpoints(setpoints: Map<WaterBody, Int>, device: HeatingDevice) {
        val heating = _state.value.heating
        auth.authorized(AuthAction.CHANGE_SETPOINTS) { c, t ->
            setpoints.forEach { (body, degrees) ->
                if (heating?.setpoint(device, body) != degrees) c.setSetpoint(degrees, device, body, t)
            }
        }
        refresh()
    }

    suspend fun setChlorinator(percent: Int) {
        if (auth.credentials != null && !auth.isAdmin) {
            throw AuthError("Only an administrator can change the chlorinator setpoint.")
        }
        val result = auth.authorized(AuthAction.CHANGE_SETPOINTS) { c, t -> c.setChlorinator(percent, t) }
        _state.update { it.copy(chlorinator = result) }
    }

    suspend fun factoryReset(): String {
        val message = auth.authorized(AuthAction.MAINTAIN) { c, t -> c.factoryReset(t) }
        auth.forget()
        _state.update { it.copy(readings = emptyList()) }
        return message
    }

    suspend fun restartServer() = auth.authorized(AuthAction.MAINTAIN) { c, t -> c.restartServer(t) }
    suspend fun serverSettings() = auth.authorized(AuthAction.CONFIGURE) { c, t -> c.fetchSettings(t) }
    suspend fun updateServerSettings(body: String): ServerSettings {
        val settings = auth.authorized(AuthAction.CONFIGURE) { c, t -> c.updateSettings(body, t) }
        weatherCheckedAt = null
        return settings
    }
    suspend fun maintenanceJobs() = auth.authorized(AuthAction.CONFIGURE) { c, t -> c.fetchJobs(t) }
    suspend fun runJob(name: String) = auth.authorized(AuthAction.CONFIGURE) { c, t -> c.runJob(name, t) }
    suspend fun startReprocess(from: Instant, to: Instant, types: List<String>, dryRun: Boolean) =
        auth.authorized(AuthAction.CONFIGURE) { c, t -> c.startReprocess(from, to, types, dryRun, t) }
    suspend fun reprocessRun() = auth.authorized(AuthAction.CONFIGURE) { c, t -> c.fetchReprocess(t) }
    suspend fun heatingModel() = client.fetchHeatingModel()
    suspend fun startHeatingScan(from: Instant, to: Instant) =
        auth.authorized(AuthAction.CONFIGURE) { c, t -> c.startHeatingScan(from, to, t) }
    suspend fun heatingScan() = auth.authorized(AuthAction.CONFIGURE) { c, t -> c.fetchHeatingScan(t) }
    suspend fun heatingWindows() = auth.authorized(AuthAction.CONFIGURE) { c, t -> c.fetchHeatingWindows(t) }
    suspend fun previewHeatingModel(scanId: String, exclude: List<String>, sources: List<HeatingWindowKind>) =
        auth.authorized(AuthAction.CONFIGURE) { c, t -> c.previewHeatingModel(scanId, exclude, sources, t) }
    suspend fun saveHeatingModel(previewId: String) =
        auth.authorized(AuthAction.CONFIGURE) { c, t -> c.saveHeatingModel(previewId, t) }
    suspend fun systemInfo() = runCatching { client.fetchSystemInfo() }.getOrNull()

    private suspend fun requestChange(
        action: AuthAction,
        timeoutMs: Long,
        notConfirmed: String,
        send: suspend (StatusClient, String) -> Unit,
        confirmed: () -> Boolean
    ) {
        try {
            auth.authorized(action, send)
            val deadline = System.currentTimeMillis() + timeoutMs
            while (System.currentTimeMillis() < deadline) {
                refresh()
                if (confirmed()) {
                    _state.update { it.copy(confirmedChanges = it.confirmedChanges + 1) }
                    return
                }
                if (!_state.value.isConnected) return
                delay(500)
            }
            _state.update { it.copy(errorMessage = notConfirmed) }
        } catch (e: AuthError) {
            _state.update { it.copy(errorMessage = e.message) }
        } catch (e: Exception) {
            handle(e)
        }
    }

    private suspend fun listen() {
        var retry = 1000L
        while (true) {
            val token = auth.credentials?.token
            if (token == null) {
                delay(retry)
                retry = (retry * 2).coerceAtMost(30_000)
                continue
            }
            val joined = follow(token)
            _state.update { it.copy(isLive = false) }
            if (joined) retry = 1000L
            delay(retry)
            retry = (retry * 2).coerceAtMost(30_000)
        }
    }

    private suspend fun follow(token: String): Boolean = withContext(Dispatchers.IO) {
        var joined = false
        val done = kotlinx.coroutines.CompletableDeferred<Boolean>()
        val request = Request.Builder().url(client.liveUrl()).build()
        val socket = http.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                when {
                    text.startsWith("0") -> webSocket.send("""40{"token":"$token"}""")
                    text == "2" -> webSocket.send("3")
                    text.startsWith("40") -> {
                        joined = true
                        _state.update { it.copy(isLive = true) }
                    }
                    text.startsWith("42") -> applyLive(text)
                    text.startsWith("41") || text.startsWith("44") || text.startsWith("1") -> done.complete(joined)
                }
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { done.complete(joined) }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { done.complete(joined) }
        })
        try {
            kotlinx.coroutines.withTimeoutOrNull(10_000 + 60_000) { done.await() } ?: joined
        } finally {
            socket.close(1000, "bye")
        }
    }

    private fun applyLive(packet: String) {
        val json = packet.drop(2).dropWhile { it.isDigit() }
        val array = runCatching { org.json.JSONArray(json) }.getOrNull() ?: return
        val name = array.optString(0)
        val payload = array.opt(1)?.toString() ?: return
        when (name) {
            "readings" -> {
                val readings = runCatching {
                    PoolJson.decodeFromString<ReadingsPush>(payload).readings
                }.getOrNull() ?: return
                _state.update { current ->
                    val byName = readings.associateBy { it.name }.toMutableMap()
                    val merged = current.readings.map { byName.remove(it.name) ?: it } + byName.values
                    current.copy(readings = merged, lastRefresh = Instant.now(), connection = Connection.CONNECTED)
                }
            }
            "heating" -> runCatching { PoolJson.decodeFromString<HeatingStatus>(payload) }.getOrNull()?.let { heating ->
                _state.update { it.copy(heating = heating) }
            }
            "chlorinator" -> runCatching { PoolJson.decodeFromString<ChlorinatorStatus>(payload) }.getOrNull()?.let { chlorinator ->
                _state.update { it.copy(chlorinator = chlorinator) }
            }
            "tasks" -> runCatching { PoolJson.decodeFromString<TaskStatus>(payload) }.getOrNull()?.let { tasks ->
                _state.update { it.copy(tasks = tasks) }
            }
            "eventLog", "event" -> runCatching { PoolJson.decodeFromString<EventEntry>(payload) }.getOrNull()?.let { entry ->
                _state.update { it.copy(latestLiveEvent = entry, liveEventsReceived = it.liveEventsReceived + 1) }
                listeners.forEach { it(entry) }
            }
        }
    }

    private fun handle(error: Exception) {
        when (error) {
            is StatusClientError.InvalidAddress, is StatusClientError.BadResponse ->
                _state.update { it.copy(connection = Connection.DISCONNECTED, connectionFailure = error.message) }
            is java.io.IOException ->
                _state.update { it.copy(connection = Connection.DISCONNECTED, connectionFailure = error.message) }
            else ->
                _state.update { it.copy(connection = Connection.CONNECTED, errorMessage = error.message) }
        }
    }

    @Serializable
    private data class ReadingsPush(val readings: List<StatusReading>)
}

@Serializable
data class SavedSite(val id: String, val name: String, val address: String, val accountName: String? = null)

class SiteStore(private val prefs: SharedPreferences) {
    var sites: List<Site> = loadSites()
        private set
    var activeId: String? = prefs.getString("activeSite", null)?.takeIf { id -> sites.any { it.id == id } }
        private set
    val signIns = mutableMapOf<String, Credentials>()

    init {
        sites.forEach { site ->
            credentialStore(site.id).load()?.let { signIns[site.id] = it }
        }
    }

    fun credentialStore(id: String): CredentialStore = PrefsCredentialStore(prefs, "signIn.$id")

    fun site(id: String) = sites.find { it.id == id }
    val activeSite get() = activeId?.let { site(it) }

    fun add(name: String, address: String): Site {
        val cleaned = checked(address, null)
        val site = Site(UUID.randomUUID().toString(), cleanName(name), cleaned)
        sites = sites + site
        save()
        return site
    }

    fun update(site: Site) {
        val index = sites.indexOfFirst { it.id == site.id }
        if (index < 0) return
        val updated = site.copy(name = cleanName(site.name), address = checked(site.address, site.id))
        sites = sites.toMutableList().also { it[index] = updated }
        save()
    }

    fun remove(site: Site) {
        credentialStore(site.id).delete()
        signIns.remove(site.id)
        sites = sites.filter { it.id != site.id }
        if (activeId == site.id) activeId = null
        save()
    }

    fun activate(site: Site) {
        activeId = site.id
        save()
    }

    fun note(credentials: Credentials?, id: String) {
        if (credentials == null) signIns.remove(id) else signIns[id] = credentials
        if (credentials != null) {
            sites = sites.map { if (it.id == id) it.copy(accountName = credentials.name) else it }
            save()
        }
    }

    private fun checked(address: String, excluding: String?): String {
        val trimmed = address.trim()
        if (trimmed.isEmpty()) throw IllegalArgumentException("Enter the server’s address.")
        sites.find { it.id != excluding && ServerAddress.display(it.address).equals(ServerAddress.display(trimmed), true) }?.let {
            throw IllegalArgumentException("${it.name} already uses that address.")
        }
        return trimmed
    }

    private fun save() {
        prefs.edit {
            putString("sites", PoolJson.encodeToString(sites.map { SavedSite(it.id, it.name, it.address, it.accountName) }))
                .putString("activeSite", activeId)
        }
    }

    private fun loadSites(): List<Site> {
        val raw = prefs.getString("sites", null) ?: return emptyList()
        return runCatching {
            PoolJson.decodeFromString<List<SavedSite>>(raw).map { Site(it.id, it.name, it.address, it.accountName) }
        }.getOrDefault(emptyList())
    }

    companion object {
        const val DEFAULT_NAME = "Pool"
        fun cleanName(name: String) = name.trim().ifEmpty { DEFAULT_NAME }
    }
}

class EventLogModel {
    var events: List<EventEntry> by mutableStateOf(emptyList())
        private set
    var users: List<String> by mutableStateOf(emptyList())
        private set
    var kinds: Set<EventKind> by mutableStateOf(setOf(EventKind.EQUIPMENT, EventKind.ACTIONS))
    var userFilter: String? = null
    var controllerOnly = false
    var ascending = false
    var reachedEnd by mutableStateOf(false)
        private set
    var errorMessage: String? by mutableStateOf(null)
        private set
    private var cursor: String? = null

    suspend fun reload(client: StatusClient) {
        events = emptyList()
        cursor = null
        reachedEnd = kinds.isEmpty()
        errorMessage = null
        loadMore(client)
    }

    suspend fun loadMore(client: StatusClient) {
        if (reachedEnd) return
        try {
            val user = when {
                controllerOnly -> "controller"
                else -> userFilter
            }
            val page = client.fetchEvents(kinds.flatMap { it.serverTypes }, user, cursor, ascending, 50)
            val known = events.map { it.id }.toSet()
            events = events + page.events.filter { it.id !in known }
            cursor = page.next
            reachedEnd = page.next == null
            errorMessage = null
        } catch (e: Exception) {
            errorMessage = e.message
        }
    }

    suspend fun loadUsers(client: StatusClient) {
        users = runCatching { client.fetchEventUsers() }.getOrDefault(users)
    }

    fun ingest(entry: EventEntry) {
        val kind = entry.kind ?: return
        if (kind !in kinds) return
        if (controllerOnly && entry.user != null) return
        if (userFilter != null && entry.user != userFilter) return
        if (events.any { it.id == entry.id }) return
        events = if (ascending) events + entry else listOf(entry) + events
    }
}

class PanelModel {
    var display: PanelDisplay? by mutableStateOf(null)
        private set
    var errorMessage: String? by mutableStateOf(null)
        private set
    var isReachable by mutableStateOf(true)
        private set
    var recentPresses: List<Pair<PanelKey, String>> by mutableStateOf(emptyList())
        private set

    suspend fun refresh(client: StatusClient) {
        try {
            display = client.fetchPanelDisplay()
            errorMessage = null
            isReachable = true
        } catch (e: Exception) {
            errorMessage = e.message
            isReachable = e !is java.io.IOException
        }
    }

    suspend fun press(key: PanelKey, store: StatusStore) {
        recentPresses = (recentPresses + (key to "sending")).takeLast(8)
        try {
            store.auth.authorized(AuthAction.PANEL) { c, t -> c.pressPanelKey(key, t) }
            recentPresses = recentPresses.dropLast(1) + (key to "queued")
            delay(300)
            refresh(store.client)
        } catch (e: Exception) {
            recentPresses = recentPresses.dropLast(1) + (key to "failed")
            errorMessage = e.message
        }
    }
}

class NetworkScanner(private val http: OkHttpClient = StatusClient.defaultClient) {
    var found: List<FoundServer> = emptyList()
        private set
    var checked = 0
        private set
    var total = 0
        private set

    data class FoundServer(val host: String, val port: Int, val version: String) {
        val address get() = "$host:$port"
    }

    suspend fun scan(network: IPv4Network, port: Int = 3000, timeoutMs: Long = 1500) {
        found = emptyList()
        checked = 0
        val hosts = network.hosts
        total = hosts.size
        val results = mutableListOf<FoundServer>()
        hosts.chunked(64).forEach { chunk ->
            kotlinx.coroutines.coroutineScope {
                chunk.map { host ->
                    launch {
                        val info = probe(host, port, timeoutMs)
                        synchronized(results) {
                            checked += 1
                            if (info != null) results += FoundServer(host, port, info.version)
                        }
                    }
                }.forEach { it.join() }
            }
            found = results.toList()
        }
    }

    private suspend fun probe(host: String, port: Int, timeoutMs: Long): SystemInfo? = withContext(Dispatchers.IO) {
        val client = http.newBuilder().callTimeout(timeoutMs, TimeUnit.MILLISECONDS).build()
        val address = "$host:$port"
        return@withContext try {
            val choices = StatusClient(address, client).fetchSignInChoices(timeoutMs / 1000.0.coerceAtLeast(1.0).toLong())
            SystemInfo(SystemInfo.POOL_SERVICE, "pool", startedAt = Instant.now())
        } catch (_: Exception) {
            try {
                val info = StatusClient(address, client).fetchSystemInfo(timeoutMs / 1000.0.coerceAtLeast(1.0).toLong())
                if (info.service == SystemInfo.POOL_SERVICE) info else null
            } catch (_: Exception) {
                null
            }
        }
    }
}
