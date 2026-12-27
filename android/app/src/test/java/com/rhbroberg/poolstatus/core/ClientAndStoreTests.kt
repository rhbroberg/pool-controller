package com.rhbroberg.poolstatus.core

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.time.Instant

@RunWith(RobolectricTestRunner::class)
class ClientAndStoreTests {
    private lateinit var server: MockWebServer
    private lateinit var client: StatusClient

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        client = StatusClient(server.url("/").toString().trimEnd('/'))
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun signInAndFetchStatusUseAuthHeader() = runTest {
        server.enqueue(MockResponse().setBody("""{"email":"owner","token":"tok","role":"admin","methods":["password"]}"""))
        val signed = client.signIn("owner", "secretsecret")
        assertEquals("owner", signed.name)
        assertEquals("/rhbroberg/pool-api/1.0.0/users/login", server.takeRequest().path)

        client.token = signed.token
        server.enqueue(MockResponse().setBody("""[{"name":"pool temp","category":"info","value":78,"timestamp":"2026-12-26T12:00:00.000Z"}]"""))
        val readings = client.fetchStatus()
        assertEquals(ReadingName.poolTemperature, readings.single().name)
        assertEquals("tok", server.takeRequest().getHeader("x-auth"))
    }

    @Test
    fun unauthorizedBecomesClientError() = runTest {
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"code":401,"message":"sign in to do that"}"""))
        try {
            client.fetchStatus()
            throw AssertionError("expected unauthorized")
        } catch (e: StatusClientError.Unauthorized) {
            assertTrue(e.message!!.contains("Sign in"))
        }
    }

    @Test
    fun tasksAndEquipmentPutsHitTheApi() = runTest {
        client.token = "tok"
        server.enqueue(MockResponse().setBody("""{"pool":{"on":true},"spaPreheat":{"on":false},"spaParty":{"on":false},"dark":false}"""))
        val tasks = client.setTask(PoolTask.POOL, true, null, "tok")
        assertTrue(tasks.pool.on)
        assertEquals("PUT", server.takeRequest().method)

        server.enqueue(MockResponse().setBody("{}"))
        client.setDevice(ReadingName.filter, true, "tok")
        assertEquals("/rhbroberg/pool-api/1.0.0/devices/filter/true", server.takeRequest().path)

        server.enqueue(MockResponse().setBody("{}"))
        client.setWaterMode(WaterMode.SPA, "tok")
        assertEquals("/rhbroberg/pool-api/1.0.0/water/mode/spa", server.takeRequest().path)
    }

    @Test
    fun eventLogPagesUntilTheEnd() = runTest {
        val model = EventLogModel()
        server.enqueue(MockResponse().setBody("""{"events":[{"id":"a","timestamp":"2026-12-26T12:03:00.000Z","type":"action","user":"owner","summary":"a"},{"id":"b","timestamp":"2026-12-26T12:02:00.000Z","type":"status","summary":"b"}],"next":"page-2"}"""))
        model.reload(client)
        assertEquals(listOf("a", "b"), model.events.map { it.id })
        assertFalse(model.reachedEnd)

        server.enqueue(MockResponse().setBody("""{"events":[{"id":"b","timestamp":"2026-12-26T12:02:00.000Z","type":"status","summary":"b"},{"id":"c","timestamp":"2026-12-26T12:01:00.000Z","type":"action","summary":"c"}],"next":null}"""))
        model.loadMore(client)
        assertEquals(listOf("a", "b", "c"), model.events.map { it.id })
        assertTrue(model.reachedEnd)
    }

    @Test
    fun siteStoreAddsRejectsDuplicatesAndRemembersSignIn() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val prefs = context.getSharedPreferences("site-store-test", Context.MODE_PRIVATE)
        prefs.edit().clear().apply()
        val sites = SiteStore(prefs)
        val home = sites.add("  Home ", " 192.168.1.20:3000 ")
        assertEquals("Home", home.name)
        try {
            sites.add("Again", "http://192.168.1.20:3000/")
            throw AssertionError("duplicate should fail")
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message!!.contains("Home"))
        }
        sites.credentialStore(home.id).save(Credentials("owner", "tok", AccountRole.ADMIN))
        sites.note(Credentials("owner", "tok", AccountRole.ADMIN), home.id)
        sites.activate(home)
        val again = SiteStore(prefs)
        assertEquals(home.id, again.activeId)
        assertEquals("owner", again.credentialStore(home.id).load()?.name)
        again.remove(again.sites.first())
        assertTrue(again.sites.isEmpty())
        assertNull(again.activeId)
    }

    @Test
    fun authSessionCommissionsDefaultAdmin() = runTest {
        server.enqueue(MockResponse().setBody("""{"email":"admin","token":"tmp","role":"admin","mustChangeCredentials":true}"""))
        val store = MemoryCredentialStore()
        val auth = AuthSession(client, store)
        auth.signIn("admin", "admin")
        assertEquals("admin", auth.commissioning?.name)
        assertNull(auth.credentials)

        server.enqueue(MockResponse().setBody("""{"email":"rick","token":"new","role":"admin","methods":["password"]}"""))
        auth.commission("rick", "longenoughpw")
        assertEquals("rick", auth.credentials?.name)
        assertEquals("new", store.load()?.token)
    }

    @Test
    fun statusStoreRefreshMarksConnected() = runTest {
        val creds = MemoryCredentialStore(Credentials("owner", "tok", AccountRole.ADMIN))
        val auth = AuthSession(client, creds)
        client.token = "tok"
        val statusStore = StatusStore(client.serverAddress, auth, client.http, enableLive = false)
        server.enqueue(MockResponse().setBody("""{"minimum":65,"maximum":104,"setpointsReachController":true,"setpoints":{},"devices":{}}"""))
        server.enqueue(MockResponse().setBody("""{"configured":false,"stale":false}"""))
        server.enqueue(MockResponse().setBody("""{"pool":{"on":false},"spaPreheat":{"on":false},"spaParty":{"on":false}}"""))
        server.enqueue(MockResponse().setBody("""{"setpoint":70,"minimum":0,"maximum":100,"step":5,"reachesController":true}"""))
        server.enqueue(MockResponse().setBody("""[{"name":"pool temp","category":"info","value":78,"timestamp":"2026-12-26T12:00:00.000Z"},{"name":"filter","category":"status","value":1,"timestamp":"2026-12-26T12:00:00.000Z"}]"""))
        statusStore.refresh()
        assertEquals(Connection.CONNECTED, statusStore.state.value.connection)
        assertEquals(2, statusStore.state.value.readings.size)
        assertTrue(statusStore.state.value.pumpRunning(WaterBody.POOL))
    }

    @Test
    fun historyAndAvailabilityDecode() = runTest {
        server.enqueue(MockResponse().setBody("""{"from":"2026-12-25T00:00:00.000Z","to":"2026-12-26T00:00:00.000Z","series":[{"name":"pool temp","points":[{"t":"2026-12-25T12:00:00.000Z","v":76}]}]}"""))
        val history = client.fetchHistory(listOf(ReadingName.poolTemperature), Instant.parse("2026-12-25T00:00:00Z"), Instant.parse("2026-12-26T00:00:00Z"))
        assertEquals(76.0, history.series.single().points.single().value)

        server.enqueue(MockResponse().setBody("""{"timeZone":"America/New_York","days":[{"date":"2026-12-26","readings":4}]}"""))
        val availability = client.fetchAvailability(Instant.parse("2026-12-01T00:00:00Z"), Instant.parse("2026-12-26T00:00:00Z"))
        assertEquals(4, availability.days.single().readings)
    }

    @Test
    fun networkScannerFindsAPoolServer() = runTest {
        server.enqueue(MockResponse().setBody("""{"passwordSignIn":true,"providers":[]}"""))
        val scanner = NetworkScanner()
        val network = IPv4Network(IPv4Network.parse("127.0.0.1")!!, 32)
        scanner.scan(network, server.port, 1500)
        assertEquals(1, scanner.found.size)
        assertEquals(server.port, scanner.found.single().port)
    }

    @Test
    fun weatherSummaryHidesRainBelowThirty() {
        val report = WeatherReport(
            configured = true,
            location = WeatherReport.Place("06475", "Old Saybrook, CT"),
            today = WeatherReport.Day("2026-12-26", 42.0, 28.0, 10.0, condition = "partly-cloudy"),
            stale = false
        )
        assertEquals("Partly Cloudy", report.summary?.title)
        assertNull(report.summary?.rainChance)
    }

    @Test
    fun panelKeysAndHeatingRulesDescribeTheController() {
        assertEquals("Menu", PanelKey.MENU.label)
        val rules = HeatingRules(HeatingRules.Rule(8.0, 3.0), HeatingRules.Rule(20.0, 8.0))
        assertEquals(8.0, rules.rate(HeatingDevice.HEATER1, WaterBody.POOL), 0.0)
        val basis = HeatingRules.basis(HeatingDevice.HEATER1, WaterBody.POOL, null)
        assertTrue(basis is HeatingRules.Basis.Rule)
    }
}
