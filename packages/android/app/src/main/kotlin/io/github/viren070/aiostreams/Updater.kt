package io.github.viren070.aiostreams

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import io.github.viren070.aiostreams.logs.AppLog
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.ZipFile
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/**
 * Updates from the release feeds, as the desktop app's: each channel's newest
 * build sits on one release that every build replaces, with an `update.json`
 * naming the APK for each kind of processor. Installing asks the user.
 */
class Updater(
    private val activity: ComponentActivity,
    private val beforeInstall: (then: () -> Unit) -> Unit,
    private val send: (JsonObject) -> Unit,
) {
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "updates") }
    private val main = Handler(Looper.getMainLooper())
    private val client = OkHttpClient()
    private val folder = File(activity.cacheDir, "updates")
    private val installed = if (!BuildConfig.TV_EDITION && "-nightly" in BuildConfig.VERSION_NAME) "nightly" else "stable"
    private var channel = installed
    private var ready: Ready? = null
    /** Waiting on the user to let this app install apps. */
    private var installing = false

    private class Ready(
        val file: File,
        val version: String,
        val tv: Pair<TvUpdateFeed.Manifest, TvUpdateFeed.Apk>? = null,
    )

    private class TvResult(val state: String, val error: String? = null)
    private var lastTvCheck: Long? = null
    private var lastTvResult: TvResult? = null
    private val tvLifecycle = Any()
    @Volatile private var tvReleased = false
    @Volatile private var currentTvCall: Call? = null
    // No mobile-feed or HTTP fallback. Asset requests may follow only GitHub's
    // expected HTTPS storage hosts, without attaching any account credentials.
    private val tvClient by lazy {
        OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .callTimeout(15, TimeUnit.MINUTES)
            .build()
    }
    private val tvMetadataClient by lazy {
        tvClient.newBuilder().callTimeout(30, TimeUnit.SECONDS).build()
    }


    private val recheck = object : Runnable {
        override fun run() {
            check(null)
            main.postDelayed(this, RECHECK_MS)
        }
    }

    private val results = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION ->
                    IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
                        ?.let { activity.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                // Android ends the app to replace it.
                PackageInstaller.STATUS_SUCCESS -> {}
                else -> {
                    val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "status $status"
                    AppLog.w(TAG, "install failed: $message")
                    worker.execute {
                        report("error", ready?.version, activity.getString(R.string.update_install_failed, message))
                    }
                }
            }
        }
    }

    init {
        ContextCompat.registerReceiver(
            activity, results, IntentFilter(INSTALLED), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        worker.execute { folder.deleteRecursively() }
        main.postDelayed(recheck, RECHECK_MS)
    }

    /** False for a message that isn't about updates. */
    fun handle(type: String, message: JsonObject): Boolean {
        when (type) {
            "update-check" -> check(message["channel"]?.jsonPrimitive?.contentOrNull)
            "update-apply" -> beforeInstall { worker.execute { apply() } }
            else -> return false
        }
        return true
    }

    fun onResume() {
        if (installing && canInstall()) {
            installing = false
            worker.execute { apply() }
        }
    }

    fun release() {
        if (BuildConfig.TV_EDITION) {
            synchronized(tvLifecycle) { tvReleased = true }
            currentTvCall?.cancel()
        }
        main.removeCallbacks(recheck)
        activity.unregisterReceiver(results)
        worker.shutdownNow()
    }

    /** `requested` null keeps the channel this copy came from. */
    private fun check(requested: String?) = worker.execute {
        // A build the release workflow didn't sign can't take its updates.
        if (BuildConfig.DEBUG) return@execute report("off")
        if (BuildConfig.TV_EDITION) {
            checkTv()
            return@execute
        }
        if (requested != null && requested != channel) {
            channel = requested
            ready?.file?.delete()
            ready = null
        }
        ready?.let { return@execute report("ready", it.version) }
        report("checking")
        var partial: File? = null
        try {
            val suffix = if (channel == "nightly") "-nightly" else ""
            val feed = "${BuildConfig.UPDATE_FEED}/venaryo-android$suffix"
            val manifest = Json.parseToJsonElement(fetch("$feed/update.json").use {
                val source = it.body.source()
                check(!source.request(65537L)) { activity.getString(R.string.update_damaged) }
                source.readUtf8()
            }).jsonObject
            // Older clients only understand the legacy archive tag at the root.
            val latest = manifest["latest"]?.jsonObject
            val update = latest ?: manifest
            val version = update["version"]!!.jsonPrimitive.content
            check(Regex("[0-9]+\\.[0-9]+\\.[0-9]+").matches(version)) { activity.getString(R.string.update_damaged) }
            val code = update["versionCode"]!!.jsonPrimitive
            check(!code.isString && code.long in 1L..2147483647L) { activity.getString(R.string.update_damaged) }
            val archive = update["archiveTag"]!!.jsonPrimitive.content
            val ordered = suffix.isEmpty() && Regex(
                """venaryo-v[0-9]+\.[0-9]+\.[0-9]+\.[0-9]{14}-android-v${Regex.escape(version)}"""
            ).matches(archive)
            check(ordered || archive == "venaryo-android-v$version$suffix" || archive == "android-v$version$suffix") {
                activity.getString(R.string.update_damaged)
            }
            if (latest != null) {
                val bridgeCode = manifest["versionCode"]!!.jsonPrimitive
                check(ordered && manifest["archiveTag"]!!.jsonPrimitive.content == "venaryo-android-v0.1.25" &&
                    !bridgeCode.isString && bridgeCode.long in 1L until code.long) {
                    activity.getString(R.string.update_damaged)
                }
            }
            // Android installs nothing older, so leaving nightlies waits for the next release.
            if (code.long <= BuildConfig.VERSION_CODE) return@execute report("current")
            val apks = update["apks"]!!.jsonObject
            val abi = Build.SUPPORTED_ABIS.firstOrNull { it in apks && it in setOf("arm64-v8a", "armeabi-v7a", "x86_64") }
                ?: return@execute report("error", error = activity.getString(R.string.update_no_build))
            val apk = apks[abi]!!.jsonObject
            val name = apk["name"]!!.jsonPrimitive.content
            val size = apk["size"]!!.jsonPrimitive
            val digest = apk["sha256"]!!.jsonPrimitive.content
            check(name == "venaryo-android-$abi$suffix-v$version-${code.long}.apk" &&
                !size.isString && size.long in 1L..(250L * 1024L * 1024L) &&
                Regex("[a-f0-9]{64}").matches(digest)) { activity.getString(R.string.update_damaged) }
            report("downloading", version)
            folder.mkdirs()
            val file = File.createTempFile("venaryo-update-", ".apk", folder)
            partial = file
            fetch("${BuildConfig.UPDATE_FEED}/$archive/$name").use { response ->
                val declared = response.body.contentLength()
                check(declared == -1L || declared == size.long) { activity.getString(R.string.update_damaged) }
                response.body.byteStream().use { input ->
                    file.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        var remaining = size.long
                        while (remaining > 0L) {
                            val n = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
                            check(n > 0) { activity.getString(R.string.update_damaged) }
                            output.write(buffer, 0, n)
                            remaining -= n
                        }
                        check(input.read() == -1) { activity.getString(R.string.update_damaged) }
                    }
                }
            }
            check(file.length() == size.long && sha256(file) == digest) {
                activity.getString(R.string.update_damaged)
            }
            ready = Ready(file, version)
            partial = null
            report("ready", version)
        } catch (e: Exception) {
            AppLog.w(TAG, "update check", e)
            report("error", error = e.message ?: e.javaClass.simpleName)
        } finally {
            partial?.delete()
        }
    }

    private fun checkTv() {
        // A TV build always remains on the grouped stable TV feed, even if a
        // stale web bridge asks for a different channel.
        if (tvReleased) return
        channel = "stable"
        ready?.let { return report("ready", it.version) }
        val now = SystemClock.elapsedRealtime()
        val previous = lastTvCheck
        if (previous != null && now - previous < TV_RECHECK_COOLDOWN_MS) {
            lastTvResult?.let { return report(it.state, error = it.error) }
        }
        fun done(state: String, error: String? = null) {
            lastTvCheck = SystemClock.elapsedRealtime()
            lastTvResult = TvResult(state, error)
            report(state, error = error)
        }
        val noBuild = activity.getString(R.string.update_no_build)
        if (Build.SUPPORTED_ABIS.none { it in TvUpdateFeed.armAbis }) {
            return done("error", noBuild)
        }
        report("checking")
        var partial: File? = null
        try {
            check(activity.packageName == TvUpdateFeed.PACKAGE_ID)
            // Scan bounded pages of actual release metadata for the independent
            // TV group first. The TV release publisher makes versions monotonic.
            var published: TvUpdateFeed.PublishedRelease? = null
            for (number in 1..TvUpdateFeed.MAX_PAGES) {
                val page = TvUpdateFeed.page(tvText(TvUpdateFeed.apiPage(number), TvUpdateFeed.MAX_METADATA_BYTES, true))
                published = page.newest
                if (published != null || page.count < TvUpdateFeed.PAGE_SIZE) break
            }
            if (published == null) {
                // Other product releases may push the TV group beyond the scan.
                // The existing cross-product index can locate its exact tag,
                // but only the separately fetched stable TV release can prove
                // its assets. Never treat the server's latest as an update.
                val locator = TvUpdateFeed.indexRelease(
                    tvText(TvUpdateFeed.INDEX_URL, TvUpdateFeed.MAX_METADATA_BYTES, true),
                )
                val installedVersion = requireNotNull(TvUpdateFeed.version(BuildConfig.VERSION_NAME))
                if (locator != null && locator.version >= installedVersion) {
                    published = TvUpdateFeed.taggedRelease(
                        tvText(TvUpdateFeed.apiTag(locator), TvUpdateFeed.MAX_METADATA_BYTES, true),
                        locator,
                    )
                }
            }
            if (published == null) return done("error", activity.getString(R.string.update_tv_feed_unavailable))
            val release = published.release
            val manifest = TvUpdateFeed.manifest(
                published,
                tvBytes(release.manifestUrl, published.manifest.size),
            )
            check(certificates(installedPackage()) == setOf(manifest.signerSha256))
            if (!manifest.newerThan(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE.toLong())) {
                return done("current")
            }
            val apk = manifest.preferred(Build.SUPPORTED_ABIS.toList()) ?: return done("error", noBuild)
            folder.mkdirs()
            // The package installer needs staging space as well as the download.
            if (folder.usableSpace < (apk.size * 2L + TV_DISK_RESERVE_BYTES)) {
                return done("error", activity.getString(R.string.update_tv_no_space))
            }
            report("downloading", release.version.toString())
            val file = File.createTempFile("venaryo-tv-update-", ".apk", folder)
            partial = file
            fetchTv(apk.url, false, false).use { response ->
                val declared = response.body.contentLength()
                check(declared == -1L || declared == apk.size)
                response.body.byteStream().use { input ->
                    file.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        var remaining = apk.size
                        while (remaining > 0L) {
                            val n = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
                            check(n > 0)
                            output.write(buffer, 0, n)
                            remaining -= n
                        }
                        check(input.read() == -1)
                    }
                }
            }
            validateTvApk(file, manifest, apk)
            synchronized(tvLifecycle) {
                check(!tvReleased)
                ready = Ready(file, release.version.toString(), manifest to apk)
                partial = null
            }
            report("ready", release.version.toString())
        } catch (e: TvFeedHttpError) {
            done("error", activity.getString(R.string.update_feed_answered, e.status))
        } catch (e: Exception) {
            AppLog.w(TAG, "TV update check failed: ${e.javaClass.simpleName}")
            done("error", activity.getString(R.string.update_damaged))
        } finally {
            currentTvCall = null
            partial?.delete()
        }
    }

    private class TvFeedHttpError(val status: Int) : Exception()

    private fun tvText(url: String, limit: Long, api: Boolean): String =
        tvBytes(url, limit, api).toString(Charsets.UTF_8)

    private fun tvBytes(url: String, limit: Long, api: Boolean = false): ByteArray =
        fetchTv(url, true, api).use {
            val size = it.body.contentLength()
            check(size == -1L || size in 1L..limit)
            val source = it.body.source()
            check(!source.request(limit + 1L))
            source.readByteArray()
        }

    private fun fetchTv(url: String, metadata: Boolean, api: Boolean): Response {
        val transport = if (metadata) tvMetadataClient else tvClient
        var request = Request.Builder().url(url).apply {
            if (api) {
                header("Accept", "application/vnd.github+json")
                header("X-GitHub-Api-Version", "2022-11-28")
            }
        }.build()
        val deadline = SystemClock.elapsedRealtime() + if (metadata) 30_000L else 15L * 60L * 1000L
        repeat(TV_REDIRECT_LIMIT + 1) {
            check(!tvReleased)
            val target = request.url
            check(TvUpdateFeed.allowedEndpoint(
                target.isHttps, target.host, target.port, target.username, target.password, api,
            ))
            val remaining = deadline - SystemClock.elapsedRealtime()
            check(remaining > 0)
            val call = transport.newCall(request)
            call.timeout().timeout(remaining, TimeUnit.MILLISECONDS)
            currentTvCall = call
            if (tvReleased) call.cancel()
            val response = call.execute()
            if (response.isSuccessful) return response
            if (!response.isRedirect) {
                response.close()
                throw TvFeedHttpError(response.code)
            }
            val next = response.use { target.resolve(it.header("Location") ?: error("Missing redirect")) }
                ?: error("Invalid redirect")
            request = request.newBuilder().url(next).build()
        }
        error("Too many TV update redirects")
    }

    @Suppress("DEPRECATION")
    private fun signingFlag(): Int = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        PackageManager.GET_SIGNING_CERTIFICATES
    } else PackageManager.GET_SIGNATURES

    @Suppress("DEPRECATION")
    private fun installedPackage(): PackageInfo =
        activity.packageManager.getPackageInfo(activity.packageName, signingFlag())

    @Suppress("DEPRECATION")
    private fun certificates(info: PackageInfo): Set<String> {
        val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.signingInfo?.apkContentsSigners
        } else info.signatures
        return signatures.orEmpty().mapTo(mutableSetOf()) {
            MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).joinToString("") { byte -> "%02x".format(byte) }
        }
    }

    @Suppress("DEPRECATION")
    private fun validateTvApk(file: File, manifest: TvUpdateFeed.Manifest, apk: TvUpdateFeed.Apk) {
        check(file.length() == apk.size && sha256(file) == apk.sha256)
        val installed = installedPackage()
        val candidate = activity.packageManager.getPackageArchiveInfo(file.absolutePath, signingFlag())
            ?: error("Invalid TV APK")
        check(candidate.packageName == TvUpdateFeed.PACKAGE_ID &&
            candidate.packageName == installed.packageName &&
            candidate.versionName == manifest.release.version.toString())
        check(TvUpdateFeed.osCompatible(
            candidate.applicationInfo?.minSdkVersion ?: error("Missing APK application metadata"),
            Build.VERSION.SDK_INT,
        ))
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) candidate.longVersionCode
            else candidate.versionCode.toLong()
        check(code == manifest.versionCode &&
            manifest.newerThan(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE.toLong()))
        check(TvUpdateFeed.certMatches(manifest.signerSha256, certificates(installed), certificates(candidate)))
        // Check the actual packaged native architecture, not just its filename.
        ZipFile(file).use { zip ->
            val abis = zip.entries().asSequence().mapNotNull { entry ->
                if (!entry.isDirectory && entry.name.startsWith("lib/") && entry.name.endsWith(".so"))
                    entry.name.split('/').getOrNull(1) else null
            }.toSet()
            check(TvUpdateFeed.abiMatches(apk.abi, abis))
        }
        // The Android package installer still performs its own signature and
        // update checks; these are additional checks before offering Install.
    }

    /** Before Android 8 one setting allows every source, and the installer asks for it itself. */
    private fun canInstall() =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()

    private fun apply() {
        val update = ready ?: return
        if (!canInstall()) {
            installing = true
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
            if (!BuildConfig.TV_EDITION) {
                activity.startActivity(intent)
            } else {
                try {
                    activity.startActivity(intent)
                } catch (_: Exception) {
                    // Some OEM TVs use a different settings screen. Do not
                    // bypass Android's installation permission on those TVs.
                    installing = false
                    report("error", update.version, activity.getString(R.string.update_tv_permission))
                }
            }
            return
        }
        if (BuildConfig.TV_EDITION) {
            try {
                val (manifest, apk) = requireNotNull(update.tv)
                validateTvApk(update.file, manifest, apk)
            } catch (_: Exception) {
                // Never get stuck reporting Ready for an interrupted/corrupted
                // cached update. The next check may fetch a fresh verified copy.
                update.file.delete()
                ready = null
                lastTvCheck = null
                lastTvResult = null
                return report("error", error = activity.getString(R.string.update_damaged))
            }
        }
        var tvSession: Int? = null
        try {
            val installer = activity.packageManager.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                setAppPackageName(activity.packageName)
                // The default, internal storage only, refuses to update an app on an SD card used as internal storage.
                setInstallLocation(PackageInfo.INSTALL_LOCATION_AUTO)
                // Once this app installed itself, Android lets it update without asking.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
            }
            val id = installer.createSession(params)
            if (BuildConfig.TV_EDITION) tvSession = id
            UpdatedReceiver.expect(activity, update.version)
            installer.openSession(id).use { session ->
                session.openWrite("update.apk", 0, update.file.length()).use { out ->
                    update.file.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                val done = PendingIntent.getBroadcast(
                    activity, id, Intent(INSTALLED).setPackage(activity.packageName),
                    PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                )
                session.commit(done.intentSender)
                tvSession = null
            }
        } catch (e: Exception) {
            tvSession?.let { id -> runCatching { activity.packageManager.packageInstaller.abandonSession(id) } }
            AppLog.w(TAG, "install", e)
            report("error", update.version, activity.getString(R.string.update_install_failed, e.message))
        }
    }

    private fun fetch(url: String) = client.newCall(Request.Builder().url(url).build()).execute().also {
        if (!it.isSuccessful) {
            it.close()
            error(activity.getString(R.string.update_feed_answered, it.code))
        }
    }

    private fun report(state: String, version: String? = null, error: String? = null) {
        val message = buildJsonObject {
            put("type", "update-state")
            put("state", state)
            put("channel", channel)
            put("version", version)
            put("error", error)
        }
        main.post { if (!BuildConfig.TV_EDITION || !tvReleased) send(message) }
    }

    private companion object {
        const val TAG = "updates"
        val INSTALLED = BuildConfig.APPLICATION_ID + ".UPDATE_INSTALLED"
        const val RECHECK_MS = 6 * 60 * 60 * 1000L
        const val TV_RECHECK_COOLDOWN_MS = 60_000L
        const val TV_DISK_RESERVE_BYTES = 16L * 1024L * 1024L
        const val TV_REDIRECT_LIMIT = 5

        fun sha256(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(1 shl 16)
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    digest.update(buffer, 0, n)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
