// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.AppFixture
import dev.writhelm.core.codec.*
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Driver pair (T8, H1-DISPATCH-REFUSAL-RECOVERY-001): the REAL adapter native-ingress client
 * (tests/native-ingress-driver.ts, run through WRITHELM_NATIVE_INGRESS_DRIVER) against the REAL
 * service admission over a real socket. Measured 2026-12-29 incident: a client could not
 * distinguish a spreadable RATE window from held leases and re-entered a saturated ingress in a
 * sub-second spread for over an hour. Under sustained admission pressure the pair must terminate
 * bounded (one bounded recheck, then a read hold); with the pressure released the same call must
 * pass admission exactly once. No endpoint routing is wired: the downstream refusal after a
 * released admission is part of the asserted contract, not an error. */
@Timeout(60)
class NativeIngressDriverPinTest {
    private class IngressFixture: AutoCloseable {
        val admission=HttpAdmission()
        private val fixture=AppFixture()
        private val port=ServerSocket(0,1,InetAddress.getByName("127.0.0.1")).use { it.localPort }
        val origin="http://127.0.0.1:$port"
        val adapter=HttpAdapter(WrithelmService(fixture.app),HttpProfile(origin),admission=admission)
        private val server=embeddedServer(CIO,host="127.0.0.1",port=port) { adapter.install(this) }.start(wait=false)
        override fun close() { kotlinx.coroutines.runBlocking { adapter.mcp.close() };server.stop(0,5000);client.close();fixture.close() }
        private val client=java.net.http.HttpClient.newBuilder().followRedirects(java.net.http.HttpClient.Redirect.NEVER).build()
    }

    private fun driverAvailable()=System.getenv("WRITHELM_NODE")!=null&&System.getenv("WRITHELM_NATIVE_INGRESS_DRIVER")!=null

    private class DriverReply(val stdout: String, val stderr: String)

    private fun runDriver(origin: String): DriverReply {
        val process=ProcessBuilder(System.getenv("WRITHELM_NODE")!!,"--conditions=browser",System.getenv("WRITHELM_NATIVE_INGRESS_DRIVER")!!)
            .apply { environment()["WRITHELM_INGRESS_ORIGIN"]=origin }.start()
        // The REAL client writes its bounded P1c stderr line on read-hold exhaustion; stderr and
        // stdout stay separate streams so the one-line JSON reply remains exactly parseable.
        // Both outputs are tiny and written before exit, so pipe buffers cannot deadlock.
        val stderr=process.errorStream.readBytes().decodeToString()
        assertTrue(process.waitFor(45,TimeUnit.SECONDS),"native-ingress driver timed out")
        val stdout=process.inputStream.readBytes().decodeToString()
        assertEquals(0,process.exitValue(),"native-ingress driver failed: ${(stdout+stderr).take(500)}")
        return DriverReply(stdout,stderr)
    }

    private fun outcome(text: String): Map<String, JsonValue> {
        val reply=StrictJson.decode(text.toByteArray()) as JObject
        return reply.entries
    }

    @Test fun realClientTerminatesBoundedUnderSustainedAdmissionPressure() {
        assumeTrue(driverAvailable(),"requires WRITHELM_NODE and WRITHELM_NATIVE_INGRESS_DRIVER")
        IngressFixture().use { f ->
            // finishWork keeps each lease in `total` while freeing the lane slot: sustained
            // admission pressure without racing the single-occupancy lane rule.
            val leases=(1..4).map { f.admission.enter(HttpAdmission.Lane.STATEFUL).lease!!.also { it.finishWork() } }
            try {
                val started=System.nanoTime()
                val driver=runDriver(f.origin)
                val reply=outcome(driver.stdout)
                val elapsedMs=(System.nanoTime()-started)/1_000_000L
                assertEquals(str("read-hold"),reply.getValue("outcome"),"sustained admission pressure must end in a read hold")
                assertEquals(num(2),reply.getValue("calls"),"exactly one bounded recheck, never a sub-second spread")
                assertTrue(elapsedMs<20000,"bounded termination (${elapsedMs}ms), not a retry loop")
                assertTrue(driver.stderr.contains("read held (429)"),"the real client's bounded P1c stderr line is written on exhaustion")
            } finally { leases.forEach { it.close() } }
        }
    }

    @Test fun realClientPassesReleasedAdmissionExactlyOnce() {
        assumeTrue(driverAvailable(),"requires WRITHELM_NODE and WRITHELM_NATIVE_INGRESS_DRIVER")
        IngressFixture().use { f ->
            val driver=runDriver(f.origin)
            val reply=outcome(driver.stdout)
            assertEquals(str("unavailable"),reply.getValue("outcome"),"released admission passes the ingress; the unrouted downstream refusal is expected")
            assertEquals(num(1),reply.getValue("calls"),"a passing admission needs exactly one request")
            assertTrue(!driver.stderr.contains("read held"),"a passing admission writes no read-hold exhaustion line")
        }
    }
}
