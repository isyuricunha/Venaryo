package io.github.viren070.aiostreams

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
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

    @Test fun groupedReleaseDiscoveryRejectsOtherProductsAndPrereleases() {
        val raw = """[
          {"tag_name":"venaryo-v9.0.0","draft":false,"prerelease":false,"assets":[{"name":"android-tv-update.json"}]},
          {"tag_name":"venaryo-tv-v2.0.0","draft":true,"prerelease":false,"assets":[{"name":"android-tv-update.json"}]},
          {"tag_name":"venaryo-tv-v1.9.0","draft":false,"prerelease":true,"assets":[{"name":"android-tv-update.json"}]},
          {"tag_name":"venaryo-tv-v1.8.0-nightly","draft":false,"prerelease":false,"assets":[{"name":"android-tv-update.json"}]},
          {"tag_name":"venaryo-tv-v1.0.0","draft":false,"prerelease":false,"assets":[]},
          {"tag_name":"venaryo-tv-v1.1.0","draft":false,"prerelease":false,"assets":[{"name":"android-tv-update.json"}]},
          {"tag_name":"venaryo-tv-v1.2.3","draft":false,"prerelease":false,"assets":[{"name":"android-tv-update.json","browser_download_url":"https://untrusted.invalid/release"}]}
        ]"""
        val page = TvUpdateFeed.page(raw)
        assertEquals(7, page.count)
        assertEquals(release, page.newest)
        assertEquals("https://github.com/isyuricunha/Venaryo/releases/download/venaryo-tv-v1.2.3/android-tv-update.json", page.newest!!.manifestUrl)
        assertNull(TvUpdateFeed.page("[]").newest)
        assertTrue(TvUpdateFeed.apiPage(1).startsWith("https://api.github.com/repos/isyuricunha/Venaryo/releases?"))
    }

    @Test fun picksOnlyTheDevicePreferredArmsAndExactImmutableNames() {
        val info = TvUpdateFeed.manifest(release, manifest().toString())
        val arm = info.preferred(listOf("arm64-v8a", "armeabi-v7a"))!!
        assertEquals("arm64-v8a", arm.abi)
        val v7 = info.preferred(listOf("armeabi-v7a"))!!
        assertEquals("armeabi-v7a", v7.abi)
        assertEquals("https://github.com/isyuricunha/Venaryo/releases/download/venaryo-tv-v1.2.3/venaryo-android-tv-armeabi-v7a-1.2.3.apk", v7.url)
        assertNull(info.preferred(listOf("x86_64", "x86")))
        assertEquals("venaryo-android-tv-universal-1.2.3.apk", info.apks.getValue("universal").name)
    }

    @Test fun bothVersionAndCodeMustMoveForward() {
        val info = TvUpdateFeed.manifest(release, manifest().toString())
        assertTrue(info.newerThan("1.2.2", 100L))
        assertFalse(info.newerThan("1.2.2", info.versionCode))
        assertFalse(info.newerThan("1.2.3", 100L))
        assertFalse(info.newerThan("1.9.0", 100L))
    }

    @Test fun rejectsWrongIdentityVersionsSignerAndOutOfRangeCode() {
        val original = manifest()
        val replacements = listOf(
            "packageId" to JsonPrimitive("io.github.isyuricunha.venaryo"),
            "version" to JsonPrimitive("1.2.03"),
            "versionCode" to JsonPrimitive("16908292"),
            "versionCode" to JsonPrimitive(0),
            "versionCode" to JsonPrimitive(2100000001),
            "signerSha256" to JsonPrimitive("invalid"),
        )
        for ((key, value) in replacements) {
            assertThrows(IllegalArgumentException::class.java) {
                TvUpdateFeed.manifest(release, JsonObject(original + (key to value)).toString())
            }
        }
    }

    @Test fun rejectsMissingAbiExtraAbiMobileAssetBadDigestAndSize() {
        val raw = manifest().toString()
        val apks = manifest().getValue("apks").jsonObject
        assertThrows(IllegalArgumentException::class.java) {
            TvUpdateFeed.manifest(release, JsonObject(manifest() + ("apks" to JsonObject(apks - "universal"))).toString())
        }
        val variants = listOf(
            raw.replace("venaryo-android-tv-arm64", "venaryo-android-arm64"),
            raw.replace(digest, "bad"),
            raw.replace("12345", "999999999"),
            JsonObject(manifest() + ("apks" to JsonObject(apks + ("x86_64" to apks.getValue("arm64-v8a"))))).toString(),
        )
        for (variant in variants) assertThrows(IllegalArgumentException::class.java) {
            TvUpdateFeed.manifest(release, variant)
        }
    }

    @Test fun rejectsDifferentSigningIdentityAndNativeAbi() {
        assertTrue(TvUpdateFeed.certMatches(signer, setOf(signer), setOf(signer)))
        assertFalse(TvUpdateFeed.certMatches(signer, setOf(signer), setOf(digest)))
        assertFalse(TvUpdateFeed.certMatches(signer, setOf(digest), setOf(digest)))
        assertFalse(TvUpdateFeed.certMatches(signer, emptySet(), emptySet()))
        assertTrue(TvUpdateFeed.abiMatches("universal", setOf("arm64-v8a", "armeabi-v7a")))
        assertTrue(TvUpdateFeed.abiMatches("armeabi-v7a", setOf("armeabi-v7a")))
        assertFalse(TvUpdateFeed.abiMatches("arm64-v8a", setOf("armeabi-v7a")))
        assertFalse(TvUpdateFeed.abiMatches("universal", setOf("arm64-v8a")))
        assertFalse(TvUpdateFeed.abiMatches("universal", setOf("arm64-v8a", "armeabi-v7a", "x86_64")))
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
