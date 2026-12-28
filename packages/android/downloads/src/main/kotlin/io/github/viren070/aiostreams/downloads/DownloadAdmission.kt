package io.github.viren070.aiostreams.downloads

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal const val DOWNLOAD_REJECTED = "Download request rejected"
internal const val DOWNLOAD_BUSY = "Download service temporarily busy"

internal fun validDownloadId(id: String) =
    id.isNotEmpty() && id.length <= 64 && id.all { it.isLetterOrDigit() || it in "-_" }

internal fun validDownloadSpec(spec: DownloadSpec): Boolean {
    val video = spec.files.singleOrNull { it.kind == Kind.Video } ?: return false
    return validDownloadId(spec.id) && isVideoPath(video.path) &&
        uniqueDownloadPaths(spec.files.map { it.path } + spec.texts.map { it.path })
}

internal data class RestoredDownloads(val jobs: List<Job>, val rejectedIds: List<String>)

/** Legacy persisted specs are not trusted more than newly admitted specs.
 * Rejected rows never acquire file ownership or delete anything. */
internal fun restoreDownloads(saved: List<Job>, accepted: (Job) -> Boolean): RestoredDownloads {
    val ids = mutableSetOf<String>()
    val jobs = saved.filter { validDownloadSpec(it.spec) && accepted(it) && ids.add(it.spec.id) }
    val rejected = saved.map { it.spec.id }.filter { validDownloadId(it) && it !in ids }.distinct()
    return RestoredDownloads(jobs, rejected)
}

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
        if (spec != null && validDownloadSpec(spec)) specs += spec else if (id != null) rejected += id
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
        message == DOWNLOAD_BUSY -> "service_busy"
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

/** Preserve the exact allowlisted client failure protocol; never relay raw
 * exception messages that may contain local paths or provider URLs. */
internal fun safeDownloadError(message: String?): String {
    val reason = message.orEmpty()
    return when {
        Regex("^The server answered [1-5][0-9]{2}$").matches(reason) -> reason
        reason in setOf(
            "Source denied access (HTTP 403)", "Source returned no downloadable media",
            "Source returned an invalid media body", "Source range was invalid",
            "Source response was incomplete", "Source timed out", "Source disconnected",
            "Download provider headers could not be scoped", "Invalid download redirect",
            "Too many download redirects", "Could not create download folder",
            "Could not read download file", "Could not open download file",
            "Could not save download identity", "Could not write download file",
            "Could not remove download identity", "Could not save download file",
            "Could not access download file", DOWNLOAD_REJECTED, DOWNLOAD_BUSY,
            "this app can't download torrents or usenet releases",
        ) -> reason
        reason.lowercase() in setOf("the answer ended early", "timed out", "timeout", "unexpected eof") -> reason
        reason.startsWith("Could not save ") -> "Could not save download file"
        else -> "Download failed on device"
    }
}

internal fun safeDownloadError(error: Exception): String {
    val safe = safeDownloadError(error.message)
    return if (safe == "Download failed on device" && error is java.io.IOException)
        "Could not access download file" else safe
}
