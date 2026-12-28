package io.github.viren070.aiostreams.downloads

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal const val DOWNLOAD_REJECTED = "Download request rejected"

internal fun validDownloadId(id: String) =
    id.isNotEmpty() && id.length <= 64 && id.all { it.isLetterOrDigit() || it in "-_" }

internal data class DecodedDownloads(val specs: List<DownloadSpec>, val rejectedIds: List<String>)

/** Decode independently: a malformed row must not strand every other job. */
internal fun decodeDownloadBatch(value: JsonElement?): DecodedDownloads {
    val json = Json { ignoreUnknownKeys = true }
    val specs = mutableListOf<DownloadSpec>()
    val rejected = mutableListOf<String>()
    for (row in (value as? JsonArray).orEmpty()) {
        val id = ((row as? JsonObject)?.get("id") as? JsonPrimitive)
            ?.takeIf { it.isString }?.content?.takeIf(::validDownloadId)
        val spec = runCatching { json.decodeFromJsonElement(DownloadSpec.serializer(), row) }.getOrNull()
        if (spec != null) specs += spec else if (id != null) rejected += id
    }
    return DecodedDownloads(specs, rejected)
}

/** Only an ID/error is retained; never save rejected specs or their paths. */
internal class DownloadRejections {
    private val ids = linkedSetOf<String>()

    fun add(id: String): Boolean {
        if (!validDownloadId(id)) return false
        if (!ids.add(id)) return false
        if (ids.size > 1024) ids.remove(ids.first())
        return true
    }

    fun clear(id: String) { ids.remove(id) }

    fun states() = ids.map { id ->
        buildJsonObject {
            put("id", id)
            put("state", "failed")
            put("bytes", 0)
            put("total", kotlinx.serialization.json.JsonNull)
            put("error", DOWNLOAD_REJECTED)
        }
    }
}

/** Diagnostics may be shared with server support. Do not log exception text,
 * file paths, signed links, headers or credentials. UI errors remain separate. */
internal fun downloadFailureReason(error: Exception): String {
    val message = error.message.orEmpty()
    return when {
        Regex("^The server answered [1-5][0-9]{2}$").matches(message) -> "http_" + message.takeLast(3)
        message == "Source denied access (HTTP 403)" -> "upstream_http_403"
        message == "Source returned no downloadable media" || message == "Source returned an invalid media body" -> "invalid_media"
        message == "Source range was invalid" -> "invalid_range"
        message == "Source response was incomplete" -> "incomplete"
        message == "Source timed out" -> "timeout"
        message == "Source disconnected" -> "disconnected"
        message == "Download provider headers could not be scoped" -> "header_scope"
        message == "Invalid download redirect" || message == "Too many download redirects" -> "invalid_redirect"
        message.startsWith("Could not ") -> "local_storage"
        else -> "local_or_unknown"
    }
}
