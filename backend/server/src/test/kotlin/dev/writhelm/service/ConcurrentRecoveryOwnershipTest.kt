// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import org.junit.jupiter.api.RepeatedTest
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import java.nio.file.*
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.test.*

/** Real JVMs, sockets, instance lock and Git store. Native stop is a refusing /bin/false port:
 * this tests held recovery ownership, NOT successful native fencing or writer termination. */
object RecoveryOwnershipChild {
    @JvmStatic fun main(args:Array<String>) {
        val root=Path.of(args[1])
        try {
            if(args[0]=="writer"){
                LinuxTestClientInstance.open(root.resolve("private/instance"),SharedH1ControllerFacts().options()).use {
                    println("armed");System.out.flush()
                    check(System.`in`.read()==1)
                }
            }else if(args[0].startsWith("detached-")){
                val profile=automaticClientProfile(false)
                println("armed");System.out.flush()
                check(System.`in`.read()==1)
                when(args[0]){
                    "detached-recover"->LinuxAutomaticClientService.recoverStartup(profile)
                    "detached-normal"->LinuxAutomaticClientService.ensure(profile)
                    else->error("Unknown test mode")
                }
            }else{
                val zero=Digest.parse("0".repeat(64))
                val profile=LinuxAutomaticClientProfile(root,root,Path.of("/bin/false"),zero,
                    Path.of("/bin/false"),zero,Path.of("/usr/bin/git"),zero,emptyMap())
                println("armed");System.out.flush()
                check(System.`in`.read()==1)
                LinuxSupervisedClient.run(profile,args[0]=="recover")
            }
        }catch(e:Exception){
            // Product-wrapper diagnosability (AutomaticClientService.kt:224-231), prescribed for
            // this driver by H1-RECOVERY-OWNERSHIP-ONE-OFF-001 (:280-284): class + top writhelm
            // frames to stderr before the exit; messages/causes stay unprinted (credential-bearing
            // payloads, LocalH1Runtime.kt:205-206).
            System.err.println("RecoveryOwnershipChild failed: ${e.javaClass.name}")
            e.stackTrace.filter{it.className.startsWith("dev.writhelm.")}.take(6).forEach{
                System.err.println("Failure at ${it.fileName}:${it.lineNumber}")
            }
            kotlin.system.exitProcess(2)
        }
    }
}

