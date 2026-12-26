package com.rhbroberg.poolstatus.ui

import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import com.rhbroberg.poolstatus.core.HeatingDevice
import com.rhbroberg.poolstatus.core.StatusStore
import com.rhbroberg.poolstatus.core.WaterBody
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** Saves final setpoints independently of the screen that collected them. */
object SetpointSaves {
    private class Entry(
        val store: StatusStore,
        val water: WaterBody,
        val device: HeatingDevice,
        val degrees: Int,
        val token: String
    ) {
        fun matches(store: StatusStore, water: WaterBody, device: HeatingDevice) =
            this.store === store && this.water == water && this.device == device
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val entries = mutableStateListOf<Entry>()
    private var running = false
    val error = mutableStateOf<String?>(null)

    fun value(store: StatusStore, water: WaterBody, device: HeatingDevice): Int? {
        val pending = entries.lastOrNull { it.matches(store, water, device) }
        return pending?.degrees ?: store.state.value.heating?.setpoint(device, water)
    }

    fun isPending(store: StatusStore, water: WaterBody): Boolean =
        entries.any { it.store === store && it.water == water }

    private var active: Entry? = null

    fun submit(store: StatusStore, water: WaterBody, changes: Map<HeatingDevice, Int>, token: String?) {
        if (!store.auth.canControl || token == null || store.auth.credentials?.token != token) return
        for (device in HeatingDevice.entries) {
            val degrees = changes[device] ?: continue
            if (value(store, water, device) == degrees) continue
            val waiting = entries.firstOrNull { it !== active && it.matches(store, water, device) && it.token == token }
            if (waiting != null) {
                // Replace the entry to notify Compose of the changed value.
                val index = entries.indexOf(waiting)
                val replacement = Entry(store, water, device, degrees, token)
                entries[index] = replacement
            } else {
                entries.add(Entry(store, water, device, degrees, token))
            }
        }
        if (!running && entries.isNotEmpty()) {
            running = true
            scope.launch { run() }
        }
    }

    private suspend fun run() {
        val errors = linkedSetOf<String>()
        try {
            while (entries.isNotEmpty()) {
                val entry = entries.first()
                active = entry
                try {
                    if (entry.store.auth.canControl && entry.store.auth.credentials?.token == entry.token) {
                        entry.store.setSetpoints(mapOf(entry.water to entry.degrees), entry.device)
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    errors.add(e.message ?: "Couldn’t save the setpoint.")
                } finally {
                    entries.remove(entry)
                    active = null
                }
            }
        } finally {
            running = false
            if (errors.isNotEmpty()) error.value = errors.joinToString("\n")
        }
    }
}
