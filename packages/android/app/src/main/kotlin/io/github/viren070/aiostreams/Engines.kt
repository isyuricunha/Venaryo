package io.github.viren070.aiostreams

import android.content.Context
import io.github.viren070.aiostreams.natives.EngineHost
import java.io.File

/** The process's one engine host, which the page's streams and the downloads share. */
object Engines : EngineHost.Listener {
    /** Where the page's messages go while it shows. */
    @Volatile
    var send: ((String) -> Unit)? = null

    override fun onMessage(json: String) {
        send?.invoke(json)
    }

    private var requested = false
    private var selectedProfile: String? = null
    private var deferredSettings: String? = null

    /** Once per process in Rust. Serialized here with deferred settings and download starts. */
    @Synchronized
    fun start(context: Context) {
        val profile = selectedProfile ?: readDevicePolicy(context).engineProfile.also { selectedProfile = it }
        EngineHost.start(File(context.filesDir, "torrents").path, profile, this)
        requested = true
        // Applying the latest settings before an actual request retains the
        // shared engine protocol, without starting it just to close nothing.
        deferredSettings?.let { if (EngineHost.send(it)) deferredSettings = null }
    }

    /** The Mobile host is still started eagerly. TV starts it when a feature actually needs it. */
    @Synchronized
    fun dispatch(context: Context, type: String, json: String): Boolean {
        if (!type.startsWith("stream-") && !type.startsWith("torrent-") && !type.startsWith("engine-")) return false
        when (engineStartupAction(BuildConfig.TV_EDITION, requested, type)) {
            EngineStartupAction.DEFER_SETTINGS -> {
                deferredSettings = json
                return true
            }
            EngineStartupAction.IGNORE_UNSTARTED_CLOSE -> return true
            EngineStartupAction.START_AND_SEND -> start(context)
            EngineStartupAction.SEND -> {
                if (BuildConfig.TV_EDITION && type == "stream-open") start(context)
            }
        }
        return EngineHost.send(json)
    }
}
