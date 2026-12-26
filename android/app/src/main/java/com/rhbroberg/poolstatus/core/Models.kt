package com.rhbroberg.poolstatus.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.math.roundToInt

@Serializable(with = ReadingNameSerializer::class)
data class ReadingName(val rawValue: String) {
    companion object {
        val poolTemperature = ReadingName("pool temp")
        val spaTemperature = ReadingName("spa temp")
        val airTemperature = ReadingName("ambient")
        val salt = ReadingName("salt")
        val checkSystem = ReadingName("check system")
        val filter = ReadingName("filter")
        val lights = ReadingName("lights")
        val heater = ReadingName("heater1")
        val heaterMode = ReadingName("heater1 mode")
        val heatPumpMode = ReadingName("valve4 mode")
        val superchlorinate = ReadingName("superchlorinate")
        val pool = ReadingName("pool")
        val spa = ReadingName("spa")
        val spillover = ReadingName("spillover")
        val spaFilter = ReadingName("aux14")
        val heatPump = ReadingName("valve4")
        val yardLights = ReadingName("aux3")
        val blower = ReadingName("aux5")

        fun heating(water: WaterBody, source: ReadingName) =
            ReadingName("heating:${water.name.lowercase()}:${source.rawValue}")
    }

    val displayName: String
        get() = when (this) {
            poolTemperature -> "Pool"
            spaTemperature -> "Spa"
            airTemperature -> "Air"
            filter -> "Filter"
            lights -> "Lights"
            heater -> "Heater"
            superchlorinate -> "Super Chlorinate"
            spaFilter -> "Spa Filter"
            yardLights -> "Yard Lights"
            blower -> "Blower"
            heatPump -> "Heat Pump"
            else -> rawValue.replaceFirstChar { it.uppercase() }
        }

    fun format(value: Double?): String = when (this) {
        poolTemperature, spaTemperature, airTemperature ->
            if (value == null) "--°F" else "${value.roundToInt()}°F"
        salt -> if (value == null) "-- ppm" else "${value.roundToInt()} ppm"
        else -> value?.toString() ?: "--"
    }
}

object ReadingNameSerializer : KSerializer<ReadingName> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("ReadingName", PrimitiveKind.STRING)
    override fun deserialize(decoder: Decoder) = ReadingName(decoder.decodeString())
    override fun serialize(encoder: Encoder, value: ReadingName) = encoder.encodeString(value.rawValue)
}

@Serializable
enum class StatusCategory {
    @SerialName("info") INFO,
    @SerialName("status") STATUS,
    OTHER;

    companion object {
        fun from(raw: String) = entries.find { it.name.equals(raw, true) || serialName(it) == raw } ?: OTHER
        private fun serialName(value: StatusCategory) = when (value) {
            INFO -> "info"
            STATUS -> "status"
            OTHER -> "other"
        }
    }
}

@Serializable
data class StatusReading(
    val name: ReadingName,
    val category: StatusCategory = StatusCategory.OTHER,
    val value: Double,
    @Serializable(with = InstantSerializer::class) val timestamp: Instant
) {
    val isOn: Boolean get() = value != 0.0
    val formattedValue: String get() = name.format(value)
}

@Serializable
enum class WaterBody {
    @SerialName("pool") POOL,
    @SerialName("spa") SPA;

    val title: String get() = if (this == POOL) "Pool" else "Spa"
    val temperatureName: ReadingName
        get() = if (this == POOL) ReadingName.poolTemperature else ReadingName.spaTemperature
    val pump: ReadingName
        get() = if (this == POOL) ReadingName.filter else ReadingName.spaFilter
}

@Serializable
enum class HeatingDevice {
    @SerialName("heater1") HEATER1,
    @SerialName("heatpump") HEATPUMP;

    val title: String get() = if (this == HEATER1) "Heater" else "Heat Pump"
    val controlName: ReadingName
        get() = if (this == HEATER1) ReadingName.heater else ReadingName.heatPump

    companion object {
        fun fromControl(name: ReadingName) = entries.find { it.controlName == name }
    }
}

enum class WaterMode(val rawValue: String, val title: String) {
    POOL("pool", "Pool"),
    SPA("spa", "Spa"),
    SPILLOVER("spillover", "Spillover")
}

