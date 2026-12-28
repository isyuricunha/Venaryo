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
            {"id":"good","title":"Fixture","versionId":"v","files":[{"url":"https://fixture.invalid/movie.mp4","path":"movie.mp4","kind":"video"}]},
            {"id":"empty","title":"Empty","versionId":"v","files":[]},
            {"id":"multi","title":"Multiple","versionId":"v","files":[{"path":"a.mp4","kind":"video"},{"path":"b.mp4","kind":"video"}]},
            {"id":"text","title":"Nonvideo","versionId":"v","files":[{"path":"video.json","kind":"video"}]},
            {"id":"file_collision","title":"Collision","versionId":"v","files":[{"path":"movie.mp4","kind":"video"},{"path":"MOVIE.MP4","kind":"subtitle"}]},
            {"id":"text_collision","title":"Collision","versionId":"v","files":[{"path":"movie.mp4","kind":"video"}],"texts":[{"path":"MOVIE.MP4","text":"not media"}]},
            {"id":"bad/unsafe","title":"Invalid"}
        ]"""))
        assertEquals(listOf("good"), batch.specs.map { it.id })
        assertEquals(listOf("bad", "empty", "multi", "text", "file_collision", "text_collision"), batch.rejectedIds)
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

    @Test fun legacySavedJobsCannotStartWithZeroOrMultipleVideos() {
        val video = SpecFile("https://fixture.invalid/movie.mp4", "movie.mp4", Kind.Video)
        val valid = Job(DownloadSpec("good", "Fixture", "v", listOf(video)), "/fixture")
        val empty = Job(valid.spec.copy(id = "empty", files = emptyList()), "/fixture")
        val multi = Job(valid.spec.copy(id = "multi", files = listOf(video, video)), "/fixture", State.Done)
        val rejectedPath = Job(valid.spec.copy(id = "path"), "/fixture")
        val badExtension = Job(valid.spec.copy(id = "extension", files = listOf(video.copy(path = "movie.json"))), "/fixture")
        val fileCollision = Job(valid.spec.copy(id = "file_collision", files = listOf(video, video.copy(path = "MOVIE.MP4", kind = Kind.Subtitle))), "/fixture")
        val textCollision = Job(valid.spec.copy(id = "text_collision", texts = listOf(SpecText("MOVIE.MP4", "bad"))), "/fixture", State.Done)
        val otherTexts = Job(valid.spec.copy(id = "texts", texts = listOf(SpecText("INFO.JSON", "a"), SpecText("info.json", "b"))), "/fixture")
        val restored = restoreDownloads(listOf(empty, multi, valid, rejectedPath, badExtension, fileCollision, textCollision, otherTexts)) { it.spec.id != "path" }
        assertEquals(listOf(valid), restored.jobs)
        assertEquals(listOf("empty", "multi", "path", "extension", "file_collision", "text_collision", "texts"), restored.rejectedIds)
        assertEquals(State.Done, multi.state)
        assertEquals(State.Done, textCollision.state)
    }

    @Test fun diagnosticsNeverIncludeUnknownExceptionMessage() {
        assertEquals("http_404", downloadFailureReason(Failed("The server answered 404")))
        assertEquals("service_busy", downloadFailureReason(Failed(DOWNLOAD_BUSY)))
        assertEquals(DOWNLOAD_BUSY, safeDownloadError(Failed(DOWNLOAD_BUSY)))
        assertEquals("upstream_http_403", downloadFailureReason(Failed("Source denied access (HTTP 403)")))
        assertEquals("local_storage", downloadFailureReason(Failed("Could not save private-title.mp4")))
        assertEquals("local_or_unknown", downloadFailureReason(Exception("secret fixture text")))
        assertEquals("Source disconnected", safeDownloadError(Failed("Source disconnected")))
        assertEquals("The server answered 401", safeDownloadError(Failed("The server answered 401")))
        assertEquals("Could not save download file", safeDownloadError(Failed("Could not save private-title.mp4")))
        assertEquals("Could not access download file", safeDownloadError(java.io.IOException("private URL")))
        assertEquals("Download failed on device", safeDownloadError(Exception("secret fixture text")))
    }
}
