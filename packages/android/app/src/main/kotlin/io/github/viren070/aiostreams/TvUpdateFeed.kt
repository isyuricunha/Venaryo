package io.github.viren070.aiostreams

import kotlinx.serialization.json.Json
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

    data class Page(val newest: Release?, val count: Int)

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
        return "https://api.github.com/repos/isyuricunha/Venaryo/releases?per_page=$PAGE_SIZE&page=$page"
    }

    /** A release can predate Android TV support; skip it unless it includes our update manifest. */
    fun page(raw: String): Page {
        val entries = Json.parseToJsonElement(raw).jsonArray
        require(entries.size <= PAGE_SIZE)
        val candidates = entries.mapNotNull { element ->
            val obj = element.jsonObject
            if (obj["draft"]?.jsonPrimitive?.booleanOrNull != false ||
                obj["prerelease"]?.jsonPrimitive?.booleanOrNull != false ||
                obj["draft"]?.jsonPrimitive?.isString == true ||
                obj["prerelease"]?.jsonPrimitive?.isString == true
            ) return@mapNotNull null
            val tag = obj["tag_name"]?.jsonPrimitive?.content ?: return@mapNotNull null
            val release = version(tag.removePrefix("venaryo-tv-v"))?.let(::Release)
                ?: return@mapNotNull null
            if (tag != release.tag || release.version.major < 1) return@mapNotNull null
            val assets = obj["assets"]?.jsonArray ?: return@mapNotNull null
            if (assets.none { it.jsonObject["name"]?.jsonPrimitive?.content == MANIFEST_NAME }) {
                return@mapNotNull null
            }
            release
        }
        return Page(candidates.maxByOrNull { it.version }, entries.size)
    }

    private fun JsonObject.string(key: String): String =
        getValue(key).jsonPrimitive.let { require(it.isString); it.content }

    private fun JsonObject.number(key: String): Long =
        getValue(key).jsonPrimitive.let { require(!it.isString); requireNotNull(it.longOrNull) }

    fun manifest(release: Release, raw: String): Manifest {
        val obj = Json.parseToJsonElement(raw).jsonObject
        require(obj.string("version") == release.version.toString())
        require(obj.string("packageId") == PACKAGE_ID)
        val code = obj.number("versionCode")
        require(code in 1L..2100000000L)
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
            Apk(release, abi, size, digest)
        }
        return Manifest(release, code, signer, apks)
    }

    fun certMatches(expected: String, installed: Set<String>, candidate: Set<String>) =
        installed == setOf(expected) && candidate == installed

    fun abiMatches(expected: String, packaged: Set<String>): Boolean =
        if (expected == "universal") packaged == armAbis
        else expected in armAbis && packaged == setOf(expected)
}
