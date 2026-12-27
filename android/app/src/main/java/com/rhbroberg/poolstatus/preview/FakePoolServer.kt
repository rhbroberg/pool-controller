package com.rhbroberg.poolstatus.preview

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

object FakePoolServer {
    const val EXPIRED = "expired"
    private val JSON = "application/json".toMediaType()
    private val tasks = ConcurrentHashMap(mapOf("pool" to false, "spaPreheat" to false, "spaParty" to false))
    @Volatile private var readyAt: Instant? = null
    private val devices = ConcurrentHashMap(
        mapOf(
            "filter" to false, "lights" to false, "heater1" to false, "aux14" to false,
            "aux3" to false, "aux5" to false, "valve4" to false, "superchlorinate" to false,
            "pool" to true, "spa" to false, "spillover" to true
        )
    )

    @Volatile var chlorinator: Int? = 70
    @Volatile var chlorinatorAvailable = true
    @Volatile var chlorinatorFailure = false
    val chlorinatorWrites: MutableList<Int> = java.util.Collections.synchronizedList(mutableListOf())
    val superChlorinateWrites: MutableList<Boolean> = java.util.Collections.synchronizedList(mutableListOf())

    fun resetChlorinator(initial: Int? = 70) {
        chlorinator = initial
        chlorinatorAvailable = true
        chlorinatorFailure = false
        chlorinatorWrites.clear()
        superChlorinateWrites.clear()
    }

    private fun chlorinatorJson() =
        """{"setpoint":$chlorinator,"minimum":0,"maximum":100,"step":5,"reachesController":true}"""

    fun token(name: String) = "token-$name"

    fun setTask(task: String, on: Boolean, ready: Instant? = null) {
        when {
            task == "spaPreheat" && on && ready != null && ready.isAfter(Instant.now().plusSeconds(3600)) -> {
                readyAt = ready
                tasks["spaPreheat"] = false
            }
            task == "spaPreheat" && !on || task == "spaParty" && !on -> {
                tasks["spaPreheat"] = false
                tasks["spaParty"] = false
                readyAt = null
            }
            task == "spaParty" && on -> {
                tasks["spaPreheat"] = true
                tasks["spaParty"] = true
                readyAt = null
            }
            else -> {
                tasks[task] = on
                if (task == "spaPreheat") readyAt = null
            }
        }
    }

    fun client(): OkHttpClient = OkHttpClient.Builder().addInterceptor(Interceptor { chain ->
        val request = chain.request()
        val host = request.url.host
        if (host == "offline.test") {
            throw java.io.IOException("failed to connect")
        }
        val path = request.url.encodedPath.substringAfter("/rhbroberg/pool-api/1.0.0/")
        val method = request.method
        val auth = request.header("x-auth")
        val body = request.body?.let { body ->
            val buffer = okio.Buffer()
            body.writeTo(buffer)
            buffer.readUtf8()
        }.orEmpty()
        val (code, payload) = if (path == "maintenance/logs" || path == "maintenance/logs/rotation") {
            if (auth.isNullOrEmpty() || auth == EXPIRED) {
                401 to """{"message":"sign in to do that"}"""
            } else if (role(nameFromToken(auth)) != "admin") {
                403 to """{"message":"only an administrator can view or manage server logs"}"""
            } else {
                FakeServerLogs.respond(method, path, url = request.url, body = body)
            }
        } else if (path == "maintenance/backups" || path.startsWith("maintenance/backups/")) {
            if (auth.isNullOrEmpty() || auth == EXPIRED) {
                401 to """{"message":"sign in to do that"}"""
            } else if (role(nameFromToken(auth)) != "admin") {
                403 to """{"message":"only an administrator can manage database backups"}"""
            } else {
                FakeDatabaseBackups.respond(method, path, body)
            }
        } else {
            respond(method, path, request.url.query, auth, body)
        }
        Response.Builder()
            .request(request)
            .protocol(Protocol.HTTP_1_1)
            .code(code)
            .message("fake")
            .body(payload.toResponseBody(JSON))
            .build()
    }).build()

