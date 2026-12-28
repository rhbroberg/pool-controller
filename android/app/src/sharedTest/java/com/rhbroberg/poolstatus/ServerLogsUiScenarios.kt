package com.rhbroberg.poolstatus

import android.content.Context
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.core.app.ApplicationProvider
import com.rhbroberg.poolstatus.core.*
import com.rhbroberg.poolstatus.preview.FakePoolServer
import com.rhbroberg.poolstatus.preview.FakeServerLogs
import com.rhbroberg.poolstatus.ui.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

abstract class ServerLogsUiScenarios {
    abstract val compose: ComposeContentTestRule
    private var session: SiteSession? = null

    private fun start(role: AccountRole = AccountRole.ADMIN, route: String = "maintenance") {
        FakeServerLogs.reset()
        val app = ApplicationProvider.getApplicationContext<PoolStatusApp>()
        val prefs = app.getSharedPreferences("ServerLogsUiTests", Context.MODE_PRIVATE)
        prefs.edit().clear().commit()
        val sites = SiteStore(prefs)
        val site = sites.add("Home", "home.test:3000")
        val name = when (role) {
            AccountRole.ADMIN -> "tester"
            AccountRole.USER -> "guest"
            AccountRole.VIEWER -> "viewer"
        }
        val credentials = Credentials(name, FakePoolServer.token(name), role)
        sites.credentialStore(site.id).save(credentials)
        sites.note(credentials, site.id)
        sites.activate(site)
        val http = FakePoolServer.client()
        val created = SiteSession(app, sites, http) { selected ->
            val store = sites.credentialStore(selected.id)
            StatusStore(selected.address, AuthSession(StatusClient(selected.address, http, credentials.token), store),
                http, enableLive = false)
        }
        session = created
        compose.setContent {
            PoolTheme {
                val nav = rememberNavController()
                NavHost(navController = nav, startDestination = route) {
                    composable("maintenance") { MaintenanceScreen(created, nav) }
                    composable("maintenance/logs") { ServerLogsScreen(created, nav) }
                }
            }
        }
    }

    @After
    fun closeSession() {
        session?.store?.stop()
        FakeServerLogs.reset()
    }

    private fun logMatcher(text: String) =
        if (Regex("(Pump cycle|New server log|Heater failure) \\d+").matches(text)) hasText(" $text", substring = true)
        else hasText(text)

    private fun exists(text: String) = compose.onAllNodes(logMatcher(text)).fetchSemanticsNodes().isNotEmpty()

    private fun waitText(text: String) {
        compose.waitUntil(10_000) { exists(text) }
    }

    private fun waitGone(text: String) {
        compose.waitUntil(10_000) { !exists(text) }
    }

    private fun openLogs() {
        start()
        compose.onNodeWithText("Server Logs").performScrollTo().performClick()
        waitText("Pump cycle 119")
    }

    private fun levelState(id: Int): String =
        compose.onNodeWithTag("server-log-level-$id", useUnmergedTree = true)
            .fetchSemanticsNode().config[SemanticsProperties.StateDescription]

    @Test
    fun adminBrowsesSearchesFiltersColorsAndFollows() {
        openLogs()
        compose.onNodeWithTag("server-logs-colors").assertIsOff()
        compose.onNodeWithTag("server-logs-follow").assertIsOff()
        assertEquals("Plain", levelState(120))

        compose.onNodeWithTag("server-logs-colors").performClick().assertIsOn()
        assertEquals("Color coded", levelState(120))
        compose.onNodeWithTag("server-logs-colors").performClick().assertIsOff()
        assertEquals("Plain", levelState(120))

        compose.onNodeWithTag("server-logs-follow").performClick().assertIsOn()
        waitText("New server log 121")
        compose.onNodeWithTag("server-logs-follow").performClick().assertIsOff()

        // scrolling to the end of the first batch retrieves the next one
        compose.onNodeWithTag("server-logs-list").performScrollToIndex(50)
        compose.waitUntil(10_000) {
            runCatching {
                compose.onNodeWithTag("server-logs-list").performScrollToNode(logMatcher("Pump cycle 69"))
            }.isSuccess
        }
        compose.onNode(logMatcher("Pump cycle 69")).assertExists()

        compose.onNodeWithTag("server-logs-list").performScrollToIndex(0)
        compose.onNodeWithTag("server-logs-search").performTextReplacement("Heater")
        waitGone("Pump cycle 119")
        waitText("Heater failure 120")

        compose.onNodeWithTag("server-logs-search").performTextReplacement("")
        waitText("Pump cycle 119")

        compose.onNode(hasText("ERROR") and hasClickAction()).performScrollTo().performClick().assertIsSelected()
        waitGone("Pump cycle 119")
        waitText("Heater failure 120")
        compose.onNodeWithText("All Levels").performScrollTo().performClick()
        waitText("Pump cycle 119")

        compose.onNodeWithContentDescription("Back").performClick()
        waitText("Server Maintenance")
    }

    @Test
    fun adminValidatesAndSavesRotation() {
        openLogs()
        compose.onNodeWithText("Log Rotation").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("server-logs-size").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Save Rotation").assertDoesNotExist()
        compose.onNodeWithTag("server-logs-size").performTextReplacement("0")
        compose.onNodeWithText("Done").performClick()
        waitText("Enter a size from 1 to 100 MB and 1 to 20 log files.")
        compose.onNodeWithTag("server-logs-size").performTextReplacement("2")
        compose.onNodeWithTag("server-logs-files").performTextReplacement("3")
        compose.onNodeWithText("Done").performClick()
        waitText("Keep fewer log files?")
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithTag("server-logs-files").assertTextContains("3")

        compose.onNodeWithText("Done").performClick()
        compose.onNodeWithText("Save").performClick()
        waitGone("Done")

        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithText("Server Logs").performScrollTo().performClick()
        waitText("Pump cycle 119")
        compose.onNodeWithText("Log Rotation").performClick()
        compose.onNodeWithTag("server-logs-size").assertTextContains("2")
        compose.onNodeWithTag("server-logs-files").assertTextContains("3")
    }

    @Test
    fun viewerCannotSeeServerLogsInMaintenance() {
        start(AccountRole.VIEWER)
        compose.onNodeWithText("Server Maintenance").assertExists()
        compose.onAllNodesWithText("Server Logs").assertCountEquals(0)
    }

    @Test
    fun operatorCannotOpenServerLogsDirectly() {
        start(AccountRole.USER, "maintenance/logs")
        waitText("Administrator Access Required")
        compose.onAllNodes(logMatcher("Pump cycle 119")).assertCountEquals(0)
        compose.onAllNodesWithText("Log Rotation").assertCountEquals(0)
    }

    @Test
    fun removesLogsWhenTheAdminSignsOut() {
        openLogs()
        compose.runOnUiThread { session!!.store!!.auth.forget() }
        waitText("Administrator Access Required")
        compose.onAllNodes(logMatcher("Pump cycle 119")).assertCountEquals(0)
    }
}
