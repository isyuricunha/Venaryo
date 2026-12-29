package io.github.viren070.aiostreams

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

/** No persistent foreground service. Android owns the schedule, including after reboot. */
class NoticeJob : JobService() {
    private var active: JobParameters? = null

    override fun onStartJob(params: JobParameters): Boolean {
        active = params
        checkNow(this) {
            if (active === params) {
                active = null
                jobFinished(params, false)
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        active = null
        return false
    }

    companion object {
        private const val ID = 4107
        private const val CHANNEL = "venaryo-notices"
        private val worker = Executors.newSingleThreadExecutor()
        private val main = Handler(Looper.getMainLooper())
        private val http by lazy {
            OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
                .callTimeout(20, TimeUnit.SECONDS).build()
        }

        private fun saved(context: Context) =
            context.getSharedPreferences(CHANNEL, Context.MODE_PRIVATE)

        private fun withdrawVisible(context: Context) {
            val prefs = saved(context)
            val manager = NotificationManagerCompat.from(context)
            for (key in prefs.getStringSet("active", emptySet()).orEmpty()) manager.cancel(key, ID)
            prefs.edit().remove("active").apply()
        }

        private fun clear(context: Context) {
            withdrawVisible(context)
            saved(context).edit().clear().apply()
            context.getSystemService(JobScheduler::class.java).cancel(ID)
        }

        fun configure(context: Context, message: JsonObject): Boolean {
            val prefs = saved(context)
            val owner = message["owner"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val action = message["action"]?.jsonPrimitive?.contentOrNull
            val same = owner.isNotEmpty() && prefs.getString("owner", null) == owner
            val manager = NotificationManagerCompat.from(context)
            if (action == "off" || (action == "sync" && !same)) {
                clear(context)
                return false
            }
            if (action == "status") return same && manager.areNotificationsEnabled() &&
                manager.getNotificationChannelCompat(CHANNEL)?.importance != NotificationManagerCompat.IMPORTANCE_NONE
            if (action == "on") {
                val url = message["url"]?.jsonPrimitive?.contentOrNull?.toHttpUrlOrNull() ?: return false
                val grant = message["grant"]?.jsonPrimitive?.contentOrNull ?: return false
                if (!url.isHttps || url.username.isNotEmpty() || url.password.isNotEmpty() ||
                    !url.encodedPath.endsWith("/Venaryo/Notices/Device") || url.query != null ||
                    owner.isEmpty() || !Regex("[a-zA-Z0-9_=-]{1,8192}").matches(grant)) return false
                manager.createNotificationChannel(
                    NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_DEFAULT)
                        .setName("Venaryo").build()
                )
                if (!manager.areNotificationsEnabled() ||
                    manager.getNotificationChannelCompat(CHANNEL)?.importance == NotificationManagerCompat.IMPORTANCE_NONE
                ) return false
                if (!same) clear(context)
                prefs.edit().putString("owner", owner).putString("url", url.toString())
                    .putString("grant", grant).apply()
            } else if (!same || action != "sync") return false
            val scheduler = context.getSystemService(JobScheduler::class.java)
            if (scheduler.getPendingJob(ID) == null) {
                val job = JobInfo.Builder(ID, ComponentName(context, NoticeJob::class.java))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true).setPeriodic(15 * 60 * 1000L).build()
                if (scheduler.schedule(job) != JobScheduler.RESULT_SUCCESS) {
                    clear(context)
                    return false
                }
            }
            checkNow(context)
            return true
        }

        fun checkNow(context: Context, done: () -> Unit = {}) {
            val app = context.applicationContext
            val prefs = saved(app)
            val grant = prefs.getString("grant", null) ?: return done()
            val url = prefs.getString("url", null) ?: return done()
            worker.execute {
                val result = runCatching {
                    val request = Request.Builder().url(url).header("Authorization", "Bearer $grant").build()
                    http.newCall(request).execute().use { response ->
                        noticeFeed(response.code) {
                            val source = response.body.source()
                            check(!source.request(1_048_577))
                            JSONObject(source.readUtf8())
                        }
                    }
                }
                main.post {
                    try {
                        if (prefs.getString("grant", null) == grant) {
                            when (val reply = result.getOrNull()) {
                                NoticeFeed.Reauthorize -> clear(app)
                                NoticeFeed.Withhold -> withdrawVisible(app)
                                is NoticeFeed.Items -> runCatching { deliver(app, reply.value) }
                                NoticeFeed.Retry, null -> Unit
                            }
                        }
                    } finally { done() }
                }
            }
        }

        @SuppressLint("MissingPermission")
        private fun deliver(context: Context, payload: JSONObject) {
            val manager = NotificationManagerCompat.from(context)
            if (!manager.areNotificationsEnabled()) return
            val prefs = saved(context)
            val seen = JSONObject(prefs.getString("seen", "{}") ?: "{}")
            val active = mutableSetOf<String>()
            val rows = payload.getJSONArray("items")
            for (i in 0 until rows.length()) {
                val row = rows.getJSONObject(i)
                val id = row.getString("id")
                if (!Regex("[0-9a-f-]{36}").matches(id)) continue
                val remaining = row.optLong("expiresAt", Long.MAX_VALUE) - System.currentTimeMillis()
                if (remaining <= 0) continue
                active.add(id)
                val revision = row.getInt("revision")
                if (seen.optInt(id) >= revision) continue
                val open = Intent(Intent.ACTION_VIEW, Uri.parse("${BuildConfig.LINK_SCHEME}://notices/$id"), context, MainActivity::class.java)
                val body = row.getString("body")
                val notice = NotificationCompat.Builder(context, CHANNEL)
                    .setSmallIcon(R.drawable.ic_notice)
                    .setContentTitle(row.getString("title")).setContentText(body)
                    .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                    .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                    .setAutoCancel(true)
                    .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
                if (!row.isNull("expiresAt")) notice.setTimeoutAfter(remaining)
                manager.notify(id, ID, notice.build())
                seen.put(id, revision)
            }
            for (id in prefs.getStringSet("active", emptySet()).orEmpty() - active) manager.cancel(id, ID)
            prefs.edit().putString("seen", seen.toString()).putStringSet("active", active).apply()
        }
    }
}
