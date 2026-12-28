package io.github.viren070.aiostreams.downloads

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.io.path.createTempDirectory

class FetcherTest {
    private fun media(): ByteArray = ByteArray(1024).apply {
        this[3] = 24
        "ftyp".toByteArray().copyInto(this, 4)
    }

    private fun local(status: String, headers: String, body: ByteArray): String {
        val server = ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))
        thread(isDaemon = true) {
            server.use {
                it.accept().use { socket ->
                    socket.soTimeout = 5000
                    val reader = socket.getInputStream().bufferedReader()
                    while (reader.readLine()?.isNotEmpty() == true) { }
                    val output = socket.getOutputStream()
                    output.write("HTTP/1.1 $status\r\nConnection: close\r\n$headers\r\n".toByteArray())
                    output.write(body)
                    output.flush()
                }
            }
        }
        return "http://127.0.0.1:" + server.localPort + "/file"
    }

    @Test fun signatures() {
        assertFalse(Fetcher.mediaPrefix("<html>not media</html>".toByteArray()))
        assertFalse(Fetcher.mediaPrefix("#EXTM3U\n#EXTINF:10".toByteArray()))
        assertTrue(Fetcher.mediaPrefix(media()))
        assertTrue(Fetcher.rejectedType("application/json"))
        assertFalse(Fetcher.rejectedType("video/mp4"))
    }

    @Test fun aDocumentNeverBecomesVideo() {
        val dir = createTempDirectory("venaryo-test-").toFile()
        try {
            val target = File(dir, "video.mp4")
            val body = "<html>error</html>".toByteArray()
            val url = local("200 OK", "Content-Type: text/html\r\nContent-Length: " + body.size + "\r\n", body)
            assertTrue(runCatching { Fetcher("Fixture").fetch(url, emptyMap(), target, AtomicBoolean(), true) { _, _ -> }}.isFailure)
            assertFalse(target.exists())
        } finally { dir.deleteRecursively() }
    }

    @Test fun validPartialRequiresStrongIdentityAndMatchingRange() {
        val dir = createTempDirectory("venaryo-test-").toFile()
        try {
            val target = File(dir, "video.mp4")
            val body = media()
            partOf(target).writeBytes(body.copyOfRange(0,512))
            Fetcher.identityOf(target).writeText("\"fixture\"\n1024")
            val url = local("206 Partial Content", "Content-Range: bytes 512-1023/1024\r\nContent-Length: 512\r\nETag: \"fixture\"\r\nContent-Type: video/mp4\r\n", body.copyOfRange(512,1024))
            Fetcher("Fixture").fetch(url, emptyMap(), target, AtomicBoolean(), true) { _, _ -> }
            assertArrayEquals(body,target.readBytes())
            assertFalse(partOf(target).exists())
            assertFalse(Fetcher.identityOf(target).exists())
        } finally { dir.deleteRecursively() }
    }

    @Test fun mismatchedValidatorAnd416AreNotSuccess() {
        for ((status,headers) in listOf(
            "206 Partial Content" to "Content-Range: bytes 512-1023/1024\r\nContent-Length: 512\r\nETag: \"other\"\r\nContent-Type: video/mp4\r\n",
            "416 Range Not Satisfiable" to "Content-Range: bytes */1024\r\nContent-Length: 0\r\n",
        )) {
            val dir = createTempDirectory("venaryo-test-").toFile()
            try {
                val target = File(dir,"video.mp4")
                val body=media()
                partOf(target).writeBytes(body.copyOfRange(0,512))
                Fetcher.identityOf(target).writeText("\"fixture\"\n1024")
                val url=local(status,headers,if (status.startsWith("206")) body.copyOfRange(512,1024) else byteArrayOf())
                assertTrue(runCatching { Fetcher("Fixture").fetch(url,emptyMap(),target,AtomicBoolean(),true) { _, _ -> }}.isFailure)
                assertFalse(target.exists())
                assertArrayEquals(body.copyOfRange(0,512),partOf(target).readBytes())
            } finally { dir.deleteRecursively() }
        }
    }
}
