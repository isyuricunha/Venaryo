package io.github.viren070.aiostreams

import java.security.MessageDigest
import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/** Only immutable, stable grouped Venaryo TV releases can update the TV APK. */
internal object TvUpdateFeed {
    const val PACKAGE_ID = "io.github.isyuricunha.venaryo.tv"
    const val MANIFEST_NAME = "android-tv-update.json"
    const val PAGE_SIZE = 25
    const val MAX_PAGES = 6
    const val MAX_METADATA_BYTES = 4L * 1024L * 1024L
    const val MAX_MANIFEST_BYTES = 65536L
    const val MAX_APK_BYTES = 250L * 1024L * 1024L
    private const val RELEASES = "https://github.com/isyuricunha/Venaryo/releases/download"
    private const val API_RELEASES = "https://api.github.com/repos/isyuricunha/Venaryo/releases"
    private const val RELEASE_TAGS = "https://github.com/isyuricunha/Venaryo/releases/tag"
    private const val INDEX_START = "<!-- venaryo-downloads:start -->"
    private const val INDEX_END = "<!-- venaryo-downloads:end -->"
    const val INDEX_URL = "$API_RELEASES/latest"
    private val assetHosts = setOf(
        "github.com", "release-assets.githubusercontent.com",
        "objects.githubusercontent.com", "github-releases.githubusercontent.com",
    )
    private val versionPattern = Regex("""(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,4})""")
    private val hashPattern = Regex("[a-f0-9]{64}")
    val armAbis = setOf("arm64-v8a", "armeabi-v7a")
    val assetAbis = armAbis + "universal"

    data class Version(val major: Int, val minor: Int, val patch: Int) : Comparable<Version> {
        override fun compareTo(other: Version): Int =
            compareValuesBy(this, other, { it.major }, { it.minor }, { it.patch })

        val code get() = (major.toLong() * 256L + minor) * 65536L + patch + 1L

        override fun toString() = "$major.$minor.$patch"
    }

    data class Release(val version: Version) {
        val tag get() = "venaryo-tv-v$version"
        val manifestUrl get() = "$RELEASES/$tag/$MANIFEST_NAME"
        fun apkName(abi: String): String {
            require(abi in assetAbis)
            return "venaryo-android-tv-$abi-$version.apk"
        }
    }

    data class Apk(val release: Release, val abi: String, val size: Long, val sha256: String) {
        val name get() = release.apkName(abi)
        val url get() = "$RELEASES/${release.tag}/$name"
    }

    data class Manifest(
        val release: Release,
        val versionCode: Long,
        val signerSha256: String,
        val apks: Map<String, Apk>,
    ) {
        /** Full signed updates can replace a universal install with its native ARM split. */
        fun preferred(abis: List<String>): Apk? =
            abis.firstOrNull { it in armAbis }?.let(apks::get)

        fun newerThan(installedVersion: String, installedCode: Long): Boolean =
            versionCode > installedCode && release.version > requireNotNull(version(installedVersion))
    }

    // GitHub's independently recorded asset metadata binds the manifest
    // bytes to this release, then binds every APK descriptor in the manifest.
    data class PublishedAsset(val size: Long, val sha256: String)
    data class PublishedRelease(
        val release: Release,
        val manifest: PublishedAsset,
        val apks: Map<String, PublishedAsset>,
    )
    data class Page(val newest: PublishedRelease?, val count: Int)

    fun version(value: String): Version? {
        val match = versionPattern.matchEntire(value) ?: return null
        val parts = match.groupValues.drop(1).map(String::toInt)
        if (parts[0] > 255 || parts[1] > 255 || parts[2] > 65535) return null
        return Version(parts[0], parts[1], parts[2])
    }

    fun allowedEndpoint(
        https: Boolean, host: String, port: Int, username: String, password: String, api: Boolean,
    ): Boolean =
        https && port == 443 && username.isEmpty() && password.isEmpty() &&
            (if (api) host == "api.github.com" else host in assetHosts)

