// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.codec.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import java.nio.file.*
import kotlin.test.*

/** H1-SERVICE-OBSERVABILITY-001: the observability heartbeat itself, without any service. */
@EnabledOnOs(OS.LINUX)
@Timeout(30)
class ServiceHeartbeatTest {
    private fun directory():Path{
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_APP_TEST_ROOT"))),"heartbeat-")
        LinuxConnectedCustody(root)
        return root
    }
    private val ready=SupervisorStatus(SupervisorPhase.READY,3,"ready",null,false)
    private fun record(file:Path)=StrictJson.decode(Files.readAllBytes(file)) as JObject

    @Test fun beatsAreAtomicMonotoneAndOwnerOnly(){
        val defects=mutableListOf<String>()
        val dir=directory()
        ServiceHeartbeat(dir,"generation-x",{ready}){defects+=it}.use {heartbeat->
            val file=dir.resolve("heartbeat.json")
            assertTrue(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS))
            val first=record(file)
            assertEquals(setOf("formatVersion","time","seq","generation","phase","attempt","stage","problem","resourcesPending"),
                first.entries.keys)
            assertEquals(1L,(first.entries.getValue("seq") as JNumber).value)
            assertEquals("READY",first.entries.getValue("phase").string())
            assertEquals("generation-x",first.entries.getValue("generation").string())
            assertTrue(first.entries.getValue("time").string().endsWith("Z"))
            assertTrue(heartbeat.beat())
            assertEquals(2L,(record(file).entries.getValue("seq") as JNumber).value)
            assertEquals(1,Files.getAttribute(file,"unix:nlink",LinkOption.NOFOLLOW_LINKS))
        }
        val file=dir.resolve("heartbeat.json")
        assertEquals(0x180,(Files.getAttribute(file,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x1ff)
        assertTrue(Files.list(dir).use {entries->entries.noneMatch {it.fileName.toString().startsWith(".")}},
            "A completed beat leaves no staged siblings")
        assertTrue(defects.isEmpty())
    }

    @Test fun brokenSinkIsReportedAndNeverKillsTheLifetime(){
        val defects=mutableListOf<String>()
        val dir=directory()
        ServiceHeartbeat(dir,"generation-x",{ready}){defects+=it}.use {heartbeat->
            heartbeat.start()
            Files.delete(dir.resolve("heartbeat.json"))
            Files.createDirectory(dir.resolve("heartbeat.json")) // The sink refuses this target.
            assertFalse(heartbeat.beat())
            assertEquals(listOf("HEARTBEAT_WRITE_FAILED"),defects)
            Files.delete(dir.resolve("heartbeat.json"))
            assertTrue(heartbeat.beat())
            // The refused beat consumed seq 2; the recovered beat continues the monotone sequence.
            assertEquals(3L,(record(dir.resolve("heartbeat.json")).entries.getValue("seq") as JNumber).value)
            assertTrue(heartbeat.beat())
            assertEquals(4L,(record(dir.resolve("heartbeat.json")).entries.getValue("seq") as JNumber).value)
        }
    }
}