enum class PoolTask(val rawValue: String, val title: String, val summary: String) {
    POOL("pool", "Pool", "Filter running, water in spillover"),
    SPA_PREHEAT("spaPreheat", "Spa Preheat", "Spa filter, heater and heat pump"),
    SPA_PARTY("spaParty", "Spa Party", "Spa preheat with the blower, and lights after dark")
}

@Serializable
data class TaskStatus(
    val pool: SwitchFlag,
    val spaPreheat: PreheatFlag,
    val spaParty: SwitchFlag,
    val dark: Boolean = false
) {
    @Serializable
    data class SwitchFlag(val on: Boolean)

    @Serializable
    data class PreheatFlag(
        val on: Boolean,
        val scheduled: ScheduledPreheat? = null
    )

    @Serializable
    data class ScheduledPreheat(
        @Serializable(with = InstantSerializer::class) val readyAt: Instant,
        @Serializable(with = InstantSerializer::class) val startAt: Instant,
        val leadMinutes: Int,
        val leadFrom: String,
        val fromTemperature: Double? = null,
        val setpoint: Int? = null,
        val requestedBy: String? = null
    ) {
        fun readyText(now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): String =
            "Ready by ${time(readyAt, now, zone)}"

        fun startText(now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): String =
            if (!startAt.isAfter(now)) "Starting now" else "Starts about ${time(startAt, now, zone)}"

        companion object {
            fun time(date: Instant, now: Instant, zone: ZoneId): String {
                val formatter = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withZone(zone)
                val day = DateTimeFormatter.ofPattern("EEE").withZone(zone)
                val sameDay = date.atZone(zone).toLocalDate() == now.atZone(zone).toLocalDate()
                return if (sameDay) formatter.format(date) else "${day.format(date)} ${formatter.format(date)}"
            }
        }
    }

    fun isOn(task: PoolTask) = when (task) {
        PoolTask.POOL -> pool.on
        PoolTask.SPA_PREHEAT -> spaPreheat.on
        PoolTask.SPA_PARTY -> spaParty.on
    }

    val scheduledPreheat: ScheduledPreheat? get() = spaPreheat.scheduled
}

@Serializable
data class HeatingStatus(
    val target: WaterBody? = null,
    val minimum: Int,
    val maximum: Int,
    val setpointsReachController: Boolean,
    val setpoints: Map<String, Map<String, Int>> = emptyMap(),
    val devices: Map<String, Device> = emptyMap(),
    val estimate: HeatingEstimate? = null
) {
    @Serializable
    data class Device(
        val enabled: Boolean? = null,
        val heating: Boolean,
        val callingForHeat: Boolean,
        val body: WaterBody? = null,
        val setpoint: Int? = null,
        val temperature: Double? = null
    )

    val range: IntRange get() = minimum..maximum

    fun setpoint(device: HeatingDevice, body: WaterBody): Int? =
        setpoints[body.name.lowercase()]?.get(device.serial())

    fun device(device: HeatingDevice): Device? = devices[device.serial()]

    fun heating(of: WaterBody, now: Instant = Instant.now()): BodyHeating? {
        val sources = HeatingDevice.entries.mapNotNull { device ->
            val status = device(device) ?: return@mapNotNull null
            if (status.enabled == true && status.body == of) {
                BodyHeating.Source(device, status.heating, status.setpoint)
            } else null
        }
        if (sources.isEmpty()) return null
        val ready = estimate?.takeIf { it.body == of && it.status == HeatingEstimate.Status.READY }?.readyText(now)
        return BodyHeating(sources, sources.mapNotNull { it.setpoint }.maxOrNull(), ready)
    }
}

private fun HeatingDevice.serial() = if (this == HeatingDevice.HEATER1) "heater1" else "heatpump"

data class BodyHeating(
    val sources: List<Source>,
    val setpoint: Int?,
    val readyText: String?
) {
    data class Source(val device: HeatingDevice, val isHeating: Boolean, val setpoint: Int?)
}