    private fun respond(method: String, path: String, query: String?, auth: String?, body: String): Pair<Int, String> {
        if (path == "auth/providers") {
            return 200 to """{"passwordSignIn":true,"providers":[{"id":"google","displayName":"Google"}]}"""
        }
        if (path == "users/login" && method == "POST") {
            val json = JSONObject(body)
            val name = json.optString("email")
            val password = json.optString("password")
            if (password != PreviewSupport.PASSWORD) return 401 to """{"code":401,"message":"incorrect name or password"}"""
            return 200 to """{"email":"$name","token":"${token(name)}","role":"${role(name)}","methods":["password"]}"""
        }
        if (path == "users/login/guest" && method == "POST") {
            val json = JSONObject(body)
            if (json.optString("code") != PreviewSupport.GUEST_CODE) {
                return 401 to """{"code":401,"message":"incorrect name or password"}"""
            }
            return 200 to """{"email":"${json.optString("email")}","token":"guest-token","role":"user","mustChangeCredentials":true}"""
        }
        if (auth == EXPIRED) return 401 to """{"code":401,"message":"sign in to do that"}"""
        if (auth.isNullOrEmpty() && path != "auth/providers") {
            return 401 to """{"code":401,"message":"sign in to do that"}"""
        }
        return when {
            path == "status" -> 200 to statusJson()
            path == "heating" -> 200 to heatingJson()
            path == "chlorinator" && method == "GET" ->
                if (chlorinatorAvailable) 200 to chlorinatorJson()
                else 404 to """{"code":404,"message":"not found"}"""
            path.startsWith("chlorinator/setpoint/") && method == "PUT" -> {
                val percent = path.substringAfterLast('/').toIntOrNull()
                if (role(nameFromToken(auth)) != "admin") {
                    403 to """{"code":403,"message":"forbidden"}"""
                } else if (percent == null || percent !in 0..100 || percent % 5 != 0) {
                    400 to """{"code":400,"message":"invalid chlorinator setpoint"}"""
                } else {
                    chlorinatorWrites.add(percent)
                    if (chlorinatorFailure) {
                        503 to """{"code":503,"message":"panel silent"}"""
                    } else {
                        chlorinator = percent
                        200 to chlorinatorJson()
                    }
                }
            }
            path == "tasks" && method == "GET" -> 200 to tasksJson()
            path.startsWith("tasks/") && method == "PUT" -> {
                val task = path.removePrefix("tasks/")
                val json = JSONObject(body)
                val ready = json.optString("readyAt").takeIf { it.isNotEmpty() }?.let { Instant.parse(it) }
                setTask(task, json.optBoolean("on"), ready)
                200 to tasksJson()
            }
            path == "weather" -> 200 to """{"configured":true,"location":{"zipCode":"06475","placeName":"Old Saybrook, CT"},"today":{"date":"2026-12-26","high":42,"low":28,"precipitationProbability":10,"condition":"partly-cloudy"},"stale":false}"""
            path == "system/info" -> 200 to """{"service":"pool-controller","version":"1.0.0","apiVersion":"1.0.0","commit":"fake","startedAt":"2026-12-01T00:00:00.000Z"}"""
            path == "users/me" -> 200 to """{"email":"${nameFromToken(auth)}","role":"${role(nameFromToken(auth))}","methods":["password"]}"""
            path == "users/me/token" && method == "DELETE" -> 200 to "{}"
            path == "panel/display" -> 200 to """{"lines":["POOL  78°F","SPA   92°F"],"blinking":[[],[]],"timestamp":"${Instant.now()}"}"""
            path.startsWith("panel/keys/") -> 200 to "{}"
            path.startsWith("devices/") && method == "PUT" -> {
                val parts = path.split("/")
                devices[parts[1]] = parts[2] == "true"
                if (parts[1] == "superchlorinate") superChlorinateWrites.add(parts[2] == "true")
                200 to """{"state":${parts[2] == "true"}}"""
            }
            path.startsWith("water/mode/") -> {
                val mode = path.removePrefix("water/mode/")
                devices["pool"] = true
                devices["spa"] = mode != "pool"
                devices["spillover"] = mode == "spillover"
                200 to "{}"
            }
            path.startsWith("heating/setpoints/") -> 200 to "{}"
            path == "events" -> 200 to eventsJson()
            path == "events/users" -> 200 to """["tester","owner"]"""
            path.startsWith("history/availability") -> 200 to """{"timeZone":"America/New_York","earliest":"2026-01-01","days":[{"date":"2026-12-26","readings":12}]}"""
            path.startsWith("history") -> 200 to historyJson()
            path == "users" && method == "GET" -> 200 to """[{"email":"tester","role":"admin"},{"email":"guest","role":"user","guest":true}]"""
            path == "users" && method == "POST" -> 200 to """{"email":"new","role":"user"}"""
            path == "users/guests" -> 200 to """{"email":"${PreviewSupport.GUEST_NAME}","role":"user","guest":true,"setupCode":"${PreviewSupport.GUEST_CODE}"}"""
            path == "system/settings" -> 200 to settingsJson()
            path == "system/jobs" -> 200 to """[{"name":"rollups","description":"Summaries","intervalSeconds":3600,"scheduled":true,"running":false,"runs":3}]"""
            path == "heating/model" -> 200 to """{"model":{"id":"m1","createdAt":"2026-12-01T00:00:00.000Z","range":{"from":"2025-01-01T00:00:00.000Z","to":"2026-01-01T00:00:00.000Z"},"bodies":{"pool":{"available":true,"heater":null,"heatPump":{"base":1.2,"slope":0.05,"referenceAirTemperature":60},"loss":0.1,"solar":0.4,"rSquared":0.8},"spa":{"available":false,"reason":"needs at least 5 windows; has 1"}}},"defaultRange":{"from":"2025-01-01T00:00:00.000Z","to":"2026-01-01T00:00:00.000Z"}}"""
            path == "system/sign-in" -> 200 to """{"passwordSignIn":true,"passwordSignInForced":false,"signInRequests":"ask","redirectUriTemplate":"https://example/{id}","providers":[]}"""
            path == "users/requests" -> 200 to "[]"
            path == "users/invitations" -> 200 to "[]"
            path == "system/reprocess" -> 404 to """{"code":404,"message":"none"}"""
            path == "heating/model/scan" -> 404 to """{"code":404,"message":"none"}"""
            else -> 200 to "{}"
        }
    }

