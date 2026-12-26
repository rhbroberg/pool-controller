package com.rhbroberg.poolstatus.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class ModelTests {
    @Test
    fun readingNamesFormatTemperaturesAndSalt() {
        assertEquals("78°F", ReadingName.poolTemperature.format(78.4))
        assertEquals("--°F", ReadingName.poolTemperature.format(null))
        assertEquals("3200 ppm", ReadingName.salt.format(3200.0))
        assertEquals("Spa Filter", ReadingName.spaFilter.displayName)
    }

    @Test
    fun guestLinksParseJoinAndAppUrls() {
        val https = GuestLink.parse("https://pool.example.com/join?name=sunny-otter&code=a1-b2")
        assertEquals("https://pool.example.com", https?.serverAddress)
        assertEquals("sunny-otter", https?.name)
        assertEquals("a1-b2", https?.code)

        val app = GuestLink.parse("poolstatus://join?server=https://pool.example.com&name=sunny-otter&code=xyz")
        assertEquals("sunny-otter", app?.name)
        assertEquals("xyz", app?.code)

        val used = GuestLink.parse("http://192.168.1.20:8080/join?name=sunny-otter")
        assertEquals("http://192.168.1.20:8080", used?.serverAddress)
        assertNull(used?.code)
    }

    @Test
    fun serverAddressDisplayStripsSchemeAndSlash() {
        assertEquals("192.168.1.20:3000", ServerAddress.display("http://192.168.1.20:3000/"))
        assertEquals("pool.example.com", ServerAddress.display("  https://pool.example.com  "))
    }

    @Test
    fun passwordRulesRequireLengthAndMatch() {
        assertEquals("Use at least 12 characters.", PasswordRules.problem("short", "short"))
        assertEquals("The passwords don’t match.", PasswordRules.problem("longenoughpw", "differentpw"))
        assertTrue(PasswordRules.acceptable("longenoughpw", "longenoughpw"))
        assertFalse(PasswordRules.acceptable("short", "short"))
    }

    @Test
    fun heatingEstimateSummariesMatchTheDashboard() {
        val estimate = HeatingEstimate(
            status = HeatingEstimate.Status.READY,
            body = WaterBody.SPA,
            setpoint = 102,
            minutes = 80,
            display = HeatingEstimate.Display.REMAINING,
            timeZone = "America/New_York"
        )
        assertEquals("Spa ready in 1 h 20 min", estimate.summary())
        assertTrue(estimate.isShown)
    }

    @Test
    fun accountRolesGateControlAndAdmin() {
        assertFalse(AccountRole.VIEWER.canControl)
        assertTrue(AccountRole.USER.canControl)
        assertTrue(AccountRole.ADMIN.isAdmin)
        assertEquals("Operator", AccountRole.USER.title)
    }

    @Test
    fun ipv4NetworkListsHosts() {
        val network = IPv4Network.parseCidr("192.168.1.0/24")!!
        assertEquals("192.168.1.0/24", network.toString())
        assertEquals("192.168.1.1", network.hosts.first())
        assertEquals("192.168.1.254", network.hosts.last())
        assertNull(IPv4Network.parseCidr("192.168.1.0"))
        val chosen = IPv4Network.choose(
            listOf(
                IPv4Network.Interface("utun0", IPv4Network.parse("10.8.0.2")!!, 24),
                IPv4Network.Interface("wlan0", IPv4Network.parse("192.168.1.77")!!, 24)
            )
        )
        assertEquals("192.168.1.0/24", chosen.toString())
        assertNull(IPv4Network.choose(listOf(IPv4Network.Interface("wlan0", IPv4Network.parse("169.254.1.1")!!, 16))))
    }

    @Test
    fun statusClientBuildsApiAndLiveUrls() {
        val client = StatusClient("192.168.1.20:3000")
        assertEquals(
            "http://192.168.1.20:3000/rhbroberg/pool-api/1.0.0/status",
            client.url("status")
        )
        assertTrue(client.liveUrl().startsWith("ws://192.168.1.20:3000/socket.io/"))
        val remote = StatusClient("pool.example.com")
        assertTrue(remote.url("status").startsWith("https://"))
    }

    @Test
    fun taskStatusReadsScheduledPreheat() {
        val json = """
            {"pool":{"on":true},"spaPreheat":{"on":false,"scheduled":{"readyAt":"2026-12-26T23:00:00.000Z","startAt":"2026-12-26T21:00:00.000Z","leadMinutes":120,"leadFrom":"history"}},"spaParty":{"on":false},"dark":true}
        """.trimIndent()
        val tasks = PoolJson.decodeFromString<TaskStatus>(json)
        assertTrue(tasks.pool.on)
        assertFalse(tasks.spaPreheat.on)
        assertNotNull(tasks.scheduledPreheat)
        assertTrue(tasks.dark)
        assertTrue(tasks.scheduledPreheat!!.readyText(Instant.parse("2026-12-26T18:00:00Z")).startsWith("Ready by"))
    }

    @Test
    fun heatingStatusReadsSetpoints() {
        val json = """
            {"minimum":65,"maximum":104,"setpointsReachController":true,
             "setpoints":{"pool":{"heater1":82,"heatpump":80},"spa":{"heater1":102,"heatpump":100}},
             "devices":{"heater1":{"enabled":true,"heating":true,"callingForHeat":true,"body":"pool","setpoint":82}}}
        """.trimIndent()
        val heating = PoolJson.decodeFromString<HeatingStatus>(json)
        assertEquals(82, heating.setpoint(HeatingDevice.HEATER1, WaterBody.POOL))
        assertEquals(65..104, heating.range)
        assertNotNull(heating.heating(WaterBody.POOL))
    }

    @Test
    fun signInOutcomeReadsCallback() {
        val ticket = SignInOutcome.fromCallback("poolstatus://signin?ticket=abc")
        assertTrue(ticket is SignInOutcome.Ticket)
        val pending = SignInOutcome.fromCallback("poolstatus://signin?status=pending&provider=Google")
        assertTrue(pending is SignInOutcome.Pending)
        assertNotNull(pending.message)
    }

    @Test
    fun eventPageDecodesFakeServerPayload() {
        val json = """{"events":[{"id":"e1","timestamp":"2026-12-26T12:00:00.000Z","type":"action","user":"tester","summary":"Signed in"}],"next":null}"""
        val page = PoolJson.decodeFromString<EventPage>(json)
        assertEquals("Signed in", page.events.single().summary)
        assertEquals(EventKind.ACTIONS, page.events.single().kind)
    }

    @Test
    fun eventKindsCoverServerTypes() {
        assertEquals(EventKind.EQUIPMENT, EventKind.fromServer("status"))
        assertEquals(EventKind.PROTOCOL_ERRORS, EventKind.fromServer("unrecognized"))
        assertTrue(EventKind.ACTIONS in EventLogModel().kinds)
    }

    @Test
    fun waterModeAndEquipmentCatalogMatchInstallation() {
        assertEquals(8, EquipmentControl.all.size)
        assertEquals("Auto", EquipmentControl.named(ReadingName.heater)!!.onLabel)
        assertEquals(ReadingName.spaFilter, WaterBody.SPA.pump)
        assertEquals("Spillover", WaterMode.SPILLOVER.title)
    }
}
