package com.rhbroberg.poolstatus.preview

import okhttp3.HttpUrl
import org.json.JSONArray
import org.json.JSONObject

object FakeServerLogs {
    private var size = 5
    private var files = 5
    private var latest = 120

    @Synchronized
    fun reset() {
        size = 5
        files = 5
        latest = 120
    }

    @Synchronized
    fun respond(method: String, path: String, url: HttpUrl, body: String): Pair<Int, String> {
        if (path == "maintenance/logs/rotation") {
            if (method == "PUT") {
                val change = JSONObject(body)
                size = change.optInt("maxSizeMB", size)
                files = change.optInt("maxFiles", files)
            }
            return 200 to JSONObject()
                .put("maxSizeMB", size).put("maxFiles", files)
                .put("minimumSizeMB", 1).put("maximumSizeMB", 100)
                .put("minimumFiles", 1).put("maximumFiles", 20).toString()
        }
        val limit = url.queryParameter("limit")?.toIntOrNull() ?: 50
        val search = url.queryParameter("search").orEmpty().lowercase()
        val levels = url.queryParameter("levels")?.split(",")?.filter { it.isNotEmpty() }.orEmpty()
        fun entry(id: Int): JSONObject {
            val error = id <= 120 && id % 10 == 0
            val message = when {
                id > 120 -> "New server log $id"
                error -> "Heater failure $id"
                else -> "Pump cycle $id"
            }
            return JSONObject().put("id", id.toString()).put("timestamp", "2026-12-27T12:00:00.000Z")
                .put("level", if (error) "error" else "info").put("message", message)
        }
        fun matches(id: Int): Boolean {
            val item = entry(id)
            return item.getString("message").lowercase().contains(search) &&
                (levels.isEmpty() || item.getString("level") in levels)
        }
        val after = url.queryParameter("after")?.toIntOrNull()
        val page: List<Int>
        var next: Any = JSONObject.NULL
        if (after != null) {
            if (latest == 120) latest++
            page = (latest downTo 1).filter { it > after && matches(it) }
        } else {
            val before = url.queryParameter("before")?.toIntOrNull() ?: (latest + 1)
            val found = (latest downTo 1).filter { it < before && matches(it) }
            page = found.take(limit)
            if (found.size > limit) next = page.last().toString()
        }
        return 200 to JSONObject()
            .put("entries", JSONArray(page.map(::entry)))
            .put("next", next).put("follow", latest.toString())
            .put("hasMore", false).put("reset", false).toString()
    }
}
