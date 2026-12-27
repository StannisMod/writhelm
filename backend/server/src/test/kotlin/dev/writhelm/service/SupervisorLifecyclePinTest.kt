// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.codec.*
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import java.util.Base64
import java.util.Collections
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import kotlin.test.*

/** RUN-08 pins on the supervisor's own phase model: every transition is retained before it becomes
 * readable, READY is claimed only after the application object exists, a startup failure never
 * escapes the start future and never kills management, a restart from FAILED must first reconcile
 * the exact failed attempt, and STOPPING stays observable while application teardown is blocked.
 * RUN-07 pin on the real management surface: with a deterministically refusing native port the
 * supervised client stays FAILED while /control and the panel keep answering; /control authorizes
 * only the exact installation capability together with the current generation (403 otherwise,
 * including non-POST), ignores process identity in bodies, and every refusal leaves the persisted
 * service state untouched. */
class SupervisorLifecyclePinTest {
    @Test
    @Timeout(60)
    fun everyPhaseIsRetainedBeforeItBecomesVisibleAndReadyOnlyAfterApplicationConstruction() {
        val effects=Collections.synchronizedList(mutableListOf<String>())
        val retained=Collections.synchronizedList(mutableListOf<Pair<SupervisorPhase,SupervisorPhase>>())
        var readyObservedWith: List<String>?=null
        var supervisor: ServiceSupervisor<AutoCloseable>?=null
        supervisor=ServiceSupervisor({ stage ->
            stage("application-contracts")
            effects.add("factory-returned")
            AutoCloseable { effects.add("application-closed") }
        },{previous -> effects.add("reconciled-${previous.phase.name}")},{status ->
            if(status.phase==SupervisorPhase.READY)readyObservedWith=effects.toList()
            retained.add(status.phase to supervisor!!.status().phase)
        })
        assertEquals(SupervisorPhase.IDLE,supervisor.status().phase)
        val started=supervisor.start().get(5,TimeUnit.SECONDS)
        assertEquals(SupervisorPhase.READY,started.phase)
        assertEquals(1L,started.attempt)
        supervisor.close()
        val final=supervisor.status()
        assertEquals(SupervisorPhase.CLOSED,final.phase)
        assertEquals("closed",final.stage)
        assertNull(final.problem)
        assertFalse(final.resourcesPending)
        val history=retained.toList()
        assertEquals(listOf(SupervisorPhase.STARTING,SupervisorPhase.READY,SupervisorPhase.STOPPING,
            SupervisorPhase.CLOSED),history.map { it.first }.distinct(),"the retained phases are exactly the admitted lifecycle")
        assertEquals(SupervisorPhase.IDLE,history.first().second,"the first transition must be retained while IDLE is still visible")
        history.zipWithNext().forEach { (previous,current) ->
            assertEquals(previous.first,current.second,"retain must run before the retained phase becomes readable")
        }
        assertEquals(listOf("factory-returned"),readyObservedWith,"READY was retained only after the application factory returned")
        assertEquals(listOf("factory-returned","application-closed","reconciled-READY"),effects.toList(),
            "stop closes the application, reconciles, and only then retains CLOSED")
        val repeated=supervisor.stop()
        assertTrue(repeated.isDone)
        assertEquals(SupervisorPhase.CLOSED,repeated.get(5,TimeUnit.SECONDS).phase)
        supervisor.close()
    }

