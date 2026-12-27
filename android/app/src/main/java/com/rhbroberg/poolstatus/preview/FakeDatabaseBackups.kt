package com.rhbroberg.poolstatus.preview

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

object FakeDatabaseBackups {
    private val backups = mutableListOf<JSONObject>()
    private var scheduled = true
    private var time = "04:00"
    private var keep = 14
    private var sequence = 0
    @Volatile var failure = 0
    @Volatile var signInRequired = false
    @Volatile var restored: String? = null

    init {
        reset()
    }

    @Synchronized
    fun reset() {
        backups.clear()
        scheduled = true
        time = "04:00"
        keep = 14
        sequence = 0
        failure = 0
        signInRequired = false
        restored = null
        add("scheduled")
        add("manual")
    }

    private fun add(kind: String): JSONObject {
        sequence++
        val date = Instant.parse("2026-12-27T09:00:00Z").plusSeconds(sequence.toLong())
        val compact = date.toString().replace("-", "").replace(":", "").removeSuffix("Z") + "000Z"
        val backup = JSONObject()
            .put("id", "pool-backup-$compact-$kind-0000000$sequence.ndjson.gz")
            .put("createdAt", date.toString())
            .put("kind", kind)
            .put("sizeBytes", 12)
        backups.add(0, backup)
        return backup
    }

    private fun reap(): JSONArray {
        val removed = JSONArray()
        while (backups.size > keep) removed.put(backups.removeAt(backups.lastIndex).getString("id"))
        return removed
    }

    private fun status(): String = JSONObject()
        .put("settings", JSONObject()
            .put("scheduled", scheduled).put("time", time).put("keep", keep)
            .put("timeZone", "America/New_York").put("minimumKeep", 1).put("maximumKeep", 365))
        .put("nextRunAt", if (scheduled) "2026-12-28T09:00:00Z" else JSONObject.NULL)
        .put("running", JSONObject.NULL)
        .put("lastError", JSONObject.NULL)
        .put("backups", JSONArray(backups))
        .toString()

    private fun error(code: Int, message: String) = code to JSONObject().put("message", message).toString()

    private fun restore(label: String): Pair<Int, String> {
        restored = label
        return 200 to JSONObject().put("restored", label).put("signInRequired", signInRequired).toString()
    }

    @Synchronized
    fun respond(method: String, path: String, body: String): Pair<Int, String> {
        if (failure != 0) return error(failure, "backup service unavailable")
        return when (method to path) {
            "GET" to "maintenance/backups" -> 200 to status()
            "POST" to "maintenance/backups" -> {
                val backup = add("manual")
                200 to JSONObject().put("backup", backup).put("removed", reap()).toString()
            }
            "PUT" to "maintenance/backups/settings" -> {
                val change = JSONObject(body)
                scheduled = change.optBoolean("scheduled", scheduled)
                time = change.optString("time", time)
                keep = change.optInt("keep", keep)
                reap()
                200 to status()
            }
            "POST" to "maintenance/backups/restore" -> {
                val id = JSONObject(body).getString("id")
                if (backups.any { it.getString("id") == id }) restore(id) else error(404, "backup not found")
            }
            "POST" to "maintenance/backups/upload" ->
                if (body == "invalid backup") error(400, "invalid database backup") else restore("uploaded:$body")
            else -> {
                if (method == "GET" && path.startsWith("maintenance/backups/") && path.endsWith("/download")) {
                    val id = path.removePrefix("maintenance/backups/").removeSuffix("/download")
                    if (backups.any { it.getString("id") == id }) 200 to "backup data\n"
                    else error(404, "backup not found")
                } else error(404, "not found")
            }
        }
    }
}
