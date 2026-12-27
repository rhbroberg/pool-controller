package com.rhbroberg.poolstatus

import android.content.Context
import android.net.Uri
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.core.app.ApplicationProvider
import com.rhbroberg.poolstatus.core.*
import com.rhbroberg.poolstatus.preview.FakeDatabaseBackups
import com.rhbroberg.poolstatus.preview.FakePoolServer
import com.rhbroberg.poolstatus.ui.*
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.io.File

abstract class DatabaseBackupsUiScenarios {
    abstract val compose: ComposeContentTestRule
    private var session: SiteSession? = null
    private val files = mutableListOf<File>()
    private var chosenFile: File? = null
    private var downloadFile: File? = null
    private var downloadName: String? = null

    private fun temp(name: String, content: String = ""): File {
        val app = ApplicationProvider.getApplicationContext<Context>()
        val directory = File(app.cacheDir, "backup-ui-${System.nanoTime()}").apply { mkdirs() }
        return File(directory, name).apply {
            writeText(content)
            files.add(this)
        }
    }

    private fun start(role: AccountRole = AccountRole.ADMIN, route: String = "maintenance") {
        FakeDatabaseBackups.reset()
        val app = ApplicationProvider.getApplicationContext<PoolStatusApp>()
        val prefs = app.getSharedPreferences("DatabaseBackupsUiTests", Context.MODE_PRIVATE)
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
        val pickers = DatabaseBackupPickers(
            choose = { chosenFile?.let(Uri::fromFile) },
            create = {
                downloadName = it
                downloadFile?.let(Uri::fromFile)
            }
        )
        compose.setContent {
            CompositionLocalProvider(LocalDatabaseBackupPickers provides pickers) {
                PoolTheme {
                    val nav = rememberNavController()
                    NavHost(navController = nav, startDestination = route) {
                        composable("maintenance") { MaintenanceScreen(created, nav) }
                        composable("maintenance/backups") { DatabaseBackupsScreen(created, nav) }
                    }
                }
            }
        }
    }

    @After
    fun closeSession() {
        session?.store?.stop()
        files.forEach { it.parentFile?.deleteRecursively() }
        FakeDatabaseBackups.reset()
    }

    private fun exists(text: String) = compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()

    private fun waitText(text: String) {
        try {
            compose.waitUntil(10_000) { exists(text) }
        } catch (e: ComposeTimeoutException) {
            throw AssertionError("Waiting for \"$text\"\n" + compose.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes().joinToString("\n") { root ->
                compose.onAllNodes(SemanticsMatcher("any") { true }, useUnmergedTree = true)
                    .fetchSemanticsNodes().joinToString("\n") { it.config.toString() }
            }, e)
        }
    }

    private fun waitGone(text: String) {
        compose.waitUntil(10_000) { !exists(text) }
    }

