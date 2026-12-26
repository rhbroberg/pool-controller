package com.rhbroberg.poolstatus

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.rhbroberg.poolstatus.ui.PoolStatusRoot
import com.rhbroberg.poolstatus.ui.PoolTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val session = (application as PoolStatusApp).session
        session.handleIntent(intent)
        setContent {
            PoolTheme {
                PoolStatusRoot(session)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        (application as PoolStatusApp).session.handleIntent(intent)
    }
}