@Serializable
data class HeatingEstimate(
    val status: Status,
    val body: WaterBody,
    val temperature: Double? = null,
    val setpoint: Int,
    val airTemperature: Double? = null,
    val minutes: Int? = null,
    @Serializable(with = InstantSerializer::class) val readyAt: Instant? = null,
    val reachesAtMost: Double? = null,
    val settling: Boolean? = null,
    val basis: Basis? = null,
    val ruleSources: List<String>? = null,
    val sources: List<String> = emptyList(),
    val rate: Rate? = null,
    val model: Model? = null,
    val display: Display = Display.REMAINING,
    val timeZone: String = "UTC"
) {
    @Serializable
    enum class Status {
        @SerialName("ready") READY,
        @SerialName("unreachable") UNREACHABLE,
        @SerialName("settling") SETTLING,
        @SerialName("noModel") NO_MODEL,
        @SerialName("noReading") NO_READING,
        @SerialName("insufficientData") INSUFFICIENT_DATA
    }

    @Serializable
    enum class Display {
        @SerialName("remaining") REMAINING,
        @SerialName("readyAt") READY_AT;

        val title: String get() = if (this == REMAINING) "Time Remaining" else "Time Ready"
    }

    @Serializable
    enum class Basis {
        @SerialName("history") HISTORY,
        @SerialName("rule") RULE,
        @SerialName("mixed") MIXED
    }

    @Serializable
    data class Rate(
        val net: Double,
        val heater: Double? = null,
        val heatPump: Double? = null,
        val solar: Double,
        val loss: Double
    )

    @Serializable
    data class Model(
        @Serializable(with = InstantSerializer::class) val calculatedAt: Instant,
        val windows: Int,
        val rSquared: Double? = null,
        val rmse: Double? = null,
        val airRange: List<Double>? = null,
        val notes: List<String> = emptyList()
    )

    val isSettling: Boolean get() = status == Status.SETTLING || settling == true
    val isShown: Boolean get() = status == Status.READY || status == Status.UNREACHABLE || status == Status.SETTLING

    fun readyText(now: Instant = Instant.now()): String? {
        val ready = readyAt ?: return null
        val zone = runCatching { ZoneId.of(timeZone) }.getOrDefault(ZoneId.systemDefault())
        return TaskStatus.ScheduledPreheat.time(ready, now, zone)
    }

    fun summary(now: Instant = Instant.now()): String? {
        val text = plainSummary(now) ?: return null
        return when (basis) {
            Basis.RULE -> "$text (by rule)"
            Basis.MIXED -> "$text (partly by rule)"
            else -> text
        }
    }

    private fun plainSummary(now: Instant): String? {
        val water = body.title
        return when (status) {
            Status.READY -> {
                val mins = minutes ?: return null
                when (display to isSettling) {
                    Display.REMAINING to false -> "$water ready in ${duration(mins)}"
                    Display.REMAINING to true -> "$water ready in about ${duration(mins)}, settling…"
                    Display.READY_AT to false -> readyText(now)?.let { "$water ready about $it" }
                    else -> readyText(now)?.let { "$water ready about $it, settling…" }
                }
            }
            Status.UNREACHABLE ->
                if (isSettling) "$water may not reach $setpoint°, settling…"
                else "$water won’t reach $setpoint° in this weather"
            Status.SETTLING -> "$water: estimating…"
            else -> null
        }
    }

    val explanation: String
        get() {
            val reason = when (status) {
                Status.READY -> when (basis) {
                    Basis.RULE -> "History doesn’t show how this ${body.title.lowercase()} warms yet, so this is timed by the heating rules an admin sets in Server Maintenance › Heating Estimates."
                    Basis.MIXED -> "Worked out from how this ${body.title.lowercase()} has warmed in the past, except a source whose rate history doesn’t show and comes from its heating rule."
                    else -> "Worked out from how this ${body.title.lowercase()} has warmed in the past."
                }
                Status.UNREACHABLE -> reachesAtMost?.let {
                    "With the air at this temperature the heat sources can only bring the water to about ${it.roundToInt()}°."
                } ?: "The heat sources can’t bring the water to the setpoint in this weather."
                Status.SETTLING -> "The pump has just started, and the water sensor still shows the water that sat in the pipes. An estimate follows within 15 minutes."
                Status.NO_MODEL -> "The server hasn’t learned how this body of water warms yet. An admin can do that in Server Maintenance › Heating Estimates."
                Status.NO_READING -> "The water or air temperature isn’t known yet."
                Status.INSUFFICIENT_DATA -> "History doesn’t show how fast the heat source that is on warms this water."
            }
            return if (isSettling && status != Status.SETTLING) {
                "$reason The pump has just started, so the water sensor may still show the water that sat in the pipes; this may change once it settles."
            } else reason
        }

    companion object {
        fun duration(minutes: Int): String {
            if (minutes < 1) return "under a minute"
            val days = minutes / (24 * 60)
            val hours = (minutes % (24 * 60)) / 60
            val rest = minutes % 60
            if (days > 0) return "$days d $hours h"
            if (hours > 0) return if (rest == 0) "$hours h" else "$hours h $rest min"
            return "$rest min"
        }
    }
}

