package io.github.viren070.aiostreams

/**
 * The dedicated TV app must work on generic ARM boxes that report a normal
 * Android UI mode or fail to set the low-RAM flag. Mobile keeps its old policy.
 */
internal data class TvDevicePolicy(
    val edition: Boolean,
    val reportedTv: Boolean,
    val lowRamDevice: Boolean,
    val totalMemoryBytes: Long,
) {
    val tv get() = edition || reportedTv

    /** Unknown memory on a dedicated TV is conservatively treated as small. */
    val lowMemory get() = edition && (lowRamDevice || totalMemoryBytes <= TWO_GIB)

    val engineProfile get() = when {
        lowRamDevice || lowMemory -> "lite"
        tv -> "tv"
        else -> "phone"
    }

    /** Zero still selects the shared native adaptive memory budget. */
    fun cacheMb(requestedMb: Int): Int =
        if (lowMemory) requestedMb.coerceIn(0, LOW_MEMORY_CACHE_MB) else requestedMb

    /** AI upscaling is optional; it is not needed for native 4K direct play. */
    fun upscaling(requested: Boolean): Boolean = requested && !lowMemory

    private companion object {
        const val TWO_GIB = 2L * 1024 * 1024 * 1024
        const val LOW_MEMORY_CACHE_MB = 96
    }
}

/** Initial engine control messages need not initialize Rust on an idle TV. */
internal enum class EngineStartupAction {
    SEND, DEFER_SETTINGS, IGNORE_UNSTARTED_CLOSE, START_AND_SEND,
}

internal fun engineStartupAction(tvEdition: Boolean, hostRequested: Boolean, type: String): EngineStartupAction =
    if (!tvEdition || hostRequested) EngineStartupAction.SEND
    else when (type) {
        "engine-settings" -> EngineStartupAction.DEFER_SETTINGS
        "stream-close" -> EngineStartupAction.IGNORE_UNSTARTED_CLOSE
        else -> EngineStartupAction.START_AND_SEND
    }
