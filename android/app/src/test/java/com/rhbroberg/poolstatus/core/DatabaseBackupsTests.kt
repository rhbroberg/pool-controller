package com.rhbroberg.poolstatus.core

import com.rhbroberg.poolstatus.preview.FakeDatabaseBackups
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList

@RunWith(RobolectricTestRunner::class)
class DatabaseBackupsTests {
    private lateinit var server: MockWebServer
    private val stores = mutableListOf<StatusStore>()
    private val requests = CopyOnWriteArrayList<RecordedRequest>()

    @Before
    fun setUp() {
        FakeDatabaseBackups.reset()
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath.substringAfter("/rhbroberg/pool-api/1.0.0/")
                if (path == "users/me") return MockResponse().setBody("""{"email":"owner","role":"viewer"}""")
                if (!path.startsWith("maintenance/backups")) return MockResponse().setResponseCode(404)
                requests.add(request)
                if (path == "maintenance/backups/upload") {
                    val bytes = request.body.clone().readByteArray()
                    if (bytes.isNotEmpty() && bytes[0] == 0x1f.toByte()) {
                        return MockResponse().setBody("""{"restored":"uploaded backup","signInRequired":false}""")
                    }
                }
                val (code, body) = FakeDatabaseBackups.respond(request.method!!, path, request.body.clone().readUtf8())
                return MockResponse().setResponseCode(code).setBody(body)
            }
        }
        server.start()
    }

    @After
    fun tearDown() {
        stores.forEach { it.stop() }
        server.shutdown()
        FakeDatabaseBackups.reset()
    }

    private fun store(role: AccountRole = AccountRole.ADMIN): StatusStore {
        val address = server.url("/").toString().trimEnd('/')
        val auth = AuthSession(StatusClient(address, token = "tok"), MemoryCredentialStore(Credentials("owner", "tok", role)))
        return StatusStore(address, auth, enableLive = false).also { stores.add(it) }
    }

    private fun file(text: String) = DatabaseBackupFile("local.ndjson.gz") { ByteArrayInputStream(text.toByteArray()) }
    private fun writes() = requests.filter { it.method != "GET" }

    @Test
    fun loadsCreatesAndDownloadsBackups() = runBlocking {
        val model = DatabaseBackupsModel(store())
        model.open()
        assertEquals(2, model.status!!.backups.size)
        assertTrue(model.scheduled)
        assertEquals("04:00", model.time)
        assertEquals("14", model.keep)
        assertEquals(model.status!!.backups.first().id, model.selectedID)

        model.backupNow()
        assertEquals("Backup created.", model.message)
        assertEquals(3, model.status!!.backups.size)
        assertEquals("manual", model.selectedBackup!!.kind)

        val output = ByteArrayOutputStream()
        val backup = model.status!!.backups.last()
        model.download(backup) { output }
        assertEquals("backup data\n", output.toString("UTF-8"))
        assertEquals("Backup saved to this device.", model.message)
        assertTrue(requests.last().path!!.endsWith("/maintenance/backups/${backup.id}/download"))
        assertTrue(requests.all { it.getHeader("x-auth") == "tok" })
    }

    @Test
    fun restoresSelectedServerBackup() = runBlocking {
        val model = DatabaseBackupsModel(store())
        model.open()
        val older = model.status!!.backups.last()
        model.selectedID = older.id
        model.restoreNow()
        assertEquals(older.id, FakeDatabaseBackups.restored)
        assertEquals(older.id, JSONObject(writes().single().body.clone().readUtf8()).getString("id"))
        assertEquals("Database restored.", model.message)
    }

    @Test
    fun uploadsBinaryFileAndSignsOutWhenRequired() = runBlocking {
        val store = store()
        val model = DatabaseBackupsModel(store)
        model.open()
        val bytes = byteArrayOf(0x1f, 0x8b.toByte(), 0, 0xff.toByte(), 10)
        model.selectFile(DatabaseBackupFile("binary.ndjson.gz", bytes.size.toLong()) { ByteArrayInputStream(bytes) })
        assertEquals(DatabaseRestoreSource.FILE, model.source)
        model.restoreNow()
        val upload = writes().single()
        assertEquals("application/octet-stream", upload.getHeader("Content-Type"))
        assertEquals("5", upload.getHeader("Content-Length"))
        assertArrayEquals(bytes, upload.body.clone().readByteArray())
        assertEquals("Database restored.", model.message)
        assertNull(model.localFile)

        FakeDatabaseBackups.signInRequired = true
        model.source = DatabaseRestoreSource.SERVER
        model.restoreNow()
        assertTrue(model.restoredAndSignedOut)
        assertNull(store.auth.credentials)
        assertNull(model.status)
        model.open()
        assertTrue(model.restoredAndSignedOut)
    }

    @Test
    fun rejectsEmptyFilesAndReportsInvalidRestores() = runBlocking {
        val model = DatabaseBackupsModel(store())
        model.open()
        model.source = DatabaseRestoreSource.FILE
        assertFalse(model.canRestore)
        model.restoreNow()
        assertTrue(writes().isEmpty())

        model.selectFile(file(""))
        assertEquals("The selected backup file is empty.", model.error)
        assertNull(model.localFile)

        model.selectFile(DatabaseBackupFile("unreadable") { throw IOException("cannot read") })
        assertEquals("Cannot read", model.error?.replaceFirstChar { it.uppercase() })

        model.selectFile(file("invalid backup"))
        model.restoreNow()
        assertEquals("Invalid database backup", model.error)
        assertNull(FakeDatabaseBackups.restored)
        assertNotNull(model.localFile)
        assertNull(model.working)
    }

    @Test
    fun validatesAndSavesScheduleAndRetention() = runBlocking {
        val model = DatabaseBackupsModel(store())
        model.open()
        for (invalid in listOf("0", "366", "1.5", "")) {
            model.keep = invalid
            assertFalse(model.settingsValid)
            model.saveSettings()
            assertNotNull(model.error)
        }
        model.keep = "1"
        model.time = "24:00"
        assertFalse(model.settingsValid)
        assertTrue(writes().isEmpty())

        model.time = "02:30"
        assertTrue(model.settingsValid)
        assertTrue(model.deletesBackups)
        model.saveSettings()
        assertEquals("Backup settings saved.", model.message)
        assertEquals("02:30", model.status!!.settings.time)
        assertEquals(1, model.status!!.backups.size)

        model.backupNow()
        assertEquals("Backup created. Removed 1 old backup.", model.message)

        model.scheduled = false
        model.saveSettings()
        assertFalse(model.status!!.settings.scheduled)
        assertNull(model.status!!.nextRunAt)
    }

    @Test
    fun refusesEveryActionToNonAdministrators() = runBlocking {
        for (role in listOf(AccountRole.USER, AccountRole.VIEWER)) {
            val store = store(role)
            val model = DatabaseBackupsModel(store)
            model.open()
            model.load()
            model.backupNow()
            model.selectFile(file("data"))
            model.restoreNow()
            model.saveSettings()
            model.download(DatabaseBackup("id", "", "manual", 1)) { ByteArrayOutputStream() }
            assertFalse(model.canView)
            assertNull(model.status)
            val result = runCatching { store.databaseBackupRequest { c, t -> c.fetchDatabaseBackups(t) } }
            assertTrue(result.exceptionOrNull() is AuthError)
        }
        assertTrue(requests.isEmpty())
    }

    @Test
    fun reportsErrorsAndClearsDataWhenAccessIsRevoked() = runBlocking {
        val model = DatabaseBackupsModel(store())
        FakeDatabaseBackups.failure = 503
        model.open()
        assertEquals("Backup service unavailable", model.error)
        assertNull(model.status)

        FakeDatabaseBackups.failure = 0
        model.load()
        assertNotNull(model.status)
        val backup = model.status!!.backups.first()

        FakeDatabaseBackups.failure = 500
        var opened = false
        model.download(backup) {
            opened = true
            ByteArrayOutputStream()
        }
        assertFalse(opened)
        assertNotNull(model.error)

        FakeDatabaseBackups.failure = 403
        model.backupNow()
        assertFalse(model.canView)
        assertNull(model.status)
    }

    @Test
    fun doesNotRestoreAfterTheAccountChanges() = runBlocking {
        val store = store()
        val model = DatabaseBackupsModel(store)
        model.open()
        store.auth.forget()
        model.restoreNow()
        assertTrue(writes().isEmpty())
        assertFalse(model.canView)
    }
}
