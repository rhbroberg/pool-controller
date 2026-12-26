package com.rhbroberg.poolstatus

import android.app.Application
import android.content.Intent
import com.rhbroberg.poolstatus.core.GuestLink
import com.rhbroberg.poolstatus.core.MemoryCredentialStore
import com.rhbroberg.poolstatus.core.Site
import com.rhbroberg.poolstatus.core.SiteStore
import com.rhbroberg.poolstatus.core.StatusClient
import com.rhbroberg.poolstatus.core.StatusStore
import com.rhbroberg.poolstatus.core.AuthSession
import com.rhbroberg.poolstatus.preview.PreviewSupport
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import okhttp3.OkHttpClient

class PoolStatusApp : Application() {
    lateinit var session: SiteSession

    override fun onCreate() {
        super.onCreate()
        PreviewSupport.isUiTesting = isInstrumentedTest()
        if (PreviewSupport.isUiTesting) {
            PreviewSupport.reset = true
            PreviewSupport.seedSites = false
            PreviewSupport.seedTasks = false
        }
        session = if (PreviewSupport.isUiTesting) PreviewSupport.makeSession(this) else SiteSession(this)
    }

    private fun isInstrumentedTest(): Boolean = try {
        Class.forName("androidx.test.platform.app.InstrumentationRegistry")
        true
    } catch (_: Throwable) {
        false
    }
}

class SiteSession(
    private val app: Application,
    val sites: SiteStore = SiteStore(app.getSharedPreferences("poolstatus", Application.MODE_PRIVATE)),
    private val http: OkHttpClient = StatusClient.defaultClient,
    private val makeStore: (Site) -> StatusStore = { site ->
        val credentials = sites.credentialStore(site.id)
        val client = StatusClient(site.address, http, credentials.load()?.token)
        StatusStore(site.address, AuthSession(client, credentials), http)
    }
) {
    private val _openId = MutableStateFlow<String?>(null)
    val openId: StateFlow<String?> = _openId
    var store: StatusStore? = null
        private set
    private val _addingSite = MutableStateFlow(false)
    val addingSite: StateFlow<Boolean> = _addingSite
    var pendingGuest: GuestLink? = null
    var pendingCallback: String? = null

    fun setAddingSite(value: Boolean) {
        _addingSite.value = value
    }

    init {
        val active = sites.activeSite
        if (active != null && sites.signIns[active.id] != null) {
            open(active)
        }
    }

    val openSite: Site? get() = _openId.value?.let { sites.site(it) }

    suspend fun add(name: String, address: String): Site {
        StatusClient(address, http).fetchSignInChoices()
        return sites.add(name, address)
    }

    fun open(site: Site) {
        sites.activate(site)
        store?.stop()
        store = makeStore(site)
        _openId.value = site.id
    }

    fun close() {
        store?.stop()
        store = null
        _openId.value = null
    }

    suspend fun open(link: GuestLink) {
        val known = sites.sites.find { link.isServer(it.address) }
        val site = if (known != null) {
            val signedIn = sites.signIns[known.id]?.name
            if (signedIn != null && signedIn != link.name) {
                throw IllegalStateException("This pool is signed in as $signedIn.")
            }
            known
        } else {
            add("", link.serverAddress)
        }
        pendingGuest = link
        open(site)
        if (link.code != null) {
            store?.auth?.signInAsGuest(link.name, link.code)
        }
    }

    fun handleIntent(intent: Intent?) {
        val data = intent?.data?.toString() ?: return
        if (data.startsWith("poolstatus://signin")) {
            pendingCallback = data
            return
        }
        GuestLink.parse(data)?.let { pendingGuest = it }
    }
}