    private fun openBackups() {
        start()
        compose.onNodeWithText("Database Backups").performScrollTo().performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("database-backup-now").fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun node(tag: String): SemanticsNodeInteraction {
        compose.onNodeWithTag("database-backups-list").performScrollToNode(hasTestTag(tag))
        return compose.onNodeWithTag(tag)
    }

    private fun backups() =
        JSONObject(FakeDatabaseBackups.respond("GET", "maintenance/backups", "").second).getJSONArray("backups")

    @Test
    fun adminCreatesBackupAndRestoresSelectedServerBackup() {
        openBackups()
        node("database-backup-now").performClick()
        waitText("Backup created.")
        assertEquals(3, backups().length())

        val older = backups().getJSONObject(2).getString("id")
        node("database-restore-backup").performClick()
        compose.onNodeWithTag("database-choice-$older").performClick()
        node("database-restore-now").performClick()
        waitText("Restore the database?")
        compose.onNodeWithText("Cancel").performClick()
        assertNull(FakeDatabaseBackups.restored)

        node("database-restore-now").performClick()
        compose.onNodeWithTag("database-restore-confirm").performClick()
        waitText("Database restored.")
        assertEquals(older, FakeDatabaseBackups.restored)

        compose.onNodeWithContentDescription("Back").performClick()
        waitText("Server Maintenance")
    }

    @Test
    fun adminRestoresFileFromDeviceAndSeesInvalidFileError() {
        openBackups()
        compose.onNodeWithTag("database-backups-list").performScrollToNode(hasText("On This Device"))
        compose.onNodeWithText("On This Device").performClick()
        node("database-restore-now").assertIsNotEnabled()

        node("database-restore-file").performClick()
        node("database-restore-now").assertIsNotEnabled()

        chosenFile = temp("invalid.ndjson.gz", "invalid backup")
        node("database-restore-file").performClick()
        waitText("invalid.ndjson.gz")
        node("database-restore-now").performClick()
        compose.onNodeWithTag("database-restore-confirm").performClick()
        waitText("Invalid database backup")
        assertNull(FakeDatabaseBackups.restored)

        chosenFile = temp("phone-backup.ndjson.gz", "phone backup")
        node("database-restore-file").performClick()
        waitText("phone-backup.ndjson.gz")
        node("database-restore-now").performClick()
        compose.onNodeWithTag("database-restore-confirm").performClick()
        waitText("Database restored.")
        assertEquals("uploaded:phone backup", FakeDatabaseBackups.restored)
    }

    @Test
    fun adminChangesScheduleAndConfirmsRetention() {
        openBackups()
        node("database-backup-scheduled").assertIsOn()
        node("database-backup-time").assertTextContains("04:00")
        node("database-backup-keep").assertTextContains("14")

        node("database-backup-keep").performTextReplacement("0")
        node("database-backup-save").assertIsNotEnabled()
        node("database-backup-time").performTextReplacement("02:30")
        node("database-backup-keep").performTextReplacement("1")
        node("database-backup-save").performClick()
        waitText("Keep fewer backups?")
        compose.onNodeWithText("Cancel").performClick()
        assertEquals(2, backups().length())

        node("database-backup-save").performClick()
        compose.onNodeWithText("Save").performClick()
        waitText("Backup settings saved.")
        assertEquals(1, backups().length())
        node("database-backup-time").assertTextContains("02:30")

        node("database-backup-scheduled").performClick().assertIsOff()
        node("database-backup-save").performClick()
        compose.waitUntil(10_000) {
            !JSONObject(FakeDatabaseBackups.respond("GET", "maintenance/backups", "").second)
                .getJSONObject("settings").getBoolean("scheduled")
        }
        compose.onNodeWithTag("database-backups-list").performScrollToNode(hasText("Next Backup: Off"))
        compose.onNodeWithText("Next Backup: Off").assertExists()
    }

    @Test
    fun adminDownloadsBackupToDevice() {
        openBackups()
        val id = backups().getJSONObject(0).getString("id")
        downloadFile = temp("download.ndjson.gz")
        node("database-download-$id").performClick()
        waitText("Backup saved to this device.")
        assertEquals(id, downloadName)
        assertEquals("backup data\n", downloadFile!!.readText())
    }

    @Test
    fun showsErrorAndRetriesLoading() {
        openBackups()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Loading…").fetchSemanticsNodes().isEmpty()
        }
        compose.waitForIdle()
        FakeDatabaseBackups.failure = 503
        compose.onNodeWithContentDescription("Refresh").performClick()
        waitText("Backup service unavailable")
        FakeDatabaseBackups.failure = 0
        compose.onNodeWithContentDescription("Refresh").performClick()
        waitGone("Backup service unavailable")

        compose.onNodeWithContentDescription("Back").performClick()
        waitText("Server Maintenance")
        FakeDatabaseBackups.failure = 503
        compose.onNodeWithText("Database Backups").performScrollTo().performClick()
        waitText("Retry")
        FakeDatabaseBackups.failure = 0
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("database-backup-now").fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun signsOutWhenRestoredBackupRequiresIt() {
        openBackups()
        FakeDatabaseBackups.signInRequired = true
        node("database-restore-now").performClick()
        compose.onNodeWithTag("database-restore-confirm").performClick()
        waitText("Database Restored")
        assertNull(session!!.store!!.auth.credentials)
        compose.onAllNodesWithTag("database-backup-now").assertCountEquals(0)
    }

    @Test
    fun viewerCannotSeeDatabaseBackupsInMaintenance() {
        start(AccountRole.VIEWER)
        compose.onNodeWithText("Server Maintenance").assertExists()
        compose.onAllNodesWithText("Database Backups").assertCountEquals(0)
    }

    @Test
    fun operatorCannotSeeDatabaseBackupsInMaintenance() {
        start(AccountRole.USER)
        compose.onNodeWithText("Server Maintenance").assertExists()
        compose.onAllNodesWithText("Database Backups").assertCountEquals(0)
    }

    @Test
    fun operatorCannotOpenDatabaseBackupsDirectly() {
        start(AccountRole.USER, "maintenance/backups")
        waitText("Administrator Access Required")
        compose.onAllNodesWithTag("database-backup-now").assertCountEquals(0)
    }

    @Test
    fun removesBackupsWhenTheAdminSignsOut() {
        openBackups()
        compose.runOnUiThread { session!!.store!!.auth.forget() }
        waitText("Administrator Access Required")
        compose.onAllNodesWithTag("database-backup-now").assertCountEquals(0)
    }
}
