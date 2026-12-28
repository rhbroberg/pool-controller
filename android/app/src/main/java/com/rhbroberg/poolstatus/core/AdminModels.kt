package com.rhbroberg.poolstatus.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.time.Instant

@Serializable
data class ServerSettings(
    val timeZone: String,
    val timeZoneSource: TimeZoneSource,
    val detectedTimeZone: String? = null,
    val rawRetentionDays: Int,
    val minimumRetentionDays: Int,
    val maximumRetentionDays: Int,
    val location: Location? = null,
    val heatingEstimateDisplay: HeatingEstimate.Display? = null,
    val heatingRules: HeatingRules? = null,
    val preheatMarginMinutes: Int? = null
) {
    @Serializable
    data class Location(
        val zipCode: String,
        val placeName: String,
        val latitude: Double,
        val longitude: Double
    )

    @Serializable
    enum class TimeZoneSource {
        @SerialName("configured") CONFIGURED,
        @SerialName("system") SYSTEM,
        @SerialName("default") DEFAULT
    }

    companion object {
        fun isZipCode(text: String) = Regex("""\d{5}(-\d{4})?""").matches(text)
    }
}

@Serializable
data class HeatingRules(val pool: Rule, val spa: Rule) {
    @Serializable
    data class Rule(val heater: Double, val heatPump: Double)

    fun rate(device: HeatingDevice, body: WaterBody): Double {
        val rule = if (body == WaterBody.POOL) pool else spa
        return if (device == HeatingDevice.HEATER1) rule.heater else rule.heatPump
    }

    sealed class Basis {
        data class Learned(val perHour: Double) : Basis()
        data class Rule(val why: String) : Basis()
    }

    companion object {
        fun basis(device: HeatingDevice, body: WaterBody, model: HeatingModel?): Basis {
            if (model == null) return Basis.Rule("No model has been saved yet.")
            val learned = model.bodies[body]
            if (learned == null || !learned.available) {
                val reason = learned?.reason?.replaceFirstChar { it.uppercase() }?.let { "$it." }
                return Basis.Rule(reason ?: "The model in use has nothing for this water.")
            }
            return when (device) {
                HeatingDevice.HEATER1 -> learned.heater?.let { Basis.Learned(it) }
                    ?: Basis.Rule("History doesn’t show the heater warming this water.")
                HeatingDevice.HEATPUMP -> learned.heatPump?.let { Basis.Learned(it.base) }
                    ?: Basis.Rule("History doesn’t show the heat pump warming this water.")
            }
        }
    }
}

@Serializable
data class MaintenanceJob(
    val name: String,
    val description: String,
    val intervalSeconds: Int,
    val scheduled: Boolean,
    val running: Boolean,
    @Serializable(with = InstantSerializer::class) val nextRunAt: Instant? = null,
    @Serializable(with = InstantSerializer::class) val lastStartedAt: Instant? = null,
    @Serializable(with = InstantSerializer::class) val lastFinishedAt: Instant? = null,
    val lastDurationMs: Int? = null,
    val lastResult: String? = null,
    val lastError: String? = null,
    val lastSummary: String? = null,
    val runs: Int,
    val more: Boolean? = null
) {
    val title: String
        get() = when (name) {
            "rollups" -> "History Summaries"
            "retention" -> "Old History Cleanup"
            "weather" -> "Weather Forecast"
            "accounts" -> "Expired Accounts"
            else -> name.replaceFirstChar { it.uppercase() }
        }
    val failed: Boolean get() = lastResult == "failed"
}

@Serializable
data class ReprocessRun(
    val state: State,
    @Serializable(with = InstantSerializer::class) val from: Instant,
    @Serializable(with = InstantSerializer::class) val to: Instant,
    val eventTypes: List<String> = emptyList(),
    val dryRun: Boolean,
    @Serializable(with = InstantSerializer::class) val startedAt: Instant? = null,
    @Serializable(with = InstantSerializer::class) val finishedAt: Instant? = null,
    @Serializable(with = InstantSerializer::class) val through: Instant? = null,
    val scanned: Int = 0,
    val examined: Int = 0,
    val unchanged: Int = 0,
    val updated: Int = 0,
    val removed: Int = 0,
    val unreadable: Int = 0,
    val transitions: List<Transition> = emptyList(),
    val error: String? = null
) {
    @Serializable
    enum class State {
        @SerialName("waiting") WAITING,
        @SerialName("running") RUNNING,
        @SerialName("finished") FINISHED,
        @SerialName("failed") FAILED
    }

    @Serializable
    data class Transition(val from: String, val to: String, val count: Int)

    val isActive: Boolean get() = state == State.WAITING || state == State.RUNNING

    companion object {
        fun title(ofType: String) = when (ofType) {
            "info" -> "Readings"
            "status" -> "Equipment"
            "control" -> "Panel keys"
            "failed" -> "Failed frames"
            "unrecognized" -> "Unrecognized frames"
            "removed" -> "Removed"
            else -> ofType
        }
    }
}

