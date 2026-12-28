package io.github.viren070.aiostreams.downloads

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import java.security.MessageDigest
import okhttp3.Request
import okhttp3.Response

/** Paused or removed while it ran. */
internal class Stopped : Exception()

internal class Failed(message: String) : Exception(message)

/** Fetches one file into a `.part` beside it, resuming from what is there. */
internal class Fetcher(private val userAgent: String) {
    private val client = OkHttpClient.Builder()
        // A healthy large transfer has no wall-clock expiry; a stalled socket does.
        .callTimeout(0, TimeUnit.SECONDS)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        // A file's own User-Agent wins over the app's.
        .addInterceptor { chain ->
            val request = chain.request()
            chain.proceed(
                if (request.header("User-Agent") != null) request
                else request.newBuilder().header("User-Agent", userAgent).build(),
            )
        }
        .build()

    private val manual = client.newBuilder().followRedirects(false).followSslRedirects(false).build()

    fun fetch(url: String, headers: Map<String, String>, target: File, stop: AtomicBoolean, video: Boolean = false, upstreamHeaders: Map<String, String>? = null, report: (Long, Long?) -> Unit) {
        if (target.exists()) {
            if (video && !mediaPrefix(target.inputStream().use { prefixOf(it) })) throw Failed("Source returned an invalid media body")
            return report(target.length(), target.length())
        }
        val parent = target.parentFile
        if (parent != null && !parent.isDirectory && !parent.mkdirs()) throw Failed("Could not create download folder")
        val part = partOf(target)
        // Later ranges go to where the first request was sent on to; an address
        // that has since expired is asked for again through `url`.
        var failures = 0
        var identity = savedIdentity(target)
        var total: Long? = identity?.total
        var highest = 0L
        while (true) {
            if (stop.get()) throw Stopped()
            var have = if (identity != null && part.exists()) part.length() else 0L
            // If an interruption left a full-length part, the validator still
            // needs the current effective resource. A zero request restarts it.
            if (total != null && have >= total) { have = 0; identity = null; total = null; forgetIdentity(target) }
            val error = try {
                val reached = call(url, headers, upstreamHeaders, have, identity, stop)
                reached.response.use { response ->
                    have = reached.from
                    when {
                        response.code == 416 -> throw Failed("Source range was invalid")
                        response.code == 403 && reached.upstream -> throw Failed("Source denied access (HTTP 403)")
                        !response.isSuccessful && response.code < 500 ->
                            throw Failed("The server answered ${response.code}")
                        !response.isSuccessful -> "The server answered ${response.code}"
                        else -> {
                            if (response.code == 200 || have == 0L) {
                                have = 0; total = null; identity = null
                                forgetIdentity(target)
                            }
                            val range = totalOf(response, have)
                            if (video && response.code !in listOf(200, 206)) throw Failed("Source range was invalid")
                            if (video && response.code == 206 && range == null) throw Failed("Source range was invalid")
                            if (video && rejectedType(response.header("Content-Type"))) throw Failed("Source returned no downloadable media")
                            if (response.code == 206 && total != null && range != total) throw Failed("Source range was invalid")
                            val existing = identity
                            val etag = response.header("ETag")
                            if (response.code == 206 && have > 0 && (existing == null || range != existing.total || etag != existing.etag)) throw Failed("Source range was invalid")
                            total = range ?: total
                            if (have == 0L) {
                                identity = etag?.takeIf(::strongEtag)?.let { tag -> total?.let { n -> Identity(tag, n, reached.resource) } }
                                forgetIdentity(target)
                            }
                            val copied = copy(response, part, have, stop, video, target, identity) { report(have + it, total) }
                            val size = have + copied.written
                            if (response.code == 206) {
                                val chunk = rangeLength(response, have) ?: throw Failed("Source range was invalid")
                                if (copied.written > chunk || (copied.whole && copied.written != chunk)) {
                                    forgetIdentity(target)
                                    throw Failed("Source range was invalid")
                                }
                            }
                            if (total != null && size > total) {
                                forgetIdentity(target)
                                throw Failed("Source range was invalid")
                            }
                            val complete = size > 0 && (total?.let { size == it } ?: copied.whole)
                            if (complete) return finish(part, target)
                            if (size > highest) { highest = size; failures = 0; null }
                            else "Source response was incomplete"
                        }
                    }
                }
            } catch (e: IOException) {
                if (e is java.io.InterruptedIOException) "Source timed out" else "Source disconnected"
            } ?: continue
            val wait = RETRY_SECONDS.getOrNull(failures++) ?: throw Failed(error)
            val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(wait)
            while (System.nanoTime() < until) {
                if (stop.get()) throw Stopped()
                Thread.sleep(200)
            }
        }
    }

