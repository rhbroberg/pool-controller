package com.rhbroberg.poolstatus.core

import android.os.Looper
import com.rhbroberg.poolstatus.ui.ChlorinatorSaves
import com.rhbroberg.poolstatus.ui.SetpointSaves
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
class ChlorinatorTests {
    private lateinit var server: MockWebServer
    private val stores = mutableListOf<StatusStore>()
    private val writes = CopyOnWriteArrayList<Int>()
    private val authHeaders = CopyOnWriteArrayList<String>()
    private val liveScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile private var value: Int? = 70
    @Volatile private var available = true
    @Volatile private var writeCode = 200
    @Volatile private var gate: CountDownLatch? = null
    @Volatile private var socket: WebSocket? = null

    private fun json(percent: Int? = value) =
        """{"setpoint":$percent,"minimum":0,"maximum":100,"step":5,"reachesController":true}"""

    @Before
    fun setUp() {
        SetpointSaves.error.value = null
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                if (path.startsWith("/socket.io/")) {
                    return MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            webSocket.send("0{}")
                        }
                        override fun onMessage(webSocket: WebSocket, text: String) {
                            if (text.startsWith("40")) {
                                socket = webSocket
                                webSocket.send("40{}")
                            }
                        }
                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(1000, null)
                        }
                    })
                }
                val endpoint = path.substringAfter("/rhbroberg/pool-api/1.0.0/")
                return when {
                    endpoint == "chlorinator" ->
                        if (available) MockResponse().setBody(json())
                        else MockResponse().setResponseCode(404).setBody("""{"code":404,"message":"not found"}""")
                    endpoint.startsWith("chlorinator/setpoint/") && request.method == "PUT" -> {
                        val percent = endpoint.substringAfterLast('/').toInt()
                        writes.add(percent)
                        authHeaders.add(request.getHeader("x-auth").orEmpty())
                        gate?.await(10, TimeUnit.SECONDS)
                        if (writeCode == 200) {
                            value = percent
                            MockResponse().setBody(json())
                        } else {
                            MockResponse().setResponseCode(writeCode)
                                .setBody("""{"code":$writeCode,"message":"panel silent"}""")
                        }
                    }
                    endpoint == "status" -> MockResponse().setBody("[]")
                    endpoint == "users/me" -> MockResponse().setBody("""{"email":"owner","role":"viewer"}""")
                    else -> MockResponse().setResponseCode(404).setBody("""{"code":404,"message":"not found"}""")
                }
            }
        }
        server.start()
    }

    @After
    fun tearDown() {
        gate?.countDown()
        waitUntil { stores.all { ChlorinatorSaves.pending(it) == null } }
        stores.forEach { it.stop() }
        liveScope.cancel()
        server.shutdown()
        SetpointSaves.error.value = null
    }

    private fun store(role: AccountRole = AccountRole.ADMIN, live: Boolean = false): StatusStore {
        val address = server.url("/").toString().trimEnd('/')
        val auth = AuthSession(StatusClient(address, token = "tok"), MemoryCredentialStore(Credentials("owner", "tok", role)))
        return StatusStore(address, auth, enableLive = live).also { stores.add(it) }
    }

    private fun waitUntil(condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 10_000
        while (true) {
            shadowOf(Looper.getMainLooper()).idle()
            if (condition()) return
            if (System.currentTimeMillis() > deadline) fail("timed out waiting for the chlorinator")
            Thread.sleep(10)
        }
    }

    private fun saved(store: StatusStore) = waitUntil { ChlorinatorSaves.pending(store) == null }

    @Test
    fun clientReadsAndWritesBoundaryValues() = runBlocking {
        val client = store().client
        assertEquals(ChlorinatorStatus(70, 0, 100, 5, true), client.fetchChlorinator())
        for (percent in listOf(0, 100)) {
            assertEquals(percent, client.setChlorinator(percent, "tok").setpoint)
        }
        assertEquals(listOf(0, 100), writes.toList())
        assertEquals(listOf("tok", "tok"), authHeaders.toList())
        value = null
        assertNull(client.fetchChlorinator().setpoint)
    }

    @Test
    fun refreshLoadsTheValueAndSupportsOlderServers() = runBlocking {
        val store = store()
        store.refresh()
        assertEquals(70, store.state.value.chlorinator?.setpoint)
        assertTrue(writes.isEmpty())

        store.setChlorinator(35)
        assertEquals(35, store.state.value.chlorinator?.setpoint)

        available = false
        store.refresh()
        assertEquals(Connection.CONNECTED, store.state.value.connection)
        assertNull(store.state.value.chlorinator)
    }

    @Test
    fun liveUpdatesChangeTheValueAndIgnoreMalformedEvents() {
        val store = store(live = true)
        store.start(liveScope, 15)
        waitUntil { socket != null && store.state.value.isLive && store.state.value.connection == Connection.CONNECTED }
        // Let the initial refresh finish before sending live changes.
        waitUntil { !store.state.value.isLoading && store.state.value.lastRefresh != null }

        socket!!.send("""42["chlorinator",${json(45)}]""")
        waitUntil { store.state.value.chlorinator?.setpoint == 45 }
        socket!!.send("""42["chlorinator",{"setpoint":"invalid"}]""")
        socket!!.send("""42["tasks",{"pool":{"on":true},"spaPreheat":{"on":false},"spaParty":{"on":false}}]""")
        waitUntil { store.state.value.tasks?.pool?.on == true }
        assertEquals(45, store.state.value.chlorinator?.setpoint)

        socket!!.send("""42["chlorinator",${json(null)}]""")
        waitUntil { store.state.value.chlorinator != null && store.state.value.chlorinator?.setpoint == null }
        assertTrue(writes.isEmpty())
    }

    @Test
    fun savesOnlyChangedValuesFromAuthorizedAccounts() = runBlocking {
        val admin = store()
        admin.refresh()
        ChlorinatorSaves.submit(admin, 70, "tok")
        ChlorinatorSaves.submit(admin, 50, null)
        ChlorinatorSaves.submit(admin, 50, "another-token")
        assertNull(ChlorinatorSaves.pending(admin))
        for (role in listOf(AccountRole.VIEWER, AccountRole.USER)) {
            val reader = store(role)
            reader.refresh()
            assertEquals(70, reader.state.value.chlorinator?.setpoint)
            ChlorinatorSaves.submit(reader, 50, "tok")
            assertNull(ChlorinatorSaves.pending(reader))
            try {
                reader.setChlorinator(50)
                fail("expected $role to be refused")
            } catch (_: AuthError) {
                assertEquals(70, reader.state.value.chlorinator?.setpoint)
            }
        }
        assertTrue(writes.isEmpty())

        ChlorinatorSaves.submit(admin, 0, "tok")
        saved(admin)
        assertEquals(listOf(0), writes.toList())
        assertEquals(0, ChlorinatorSaves.value(admin))
    }

    @Test
    fun serializesWritesAndKeepsOnlyTheLatestQueuedValue() = runBlocking {
        val store = store()
        store.refresh()
        gate = CountDownLatch(1)
        ChlorinatorSaves.submit(store, 75, "tok")
        waitUntil { writes.size == 1 }
        ChlorinatorSaves.submit(store, 80, "tok")
        ChlorinatorSaves.submit(store, 85, "tok")
        assertEquals(85, ChlorinatorSaves.value(store))
        assertEquals(listOf(75), writes.toList())

        gate!!.countDown()
        saved(store)
        assertEquals(listOf(75, 85), writes.toList())
        assertEquals(85, store.state.value.chlorinator?.setpoint)
    }

    @Test
    fun dropsQueuedWritesAfterSigningOut() = runBlocking {
        val store = store()
        store.refresh()
        gate = CountDownLatch(1)
        ChlorinatorSaves.submit(store, 75, "tok")
        waitUntil { writes.size == 1 }
        ChlorinatorSaves.submit(store, 80, "tok")
        store.auth.forget()
        gate!!.countDown()
        saved(store)
        assertEquals(listOf(75), writes.toList())
    }

    @Test
    fun failedSaveRestoresTheServerValueAndReportsTheError() = runBlocking {
        val store = store()
        store.refresh()
        writeCode = 503
        ChlorinatorSaves.submit(store, 50, "tok")
        saved(store)
        assertEquals("Panel silent", SetpointSaves.error.value)
        assertEquals(70, ChlorinatorSaves.value(store))

        writeCode = 200
        SetpointSaves.error.value = null
        ChlorinatorSaves.submit(store, 55, "tok")
        saved(store)
        assertEquals(55, ChlorinatorSaves.value(store))
        assertNull(SetpointSaves.error.value)
    }

    @Test
    fun forbiddenAndExpiredWritesUpdateTheAccount() = runBlocking {
        val store = store()
        store.refresh()
        writeCode = 403
        try {
            store.setChlorinator(50)
            fail("expected forbidden")
        } catch (_: AuthError) {
            assertFalse(store.auth.canControl)
        }

        writeCode = 401
        val anotherAdmin = store()
        anotherAdmin.refresh()
        try {
            anotherAdmin.setChlorinator(50)
            fail("expected unauthorized")
        } catch (_: AuthError) {
            assertNull(anotherAdmin.auth.credentials)
        }
        assertEquals(70, store.state.value.chlorinator?.setpoint)
    }
}
