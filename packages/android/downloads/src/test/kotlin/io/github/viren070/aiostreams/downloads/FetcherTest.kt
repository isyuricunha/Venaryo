package io.github.viren070.aiostreams.downloads

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.io.path.createTempDirectory
import okhttp3.HttpUrl.Companion.toHttpUrl
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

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
            val url = local("206 Partial Content", "Content-Range: bytes 512-1023/1024\r\nContent-Length: 512\r\nETag: \"fixture\"\r\nContent-Type: video/mp4\r\n", body.copyOfRange(512,1024))
            seedIdentity(target,url)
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
                    val url=local(status,headers,if (status.startsWith("206")) body.copyOfRange(512,1024) else byteArrayOf())
                seedIdentity(target,url)
                assertTrue(runCatching { Fetcher("Fixture").fetch(url,emptyMap(),target,AtomicBoolean(),true) { _, _ -> }}.isFailure)
                assertFalse(target.exists())
                assertArrayEquals(body.copyOfRange(0,512),partOf(target).readBytes())
            } finally { dir.deleteRecursively() }
        }
    }
    private fun seedIdentity(target: File,url: String) {
        val id=Fetcher("Fixture").fingerprint(url.toHttpUrl(),emptyMap())
        Fetcher.identityOf(target).writeText("\"fixture\"\n1024\n$id")
    }

    private fun capture(replies: List<Triple<String,String,ByteArray>>, listener: ServerSocket = ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1"))): Pair<String,LinkedBlockingQueue<String>> {
        val queue=LinkedBlockingQueue<String>()
        thread(isDaemon=true) {
            listener.use { server ->
                for ((status,headers,body) in replies) {
                    server.accept().use { socket ->
                        socket.soTimeout=5000
                        val reader=socket.getInputStream().bufferedReader()
                        val request=buildString {
                            while(true) {
                                val line=reader.readLine() ?: break
                                if(line.isEmpty())break
                                appendLine(line)
                            }
                        }
                        queue.add(request.lowercase())
                        val output=socket.getOutputStream()
                        output.write("HTTP/1.1 $status\r\nConnection: close\r\n$headers\r\n".toByteArray())
                        output.write(body);output.flush()
                    }
                }
            }
        }
        return "http://127.0.0.1:"+listener.localPort to queue
    }

    private fun receive(q:LinkedBlockingQueue<String>)=q.poll(5,TimeUnit.SECONDS) ?: error("No captured request")

    @Test fun originHeaderScopeAndAuthClassification() {
        val headers=mapOf("Authorization" to "fixture auth","Cookie" to "fixture=cookie","X-Fixture-Key" to "secret-only-fixture")
        val dir=createTempDirectory("venaryo-auth-fixture-").toFile()
        try {
            val body=media()
            val good=Triple("200 OK","Content-Type: video/mp4\r\nContent-Length: 1024\r\n",body)
            val (same,sameRequests)=capture(listOf(Triple("302 Found","Location: /video\r\nContent-Length: 0\r\n",byteArrayOf()),good))
            Fetcher("Fixture").fetch("$same/file",headers,File(dir,"same.mp4"),AtomicBoolean(),true){_,_->}
            assertTrue(receive(sameRequests).contains("authorization: fixture auth"))
            assertTrue(receive(sameRequests).contains("cookie: fixture=cookie"))
            val (external,externalRequests)=capture(listOf(good))
            val (entry,entryRequests)=capture(listOf(Triple("302 Found","Location: $external/file\r\nContent-Length: 0\r\n",byteArrayOf())))
            Fetcher("Fixture").fetch("$entry/file",headers,File(dir,"external.mp4"),AtomicBoolean(),true){_,_->}
            assertTrue(receive(entryRequests).contains("x-fixture-key: secret-only-fixture"))
            val received=receive(externalRequests)
            assertFalse(received.contains("authorization:"));assertFalse(received.contains("cookie:"));assertFalse(received.contains("x-fixture-key:"))
            for ((code,status) in listOf("401" to "401 Unauthorized","403" to "403 Forbidden")) {
                val (first,_)=capture(listOf(Triple(status,"Content-Length: 0\r\n",byteArrayOf())))
                val outcome=runCatching{Fetcher("Fixture").fetch("$first/Items/test/Download",emptyMap(),File(dir,"$code.mp4"),AtomicBoolean(),true){_,_->}}
                assertTrue(outcome.exceptionOrNull()?.message=="The server answered $code")
            }
            for ((marker,expected) in listOf("" to "The server answered 403","X-Venaryo-Download-Source: 1\r\n" to "Source denied access (HTTP 403)")) {
                val (upstream,_)=capture(listOf(Triple("403 Forbidden","X-Venaryo-Download-Source: 1\r\nContent-Length: 0\r\n",byteArrayOf())))
                val (initial,_)=capture(listOf(Triple("302 Found","Location: $upstream/file\r\n$marker"+"Content-Length: 0\r\n",byteArrayOf())))
                val outcome=runCatching{Fetcher("Fixture").fetch("$initial/Items/test/Download",emptyMap(),File(dir,"marked.mp4"),AtomicBoolean(),true){_,_->}}
                assertTrue(outcome.exceptionOrNull()?.message==expected)
            }
        }finally{dir.deleteRecursively()}
    }

    @Test fun firstPartyBusyNeverConfusesRedirectedProviderBackoff() {
        val dir = createTempDirectory("venaryo-busy-fixture-").toFile()
        try {
            val busy = Triple("503 Service Unavailable", "Retry-After: 1\r\nContent-Length: 0\r\n", byteArrayOf())
            val fetcher = Fetcher("Fixture")
            for (path in listOf("/Items/test/Download", "/Items/test/File", "/Venaryo/Downloads/job/File")) {
                val (origin, requests) = capture(listOf(busy))
                val outcome = runCatching {
                    fetcher.fetch("$origin$path?ApiKey=first-party-fixture", emptyMap(), File(dir,"busy.mp4"), AtomicBoolean(), true) { _, _ -> }
                }
                assertEquals(DOWNLOAD_BUSY, outcome.exceptionOrNull()?.message)
                assertTrue(receive(requests).contains("apikey=first-party-fixture"))
                assertEquals(DOWNLOAD_BUSY, safeDownloadError(outcome.exceptionOrNull() as Exception))
                assertFalse(File(dir,"busy.mp4").exists())
            }
            val (upstream, upstreamRequests) = capture(List(3) { busy })
            val redirect = Triple("302 Found", "Location: $upstream/file\r\nX-Venaryo-Download-Source: 1\r\nContent-Length: 0\r\n", byteArrayOf())
            val (origin, requests) = capture(List(3) { redirect })
            val outcome = runCatching {
                fetcher.fetch("$origin/Items/test/Download?ApiKey=first-party-fixture", emptyMap(), File(dir,"upstream.mp4"), AtomicBoolean(), true) { _, _ -> }
            }
            assertEquals("The server answered 503", outcome.exceptionOrNull()?.message)
            repeat(3) {
                assertTrue(receive(requests).contains("apikey=first-party-fixture"))
                assertFalse(receive(upstreamRequests).contains("apikey="))
            }
            assertFalse(File(dir,"upstream.mp4").exists())
        } finally { dir.deleteRecursively() }
    }

    @Test fun attestedHeaderScopeSeparatesAuthAndProviderAndDoesNotRestoreAfterBounce() {
        val headers=mapOf("Authorization" to "fixture auth", "Cookie" to "fixture=cookie", "X-Fixture-Key" to "secret-only-fixture")
        val fetcher=Fetcher("Fixture")
        assertTrue(fetcher.headerScope("https://example.test/media".toHttpUrl(), headers)=="db0abbcb15fe86f1f0360449a03450ce389e628f0dae3666b18d9736687fcf18")
        val dir=createTempDirectory("venaryo-provider-scope-").toFile()
        try {
            val listener=ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1"))
            val providerOrigin="http://127.0.0.1:${listener.localPort}"
            val (third, thirdRequests)=capture(listOf(Triple("302 Found","Location: $providerOrigin/final\r\nContent-Length: 0\r\nX-Venaryo-Download-Header-Scope: 1\r\n",byteArrayOf())))
            val payload=media()
            val (provider, providerRequests)=capture(listOf(
                Triple("302 Found","Location: /step\r\nContent-Length: 0\r\n",byteArrayOf()),
                Triple("302 Found","Location: $third/bounce\r\nContent-Length: 0\r\n",byteArrayOf()),
                Triple("200 OK","Content-Type: video/mp4\r\nContent-Length: 1024\r\n",payload)
            ),listener)
            val scope=fetcher.headerScope(provider.toHttpUrl(),headers)
            val (entry, initial)=capture(listOf(Triple("302 Found","Location: $provider/first\r\nX-Venaryo-Download-Source: 1\r\nX-Venaryo-Download-Header-Scope: $scope\r\nContent-Length: 0\r\n",byteArrayOf())))
            val target=File(dir,"video.mp4")
            fetcher.fetch("$entry/Items/test/Download?ApiKey=first-party-fixture",mapOf("Authorization" to "server-only-fixture"),target,AtomicBoolean(),true,headers){_,_->}
            val first=receive(initial)
            assertTrue(first.contains("authorization: server-only-fixture"))
            assertTrue(first.contains("apikey=first-party-fixture"))
            assertTrue(first.contains("x-venaryo-download-header-scope: 1"))
            assertFalse(first.contains("fixture auth") || first.contains("cookie:") || first.contains("x-fixture-key:"))
            repeat(2) {
                val request=receive(providerRequests)
                assertTrue(request.contains("authorization: fixture auth"))
                assertTrue(request.contains("cookie: fixture=cookie"))
                assertTrue(request.contains("x-fixture-key: secret-only-fixture"))
                assertFalse(request.contains("server-only-fixture") || request.contains("apikey="))
            }
            for (request in listOf(receive(thirdRequests),receive(providerRequests))) {
                assertFalse(request.contains("authorization:") || request.contains("cookie:") || request.contains("x-fixture-key:"))
            }
            assertArrayEquals(payload,target.readBytes())
        } finally { dir.deleteRecursively() }
    }

    @Test fun missingOrWrongScopeCannotLeakLegacyHeaders() {
        val headers=mapOf("Authorization" to "fixture auth", "Cookie" to "fixture=cookie", "X-Fixture-Key" to "secret-only-fixture")
        val dir=createTempDirectory("venaryo-provider-scope-rejection-").toFile()
        try {
            for (marker in listOf("", "X-Venaryo-Download-Source: 1\r\nX-Venaryo-Download-Header-Scope: invalid\r\n")) {
                val (dest,external)=capture(listOf(Triple("200 OK","Content-Length: 0\r\n",byteArrayOf())))
                val (entry,initial)=capture(listOf(Triple("302 Found","Location: $dest/file\r\n$marker"+"Content-Length: 0\r\n",byteArrayOf())))
                val result=runCatching{Fetcher("Fixture").fetch("$entry/Items/test/Download?ApiKey=fixture-only",headers,File(dir,"test.mp4"),AtomicBoolean(),true){_,_->}}
                assertTrue(result.exceptionOrNull()?.message=="Download provider headers could not be scoped")
                val request=receive(initial)
                assertFalse(request.contains("authorization:") || request.contains("cookie:") || request.contains("x-fixture-key:"))
                assertTrue(external.poll(150,TimeUnit.MILLISECONDS)==null)
            }
        } finally {dir.deleteRecursively()}
    }

    @Test fun differentResourceWithSameTagAndLengthRestarts() {
        val dir=createTempDirectory("venaryo-resource-fixture-").toFile()
        try {
            val target=File(dir,"video.mp4")
            val previous=media();val next=media().apply{this[32]=42}
            partOf(target).writeBytes(previous.copyOfRange(0,512))
            seedIdentity(target,"http://127.0.0.1:1/old-resource")
            val (external,received)=capture(listOf(Triple("200 OK","Content-Type: video/mp4\r\nContent-Length: 1024\r\nETag: \"fixture\"\r\n",next)))
            val (entry,initial)=capture(listOf(Triple("302 Found","Location: $external/new\r\nX-Venaryo-Download-Source: 1\r\nContent-Length: 0\r\n",byteArrayOf())))
            Fetcher("Fixture").fetch("$entry/Items/test/Download",emptyMap(),target,AtomicBoolean(),true){_,_->}
            assertFalse(receive(initial).contains("if-range:"))
            assertFalse(receive(received).contains("range:"))
            assertArrayEquals(next,target.readBytes())
        }finally{dir.deleteRecursively()}
    }

}
