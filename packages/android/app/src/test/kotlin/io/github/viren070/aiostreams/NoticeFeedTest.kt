package io.github.viren070.aiostreams

import org.junit.Assert.assertEquals
import org.junit.Test

class NoticeFeedTest {
    @Test fun onlySuccessfulFeedsAreRead() {
        assertEquals(NoticeFeed.Items("fixture"), noticeFeed(200) { "fixture" })
        for ((status, expected) in listOf(
            401 to NoticeFeed.Reauthorize, 403 to NoticeFeed.Withhold,
            429 to NoticeFeed.Retry, 503 to NoticeFeed.Retry, 302 to NoticeFeed.Retry,
        )) {
            assertEquals(expected, noticeFeed(status) { error("must not consume a refused feed") })
        }
    }
}
