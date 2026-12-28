package com.rhbroberg.poolstatus

import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.edit
import com.rhbroberg.poolstatus.ui.PoolStatusRoot
import com.rhbroberg.poolstatus.ui.PoolTheme

class MainActivity : ComponentActivity() {
    private val session get() = (application as PoolStatusApp).session
    private var waitingForLocalNetwork = false
    private var contentShown = false
    private var hadLocalNetwork = false

    private val localNetworkLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) {
            val wasWaiting = waitingForLocalNetwork
            waitingForLocalNetwork = false
            showContent()
            if (!wasWaiting) reconnectIfLocalNetworkGranted()
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        session.handleIntent(intent)
        hadLocalNetwork = hasLocalNetworkPermission()

        if (savedInstanceState?.getBoolean(WAITING_FOR_LOCAL_NETWORK) == true) {
            waitingForLocalNetwork = true
            return
        }

        val preferences = getSharedPreferences("permissions", MODE_PRIVATE)
        if (!hadLocalNetwork && !preferences.getBoolean(ASKED_FOR_LOCAL_NETWORK, false)) {
            preferences.edit { putBoolean(ASKED_FOR_LOCAL_NETWORK, true) }
            // Wait so that saved pools and guest links can connect on the first attempt.
            waitingForLocalNetwork = true
            localNetworkLauncher.launch(LOCAL_NETWORK_PERMISSION)
        } else {
            showContent()
        }
    }

    override fun onResume() {
        super.onResume()
        if (contentShown) reconnectIfLocalNetworkGranted()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(WAITING_FOR_LOCAL_NETWORK, waitingForLocalNetwork)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        session.handleIntent(intent)
    }

    private fun showContent() {
        if (contentShown) return
        contentShown = true
        hadLocalNetwork = hasLocalNetworkPermission()
        setContent {
            PoolTheme {
                PoolStatusRoot(session)
            }
        }
    }

    private fun hasLocalNetworkPermission(): Boolean =
        Build.VERSION.SDK_INT < 37 ||
            checkSelfPermission(LOCAL_NETWORK_PERMISSION) == PackageManager.PERMISSION_GRANTED

    private fun reconnectIfLocalNetworkGranted() {
        val granted = hasLocalNetworkPermission()
        if (granted && !hadLocalNetwork) session.store?.reconnect()
        hadLocalNetwork = granted
    }

    private companion object {
        const val LOCAL_NETWORK_PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"
        const val WAITING_FOR_LOCAL_NETWORK = "waitingForLocalNetwork"
        const val ASKED_FOR_LOCAL_NETWORK = "askedForLocalNetwork"
    }
}
