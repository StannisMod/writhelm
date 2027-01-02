// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.store.GitOid
import dev.writhelm.core.store.RuntimeOwner
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.util.UUID
import java.util.concurrent.TimeUnit
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import kotlin.test.*

/** RUN-09 / H1-STORE-WITNESS-EXIT-001: the supervised lifecycle itself must exit a leftover
 * runtime-active witness (machine-reboot/crash-killed read-only audit or clean close) under
 * its continuously held control socket, while unknown publication and occupied store
 * ownership keep the held refusal. Real child JVM and real Git store; the native port is
 * synthetic (/bin/true only completes the cli stop), so application readiness is not
 * claimed here. */
object WitnessExitChild {
    @JvmStatic fun main(args:Array<String>){
        val root=Path.of(args[0])
        try{
            val zero=Digest.parse("0".repeat(64))
            val profile=LinuxAutomaticClientProfile(root,root,Path.of("/bin/false"),zero,
                Path.of("/bin/true"),zero,Path.of("/usr/bin/git"),zero,emptyMap())
            println("armed");System.out.flush()
            check(System.`in`.read()==1)
            LinuxSupervisedClient.run(profile,true)
        }catch(e:Exception){
            System.err.println("WitnessExitChild failed: ${e.javaClass.name}")
            e.stackTrace.filter{it.className.startsWith("dev.writhelm.")}.take(6).forEach{
                System.err.println("Failure at ${it.fileName}:${it.lineNumber}")
            }
            kotlin.system.exitProcess(2)
        }
    }
}