    private data class Reached(val response: Response, val resource: String, val from: Long, val upstream: Boolean)

    /** First-party download credentials are distinct from the provider headers,
     * whose scope must be attested by the authenticated named first redirect.
     * Subsequent origin changes discard the active headers permanently.
     * Range validators remain bound to the exact effective resource.
     */
    private fun call(
        url: String, headers: Map<String, String>, upstreamHeaders: Map<String, String>?, from: Long,
        identity: Identity?, stop: AtomicBoolean,
    ): Reached {
        val initial = validated(url.toHttpUrlOrNull())
        var address = initial
        val entry = downloadEndpoint(initial)
        // Legacy jobs used "headers" for providers. Do not leak those to the
        // initial first-party server, even after reopening an old saved job.
        var active = if (entry && upstreamHeaders == null) emptyMap() else headers
        val provider = if (entry) upstreamHeaders ?: headers else emptyMap()
        if (!entry && !upstreamHeaders.isNullOrEmpty()) throw Failed(UNSCOPED_HEADERS)
        var marked = false
        val seen = mutableSetOf<HttpUrl>()
        repeat(MAX_REDIRECTS + 1) { hop ->
            if (stop.get()) throw Stopped()
            if (!seen.add(address)) throw Failed("Invalid download redirect")
            val scoped = active.filterKeys { key ->
                key.lowercase() !in listOf("range", "if-range", "accept-encoding", "host", HEADER_SCOPE.lowercase())
            }
            val resource = fingerprint(address, scoped)
            val offset = if (from > 0 && identity?.resource == resource) from else 0L
            val request = Request.Builder().url(address)
                .apply { for ((name,value) in scoped) header(name,value) }
                .header("Accept-Encoding","identity")
                .apply { if (hop == 0 && entry && provider.isNotEmpty()) header(HEADER_SCOPE, "1") }
                .apply { if (offset > 0) { header("Range","bytes=$offset-"); header("If-Range",identity!!.etag) } }
                .build()
            val response = manual.newCall(request).execute()
            if (!response.isRedirect) {
                // The native host uses a session API key on these exact
                // first-party routes. A provider or any redirect cannot
                // turn its own backoff into a global download failure.
                if (hop == 0 && firstPartyDownload(initial) && response.code == 503 &&
                    !response.headers("Retry-After").singleOrNull().isNullOrBlank()) {
                    response.close()
                    throw Failed(DOWNLOAD_BUSY)
                }
                return Reached(response, resource, offset,
                    marked && !sameOrigin(initial,address) && !downloadEndpoint(address))
            }
            val next = try {
                if (response.code !in listOf(301,302,303,307,308)) throw Failed("Invalid download redirect")
                val next = validated(response.headers("Location").singleOrNull()?.let { address.resolve(it) })
                if (hop == 0 && entry) {
                    marked = response.code == 302 && response.headers("X-Venaryo-Download-Source").singleOrNull() == "1"
                    if (provider.isNotEmpty()) {
                        val expected = headerScope(next, provider)
                        if (!marked || sameOrigin(initial, next) || downloadEndpoint(next) || expected == null ||
                            response.headers(HEADER_SCOPE).singleOrNull() != expected) {
                            throw Failed(UNSCOPED_HEADERS)
                        }
                        active = provider
                    } else if (!sameOrigin(address, next)) active = emptyMap()
                } else if (!sameOrigin(address, next)) active = emptyMap()
                next
            } finally { response.close() }
            address = next
        }
        throw Failed("Too many download redirects")
    }

    private fun validated(url: HttpUrl?): HttpUrl {
        if (url == null || url.scheme !in listOf("http","https") ||
            url.username.isNotEmpty() || url.password.isNotEmpty() || url.fragment != null) {
            throw Failed("Invalid download redirect")
        }
        return url
    }

    private fun sameOrigin(a: HttpUrl,b: HttpUrl): Boolean =
        a.scheme == b.scheme && a.host == b.host && a.port == b.port

    private fun downloadEndpoint(url: HttpUrl): Boolean =
        Regex("(?i)/Items/[^/]+/(Download|File)/?$").containsMatchIn(url.encodedPath)

    private fun firstPartyDownload(url: HttpUrl): Boolean =
        (downloadEndpoint(url) ||
            Regex("(?i)/Venaryo/Downloads/[^/]+/File/?$").containsMatchIn(url.encodedPath)) &&
            url.queryParameterNames.any { name ->
                name.lowercase() in setOf("apikey", "api_key") &&
                    !url.queryParameterValues(name).singleOrNull().isNullOrBlank()
            }

