package com.rhbroberg.poolstatus.preview

import android.app.Application
import android.content.Context
import androidx.core.content.edit
import com.rhbroberg.poolstatus.SiteSession
import com.rhbroberg.poolstatus.core.AuthSession
import com.rhbroberg.poolstatus.core.MemoryCredentialStore
import com.rhbroberg.poolstatus.core.SiteStore
import com.rhbroberg.poolstatus.core.StatusClient
import com.rhbroberg.poolstatus.core.StatusStore
import okhttp3.OkHttpClient
import java.time.Instant

object PreviewSupport {
    const val PASSWORD = "secret"
    const val GUEST_NAME = "sunny-otter"
    const val GUEST_CODE = "preview-guest-code"
    var isUiTesting = false
    var seedSites = false
    var seedTasks = false
    var seedExpired = false
    var reset = false

    fun makeSession(app: Application): SiteSession {
        val prefs = app.getSharedPreferences("PoolStatusUITests", Context.MODE_PRIVATE)
        if (reset || !seedSites && !seedExpired) prefs.edit { clear() }
        val sites = SiteStore(prefs)
        val http = FakePoolServer.client()
        if (seedSites && sites.sites.isEmpty()) {
            seed(sites, "Home", "home.test:3000", "tester")
            seed(sites, "Lake", "lake.test:3000", "guest")
            seed(sites, "Cabin", "cabin.test:3000", null)
            sites.sites.firstOrNull()?.let { sites.activate(it) }
        }
        if (seedExpired && sites.sites.isEmpty()) {
            seed(sites, "Old House", "old.test:3000", "tester", FakePoolServer.EXPIRED)
            sites.sites.firstOrNull()?.let { sites.activate(it) }
        }
        if (seedTasks) {
            FakePoolServer.setTask("pool", true)
            FakePoolServer.setTask("spaPreheat", true, Instant.now().plusSeconds(3 * 3600))
        }
        return SiteSession(app, sites, http) { site ->
            val credentials = sites.credentialStore(site.id)
            val client = StatusClient(site.address, http, credentials.load()?.token)
            StatusStore(site.address, AuthSession(client, credentials), http, enableLive = false)
        }
    }

    private fun seed(sites: SiteStore, name: String, host: String, account: String?, token: String? = null) {
        val site = sites.add(name, host)
        if (account != null) {
            sites.credentialStore(site.id).save(
                com.rhbroberg.poolstatus.core.Credentials(account, token ?: FakePoolServer.token(account), null)
            )
            sites.note(sites.credentialStore(site.id).load(), site.id)
        }
    }
}