@Serializable
data class HeatingRange(
    @Serializable(with = InstantSerializer::class) val from: Instant,
    @Serializable(with = InstantSerializer::class) val to: Instant
)

@Serializable
data class HeatingBodyModel(
    val available: Boolean,
    val reason: String? = null,
    val heater: Double? = null,
    val heatPump: HeatPump? = null,
    val loss: Double? = null,
    val solar: Double? = null,
    val windows: WindowCounts? = null,
    val outliers: Int? = null,
    val rSquared: Double? = null,
    val rmse: Double? = null,
    val airRange: List<Double>? = null,
    val waterRange: List<Double>? = null,
    val notes: List<String>? = null
) {
    @Serializable
    data class HeatPump(
        val base: Double,
        val slope: Double,
        val referenceAirTemperature: Double,
        val minimumAirTemperature: Double? = null
    )

    @Serializable
    data class WindowCounts(
        val heater: Int,
        val heatpump: Int,
        val both: Int,
        val cooling: Int,
        val total: Int
    )

    val quality: String?
        get() {
            val r = rSquared ?: return null
            if (!available) return null
            return when {
                r >= 0.7 -> "Good fit"
                r >= 0.4 -> "Fair fit"
                else -> "Loose fit"
            }
        }
}

@Serializable
data class HeatingModel(
    val id: String,
    @Serializable(with = InstantSerializer::class) val createdAt: Instant,
    val createdBy: String? = null,
    val range: HeatingRange,
    val timeZone: String? = null,
    val bodies: Bodies
) {
    @Serializable
    data class Bodies(val pool: HeatingBodyModel? = null, val spa: HeatingBodyModel? = null) {
        operator fun get(water: WaterBody) = if (water == WaterBody.POOL) pool else spa
    }
}

@Serializable
data class HeatingModelState(
    val model: HeatingModel? = null,
    val defaultRange: HeatingRange
)

@Serializable
enum class HeatingWindowKind {
    @SerialName("heater") HEATER,
    @SerialName("heatpump") HEATPUMP,
    @SerialName("both") BOTH,
    @SerialName("cooling") COOLING;

    val title: String
        get() = when (this) {
            HEATER -> "Heater"
            HEATPUMP -> "Heat Pump"
            BOTH -> "Heater and Heat Pump"
            COOLING -> "Cooling"
        }
}

@Serializable
data class HeatingScan(
    val id: String,
    val state: State,
    @Serializable(with = InstantSerializer::class) val from: Instant,
    @Serializable(with = InstantSerializer::class) val to: Instant,
    @Serializable(with = InstantSerializer::class) val through: Instant? = null,
    val scanned: Int = 0,
    val gaps: Int = 0,
    val summary: Summary? = null,
    val error: String? = null
) {
    @Serializable
    enum class State {
        @SerialName("waiting") WAITING,
        @SerialName("running") RUNNING,
        @SerialName("finished") FINISHED,
        @SerialName("failed") FAILED
    }

    @Serializable
    data class Summary(
        val windows: Int,
        val suitable: Int,
        val bodies: Map<String, Map<String, Count>> = emptyMap(),
        val reasons: List<Reason> = emptyList()
    ) {
        @Serializable
        data class Count(val windows: Int, val suitable: Int, val hours: Double)
        @Serializable
        data class Reason(val reason: String, val count: Int)
    }

    val isActive: Boolean get() = state == State.WAITING || state == State.RUNNING
}

@Serializable
data class HeatingWindow(
    val id: String,
    val body: WaterBody,
    val sources: HeatingWindowKind,
    @Serializable(with = InstantSerializer::class) val start: Instant,
    @Serializable(with = InstantSerializer::class) val end: Instant,
    val hours: Double,
    val startTemperature: Double? = null,
    val endTemperature: Double? = null,
    val waterTemperature: Double? = null,
    val airTemperature: Double? = null,
    val slope: Double? = null,
    val suitable: Boolean,
    val reason: String? = null
)

