package io.github.viren070.aiostreams.downloads

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DownloadAdmissionTest {
    @Test fun malformedJobDoesNotAbortBatch() {
        val batch = decodeDownloadBatch(Json.parseToJsonElement("""[
            {"id":"bad","title":"Malformed","files":[]},
            {"id":"good","title":"Fixture","versionId":"v","files":[]},
            {"id":"bad/unsafe","title":"Invalid"}
        ]"""))
        assertEquals(listOf("good"), batch.specs.map { it.id })
        assertEquals(listOf("bad"), batch.rejectedIds)
    }

    @Test fun rejectionIsTerminalByIdAndCanBeClearedForRetry() {
        val rejects = DownloadRejections()
        assertTrue(rejects.add("fixture"))
        assertFalse(rejects.add("fixture"))
        assertFalse(rejects.add("bad/unsafe"))
        val state: JsonObject = rejects.states().single()
        assertEquals("fixture", state["id"]!!.jsonPrimitive.content)
        assertEquals("failed", state["state"]!!.jsonPrimitive.content)
        assertEquals(DOWNLOAD_REJECTED, state["error"]!!.jsonPrimitive.content)
        rejects.clear("fixture")
        assertTrue(rejects.states().isEmpty())
        assertTrue(rejects.add("fixture"))
    }

    @Test fun diagnosticsNeverIncludeUnknownExceptionMessage() {
        assertEquals("http_404", downloadFailureReason(Failed("The server answered 404")))
        assertEquals("upstream_http_403", downloadFailureReason(Failed("Source denied access (HTTP 403)")))
        assertEquals("local_storage", downloadFailureReason(Failed("Could not save private-title.mp4")))
        assertEquals("local_or_unknown", downloadFailureReason(Exception("secret fixture text")))
    }
}