    fun apiPage(page: Int): String {
        require(page in 1..MAX_PAGES)
        return "$API_RELEASES?per_page=$PAGE_SIZE&page=$page"
    }

    private fun releaseFromTag(tag: String): Release? =
        version(tag.removePrefix("venaryo-tv-v"))?.let(::Release)?.takeIf {
            it.tag == tag && it.version.major >= 1
        }

    fun apiTag(release: Release): String {
        require(releaseFromTag(release.tag) == release)
        return "$API_RELEASES/tags/${release.tag}"
    }

    /**
     * The existing release-index job writes a canonical download table into
     * latest product release notes. It is only a locator if the independent TV
     * scan finds no eligible release. No version or APK proof comes from it.
     */
    fun indexRelease(raw: String): Release? {
        val obj = Json.parseToJsonElement(raw).jsonObject
        if (!stable(obj)) return null
        val body = obj["body"]?.jsonPrimitive?.takeIf { it.isString }?.content ?: return null
        val endMarker = "\n$INDEX_END\n"
        val end = body.indexOf(endMarker)
        if (!body.startsWith("$INDEX_START\n") || end <= INDEX_START.length ||
            body.lastIndexOf(INDEX_START) != 0 ||
            body.indexOf(INDEX_END) != end + 1 || body.lastIndexOf(INDEX_END) != end + 1
        ) return null
        val lines = body.substring(INDEX_START.length + 1, end).lines()
        val header = listOf(
            "### Latest downloads", "",
            "| Product | Version | Published (UTC) |", "| --- | --- | --- |",
        )
        if (lines.take(header.size) != header || lines.lastOrNull() != "") return null
        val row = lines.drop(header.size).dropLast(1).filter { "Venaryo TV" in it }.singleOrNull()
            ?: return null
        val match = Regex(
            """\| \[Venaryo TV\]\(${Regex.escape(RELEASE_TAGS)}/(venaryo-tv-v[0-9]+\.[0-9]+\.[0-9]+)\) \| \*\*([0-9]+\.[0-9]+\.[0-9]+)\*\* \| [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} \|""",
        ).matchEntire(row) ?: return null
        val release = releaseFromTag(match.groupValues[1]) ?: return null
        return release.takeIf { it.version.toString() == match.groupValues[2] }
    }

    /** Fetching by the selected tag must return that exact eligible stable group. */
    fun taggedRelease(raw: String, requested: Release): PublishedRelease? {
        val obj = Json.parseToJsonElement(raw).jsonObject
        require(obj.string("tag_name") == requested.tag)
        return select(listOf(obj)).newest
    }

    private fun stable(obj: JsonObject): Boolean =
        obj["draft"]?.jsonPrimitive?.booleanOrNull == false &&
            obj["prerelease"]?.jsonPrimitive?.booleanOrNull == false &&
            obj["draft"]?.jsonPrimitive?.isString == false &&
            obj["prerelease"]?.jsonPrimitive?.isString == false

    /** Only genuinely native-only historical groups may omit the Android TV manifest. */
    fun page(raw: String): Page = select(Json.parseToJsonElement(raw).jsonArray)