    internal fun headerScope(url: HttpUrl, headers: Map<String,String>): String? {
        val normalized = sortedMapOf<String, String>()
        val forbidden = setOf("host", "range", "if-range", "accept-encoding", "content-length",
            "transfer-encoding", "connection", "proxy-connection", "proxy-authorization",
            "upgrade", "te", "trailer", "expect", HEADER_SCOPE.lowercase())
        for ((name, value) in headers) {
            val key = name.lowercase()
            if (!allowed(name, value) || key in forbidden || normalized.put(key, value) != null) return null
        }
        if (normalized.isEmpty()) return null
        val md = MessageDigest.getInstance("SHA-256")
        fun add(s: String) {
            val bytes = s.toByteArray(Charsets.UTF_8)
            md.update(bytes.size.toString().toByteArray(Charsets.US_ASCII))
            md.update(0.toByte())
            md.update(bytes)
        }
        add("venaryo-download-header-scope-v1")
        add(url.newBuilder().encodedPath("/").query(null).fragment(null).build().toString().removeSuffix("/"))
        normalized.forEach { (name, value) -> add(name); add(value) }
        return md.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
    }

    internal fun fingerprint(url: HttpUrl, headers: Map<String,String>): String {
        val md = MessageDigest.getInstance("SHA-256")
        fun add(s: String) {
            val bytes=s.toByteArray(Charsets.UTF_8)
            md.update(bytes.size.toString().toByteArray(Charsets.US_ASCII))
            md.update(0.toByte())
            md.update(bytes)
        }
        add("venaryo-download-resource-v1")
        add(url.toString())
        add(userAgent)
        headers.toSortedMap().forEach { (k,v) -> add(k); add(v) }
        return md.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
    }

    /** `whole` once the answer ended; a dropped connection leaves the rest to the next range. */
    private class Copied(val written: Long, val whole: Boolean)

    private fun copy(response: Response, part: File, have: Long, stop: AtomicBoolean, video: Boolean, target: File, identity: Identity?, report: (Long) -> Unit): Copied {
        var written = 0L
        val body = response.body.byteStream()
        val prefix = if (video && have == 0L) prefixOf(body) else byteArrayOf()
        if (video && have == 0L && !mediaPrefix(prefix)) throw Failed("Source returned an invalid media body")
        if (video && have > 0) {
            val valid = try { part.inputStream().use { mediaPrefix(prefixOf(it)) } } catch (_: IOException) { throw Failed("Could not read download file") }
            if (!valid) throw Failed("Source returned an invalid media body")
        }
        val output = try { FileOutputStream(part, have > 0) } catch (_: IOException) { throw Failed("Could not open download file") }
        output.use { file ->
            if (have == 0L && identity != null) {
                try { identityOf(target).writeText("${identity.etag}\n${identity.total}\n${identity.resource}") } catch (_: IOException) { throw Failed("Could not save download identity") }
            }
            val buffer = ByteArray(256 * 1024)
            if (prefix.isNotEmpty()) {
                try { file.write(prefix) } catch (_: IOException) { throw Failed("Could not write download file") }
                written += prefix.size
                report(written)
            }
            var sampleAt = System.nanoTime()
            var sampleBytes = written
            try {
                while (true) {
                    if (stop.get()) throw Stopped()
                    if (System.nanoTime() - sampleAt >= TimeUnit.SECONDS.toNanos(60)) {
                        if (written - sampleBytes < 16 * 1024) throw Failed("Source timed out")
                        sampleAt = System.nanoTime()
                        sampleBytes = written
                    }
                    val n = try { body.read(buffer) } catch (_: IOException) { return Copied(written, whole = false) }
                    if (n < 0) return Copied(written, whole = true)
                    try { file.write(buffer, 0, n) } catch (_: IOException) { throw Failed("Could not write download file") }
                    written += n
                    report(written)
                }
            } finally { try { file.flush() } catch (_: IOException) { throw Failed("Could not write download file") } }
        }
    }

    private fun finish(part: File, target: File) {
        if (!part.renameTo(target)) throw Failed("Could not save ${target.name}")
        identityOf(target).delete()
    }

    companion object {
        private val RETRY_SECONDS = longArrayOf(2, 5)
        private const val MAX_REDIRECTS = 10
        private const val HEADER_SCOPE = "X-Venaryo-Download-Header-Scope"
        private const val UNSCOPED_HEADERS = "Download provider headers could not be scoped"


        /** A header OkHttp takes without throwing. */
        fun allowed(name: String, value: String) =
            name.isNotEmpty() && name.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it in "!#$%&'*+-.^_`|~" } &&
                value.all { it in ' '..'~' }

