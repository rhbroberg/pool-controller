package com.rhbroberg.poolstatus.core

import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.util.concurrent.CopyOnWriteArrayList

@RunWith(RobolectricTestRunner::class)
class ServerLogsTests {
    private lateinit var server: MockWebServer
    private val stores = mutableListOf<StatusStore>()
    private val requests = CopyOnWriteArrayList<RecordedRequest>()
    @Volatile private var failure = 0
    @Volatile private var reset = false
    @Volatile private var emptyFirst = false
    @Volatile private var size = 5
    @Volatile private var files = 5

    private fun page(ids: List<Int>, next: String? = null, follow: String = "20", reset: Boolean = false): String {
        val entries = JSONArray()
        ids.forEach {
            entries.put(JSONObject().put("id", "$it").put("timestamp", "2026-12-27T12:00:00.000Z")
                .put("level", "warn").put("message", "Pump $it"))
        }
        return JSONObject().put("entries", entries).put("next", next ?: JSONObject.NULL)
            .put("follow", follow).put("hasMore", false).put("reset", reset).toString()
    }

    private fun rotation() =
        """{"maxSizeMB":$size,"maxFiles":$files,"minimumSizeMB":1,"maximumSizeMB":100,"minimumFiles":1,"maximumFiles":20}"""

    @Before
    fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val url = request.requestUrl!!
                val path = url.encodedPath.substringAfter("/rhbroberg/pool-api/1.0.0/")
                if (path == "users/me") {
                    return MockResponse().setBody("""{"email":"owner","role":"viewer"}""")
                }
                requests.add(request)
                if (failure != 0) {
                    return MockResponse().setResponseCode(failure).setBody("""{"message":"unavailable"}""")
                }
                return when (path) {
                    "maintenance/logs" -> MockResponse().setBody(
                        when {
                            url.queryParameter("after") != null ->
                                if (reset) page(emptyList(), reset = true) else page(listOf(22, 21, 20), follow = "22")
                            url.queryParameter("before") != null -> page(listOf(10, 9))
                            emptyFirst -> page(emptyList(), next = "100")
                            else -> page(listOf(20, 19), next = "19")
                        }
                    )
                    "maintenance/logs/rotation" -> {
                        if (request.method == "PUT") {
                            val body = JSONObject(request.body.clone().readUtf8())
                            size = body.getInt("maxSizeMB")
                            files = body.getInt("maxFiles")
                        }
                        MockResponse().setBody(rotation())
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
    }

    @After
    fun tearDown() {
        stores.forEach { it.stop() }
        server.shutdown()
    }

    private fun store(role: AccountRole = AccountRole.ADMIN): StatusStore {
        val address = server.url("/").toString().trimEnd('/')
        val auth = AuthSession(StatusClient(address, token = "tok"), MemoryCredentialStore(Credentials("owner", "tok", role)))
        return StatusStore(address, auth, enableLive = false).also { stores.add(it) }
    }

    private fun logs() = requests.filter { it.requestUrl!!.encodedPath.endsWith("/maintenance/logs") }
    private fun last(name: String) = logs().last().requestUrl!!.queryParameter(name)

    @Test
    fun loadsBatchesGoesBackwardSearchesAndFilters() = runBlocking {
        val model = ServerLogsModel(store())
        model.open()
        assertEquals(listOf("20", "19"), model.entries.map { it.id })
        assertEquals(1, logs().size)
        assertEquals("50", last("limit"))
        assertFalse(model.colored)
        assertFalse(model.following)
        assertTrue(requests.all { it.getHeader("x-auth") == "tok" })

        model.loadOlder()
        assertEquals("19", last("before"))
        assertEquals(listOf("20", "19", "10", "9"), model.entries.map { it.id })
        assertNull(model.next)
        model.loadOlder()
        assertEquals(2, logs().size)

        model.changeSearch("pump + filter & heater")
        model.changeLevels(setOf("error", "warn"))
        assertEquals("pump + filter & heater", last("search"))
        assertEquals("warn,error", last("levels"))
        assertTrue(logs().last().requestUrl!!.encodedQuery!!.contains("levels=warn%2Cerror"))
        assertNull(last("before"))
        assertEquals(listOf("20", "19"), model.entries.map { it.id })
    }

    @Test
    fun continuesPastEmptyFilteredBatch() = runBlocking {
        emptyFirst = true
        val model = ServerLogsModel(store())
        model.open()
        assertTrue(model.entries.isEmpty())
        assertEquals("100", model.next)
        model.loadOlder()
        assertEquals(listOf("10", "9"), model.entries.map { it.id })
    }

    @Test
    fun followsNewEntriesAndResetsStaleCursor() = runBlocking {
        val model = ServerLogsModel(store())
        model.open()
        model.poll()
        assertEquals(1, logs().size)

        model.changeFollowing(true)
        val task = async { model.runFollowing() }
        withTimeout(5000) { while (model.followCursor != "22") delay(10) }
        assertEquals(listOf("22", "21", "20", "19"), model.entries.map { it.id })
        assertEquals("19", model.next)
        task.cancelAndJoin()

        model.loadOlder()
        assertTrue(model.following)
        assertEquals("9", model.entries.last().id)

        reset = true
        model.changeFollowing(true)
        model.poll()
        assertEquals(listOf("20", "19"), model.entries.map { it.id })
        assertEquals("20", model.followCursor)
        model.close()
        assertFalse(model.following)
        assertTrue(model.entries.isEmpty())
    }

    @Test
    fun readsValidatesAndSavesRotation() = runBlocking {
        val model = ServerLogsModel(store())
        model.open()
        assertEquals(5, model.rotation!!.maxSizeMB)
        model.sizeDraft = "0"
        assertFalse(model.rotationValid)
        model.saveRotation()
        assertNotNull(model.rotationError)
        assertTrue(requests.none { it.method == "PUT" })

        model.sizeDraft = "2"
        model.filesDraft = "3"
        assertTrue(model.rotationValid)
        assertTrue(model.reducesRetention)
        model.saveRotation()
        assertEquals(2, size)
        assertEquals(3, files)
        assertEquals(3, model.rotation!!.maxFiles)
        assertTrue(model.rotationSaved)
    }

    @Test
    fun refusesNonAdministrators() = runBlocking {
        for (role in listOf(AccountRole.USER, AccountRole.VIEWER)) {
            val store = store(role)
            val model = ServerLogsModel(store)
            model.open()
            model.reload()
            model.loadOlder()
            model.changeFollowing(true)
            model.poll()
            model.loadRotation()
            model.saveRotation()
            assertFalse(model.canView)
            assertFalse(model.following)
            assertTrue(model.entries.isEmpty())
            assertTrue(runCatching { store.serverLogs() }.exceptionOrNull() is AuthError)
            assertTrue(runCatching { store.serverLogRotation() }.exceptionOrNull() is AuthError)
            assertTrue(runCatching { store.updateServerLogRotation(1, 1) }.exceptionOrNull() is AuthError)
        }
        assertTrue(requests.isEmpty())
    }

    @Test
    fun reportsErrorsAndClearsLogsWhenAccessIsRevoked() = runBlocking {
        val model = ServerLogsModel(store())
        model.open()
        failure = 503
        model.loadOlder()
        assertEquals("Unavailable", model.error)
        assertEquals(2, model.entries.size)

        failure = 403
        model.changeFollowing(true)
        model.poll()
        assertTrue(model.entries.isEmpty())
        assertNull(model.rotation)
        assertFalse(model.following)
        assertFalse(model.canView)
    }

    @Test
    fun clearsLogsAfterSigningOut() = runBlocking {
        val store = store()
        val model = ServerLogsModel(store)
        model.open()
        store.auth.forget()
        model.loadOlder()
        assertTrue(model.entries.isEmpty())
        assertFalse(model.canView)
    }
}