    @Test
    @Timeout(60)
    fun startupFailureNeverEscapesTheFutureAndRestartReconcilesTheExactFailedAttempt() {
        val attempts=AtomicInteger()
        val reconciles=Collections.synchronizedList(mutableListOf<SupervisorStatus>())
        val supervisor=ServiceSupervisor<AutoCloseable>({ stage ->
            stage("native-port")
            if(attempts.incrementAndGet()==1)throw IllegalStateException("secret-marker-not-a-diagnostic")
            AutoCloseable { }
        },{reconciles.add(it)},{})
        val failed=supervisor.start().get(5,TimeUnit.SECONDS)
        assertEquals(SupervisorPhase.FAILED,failed.phase)
        assertEquals("IllegalStateException",failed.problem,"only the failure class is retained, never its message")
        assertFalse(failed.problem!!.contains("secret-marker"))
        assertEquals("native-port",failed.stage)
        assertTrue(failed.resourcesPending)
        assertEquals(SupervisorPhase.FAILED,supervisor.status().phase,"management stays readable after the failed start")
        val restarted=supervisor.start().get(5,TimeUnit.SECONDS)
        assertEquals(SupervisorPhase.READY,restarted.phase)
        assertEquals(2L,supervisor.status().attempt)
        assertEquals(listOf(SupervisorPhase.FAILED),reconciles.map { it.phase },"restart must first reconcile the failed attempt")
        assertEquals("IllegalStateException",reconciles.single().problem)
        assertEquals(1L,reconciles.single().attempt)
        supervisor.close()
        assertEquals(SupervisorPhase.CLOSED,supervisor.status().phase)
        assertEquals(listOf(SupervisorPhase.FAILED,SupervisorPhase.READY),reconciles.map { it.phase },
            "the reconciled close receives the pre-stop READY status")
    }

    @Test
    @Timeout(60)
    fun stoppingStaysObservableWhileApplicationTeardownIsBlocked() {
        val entered=CountDownLatch(1)
        val release=CountDownLatch(1)
        val reconciles=Collections.synchronizedList(mutableListOf<SupervisorStatus>())
        val supervisor=ServiceSupervisor<AutoCloseable>({AutoCloseable {
            entered.countDown()
            check(release.await(10,TimeUnit.SECONDS)) {"application teardown released"}
        }},{reconciles.add(it)},{})
        assertEquals(SupervisorPhase.READY,supervisor.start().get(5,TimeUnit.SECONDS).phase)
        val stop=supervisor.stop()
        assertTrue(entered.await(10,TimeUnit.SECONDS),"application close must be entered")
        val during=supervisor.status()
        assertEquals(SupervisorPhase.STOPPING,during.phase,"management stays readable while the application holds resources")
        assertEquals("application-stop",during.stage)
        assertFalse(stop.isDone,"stop must not complete while the application is still closing")
        release.countDown()
        val closed=stop.get(5,TimeUnit.SECONDS)
        assertEquals(SupervisorPhase.CLOSED,closed.phase)
        assertEquals(listOf(SupervisorPhase.READY),reconciles.map { it.phase })
        supervisor.close()
    }