    private fun role(name: String) = when (name) {
        "guest" -> "user"
        "viewer" -> "viewer"
        else -> "admin"
    }

    private fun nameFromToken(token: String?) = token?.removePrefix("token-") ?: "tester"

    private fun statusJson(): String {
        val now = Instant.now().toString()
        val items = JSONArray()
        fun add(name: String, category: String, value: Double) {
            items.put(JSONObject().put("name", name).put("category", category).put("value", value).put("timestamp", now))
        }
        add("pool temp", "info", 78.0)
        add("spa temp", "info", 92.0)
        add("ambient", "info", 41.0)
        add("salt", "info", 3200.0)
        add("check system", "status", 0.0)
        devices.forEach { (name, on) -> add(name, "status", if (on) 1.0 else 0.0) }
        add("heater1 mode", "status", if (devices["heater1"] == true) 1.0 else 0.0)
        add("valve4 mode", "status", if (devices["valve4"] == true) 1.0 else 0.0)
        return items.toString()
    }

    private fun heatingJson() = """
        {"target":"pool","minimum":65,"maximum":104,"setpointsReachController":true,
         "setpoints":{"pool":{"heater1":82,"heatpump":80},"spa":{"heater1":102,"heatpump":100}},
         "devices":{"heater1":{"enabled":false,"heating":false,"callingForHeat":false},
                    "heatpump":{"enabled":false,"heating":false,"callingForHeat":false}}}
    """.trimIndent()

    private fun tasksJson(): String {
        val scheduled = readyAt?.let {
            ""","scheduled":{"readyAt":"$it","startAt":"${it.minusSeconds(3600)}","leadMinutes":60,"leadFrom":"history"}"""
        }.orEmpty()
        return """{"pool":{"on":${tasks["pool"]}},"spaPreheat":{"on":${tasks["spaPreheat"]}$scheduled},"spaParty":{"on":${tasks["spaParty"]}},"dark":true}"""
    }

    private fun eventsJson() = """{"events":[{"id":"e1","timestamp":"2026-12-26T12:00:00.000Z","type":"action","user":"tester","summary":"Signed in"}],"next":null}"""

    private fun historyJson() = """{"from":"2026-12-25T00:00:00.000Z","to":"2026-12-26T00:00:00.000Z","series":[{"name":"pool temp","resolution":0,"points":[{"t":"2026-12-25T12:00:00.000Z","v":76},{"t":"2026-12-26T00:00:00.000Z","v":78}]}]}"""

    private fun settingsJson() = """{"timeZone":"America/New_York","timeZoneSource":"configured","rawRetentionDays":30,"minimumRetentionDays":7,"maximumRetentionDays":365,"location":{"zipCode":"06475","placeName":"Old Saybrook, CT","latitude":41.3,"longitude":-72.3},"heatingEstimateDisplay":"remaining","heatingRules":{"pool":{"heater":8,"heatPump":3},"spa":{"heater":20,"heatPump":8}},"preheatMarginMinutes":15}"""
}