@Serializable
data class WeatherReport(
    val configured: Boolean,
    val location: Place? = null,
    val today: Day? = null,
    @Serializable(with = InstantSerializer::class) val fetchedAt: Instant? = null,
    val stale: Boolean = false
) {
    @Serializable
    data class Place(val zipCode: String, val placeName: String)

    @Serializable
    data class Day(
        val date: String,
        val high: Double? = null,
        val low: Double? = null,
        val precipitationProbability: Double? = null,
        @Serializable(with = InstantSerializer::class) val sunrise: Instant? = null,
        @Serializable(with = InstantSerializer::class) val sunset: Instant? = null,
        val condition: String? = null
    )

    val summary: DashboardWeather?
        get() {
            if (!configured || today == null) return null
            val condition = WeatherCondition.from(today.condition)
            val rain = today.precipitationProbability?.takeIf { it >= 30 }?.roundToInt()
            return DashboardWeather(
                title = condition?.title ?: "Today",
                condition = condition,
                high = today.high?.let { "${it.roundToInt()}°" } ?: "--°",
                low = today.low?.let { "${it.roundToInt()}°" } ?: "--°",
                place = location?.placeName,
                rainChance = rain,
                isStale = stale
            )
        }
}

enum class WeatherCondition(val raw: String, val title: String) {
    SUNNY("sunny", "Sunny"),
    PARTLY_CLOUDY("partly-cloudy", "Partly Cloudy"),
    CLOUDY("cloudy", "Cloudy"),
    FOG("fog", "Fog"),
    RAIN("rain", "Rain"),
    SNOW("snow", "Snow"),
    STORM("storm", "Storms");

    companion object {
        fun from(raw: String?) = entries.find { it.raw == raw }
    }
}

data class DashboardWeather(
    val title: String,
    val condition: WeatherCondition?,
    val high: String,
    val low: String,
    val place: String?,
    val rainChance: Int?,
    val isStale: Boolean
) {
    val highLow: String get() = "$high / $low"
}

@Serializable
data class SystemInfo(
    val service: String,
    val version: String,
    val apiVersion: String? = null,
    val commit: String? = null,
    @Serializable(with = InstantSerializer::class) val startedAt: Instant
) {
    companion object {
        const val POOL_SERVICE = "pool-controller"
        fun aboutLine(appCommit: String?, server: SystemInfo?): String {
            val app = appCommit ?: "—"
            val commit = server?.commit ?: "—"
            val api = server?.apiVersion ?: "—"
            return "App $app · Server $commit · API $api"
        }
    }
}

@Serializable
data class PanelDisplay(
    val lines: List<String>,
    val blinking: List<List<Int>> = emptyList(),
    @Serializable(with = InstantSerializer::class) val timestamp: Instant
)

enum class PanelKey(val rawValue: String, val title: String, val label: String) {
    MENU("menu", "Menu", "Menu"),
    LEFT("left", "Left", "<"),
    RIGHT("right", "Right", ">"),
    MINUS("minus", "Minus", "−"),
    PLUS("plus", "Plus", "+")
}

@Serializable
enum class AccountRole {
    @SerialName("viewer") VIEWER,
    @SerialName("user") USER,
    @SerialName("admin") ADMIN;

    val title: String
        get() = when (this) {
            VIEWER -> "Viewer"
            USER -> "Operator"
            ADMIN -> "Admin"
        }

    val canControl: Boolean get() = this != VIEWER
    val isAdmin: Boolean get() = this == ADMIN

    val summary: String
        get() = when (this) {
            VIEWER -> "Viewers can see everything and change their own password."
            USER -> "Operators can also change equipment, water flow and panel settings."
            ADMIN -> "Admins can also manage accounts, restart the server and factory reset."
        }

    fun nowDescription(name: String) = when (this) {
        VIEWER -> "$name is now a viewer."
        USER -> "$name is now an operator."
        ADMIN -> "$name is now an admin."
    }
}

data class Credentials(val name: String, val token: String, val role: AccountRole?)

@Serializable
data class SignInResult(
    @SerialName("email") val name: String,
    val token: String,
    val role: AccountRole? = null,
    val mustChangeCredentials: Boolean? = null,
    val methods: List<String>? = null
)