@EnabledOnOs(OS.LINUX)
@Timeout(90)
class ConcurrentRecoveryOwnershipTest {
    @RepeatedTest(3) fun twoRecoveriesAndNormalLaunchRetainOneControlOwnerAndExcludeSurvivingStoreWriter(){
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_APP_TEST_ROOT"))),"recovery-ownership-")
        LinuxConnectedCustody(root)
        val lifecycle=root.resolve("lifecycle");LinuxConnectedCustody(lifecycle)
        val descriptor=root.resolve("profile.command");Files.writeString(descriptor,"test-only profile")
        val port=java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {it.localPort}
        val generation=UUID.randomUUID().toString()
        val capability=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32){7})
        val original=StrictJson.encode(obj("formatVersion" to num(2),"origin" to str("http://127.0.0.1:$port"),
            "capability" to str(capability),"generation" to str(generation),"profile" to str(descriptor.toRealPath().toString())))
        val owner=lifecycle.resolve("service-owner.json")
        LinuxAutomaticClientService.retain(owner,original)
        // Supplied from the actual Gradle Test classpath, not guessed dependency locations.
        val childClasspath=requireNotNull(System.getProperty("writhelm.test.childClasspath"))
        val children=mutableListOf<Process>()
        fun spawn(mode:String):Process{
            val child=ProcessBuilder(Path.of(System.getProperty("java.home"),"bin/java").toString(),"-cp",
                childClasspath,RecoveryOwnershipChild::class.java.name,mode,root.toString())
                .redirectError(lifecycle.resolve("$mode-${children.size}.log").toFile()).apply{
                    environment()["WRITHELM_TEST_CLIENT_PROFILE"]=descriptor.toString()
                }.start()
            children+=child
            assertEquals("armed",child.inputStream.bufferedReader().readLine())
            return child
        }
        fun release(child:Process){child.outputStream.write(1);child.outputStream.flush()}
        fun status():JObject=java.net.http.HttpClient.newHttpClient().use {http->
            val request=java.net.http.HttpRequest.newBuilder(java.net.URI("http://127.0.0.1:$port/control/status"))
                .timeout(java.time.Duration.ofSeconds(2)).header("Authorization","Bearer $capability")
                .header("X-Writhelm-Generation",generation).POST(java.net.http.HttpRequest.BodyPublishers.noBody()).build()
            val response=http.send(request,java.net.http.HttpResponse.BodyHandlers.ofByteArray())
            assertEquals(200,response.statusCode())
            StrictJson.decode(response.body()) as JObject
        }
        try{
            val writer=spawn("writer")
            val store=root.resolve("private/instance/store/data.git")
            fun head():String{
                val p=ProcessBuilder("git","--git-dir=$store","rev-parse","HEAD").start()
                val result=p.inputStream.bufferedReader().readText().trim()
                assertTrue(p.waitFor(5,TimeUnit.SECONDS));assertEquals(0,p.exitValue());return result
            }
            val before=head()
            val recoveries=listOf(spawn("recover"),spawn("recover"))
            val normal=spawn("normal")
            (recoveries+normal).forEach(::release)
            val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(20)
            var observed:JObject?=null
            while(System.nanoTime()<deadline){
                try{val s=status();if(s.entries.getValue("phase").string()=="FAILED"){observed=s;break}}
                catch(_:Exception){/* Wait only for authenticated retained management, not ownership by PID. */}
                Thread.sleep(50)
            }
            val failed=assertNotNull(observed,"No retained management owner reached its explicit recovery hold")
            assertEquals(generation,failed.entries.getValue("generation").string())
            assertEquals("NATIVE_STOP_REFUSED",failed.entries.getValue("problem").string())
            assertEquals(JBoolean(true),failed.entries.getValue("resourcesPending"))
            assertTrue(normal.waitFor(10,TimeUnit.SECONDS));assertEquals(2,normal.exitValue())
            val losers=recoveries.filter {it.waitFor(1,TimeUnit.SECONDS)}
            assertEquals(1,losers.size);assertEquals(2,losers.single().exitValue())
            assertEquals(1,recoveries.count {it.isAlive})
            assertTrue(writer.isAlive)
            assertContentEquals(original,LinuxAutomaticClientService.metadata(owner))
            assertFalse(Files.exists(lifecycle.resolve("service-ready.json")))
            assertFails {LinuxTestClientInstance.open(root.resolve("private/instance"),SharedH1ControllerFacts().options()).close()}
            assertEquals(before,head(),"Recovery must not publish conflicting store state")
            assertEquals(generation,status().entries.getValue("generation").string(),"Management must remain usable")
            release(writer);assertTrue(writer.waitFor(10,TimeUnit.SECONDS));assertEquals(0,writer.exitValue())
            // Positive instance ownership transfer is allowed only after the original handle closes.
            LinuxTestClientInstance.open(root.resolve("private/instance"),SharedH1ControllerFacts().options()).use {}
            assertEquals(before,head())
            Files.write(root.resolve("ownership-witness.json"),StrictJson.encode(obj(
                "profile" to str("linux-held-recovery-real-process-socket-instance-lock"),
                "recoveryContenders" to num(2),"normalLaunchContenders" to num(1),"controlOwners" to num(1),
                "conflictingStoreOpenRefused" to JBoolean(true),"storeHeadUnchanged" to JBoolean(true),
                "storeHead" to str(before),"retainedGeneration" to str(generation),
                "instanceReopenedAfterOriginalClose" to JBoolean(true),
                "nativeStop" to str("refusing-test-port-not-fencing-qualification"))))
            println("OWNERSHIP_EVIDENCE $root")
        }finally{
            children.filter {it.isAlive}.forEach {it.destroyForcibly()}
            children.forEach {it.waitFor(10,TimeUnit.SECONDS)}
        }
    }
}