    private fun select(entries: List<JsonElement>): Page {
        require(entries.size <= PAGE_SIZE)
        val candidates = entries.mapNotNull { element ->
            val obj = element.jsonObject
            if (!stable(obj)) return@mapNotNull null
            val tag = obj["tag_name"]?.jsonPrimitive?.takeIf { it.isString }?.content
                ?: return@mapNotNull null
            val release = releaseFromTag(tag) ?: return@mapNotNull null
            // Only the published native-only 1.0.0 generation can be skipped.
            // A newer group with no Android assets is still an eligible group:
            // selecting it below makes missing metadata fail closed rather than
            // silently falling back to an older signed Android APK.
            if (release.version <= Version(1, 0, 0) &&
                obj["assets"]?.jsonArray.orEmpty().none {
                    val name = it.jsonObject["name"]?.jsonPrimitive?.content.orEmpty()
                    name == MANIFEST_NAME || (name.startsWith("venaryo-android-tv-") && name.endsWith(".apk"))
                }) {
                return@mapNotNull null
            }
            release to obj
        }
        // Do not fall back to an older APK when the newest eligible release
        // advertises a corrupt or incomplete bundle.
        val selected = candidates.maxByOrNull { it.first.version }?.let { (release, obj) ->
            val timestamp = obj.string("published_at")
            // GitHub provides UTC ISO timestamps, but old supported TVs lack
            // java.time. Reject malformed dates without consulting device time.
            require(Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z").matches(timestamp))
            val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.ROOT).apply {
                isLenient = false
                timeZone = TimeZone.getTimeZone("UTC")
            }
            val parsed = ParsePosition(0)
            require(format.parse(timestamp, parsed) != null && parsed.index == timestamp.length)
            val assets = obj.getValue("assets").jsonArray.map { it.jsonObject }
            fun publishedAsset(name: String, limit: Long): PublishedAsset {
                val asset = assets.single { it.string("name") == name }
                require(asset.string("state") == "uploaded")
                require(asset.string("browser_download_url") == "$RELEASES/${release.tag}/$name")
                val size = asset.number("size")
                val digest = asset.string("digest")
                require(size in 1L..limit && digest.startsWith("sha256:") &&
                    hashPattern.matches(digest.removePrefix("sha256:")))
                return PublishedAsset(size, digest.removePrefix("sha256:"))
            }
            // A grouped TV release must also contain each native TV client.
            // Validate their published metadata without downloading them.
            listOf(
                "venaryo-webos-${release.version}.ipk",
                "venaryo-tizen-${release.version}-unsigned.wgt",
                "venaryo-roku-${release.version}.zip",
            ).forEach { publishedAsset(it, Long.MAX_VALUE) }
            PublishedRelease(
                release,
                publishedAsset(MANIFEST_NAME, MAX_MANIFEST_BYTES),
                assetAbis.associateWith { publishedAsset(release.apkName(it), MAX_APK_BYTES) },
            )
        }
        return Page(selected, entries.size)
    }

    private fun JsonObject.string(key: String): String =
        getValue(key).jsonPrimitive.let { require(it.isString); it.content }

    private fun JsonObject.number(key: String): Long =
        getValue(key).jsonPrimitive.let { require(!it.isString); requireNotNull(it.longOrNull) }

    fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it) }

    fun manifest(published: PublishedRelease, bytes: ByteArray): Manifest {
        require(bytes.size.toLong() == published.manifest.size &&
            sha256(bytes) == published.manifest.sha256)
        val release = published.release
        val obj = Json.parseToJsonElement(bytes.toString(Charsets.UTF_8)).jsonObject
        require(obj.string("version") == release.version.toString())
        require(obj.string("packageId") == PACKAGE_ID)
        val code = obj.number("versionCode")
        require(code in 1L..2100000000L && code == release.version.code)
        val signer = obj.string("signerSha256")
        require(hashPattern.matches(signer))
        val assets = obj.getValue("apks").jsonObject
        require(assets.keys == assetAbis)
        val apks = assets.mapValues { (abi, value) ->
            val apk = value.jsonObject
            require(apk.string("name") == release.apkName(abi))
            val size = apk.number("size")
            val digest = apk.string("sha256")
            require(size in 1L..MAX_APK_BYTES && hashPattern.matches(digest))
            require(PublishedAsset(size, digest) == published.apks.getValue(abi))
            Apk(release, abi, size, digest)
        }
        return Manifest(release, code, signer, apks)
    }

    fun osCompatible(minSdk: Int, deviceSdk: Int): Boolean = minSdk in 1..deviceSdk

    fun certMatches(expected: String, installed: Set<String>, candidate: Set<String>) =
        installed == setOf(expected) && candidate == installed

    fun abiMatches(expected: String, packaged: Set<String>): Boolean =
        if (expected == "universal") packaged == armAbis
        else expected in armAbis && packaged == setOf(expected)
}
