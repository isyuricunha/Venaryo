package io.github.viren070.aiostreams

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class TvUpdateFeedTest {
    private val release = TvUpdateFeed.Release(TvUpdateFeed.Version(1, 2, 3))
    private val signer = "a".repeat(64)
    private val digest = "b".repeat(64)

    private fun manifest(): JsonObject = Json.parseToJsonElement("""
        {
          "version":"1.2.3",
          "versionCode":16908292,
          "packageId":"io.github.isyuricunha.venaryo.tv",
          "signerSha256":"$signer",
          "apks":{
            "arm64-v8a":{"name":"venaryo-android-tv-arm64-v8a-1.2.3.apk","size":12345,"sha256":"$digest"},
            "armeabi-v7a":{"name":"venaryo-android-tv-armeabi-v7a-1.2.3.apk","size":23456,"sha256":"$digest"},
            "universal":{"name":"venaryo-android-tv-universal-1.2.3.apk","size":34567,"sha256":"$digest"}
          }
        }
    """).jsonObject

    private fun asset(r: TvUpdateFeed.Release, name: String, size: Long, sha: String): JsonObject =
        JsonObject(mapOf(
            "name" to JsonPrimitive(name),
            "state" to JsonPrimitive("uploaded"),
            "size" to JsonPrimitive(size),
            "digest" to JsonPrimitive("sha256:$sha"),
            "browser_download_url" to JsonPrimitive("https://github.com/isyuricunha/Venaryo/releases/download/${r.tag}/$name"),
        ))

    private fun releaseMetadata(
        raw: String = manifest().toString(),
        r: TvUpdateFeed.Release = release,
    ): JsonObject {
        val bytes = raw.toByteArray()
        return JsonObject(mapOf(
            "tag_name" to JsonPrimitive(r.tag),
            "draft" to JsonPrimitive(false),
            "prerelease" to JsonPrimitive(false),
            "published_at" to JsonPrimitive("2026-12-29T07:43:10Z"),
            "assets" to JsonArray(listOf(
                asset(r, TvUpdateFeed.MANIFEST_NAME, bytes.size.toLong(), TvUpdateFeed.sha256(bytes)),
                asset(r, r.apkName("arm64-v8a"), 12345, digest),
                asset(r, r.apkName("armeabi-v7a"), 23456, digest),
                asset(r, r.apkName("universal"), 34567, digest),
                asset(r, "venaryo-webos-${r.version}.ipk", 45678, digest),
                asset(r, "venaryo-tizen-${r.version}-unsigned.wgt", 56789, digest),
                asset(r, "venaryo-roku-${r.version}.zip", 67890, digest),
            )),
        ))
    }

    private fun indexBody(r: TvUpdateFeed.Release = release): String = """
        <!-- venaryo-downloads:start -->
        ### Latest downloads

        | Product | Version | Published (UTC) |
        | --- | --- | --- |
        | [Venaryo](https://github.com/isyuricunha/Venaryo/releases/tag/venaryo-v1.28.0) | **1.28.0** | 2026-12-29 07:43 |
        | [Venaryo TV](https://github.com/isyuricunha/Venaryo/releases/tag/${r.tag}) | **${r.version}** | 2026-12-29 07:43 |

        <!-- venaryo-downloads:end -->

        Original notes
    """.trimIndent()

    private fun indexMetadata(body: String = indexBody()): JsonObject = JsonObject(mapOf(
        "tag_name" to JsonPrimitive("venaryo-v1.28.0"),
        "draft" to JsonPrimitive(false),
        "prerelease" to JsonPrimitive(false),
        "body" to JsonPrimitive(body),
    ))

    private fun published(raw: String = manifest().toString()) =
        requireNotNull(TvUpdateFeed.page(JsonArray(listOf(releaseMetadata(raw))).toString()).newest)

    private fun parse(raw: String = manifest().toString()) =
        TvUpdateFeed.manifest(published(raw), raw.toByteArray())

    private fun rejected(block: () -> Any?) {
        assertTrue("Expected invalid TV metadata to fail closed", runCatching(block).isFailure)
    }

    @Test fun groupedReleaseDiscoveryRejectsOtherProductsAndPrereleases() {
        val good = releaseMetadata()
        val old = releaseMetadata(r = TvUpdateFeed.Release(TvUpdateFeed.Version(1, 1, 0)))
        val legacy = JsonObject(good + ("tag_name" to JsonPrimitive("venaryo-tv-v1.0.0")) +
            ("assets" to JsonArray(emptyList())))
        val ignored = listOf(
            JsonObject(good + ("tag_name" to JsonPrimitive("venaryo-v9.0.0"))),
            JsonObject(good + ("tag_name" to JsonPrimitive("venaryo-tv-v2.0.0")) + ("draft" to JsonPrimitive(true))),
            JsonObject(good + ("tag_name" to JsonPrimitive("venaryo-tv-v1.9.0")) + ("prerelease" to JsonPrimitive(true))),
            JsonObject(good + ("tag_name" to JsonPrimitive("venaryo-tv-v1.8.0-nightly"))),
            legacy,
        )
        val page = TvUpdateFeed.page(JsonArray(ignored + old + good).toString())
        assertEquals(7, page.count)
        assertEquals(release, page.newest!!.release)
        assertEquals("https://github.com/isyuricunha/Venaryo/releases/download/venaryo-tv-v1.2.3/android-tv-update.json", page.newest.release.manifestUrl)
        assertNull(TvUpdateFeed.page("[]").newest)
        assertTrue(TvUpdateFeed.apiPage(1).startsWith("https://api.github.com/repos/isyuricunha/Venaryo/releases?"))
    }

    @Test fun boundedIndexLookupAcceptsOnlyCanonicalTvLocator() {
        val body = indexBody()
        val row = body.lines().single { "| [Venaryo TV]" in it }
        val good = indexMetadata()
        assertEquals(release, TvUpdateFeed.indexRelease(good.toString()))
        assertEquals("https://api.github.com/repos/isyuricunha/Venaryo/releases/latest", TvUpdateFeed.INDEX_URL)
        assertEquals("https://api.github.com/repos/isyuricunha/Venaryo/releases/tags/venaryo-tv-v1.2.3", TvUpdateFeed.apiTag(release))
        val malformed = listOf(
            body.replace("<!-- venaryo-downloads:start -->\n", ""),
            body.replace("<!-- venaryo-downloads:end -->", ""),
            "Original notes\n$body",
            body.replace(row, "$row\n$row"),
            body.replace(row, "$row\n<!-- venaryo-downloads:end -->extra"),
            body.replace(row, "") + "\n$row",
            body.replace("https://github.com/isyuricunha/Venaryo/releases/tag/venaryo-tv", "https://evil.invalid/releases/tag/venaryo-tv"),
            body.replace("venaryo-tv-v1.2.3", "venaryo-android-v1.2.3"),
            body.replace("**1.2.3**", "**1.2.4**"),
            body.replace("1.2.3", "1.2.03"),
            body.replace("venaryo-tv-v1.2.3", "venaryo-tv-v1.2.3?query=1"),
        )
        for (invalid in malformed) assertNull(TvUpdateFeed.indexRelease(indexMetadata(invalid).toString()))
        assertNull(TvUpdateFeed.indexRelease(JsonObject(good - "body").toString()))
        assertNull(TvUpdateFeed.indexRelease(JsonObject(good + ("draft" to JsonPrimitive(true))).toString()))
        assertNull(TvUpdateFeed.indexRelease(JsonObject(good + ("prerelease" to JsonPrimitive(true))).toString()))
    }

    @Test fun indexedTagIsVerifiedAgainstActualStableCompleteTvMetadata() {
        val good = releaseMetadata()
        val assets = good.getValue("assets").jsonArray
        assertEquals(release, TvUpdateFeed.taggedRelease(good.toString(), release)!!.release)
        rejected {
            TvUpdateFeed.taggedRelease(good.toString(), TvUpdateFeed.Release(TvUpdateFeed.Version(1, 2, 4)))
        }
        rejected {
            TvUpdateFeed.taggedRelease(JsonObject(good + ("assets" to JsonArray(assets.drop(4)))).toString(), release)
        }
        assertNull(TvUpdateFeed.taggedRelease(JsonObject(good + ("prerelease" to JsonPrimitive(true))).toString(), release))
        val legacy = TvUpdateFeed.Release(TvUpdateFeed.Version(1, 0, 0))
        val nativeOnly = JsonObject(releaseMetadata(r = legacy) + ("assets" to JsonArray(assets.drop(4))))
        assertEquals(legacy, TvUpdateFeed.indexRelease(indexMetadata(indexBody(legacy)).toString()))
        assertNull(TvUpdateFeed.taggedRelease(nativeOnly.toString(), legacy))
    }

    @Test fun pickDevicePreferredArmsAndExactImmutableNames() {
        val info = parse()
        val arm = info.preferred(listOf("arm64-v8a", "armeabi-v7a"))!!
        assertEquals("arm64-v8a", arm.abi)
        val v7 = info.preferred(listOf("armeabi-v7a"))!!
        assertEquals("armeabi-v7a", v7.abi)
        assertEquals("https://github.com/isyuricunha/Venaryo/releases/download/venaryo-tv-v1.2.3/venaryo-android-tv-armeabi-v7a-1.2.3.apk", v7.url)
        assertNull(info.preferred(listOf("x86_64", "x86")))
        assertEquals("venaryo-android-tv-universal-1.2.3.apk", info.apks.getValue("universal").name)
    }

    @Test fun bothVersionAndCodeMustMoveForward() {
        val info = parse()
        assertEquals(16908292L, release.version.code)
        assertTrue(info.newerThan("1.2.2", 100L))
        assertFalse(info.newerThan("1.2.2", info.versionCode))
        assertFalse(info.newerThan("1.2.3", 100L))
        assertFalse(info.newerThan("1.9.0", 100L))
    }

    @Test fun rejectsWrongIdentityVersionsSignerAndInconsistentCode() {
        val original = manifest()
        val replacements = listOf(
            "packageId" to JsonPrimitive("io.github.isyuricunha.venaryo"),
            "version" to JsonPrimitive("1.2.03"),
            "versionCode" to JsonPrimitive("16908292"),
            "versionCode" to JsonPrimitive(16908293),
            "versionCode" to JsonPrimitive(0),
            "versionCode" to JsonPrimitive(2100000001),
            "signerSha256" to JsonPrimitive("invalid"),
        )
        for ((key, value) in replacements) {
            rejected { parse(JsonObject(original + (key to value)).toString()) }
        }
    }

    @Test fun rejectsMissingAbiExtraAbiMobileAssetBadDigestAndSize() {
        val raw = manifest().toString()
        val apks = manifest().getValue("apks").jsonObject
        rejected { parse(JsonObject(manifest() + ("apks" to JsonObject(apks - "universal"))).toString()) }
        val variants = listOf(
            raw.replace("venaryo-android-tv-arm64", "venaryo-android-arm64"),
            raw.replace(digest, "bad"),
            raw.replace("12345", "999999999"),
            JsonObject(manifest() + ("apks" to JsonObject(apks + ("x86_64" to apks.getValue("arm64-v8a"))))).toString(),
        )
        for (variant in variants) rejected { parse(variant) }
    }

    @Test fun verifiesExactPublishedManifestBytesAndEveryApkDescriptor() {
        val raw = manifest().toString()
        val proof = published(raw)
        rejected { TvUpdateFeed.manifest(proof, raw.dropLast(1).toByteArray()) }
        rejected { TvUpdateFeed.manifest(proof, raw.replace("1.2.3", "1.2.4").toByteArray()) }
        for (abi in TvUpdateFeed.assetAbis) {
            val previous = proof.apks.getValue(abi)
            rejected { TvUpdateFeed.manifest(proof.copy(apks = proof.apks + (abi to previous.copy(size = previous.size + 1))), raw.toByteArray()) }
            rejected { TvUpdateFeed.manifest(proof.copy(apks = proof.apks + (abi to previous.copy(sha256 = signer))), raw.toByteArray()) }
        }
    }

    @Test fun rejectsIncompleteOrForgedGitHubMetadataWithoutFallingBack() {
        val good = releaseMetadata()
        val old = releaseMetadata(r = TvUpdateFeed.Release(TvUpdateFeed.Version(1, 1, 0)))
        val assets = good.getValue("assets").jsonArray
        fun alteredAsset(index: Int, key: String, value: JsonPrimitive): JsonObject {
            val changed = assets.mapIndexed { i, entry ->
                if (i == index) JsonObject(entry.jsonObject + (key to value)) else entry
            }
            return JsonObject(good + ("assets" to JsonArray(changed)))
        }
        val malformed = listOf(
            JsonObject(good - "published_at"),
            JsonObject(good + ("published_at" to JsonPrimitive("2026-02-30T10:00:00Z"))),
            JsonObject(good + ("assets" to JsonArray(assets.drop(1)))),
            JsonObject(good + ("assets" to JsonArray(emptyList()))),
            JsonObject(good - "assets"),
            JsonObject(good + ("assets" to JsonArray(assets.drop(4)))),
            JsonObject(good + ("assets" to JsonArray(assets.take(4)))),
            JsonObject(good + ("assets" to JsonArray(listOf(assets[1])))),
            JsonObject(good + ("assets" to JsonArray(assets.filterIndexed { i, _ -> i != 3 }))),
            JsonObject(good + ("assets" to JsonArray(assets.filterIndexed { i, _ -> i != 4 }))),
            JsonObject(good + ("assets" to JsonArray(assets.filterIndexed { i, _ -> i != 5 }))),
            JsonObject(good + ("assets" to JsonArray(assets.dropLast(1)))),
            JsonObject(good + ("assets" to JsonArray(assets + assets.first()))),
            alteredAsset(0, "state", JsonPrimitive("starter")),
            alteredAsset(0, "digest", JsonPrimitive("invalid")),
            alteredAsset(0, "size", JsonPrimitive(65537)),
            alteredAsset(1, "browser_download_url", JsonPrimitive("https://untrusted.invalid/asset")),
            alteredAsset(2, "digest", JsonPrimitive("sha256:INVALID")),
            alteredAsset(3, "size", JsonPrimitive("34567")),
            alteredAsset(4, "digest", JsonPrimitive("invalid")),
            alteredAsset(5, "browser_download_url", JsonPrimitive("https://untrusted.invalid/asset")),
            alteredAsset(6, "state", JsonPrimitive("starter")),
        )
        for (invalid in malformed) {
            rejected { TvUpdateFeed.page(JsonArray(listOf(invalid, old)).toString()) }
        }
    }

    @Test fun rejectsDifferentSigningIdentityNativeAbiAndUnsupportedOs() {
        assertTrue(TvUpdateFeed.certMatches(signer, setOf(signer), setOf(signer)))
        assertFalse(TvUpdateFeed.certMatches(signer, setOf(signer), setOf(digest)))
        assertFalse(TvUpdateFeed.certMatches(signer, setOf(digest), setOf(digest)))
        assertFalse(TvUpdateFeed.certMatches(signer, emptySet(), emptySet()))
        assertTrue(TvUpdateFeed.abiMatches("universal", setOf("arm64-v8a", "armeabi-v7a")))
        assertTrue(TvUpdateFeed.abiMatches("armeabi-v7a", setOf("armeabi-v7a")))
        assertFalse(TvUpdateFeed.abiMatches("arm64-v8a", setOf("armeabi-v7a")))
        assertFalse(TvUpdateFeed.abiMatches("universal", setOf("arm64-v8a")))
        assertFalse(TvUpdateFeed.abiMatches("universal", setOf("arm64-v8a", "armeabi-v7a", "x86_64")))
        assertTrue(TvUpdateFeed.osCompatible(24, 24))
        assertFalse(TvUpdateFeed.osCompatible(25, 24))
        assertFalse(TvUpdateFeed.osCompatible(0, 24))
    }

    @Test fun rejectsUntrustedRedirectDestinationsAndInsecureTransport() {
        val policy = TvUpdateFeed
        assertTrue(policy.allowedEndpoint(true, "api.github.com", 443, "", "", true))
        assertTrue(policy.allowedEndpoint(true, "github.com", 443, "", "", false))
        assertTrue(policy.allowedEndpoint(true, "release-assets.githubusercontent.com", 443, "", "", false))
        assertFalse(policy.allowedEndpoint(false, "github.com", 443, "", "", false))
        assertFalse(policy.allowedEndpoint(true, "github.com", 8080, "", "", false))
        assertFalse(policy.allowedEndpoint(true, "github.com", 443, "name", "", false))
        assertFalse(policy.allowedEndpoint(true, "github.com.example.invalid", 443, "", "", false))
        assertFalse(policy.allowedEndpoint(true, "github.com", 443, "", "", true))
    }
}
