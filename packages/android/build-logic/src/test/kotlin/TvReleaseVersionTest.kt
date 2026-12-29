import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TvReleaseVersionTest {
    @Test
    fun versionCodesMatchTheSharedTvVersionAndIncreaseSemantically() {
        assertEquals(16_777_217, tvReleaseVersionCode("1.0.0"))
        assertEquals(16_777_218, tvReleaseVersionCode("1.0.1"))
        assertTrue(tvReleaseVersionCode("1.1.0") > tvReleaseVersionCode("1.0.65535"))
        assertTrue(tvReleaseVersionCode("2.0.0") > tvReleaseVersionCode("1.255.65535"))
    }

    @Test
    fun malformedAndUnrepresentableTvVersionsAreRejected() {
        for (version in listOf("0.1", "01.0.0", "1.0.0-beta", "256.0.0", "1.256.0", "1.0.65536", "255.255.65535")) {
            assertTrue(version, runCatching { tvReleaseVersionCode(version) }.isFailure)
        }
    }
}
