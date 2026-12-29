package io.github.viren070.aiostreams

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TvDevicePolicyTest {
    @Test
    fun genericTvBoxesWithOneOrTwoGiBUseTheLiteProfile() {
        for (total in listOf(0L, 1L shl 30, 2L shl 30)) {
            val policy = TvDevicePolicy(true, false, false, total)
            assertTrue(policy.tv)
            assertTrue(policy.lowMemory)
            assertEquals("lite", policy.engineProfile)
            assertEquals(0, policy.cacheMb(0))
            assertEquals(32, policy.cacheMb(32))
            assertEquals(96, policy.cacheMb(512))
            assertFalse(policy.upscaling(true))
        }
    }

    @Test
    fun largerTvBoxesRetainTheTvProfileAndExplicitOptions() {
        val policy = TvDevicePolicy(true, false, false, 4L shl 30)
        assertTrue(policy.tv)
        assertFalse(policy.lowMemory)
        assertEquals("tv", policy.engineProfile)
        assertEquals(192, policy.cacheMb(192))
        assertTrue(policy.upscaling(true))
        assertFalse(policy.upscaling(false))
        assertTrue(TvDevicePolicy(true, true, true, 4L shl 30).lowMemory)
    }

    @Test
    fun mobileAndExistingMobileOnTvKeepTheirOriginalPolicy() {
        val mobile = TvDevicePolicy(false, false, false, 1L shl 30)
        assertFalse(mobile.tv)
        assertFalse(mobile.lowMemory)
        assertEquals("phone", mobile.engineProfile)
        assertEquals(512, mobile.cacheMb(512))
        assertTrue(mobile.upscaling(true))
        assertEquals("tv", TvDevicePolicy(false, true, false, 1L shl 30).engineProfile)
        assertEquals("lite", TvDevicePolicy(false, true, true, 1L shl 30).engineProfile)
    }

    @Test
    fun dedicatedTvDoesNotStartEngineForInitialSettingsAndEmptyClose() {
        assertEquals(EngineStartupAction.DEFER_SETTINGS, engineStartupAction(true, false, "engine-settings"))
        assertEquals(EngineStartupAction.IGNORE_UNSTARTED_CLOSE, engineStartupAction(true, false, "stream-close"))
        assertEquals(EngineStartupAction.START_AND_SEND, engineStartupAction(true, false, "stream-open"))
        assertEquals(EngineStartupAction.START_AND_SEND, engineStartupAction(true, false, "torrent-info"))
        for (type in listOf("stream-open", "stream-close", "engine-settings")) {
            assertEquals(EngineStartupAction.SEND, engineStartupAction(true, true, type))
            assertEquals(EngineStartupAction.SEND, engineStartupAction(false, false, type))
        }
    }
}
