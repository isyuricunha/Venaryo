package io.github.viren070.aiostreams

import android.app.ActivityManager
import android.app.UiModeManager
import android.content.Context
import android.content.res.Configuration

/** Read hardware capabilities, without relying on a TV box's vendor UI-mode claim. */
internal fun readDevicePolicy(context: Context): TvDevicePolicy {
    val activities = context.getSystemService(ActivityManager::class.java)
    val modes = context.getSystemService(UiModeManager::class.java)
    val reportedTv = modes?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION
    val totalMemory = if (BuildConfig.TV_EDITION && activities != null) {
        ActivityManager.MemoryInfo().also(activities::getMemoryInfo).totalMem
    } else 0L
    return TvDevicePolicy(
        edition = BuildConfig.TV_EDITION,
        reportedTv = reportedTv,
        lowRamDevice = activities?.isLowRamDevice == true,
        totalMemoryBytes = totalMemory,
    )
}