@Serializable
data class HeatingWindows(val scanId: String, val windows: List<HeatingWindow>)

@Serializable
data class HeatingModelPreview(
    val previewId: String,
    val scanId: String,
    val range: HeatingRange,
    val windowsUsed: Int,
    val excludedWindows: Int,
    val bodies: HeatingModel.Bodies,
    val current: HeatingModel? = null,
    val samples: List<Sample> = emptyList()
) {
    @Serializable
    data class Sample(
        val body: WaterBody,
        val sources: HeatingWindowKind,
        val from: Double,
        val to: Double,
        val airTemperature: Double,
        val status: String,
        val minutes: Int? = null
    )

    val canSave: Boolean get() = bodies.pool?.available == true || bodies.spa?.available == true
}

@Serializable
data class AccessRequest(
    val id: String,
    val provider: String,
    val providerName: String,
    val email: String? = null,
    val name: String? = null,
    val status: Status,
    @Serializable(with = InstantSerializer::class) val firstSeen: Instant,
    @Serializable(with = InstantSerializer::class) val lastSeen: Instant,
    val attempts: Int
) {
    @Serializable
    enum class Status {
        @SerialName("pending") PENDING,
        @SerialName("denied") DENIED
    }

    val title: String get() = name ?: email ?: "Someone"
}

@Serializable
data class Invitation(
    val id: String,
    val email: String,
    val provider: String? = null,
    val providerName: String? = null,
    val role: AccountRole,
    val createdBy: String
)

@Serializable
data class SignInSettings(
    val passwordSignIn: Boolean,
    val passwordSignInForced: Boolean = false,
    val signInRequests: Newcomers,
    val redirectUriTemplate: String,
    val providers: List<SignInService>
) {
    @Serializable
    enum class Newcomers {
        @SerialName("ask") ASK,
        @SerialName("refuse") REFUSE
    }
}

@Serializable
data class SignInService(
    val id: String,
    val displayName: String,
    val kind: Kind,
    val issuer: String,
    val clientId: String,
    val hasClientSecret: Boolean,
    val apple: AppleKey? = null,
    val enabled: Boolean,
    val trustEmail: Boolean,
    val redirectUri: String
) {
    @Serializable
    enum class Kind {
        @SerialName("oidc") OIDC,
        @SerialName("apple") APPLE
    }

    @Serializable
    data class AppleKey(val teamId: String, val keyId: String, val hasPrivateKey: Boolean)
}

data class GuestLink(val serverAddress: String, val name: String, val code: String?) {
    companion object {
        fun parse(text: String): GuestLink? {
            val trimmed = text.trim()
            val uri = runCatching { java.net.URI(trimmed) }.getOrNull() ?: return null
            val scheme = uri.scheme?.lowercase() ?: return null
            if (scheme == "poolstatus") {
                val query = queryMap(uri.rawQuery)
                val name = query["name"]?.trim().orEmpty()
                val server = query["server"]?.trim().orEmpty()
                if (name.isEmpty() || server.isEmpty()) return null
                if (uri.host != "join" && uri.path != "join" && uri.path != "/join") return null
                return GuestLink(server, name, query["code"]?.takeIf { it.isNotEmpty() })
            }
            if (scheme != "http" && scheme != "https") return null
            val host = uri.host ?: return null
            val items = when {
                uri.fragment != null -> {
                    val parts = uri.fragment.split("?", limit = 2)
                    if (parts.first() != "/join" || parts.size != 2) return null
                    queryMap(parts[1])
                }
                uri.path == "/join" || uri.path?.endsWith("/join") == true -> queryMap(uri.rawQuery)
                else -> return null
            }
            val name = items["name"]?.trim().orEmpty()
            if (name.isEmpty()) return null
            val port = if (uri.port > 0) ":${uri.port}" else ""
            return GuestLink("$scheme://$host$port", name, items["code"]?.takeIf { it.isNotEmpty() })
        }

        fun url(serverAddress: String, account: AccountInfo): String {
            var base = serverAddress.trim()
            if (!base.contains("://")) {
                base = "${StatusClient.defaultScheme(base)}://$base"
            }
            base = base.trimEnd('/')
            val urlEncoding = "UTF-8"
            val query = buildString {
                append("name=${java.net.URLEncoder.encode(account.name, urlEncoding)}")
                account.setupCode?.let { append("&code=${java.net.URLEncoder.encode(it, urlEncoding)}") }
            }
            return "$base/join?$query"
        }

        private fun queryMap(raw: String?): Map<String, String> {
            if (raw.isNullOrEmpty()) return emptyMap()
            return raw.split("&").mapNotNull {
                val parts = it.split("=", limit = 2)
                if (parts.isEmpty()) null
                else java.net.URLDecoder.decode(parts[0], "UTF-8") to
                    java.net.URLDecoder.decode(parts.getOrElse(1) { "" }, "UTF-8")
            }.toMap()
        }
    }

