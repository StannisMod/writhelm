// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.AppFixture
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Wire-level pin of the closed admission-refusal table (K1, task H1-DISPATCH-REFUSAL-RECOVERY-001).
 * Measured 2026-12-29 live incident: every non-FENCED refusal was reported as the same
 * 429 RATE_LIMIT, so a bounded client could not distinguish a spreadable one-second RATE window
 * from held leases/budget and kept re-entering a saturated ingress. Every refusal now carries its
 * exact body code. The same closed table is pinned adapter-side in
 * adapters/opencode/tests/native-runtime-client.test.ts; never change one side alone. */
@Timeout(30)
class HttpAdapterRefusalWirePinTest {
    private class RefusalFixture: AutoCloseable {
        val admission=HttpAdmission()
        private val fixture=AppFixture()
        private val port=ServerSocket(0,1,InetAddress.getByName("127.0.0.1")).use { it.localPort }
        val origin="http://127.0.0.1:$port"
        val adapter=HttpAdapter(WrithelmService(fixture.app),HttpProfile(origin),admission=admission)
        private val server=embeddedServer(CIO,host="127.0.0.1",port=port) { adapter.install(this) }.start(wait=false)
        private val client=HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build()
        private fun send(method: String): Pair<Int,String> {
            val request=HttpRequest.newBuilder(URI(origin+"/mcp")).timeout(java.time.Duration.ofSeconds(10))
                .header("Authorization","Bearer x").header("Content-Type","application/json")
                .method(method,HttpRequest.BodyPublishers.noBody()).build()
            val response=client.send(request,HttpResponse.BodyHandlers.ofString())
            return response.statusCode() to response.body()
        }
        fun post()=send("POST")
        fun get()=send("GET")
        override fun close() { kotlinx.coroutines.runBlocking { adapter.mcp.close() };server.stop(0,5000);client.close();fixture.close() }
    }

    @Test fun refusalWireTableIsClosedAndExact() {
        assertEquals("UNAVAILABLE" to 503,HttpAdapter.refusalWire(HttpAdmission.Refusal.FENCED))
        assertEquals("RATE_LIMIT" to 429,HttpAdapter.refusalWire(HttpAdmission.Refusal.RATE))
        assertEquals("ADMISSION_TOTAL" to 429,HttpAdapter.refusalWire(HttpAdmission.Refusal.TOTAL))
        assertEquals("ADMISSION_STATEFUL" to 429,HttpAdapter.refusalWire(HttpAdmission.Refusal.STATEFUL))
        assertEquals("ADMISSION_CONTROL" to 429,HttpAdapter.refusalWire(HttpAdmission.Refusal.CONTROL))
        assertEquals("ADMISSION_BYTES" to 429,HttpAdapter.refusalWire(HttpAdmission.Refusal.BYTES))
        assertEquals("RATE_LIMIT" to 429,HttpAdapter.refusalWire(null))
    }

    @Test fun statefulAndFencedRefusalsCarryTheirExactCodesOverTheWire() {
        RefusalFixture().use { f ->
            val held=f.admission.enter(HttpAdmission.Lane.STATEFUL).lease!!
            val (status,body)=f.post()
            held.close()
            assertEquals(429,status,"a held stateful lease must refuse the next stateful entry")
            assertTrue(body.contains("\"code\":\"ADMISSION_STATEFUL\""),body)
            val fenced=f.admission.enter(HttpAdmission.Lane.STATEFUL).lease!!
            fenced.fence()
            val (fencedStatus,fencedBody)=f.post()
            assertEquals(503,fencedStatus,"a fenced stateful lane is unavailable, not rate-limited")
            assertTrue(fencedBody.contains("\"code\":\"UNAVAILABLE\""),fencedBody)
        }
    }

    @Test fun totalBytesAndRateRefusalsCarryTheirExactCodesOverTheWire() {
        RefusalFixture().use { f ->
            // finishWork frees the single-occupancy lane slot but keeps the lease in `total`
            // (finished work awaiting close, exactly like HttpAdmissionOwnershipTest); four such
            // leases refuse every further entry with TOTAL.
            val leases=(1..4).map { f.admission.enter(HttpAdmission.Lane.STATEFUL).lease!!.also { it.finishWork() } }
            val (totalStatus,totalBody)=f.post()
            leases.forEach { it.close() }
            assertEquals(429,totalStatus,"four held leases must refuse further entry")
            assertTrue(totalBody.contains("\"code\":\"ADMISSION_TOTAL\""),totalBody)
        }
        RefusalFixture().use { f ->
            val budget=f.admission.enter(HttpAdmission.Lane.STATEFUL).lease!!
            assertTrue(budget.planBytes(HttpAdmission.REPLY_BYTES-2*HttpAdmission.SMALL_REPLY_BYTES))
            val (bytesStatus,bytesBody)=f.get()
            budget.close()
            assertEquals(429,bytesStatus,"an exhausted reply-byte budget must refuse further entry")
            assertTrue(bytesBody.contains("\"code\":\"ADMISSION_BYTES\""),bytesBody)
        }
        RefusalFixture().use { f ->
            repeat(HttpAdmissionTestWindowMessages) { f.admission.enter(HttpAdmission.Lane.CONTROL).lease!!.close() }
            val (rateStatus,rateBody)=f.get()
            assertEquals(429,rateStatus,"a full one-second message window must refuse further entry")
            assertTrue(rateBody.contains("\"code\":\"RATE_LIMIT\""),rateBody)
        }
    }

    private companion object {
        /** Same value as the HttpAdmission one-second window cap; pinned here so a quota change
         * must consciously update this wire pin together with the adapter-side cross-table. */
        const val HttpAdmissionTestWindowMessages=32
    }
}
