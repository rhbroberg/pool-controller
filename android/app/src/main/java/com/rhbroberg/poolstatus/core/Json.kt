package com.rhbroberg.poolstatus.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.double
import kotlinx.serialization.json.long
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException

val PoolJson = Json {
    ignoreUnknownKeys = true
    isLenient = true
    encodeDefaults = true
    explicitNulls = false
}

object InstantSerializer : KSerializer<Instant> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("Instant", PrimitiveKind.STRING)

    override fun deserialize(decoder: Decoder): Instant {
        val json = decoder as? JsonDecoder
        if (json != null) {
            val element = json.decodeJsonElement()
            if (element is JsonPrimitive) {
                if (element.isString) {
                    return parseInstant(element.content)
                }
                val number = runCatching { element.double }.getOrElse { element.long.toDouble() }
                val seconds = if (number > 1_000_000_000_000) number / 1000.0 else number
                return Instant.ofEpochMilli((seconds * 1000).toLong())
            }
        }
        return parseInstant(decoder.decodeString())
    }

    override fun serialize(encoder: Encoder, value: Instant) {
        encoder.encodeString(DateTimeFormatter.ISO_INSTANT.format(value))
    }
}

fun parseInstant(text: String): Instant {
    return try {
        Instant.parse(text)
    } catch (_: DateTimeParseException) {
        Instant.from(DateTimeFormatter.ISO_OFFSET_DATE_TIME.parse(text))
    }
}

fun Instant.toIso(): String = DateTimeFormatter.ISO_INSTANT.format(this)