    fun isServer(address: String) =
        ServerAddress.display(address).equals(ServerAddress.display(serverAddress), ignoreCase = true)
}

sealed class SignInOutcome {
    data class Ticket(val ticket: String) : SignInOutcome()
    data class Pending(val provider: String) : SignInOutcome()
    data class Denied(val provider: String) : SignInOutcome()
    data object Refused : SignInOutcome()
    data object Cancelled : SignInOutcome()
    data class Linked(val provider: String) : SignInOutcome()
    data class Failed(override val message: String) : SignInOutcome()

    open val message: String?
        get() = when (this) {
            is Ticket -> null
            is Pending -> "Your request to sign in with $provider was sent to the pool’s admin. Sign in again once they’ve approved it."
            is Denied -> "This $provider account isn’t allowed to sign in here."
            Refused -> "This pool only lets in people an admin has invited. Ask an admin to invite your email address, then sign in again."
            Cancelled -> "You didn’t finish signing in."
            is Linked -> "You can sign in with $provider from now on."
            is Failed -> message
        }

    companion object {
        fun fromCallback(url: String): SignInOutcome {
            val uri = java.net.URI(url)
            val query = uri.rawQuery.orEmpty().split("&").mapNotNull {
                val parts = it.split("=", limit = 2)
                if (parts[0].isEmpty()) null
                else java.net.URLDecoder.decode(parts[0], "UTF-8") to
                    java.net.URLDecoder.decode(parts.getOrElse(1) { "" }, "UTF-8")
            }.toMap()
            query["ticket"]?.let { return Ticket(it) }
            val provider = query["provider"] ?: "the service"
            return when (query["status"]) {
                "pending" -> Pending(provider)
                "denied" -> Denied(provider)
                "refused" -> Refused
                "cancelled" -> Cancelled
                "linked" -> Linked(provider)
                else -> Failed(query["error"] ?: "The sign-in didn’t complete. Try again.")
            }
        }
    }
}

data class EquipmentControl(
    val name: ReadingName,
    val title: String,
    val area: Area,
    val stateReading: ReadingName? = null,
    val onLabel: String = "On",
    val offLabel: String = "Off",
    val confirmOnTitle: String? = null,
    val confirmOnMessage: String? = null,
    val confirmOnAction: String? = null
) {
    enum class Area(val title: String) {
        HEATING("Heating"),
        CIRCULATION("Circulation"),
        FEATURES("Lights & Features")
    }

    val stateName: ReadingName get() = stateReading ?: name

    fun stateText(on: Boolean) = if (on) onLabel else offLabel
    fun pendingText(on: Boolean) = if (onLabel == "On") {
        if (on) "Turning On…" else "Turning Off…"
    } else "To ${stateText(on)}…"

    companion object {
        val all = listOf(
            EquipmentControl(ReadingName.heatPump, "Heat Pump", Area.HEATING, ReadingName.heatPumpMode, "Auto", "Manual Off"),
            EquipmentControl(ReadingName.heater, "Heater", Area.HEATING, ReadingName.heaterMode, "Auto", "Manual Off"),
            EquipmentControl(ReadingName.filter, "Filter", Area.CIRCULATION),
            EquipmentControl(ReadingName.spaFilter, "Spa Filter", Area.CIRCULATION),
            EquipmentControl(ReadingName.lights, "Lights", Area.FEATURES),
            EquipmentControl(ReadingName.yardLights, "Yard Lights", Area.FEATURES),
            EquipmentControl(ReadingName.blower, "Blower", Area.FEATURES),
            EquipmentControl(
                ReadingName.superchlorinate, "Super Chlorinate", Area.FEATURES,
                confirmOnTitle = "Start super chlorinating?",
                confirmOnMessage = "The chlorinator runs at full output until the controller ends the cycle or you turn it off.",
                confirmOnAction = "Super Chlorinate"
            )
        )

        fun controls(area: Area) = all.filter { it.area == area }
        fun named(name: ReadingName) = all.find { it.name == name }
    }
}