@EnabledOnOs(OS.LINUX)
@Timeout(300)
class SupervisedWitnessExitTest {
    /** Fresh protected root with a real instance/store, a retained v2 owner marker (recovery
     * target the child rebinds exclusively) and the synthetic installation descriptor. */
    private class Harness(val root:Path,val port:Int,val capability:String,val generation:String)
    private fun facts(privateRoot:Path)=SharedH1ControllerFacts(InstalledImportRuntime(privateRoot.resolve("imports")),
        privateRoot.resolve("controllers"))
    private fun harness(prefix:String):Harness {
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_APP_TEST_ROOT"))),prefix)
        Files.setPosixFilePermissions(root,PosixFilePermissions.fromString("rwx------"))
        LinuxTestClientInstance.open(root.resolve("private/instance"),facts(root.resolve("private")).options()).use {}
        val lifecycle=root.resolve("lifecycle");LinuxConnectedCustody(lifecycle)
        val descriptor=root.resolve("profile.command");Files.writeString(descriptor,"test-only witness-exit profile")
        val port=java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {it.localPort}
        val generation=UUID.randomUUID().toString()
        val capability=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32){11})
        LinuxAutomaticClientService.retain(lifecycle.resolve("service-owner.json"),StrictJson.encode(obj(
            "formatVersion" to num(2),"origin" to str("http://127.0.0.1:$port"),
            "capability" to str(capability),"generation" to str(generation),
            "profile" to str(descriptor.toRealPath().toString()))))
        return Harness(root,port,capability,generation)
    }
    /** The incident shape: a read-only owner died after writing the witness but before its
     * clean close, leaving the marker with a free lock (the precedent's own fixture). */
    private fun seedLeftoverWitness(store:Path):ByteArray {
        RuntimeOwner.acquire(store).use {it.unknown()}
        val marker=store.resolve("runtime-active")
        assertTrue(Files.exists(marker))
        return Files.readAllBytes(marker)
    }
    private fun control(h:Harness,operation:String):JObject? {
        return try{
            val response=java.net.http.HttpClient.newHttpClient().send(
                java.net.http.HttpRequest.newBuilder(java.net.URI("http://127.0.0.1:${h.port}/control/$operation"))
                    .timeout(java.time.Duration.ofSeconds(15))
                    .header("Authorization","Bearer ${h.capability}")
                    .header("X-Writhelm-Generation",h.generation)
                    .POST(java.net.http.HttpRequest.BodyPublishers.noBody()).build(),
                java.net.http.HttpResponse.BodyHandlers.ofString())
            if(response.statusCode()!=200)null else StrictJson.decode(response.body().toByteArray()) as JObject
        }catch(_:Exception){null}
    }
    private fun until(seconds:Long,condition:()->Boolean){
        val end=System.nanoTime()+TimeUnit.SECONDS.toNanos(seconds)
        while(System.nanoTime()<end){if(condition())return;Thread.sleep(50)}
        error("witness-exit condition not reached")
    }
    private fun child(root:Path):Process {
        val childClasspath=requireNotNull(System.getProperty("writhelm.test.childClasspath"))
        // run() resolves the installation descriptor from the environment (toRealPath demands
        // existence); the synthetic identity is the same shape ServicePanelSurfaceTest uses.
        val descriptor=root.resolve("profile.command")
        return ProcessBuilder(Path.of(System.getProperty("java.home"),"bin/java").toString(),
            "-Xmx256m","-XX:ActiveProcessorCount=2","-cp",childClasspath,WitnessExitChild::class.java.name,root.toString())
            .redirectError(root.resolve("witness-child.log").toFile())
            .apply {environment()["WRITHELM_TEST_CLIENT_PROFILE"]=descriptor.toRealPath().toString()}.start()
    }

    @Test fun publishedHeadObservationReadsLooseAndPackedRefsAndRefusesAbsence(){
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_APP_TEST_ROOT"))),"witness-head-")
        val git=root.resolve("data.git")
        assertNull(LinuxSupervisedClient.publishedHead(git),"No published ref is a held refusal, not an empty fallback")
        Files.createDirectories(git.resolve("refs/heads"))
        Files.writeString(git.resolve("refs/heads/state"),"${"a".repeat(40)}\n")
        assertEquals(GitOid("sha1","a".repeat(40)),LinuxSupervisedClient.publishedHead(git))
        Files.delete(git.resolve("refs/heads/state"))
        Files.writeString(git.resolve("packed-refs"),"${"b".repeat(40)} refs/heads/state\n${"c".repeat(40)} refs/heads/other\n")
        assertEquals(GitOid("sha1","b".repeat(40)),LinuxSupervisedClient.publishedHead(git))
    }

    @Test fun leftoverWitnessIsExitedByTheSupervisedRecoveryItself(){
        val h=harness("witness-exit-")
        val store=h.root.resolve("private/instance/store")
        seedLeftoverWitness(store)
        val ref=store.resolve("data.git/refs/heads/state");val head=Files.readString(ref).trim()
        val process=child(h.root)
        try{
            assertEquals("armed",process.inputStream.bufferedReader().readLine())
            process.outputStream.write(1);process.outputStream.flush()
            until(90){
                val status=control(h,"status") ?: return@until false
                status.entries.getValue("phase").string() in setOf("FAILED","READY")
            }
            val status=requireNotNull(control(h,"status"))
            // The trusted fenced reconciliation ran and cleared the witness; the pre-fix wall
            // (FAILED/admission/IllegalStateException with the witness retained) is gone.
            val trace=Files.readString(h.root.resolve("private/logs/service-trace.log"))
            assertTrue(trace.contains("runtime-active witness reconciled; published ref unchanged"),
                "The supervised exit must be visible in the bounded installation trace")
            assertFalse(Files.exists(store.resolve("runtime-active")),
                "witness must be cleared by the supervised exit: ${status.entries}")
            assertFalse(Files.exists(store.resolve("publication-in-flight")))
            assertEquals(head,Files.readString(ref).trim())
            assertTrue(process.isAlive,"Management survives the exit (RUN-08)")
        }finally{
            if(process.isAlive){process.destroy();process.waitFor(10,TimeUnit.SECONDS)}
        }
    }

    @Test fun unknownPublicationKeepsTheHeldRefusal(){
        val h=harness("witness-publication-")
        val store=h.root.resolve("private/instance/store")
        val witness=seedLeftoverWitness(store)
        Files.writeString(store.resolve("publication-in-flight"),"unknown original publication")
        val ref=store.resolve("data.git/refs/heads/state");val head=Files.readString(ref).trim()
        val process=child(h.root)
        try{
            assertEquals("armed",process.inputStream.bufferedReader().readLine())
            process.outputStream.write(1);process.outputStream.flush()
            until(90){
                val status=control(h,"status") ?: return@until false
                status.entries.getValue("phase").string()=="FAILED" &&
                    status.entries.getValue("problem").string()=="IllegalStateException"
            }
            val status=requireNotNull(control(h,"status"))
            assertEquals("admission",status.entries.getValue("stage").string())
            assertFalse(Files.readString(h.root.resolve("private/logs/service-trace.log"))
                .contains("runtime-active witness reconciled"),"Unknown publication is never reconciled")
            // Nothing moved: both crash witnesses and the published ref are retained.
            assertContentEquals(witness,Files.readAllBytes(store.resolve("runtime-active")))
            assertTrue(Files.exists(store.resolve("publication-in-flight")))
            assertEquals(head,Files.readString(ref).trim())
            assertTrue(process.isAlive)
        }finally{
            if(process.isAlive){process.destroy();process.waitFor(10,TimeUnit.SECONDS)}
        }
    }

    @Test fun occupiedStoreOwnershipRefusesThenManagedRetryExitsAfterTheOccupierLeaves(){
        val h=harness("witness-occupied-")
        val store=h.root.resolve("private/instance/store")
        val witness=seedLeftoverWitness(store)
        val ref=store.resolve("data.git/refs/heads/state");val head=Files.readString(ref).trim()
        val channel=java.nio.channels.FileChannel.open(store.resolve("owner.lock"),StandardOpenOption.WRITE)
        val held=channel.tryLock()
        assertNotNull(held,"The test must hold the actual exclusion resource")
        val process=child(h.root)
        try{
            assertEquals("armed",process.inputStream.bufferedReader().readLine())
            process.outputStream.write(1);process.outputStream.flush()
            until(90){
                val status=control(h,"status") ?: return@until false
                status.entries.getValue("phase").string()=="FAILED" &&
                    status.entries.getValue("problem").string()=="RECOVERY_REQUIRED"
            }
            assertContentEquals(witness,Files.readAllBytes(store.resolve("runtime-active")),
                "Held refusal retains the witness while the exclusion resource is occupied")
            assertEquals(head,Files.readString(ref).trim())
            // The occupier leaves; the installed managed retry verb performs the RUN-09 exit.
            held.release();channel.close()
            assertNotNull(control(h,"retry"),"Authenticated managed retry must stay usable")
            until(90){
                val status=control(h,"status") ?: return@until false
                status.entries.getValue("phase").string() in setOf("FAILED","READY") &&
                    status.entries.getValue("problem").string()!="RECOVERY_REQUIRED"
            }
            assertFalse(Files.exists(store.resolve("runtime-active")),"Managed retry exits the leftover witness")
            assertTrue(Files.readString(h.root.resolve("private/logs/service-trace.log"))
                .contains("runtime-active witness reconciled; published ref unchanged"))
            assertEquals(head,Files.readString(ref).trim())
            assertTrue(process.isAlive)
        }finally{
            if(held.isValid)held.release()
            if(channel.isOpen)channel.close()
            if(process.isAlive){process.destroy();process.waitFor(10,TimeUnit.SECONDS)}
        }
    }
}