@Serializable
data class AccountInfo(
    @SerialName("email") val name: String,
    val role: AccountRole,
    val mustChangeCredentials: Boolean? = null,
    val methods: List<String>? = null,
    val displayName: String? = null,
    val guest: Boolean? = null,
    val setupCode: String? = null,
    @Serializable(with = InstantSerializer::class) val createdAt: Instant? = null,
    @Serializable(with = InstantSerializer::class) val firstSignInAt: Instant? = null,
    @Serializable(with = InstantSerializer::class) val lastSignInAt: Instant? = null,
    @Serializable(with = InstantSerializer::class) val expiresAt: Instant? = null,
    @Serializable(with = InstantSerializer::class) val archivedAt: Instant? = null
) {
    val hasPassword: Boolean get() = methods?.contains("password") ?: true
    val isGuest: Boolean get() = guest == true
    val isArchived: Boolean get() = archivedAt != null
}

sealed class AccountExpiry {
    data object Never : AccountExpiry()
    data class At(val date: Instant) : AccountExpiry()
    val serverValue: String? get() = (this as? At)?.date?.toIso()
}

@Serializable
data class SignInChoices(
    val passwordSignIn: Boolean,
    val providers: List<SignInProvider> = emptyList()
) {
    companion object {
        val passwordOnly = SignInChoices(true, emptyList())
    }
}

@Serializable
data class SignInProvider(val id: String, val displayName: String)

@Serializable
data class EventPage(val events: List<EventEntry>, val next: String? = null)

@Serializable
data class EventEntry(
    val id: String,
    @Serializable(with = InstantSerializer::class) val timestamp: Instant,
    val type: String,
    val user: String? = null,
    val summary: String
) {
    val kind: EventKind? get() = EventKind.fromServer(type)
}

enum class EventKind(val title: String, val serverTypes: List<String>) {
    EQUIPMENT("Equipment", listOf("status")),
    READINGS("Readings", listOf("info")),
    KEYPAD("Panel Keys", listOf("control")),
    ACTIONS("User Actions", listOf("action")),
    PROTOCOL_ERRORS("Communication Errors", listOf("failed", "unrecognized"));

    companion object {
        val reprocessable = listOf(EQUIPMENT, READINGS, KEYPAD, PROTOCOL_ERRORS)
        fun fromServer(type: String) = entries.find { type in it.serverTypes }
    }
}

@Serializable
data class HistoryResponse(
    @Serializable(with = InstantSerializer::class) val from: Instant,
    @Serializable(with = InstantSerializer::class) val to: Instant,
    val timeZone: String? = null,
    @Serializable(with = InstantSerializer::class) val earliest: Instant? = null,
    val series: List<Series>
) {
    @Serializable
    data class Point(
        @SerialName("t") @Serializable(with = InstantSerializer::class) val date: Instant,
        @SerialName("v") val value: Double? = null,
        @SerialName("min") val low: Double? = null,
        @SerialName("max") val high: Double? = null
    )

    @Serializable
    data class Series(
        val name: ReadingName,
        val resolution: Int = 0,
        val before: Point? = null,
        val points: List<Point>
    )
}

@Serializable
data class HistoryAvailability(
    val timeZone: String,
    val earliest: String? = null,
    val days: List<Day>
) {
    @Serializable
    data class Day(val date: String, val readings: Int)
}

object PasswordRules {
    const val MINIMUM_LENGTH = 12
    fun problem(password: String, confirmation: String): String? {
        if (password.isNotEmpty() && password.length < MINIMUM_LENGTH) {
            return "Use at least $MINIMUM_LENGTH characters."
        }
        if (confirmation.isNotEmpty() && confirmation != password) {
            return "The passwords don’t match."
        }
        return null
    }
    fun acceptable(password: String, confirmation: String) =
        password.length >= MINIMUM_LENGTH && password == confirmation
}

object ServerAddress {
    fun display(address: String): String {
        var text = address.trim()
        for (scheme in listOf("http://", "https://")) {
            if (text.lowercase().startsWith(scheme)) text = text.drop(scheme.length)
        }
        return text.trimEnd('/')
    }
}

data class Site(
    val id: String,
    var name: String,
    var address: String,
    var accountName: String? = null
)

data class DashboardReading(
    val name: ReadingName,
    val title: String,
    val value: String,
    val isDimmed: Boolean
)