        /** `bytes a-b/total`, or the length of a whole answer. */
        private fun rangeLength(response: Response, offset: Long): Long? {
            val match = Regex("^bytes ([0-9]+)-([0-9]+)/([0-9]+)$").matchEntire(response.header("Content-Range") ?: return null) ?: return null
            val start = match.groupValues[1].toLongOrNull() ?: return null
            val end = match.groupValues[2].toLongOrNull() ?: return null
            if (start != offset || end < start || end == Long.MAX_VALUE) return null
            return end - start + 1
        }

        private fun totalOf(response: Response, offset: Long): Long? {
            if (response.code == 206) {
                val range = response.header("Content-Range") ?: return null
                val match = Regex("^bytes ([0-9]+)-([0-9]+)/([0-9]+)$").matchEntire(range) ?: return null
                val start = match.groupValues[1].toLongOrNull() ?: return null
                val end = match.groupValues[2].toLongOrNull() ?: return null
                val total = match.groupValues[3].toLongOrNull() ?: return null
                if (start != offset || end < start || end >= total) return null
                val length = response.header("Content-Length")?.toLongOrNull()
                if (length != null && length != end - start + 1) return null
                return total
            }
            return response.header("Content-Length")?.toLongOrNull()
        }

        private fun prefixOf(input: java.io.InputStream): ByteArray {
            val bytes = ByteArray(512)
            var n = 0
            val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(35)
            while (n < bytes.size) {
                if (System.nanoTime() >= until) throw Failed("Source timed out")
                val count = input.read(bytes, n, bytes.size - n)
                if (count <= 0) break
                n += count
            }
            return bytes.copyOf(n)
        }

        internal fun identityOf(path: File): File = File(partOf(path).path + ".etag")

        private data class Identity(val etag: String, val total: Long, val resource: String)

        private fun strongEtag(value: String): Boolean = value.length in 2..256 &&
            value.first() == '"' && value.last() == '"' && value.drop(1).dropLast(1).all { it.code == 0x21 || it.code in 0x23..0x7e }

        private fun savedIdentity(path: File): Identity? = runCatching {
            val file = identityOf(path)
            if (!file.exists() || file.length() > 380) return null
            val lines = file.readLines()
            val tag = lines.firstOrNull()?.takeIf(::strongEtag) ?: return null
            val total = lines.getOrNull(1)?.toLongOrNull()?.takeIf { it > 0 } ?: return null
            val resource = lines.getOrNull(2)?.takeIf { it.matches(Regex("[a-f0-9]{64}")) } ?: return null
            if (lines.size != 3) return null
            Identity(tag, total, resource)
        }.getOrNull()

        private fun forgetIdentity(path: File) {
            val file = identityOf(path)
            if (file.exists() && !file.delete()) throw Failed("Could not remove download identity")
        }

        internal fun rejectedType(value: String?): Boolean {
            val type = value?.substringBefore(';')?.trim()?.lowercase() ?: return false
            return type.startsWith("text/") || type.contains("json") || type.contains("mpegurl") ||
                type.contains("dash+xml") || type.contains("html") || type.contains("xml")
        }

        internal fun mediaPrefix(bytes: ByteArray): Boolean {
            fun ascii(offset: Int, text: String) =
                offset >= 0 && offset + text.length <= bytes.size &&
                    text.indices.all { (bytes[offset + it].toInt() and 255) == text[it].code }
            if (bytes.size < 12) return false
            return listOf("ftyp", "moov", "mdat", "wide", "free", "skip").any { ascii(4, it) } ||
                bytes.take(4).map { it.toInt() and 255 } == listOf(0x1A, 0x45, 0xDF, 0xA3) ||
                ascii(0, "RIFF") && ascii(8, "AVI ") ||
                ascii(0, "OggS") || ascii(0, "FLV") ||
                bytes.take(4).map { it.toInt() and 255 } == listOf(0x00, 0x00, 0x01, 0xBA) ||
                bytes.take(4).map { it.toInt() and 255 } == listOf(0x30, 0x26, 0xB2, 0x75) ||
                (bytes.size > 376 && bytes[0] == 0x47.toByte() && bytes[188] == 0x47.toByte() && bytes[376] == 0x47.toByte()) ||
                (bytes.size > 388 && bytes[4] == 0x47.toByte() && bytes[196] == 0x47.toByte() && bytes[388] == 0x47.toByte())

        }
    }
}