    /** RUN-07: the standing LinuxSupervisedClient management surface with the deterministically
     * refusing /bin/false native port from the shared PanelSurfaceChild fixture. */
    @Test
    @EnabledOnOs(OS.LINUX)
    @Timeout(120)
    fun managementSurfaceSurvivesApplicationFailureAndRefusesEverythingButCapabilityAndGeneration() {
        val root=Files.createTempDirectory("run07-surface-")
        val client=HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build()
        val child=ProcessBuilder(Path.of(System.getProperty("java.home"),"bin","java").toString(),"-Xmx128m","-XX:ActiveProcessorCount=2","-cp",
            requireNotNull(System.getProperty("writhelm.test.childClasspath")),PanelSurfaceChild::class.java.name,root.toString())
            .redirectErrorStream(true).redirectOutput(root.resolve("child.log").toFile())
            .apply { environment()["WRITHELM_TEST_CLIENT_PROFILE"]=root.resolve("profile.command").toString() }.start()
        try {
            LinuxConnectedCustody(root)
            val lifecycle=root.resolve("lifecycle")
            LinuxConnectedCustody(lifecycle)
            val satelliteConfig="""{"compaction":{"auto":true,"keep":{"tokens":2048},"buffer":1024,"background":true},"experimental":{"order":"native"},"plugins":["/opt/plugin"]}"""
            val configFile=root.resolve("config/opencode/opencode.json")
            Files.createDirectories(configFile.parent,PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
            Files.write(configFile,satelliteConfig.toByteArray(Charsets.UTF_8))
            Files.setPosixFilePermissions(configFile,PosixFilePermissions.fromString("rw-------"))
            val descriptor=root.resolve("profile.command")
            Files.writeString(descriptor,"test-only profile")
            val port=ServerSocket(0,1,InetAddress.getByName("127.0.0.1")).use { it.localPort }
            val generation=UUID.randomUUID().toString()
            val capability=Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32){23})
            val ownerBytes=StrictJson.encode(obj("formatVersion" to num(2),"origin" to str("http://127.0.0.1:$port"),
                "capability" to str(capability),"generation" to str(generation),"profile" to str(descriptor.toRealPath().toString())))
            LinuxAutomaticClientService.retain(lifecycle.resolve("service-owner.json"),ownerBytes)
            val log=root.resolve("child.log")
            fun logText()=runCatching { Files.readString(log) }.getOrDefault("")
            fun request(method: String,path: String,body: String="",token: String?=capability,generationHeader: String?=null): HttpResponse<String> {
                val builder=HttpRequest.newBuilder(java.net.URI("http://127.0.0.1:$port$path")).timeout(java.time.Duration.ofSeconds(10))
                if(token!=null)builder.header("Authorization","Bearer $token")
                if(generationHeader!=null)builder.header("X-Writhelm-Generation",generationHeader)
                if(body.isNotEmpty())builder.header("Content-Type","application/json")
                return client.send(builder.method(method,if(body.isEmpty())HttpRequest.BodyPublishers.noBody()
                    else HttpRequest.BodyPublishers.ofString(body)).build(),HttpResponse.BodyHandlers.ofString())
            }
            fun control(operation: String,body: String="")=request("POST","/control/$operation",body,generationHeader=generation)
            fun json(response: HttpResponse<String>)=(StrictJson.decode(response.body().toByteArray()) as JObject).entries
            fun until(seconds: Long,condition: ()->Boolean) {
                val end=System.nanoTime()+TimeUnit.SECONDS.toNanos(seconds)
                while(System.nanoTime()<end){if(condition())return;Thread.sleep(50)}
                error("management surface condition not reached; child log: ${logText()}")
            }
            until(30){logText().contains("armed")}
            child.outputStream.write(1);child.outputStream.flush()
            until(30){try{json(request("GET","/panel/status.json")).getValue("phase").string()=="FAILED"}catch(_:Exception){false}}
            val status=request("GET","/panel/status.json")
            assertEquals(200,status.statusCode())
            val failed=json(status)
            assertEquals(generation,failed.getValue("generation").string())
            assertEquals("NATIVE_STOP_REFUSED",failed.getValue("problem").string())
            assertEquals("admission",failed.getValue("stage").string())
            assertTrue(status.headers().map().keys.none { it.startsWith("Access-Control") },"no CORS header may ever be emitted")
            // /control admits only the exact capability together with the current generation.
            assertEquals(403,request("POST","/control/status",token=null).statusCode())
            assertEquals(403,request("POST","/control/status",token="wrong",generationHeader=generation).statusCode())
            assertEquals(403,request("POST","/control/status",token=null,generationHeader=generation).statusCode())
            assertEquals(403,request("POST","/control/status",token=capability,generationHeader=UUID.randomUUID().toString()).statusCode())
            assertEquals(403,request("GET","/control/status",token=capability,generationHeader=generation).statusCode(),
                "a non-POST control call is refused exactly like an unauthenticated one")
            assertEquals(404,control("unknown").statusCode(),"an authenticated unknown route is a plain 404")
            val ok=control("status")
            assertEquals(200,ok.statusCode())
            assertEquals("FAILED",json(ok).getValue("phase").string())
            assertEquals("NATIVE_STOP_REFUSED",json(ok).getValue("problem").string())
            assertEquals(generation,json(ok).getValue("generation").string())
            // Authority is not process identity: a body naming a foreign pid changes nothing.
            val withForeignPid=control("status","""{"pid":999999,"signal":"SIGKILL"}""")
            assertEquals(200,withForeignPid.statusCode())
            assertEquals("FAILED",json(withForeignPid).getValue("phase").string())
            // Panel data endpoints: bearer for reads, bearer plus generation for mutations.
            assertEquals(403,request("GET","/panel/status.json",token=null).statusCode())
            assertEquals(403,request("GET","/panel/status.json",token="wrong").statusCode())
            assertEquals(403,request("POST","/panel/settings","""{"path":"compaction.auto","value":false}""",
                token="wrong",generationHeader=generation).statusCode())
            assertEquals(403,request("POST","/panel/settings","""{"path":"compaction.auto","value":false}""",
                token=null,generationHeader=generation).statusCode())
            assertEquals(403,request("POST","/panel/settings","""{"path":"compaction.auto","value":false}""",
                token=capability,generationHeader=UUID.randomUUID().toString()).statusCode())
            val view=request("GET","/panel/settings")
            assertEquals(200,view.statusCode(),"panel reads need the bearer only")
            assertEquals(1,(json(view).getValue("targets") as JArray).values.size)
            // Every refusal above left the persisted service state untouched.
            assertEquals("FAILED",json(control("status")).getValue("phase").string())
            assertContentEquals(ownerBytes,Files.readAllBytes(lifecycle.resolve("service-owner.json")))
            assertContentEquals(satelliteConfig.toByteArray(Charsets.UTF_8),Files.readAllBytes(configFile))
            val audit=lifecycle.resolve("panel-audit.jsonl")
            assertTrue(!Files.exists(audit)||Files.readAllLines(audit).none { it.isNotBlank() },"no refusal may be journaled as an applied settings change")
            // The authenticated allowlisted apply is the positive control and changes exactly its target.
            val applied=request("POST","/panel/settings","""{"path":"compaction.auto","value":false}""",generationHeader=generation)
            assertEquals(200,applied.statusCode())
            assertEquals(1,(json(applied).getValue("applied") as JArray).values.size)
            val appliedConfig=Files.readAllBytes(configFile)
            assertFalse(appliedConfig.contentEquals(satelliteConfig.toByteArray(Charsets.UTF_8)))
            assertEquals(1,Files.readAllLines(lifecycle.resolve("panel-audit.jsonl")).count { it.isNotBlank() })
            // Out-of-allowlist and unauthenticated applies never touch the config or the journal again.
            assertEquals(400,request("POST","/panel/settings","""{"path":"permissions","value":[]}""",generationHeader=generation).statusCode())
            assertEquals(403,request("POST","/panel/settings","""{"path":"compaction.background","value":false}""",
                token="wrong",generationHeader=generation).statusCode())
            assertContentEquals(appliedConfig,Files.readAllBytes(configFile))
            assertEquals(1,Files.readAllLines(lifecycle.resolve("panel-audit.jsonl")).count { it.isNotBlank() })
            // A management-mediated retry deterministically re-refuses native recovery.
            assertEquals(200,control("retry").statusCode())
            until(30){try{val s=control("status")
                json(s).getValue("phase").string()=="FAILED" && json(s).getValue("attempt").long()==2L}catch(_:Exception){false}}
            // An authenticated stop is itself refused while reconciliation cannot establish safety.
            assertEquals(503,control("stop").statusCode())
            val afterStop=control("status")
            assertEquals(200,afterStop.statusCode())
            assertEquals("FAILED",json(afterStop).getValue("phase").string())
            assertEquals("NATIVE_STOP_REFUSED",json(afterStop).getValue("problem").string())
            assertContentEquals(ownerBytes,Files.readAllBytes(lifecycle.resolve("service-owner.json")),"a refused stop must not retire the generation")
            // Observability heartbeat keeps beating through the whole failed lifetime.
            val heartbeatFile=lifecycle.resolve("heartbeat.json")
            fun beat(): Long?=try{(StrictJson.decode(Files.readAllBytes(heartbeatFile)) as JObject).entries.getValue("seq").long()}catch(_:Exception){null}
            until(15){beat()!=null}
            val firstBeat=requireNotNull(beat())
            until(15){(beat() ?: -1L)>firstBeat}
        } finally {
            if(child.isAlive){child.destroyForcibly();child.waitFor(10,TimeUnit.SECONDS)}
            client.close()
            deleteRecursively(root)
        }
    }

    private fun deleteRecursively(root: Path) {
        if(!Files.exists(root))return
        Files.walk(root).use { paths -> paths.sorted(Comparator.reverseOrder()).forEach { path ->
            try{Files.deleteIfExists(path)}catch(_:Exception){}
        } }
    }
}
