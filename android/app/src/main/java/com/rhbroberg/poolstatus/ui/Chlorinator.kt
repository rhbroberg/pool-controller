package com.rhbroberg.poolstatus.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rhbroberg.poolstatus.core.StatusStore
import kotlinx.coroutines.*
import kotlin.math.roundToInt

/** Saves the final chlorinator value after its dialog closes. */
object ChlorinatorSaves {
    private class Entry(val store: StatusStore, val percent: Int, val token: String)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val entries = mutableStateListOf<Entry>()
    private var active: Entry? = null
    private var running = false

    fun pending(store: StatusStore): Int? = entries.lastOrNull { it.store === store }?.percent

    fun value(store: StatusStore): Int? = pending(store) ?: store.state.value.chlorinator?.setpoint

    fun submit(store: StatusStore, percent: Int, token: String?) {
        if (!store.auth.isAdmin || token == null || store.auth.credentials?.token != token) return
        if (value(store) == percent) return
        entries.removeAll { it !== active && it.store === store }
        entries.add(Entry(store, percent, token))
        if (!running) {
            running = true
            scope.launch { run() }
        }
    }

    private suspend fun run() {
        try {
            while (entries.isNotEmpty()) {
                val entry = entries.first()
                active = entry
                try {
                    if (entry.store.auth.isAdmin && entry.store.auth.credentials?.token == entry.token) {
                        entry.store.setChlorinator(entry.percent)
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    entry.store.refresh()
                    SetpointSaves.error.value = e.message ?: "Couldn’t save the chlorinator setpoint."
                } finally {
                    entries.remove(entry)
                    active = null
                }
            }
        } finally {
            running = false
        }
    }
}

@Composable
fun ChlorinatorDialog(store: StatusStore, onClose: () -> Unit) {
    val state by store.state.collectAsState()
    var draft by rememberSaveable { mutableStateOf<Int?>(null) }
    var draftToken by rememberSaveable { mutableStateOf<String?>(null) }
    val current = draft ?: ChlorinatorSaves.pending(store) ?: state.chlorinator?.setpoint
    val isAdmin = store.auth.isAdmin
    val context = LocalContext.current

    fun apply(percent: Int) {
        if (!isAdmin) return
        if (draft == null) draftToken = store.auth.credentials?.token
        draft = percent.coerceIn(0, 100)
    }

    fun commit() {
        val value = draft ?: return
        draft = null
        ChlorinatorSaves.submit(store, value, draftToken)
        draftToken = null
    }

    fun close() {
        commit()
        onClose()
    }

    val currentCommit by rememberUpdatedState(::commit)
    DisposableEffect(store) {
        onDispose {
            var ctx: android.content.Context = context
            while (ctx is android.content.ContextWrapper && ctx !is android.app.Activity) {
                ctx = ctx.baseContext
            }
            if ((ctx as? android.app.Activity)?.isChangingConfigurations != true) currentCommit()
        }
    }

    AlertDialog(
        onDismissRequest = { close() },
        title = { Text("Chlorinator Setpoint") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Pool Chlorinator", Modifier.weight(1f))
                    TextButton(
                        onClick = { current?.let { apply(((it + 4) / 5 - 1) * 5) } },
                        enabled = isAdmin && current != null && current > 0,
                        modifier = Modifier.semantics { contentDescription = "Lower the chlorinator setpoint" }
                    ) { Text("−", fontSize = 22.sp) }
                    Text(current?.let { "$it%" } ?: "—", style = MaterialTheme.typography.titleLarge)
                    TextButton(
                        onClick = { current?.let { apply((it / 5 + 1) * 5) } },
                        enabled = isAdmin && current != null && current < 100,
                        modifier = Modifier.semantics { contentDescription = "Raise the chlorinator setpoint" }
                    ) { Text("+", fontSize = 22.sp) }
                }
                Slider(
                    value = (current ?: 0).toFloat(),
                    onValueChange = { apply((it / 5).roundToInt() * 5) },
                    valueRange = 0f..100f,
                    steps = 19,
                    enabled = isAdmin,
                    modifier = Modifier.semantics { contentDescription = "Chlorinator output" }
                )
                val explanation = buildList {
                    add("The pool chlorinator’s normal output. Super Chlorinate runs at full output until its cycle ends.")
                    if (current == null) {
                        add(if (state.chlorinator?.reachesController == true)
                            "The server hasn’t read the chlorinator setpoint from the controller yet."
                        else "No chlorinator setpoint has been set.")
                    }
                    if (isAdmin) add("Changes are saved when you close this dialog.")
                    add(if (state.chlorinator?.reachesController == false)
                        "For now the server keeps this setpoint itself; it isn’t read from or sent to the controller yet."
                    else "Saving writes the value through the controller’s Settings menu and can take up to a minute.")
                    if (!isAdmin) add("Only an administrator can change the chlorinator setpoint.")
                }
                Text(explanation.joinToString(" "), style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = { TextButton(onClick = { close() }) { Text("Done") } }
    )
}
