// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.RepeatedTest
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import java.nio.file.*
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.test.*

/** Real detached production Node/JVM/control path; /bin/true is a native-stop test port.
 * No OpenCode process, model, GUI, process-ID adoption or native fencing claim. */
@EnabledOnOs(OS.LINUX)
@Timeout(120)
class DetachedRecoveryOwnershipTest {
    @RepeatedTest(3) fun detachedRecoveriesAndNormalEnsurePreserveOriginalControlAndSurvivingStoreOwner(){
        val node=System.getenv("WRITHELM_NODE")
        assumeTrue(node!=null,"Explicit pinned Node required for the real detached-launch test")
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_APP_TEST_ROOT"))),"detached-recovery-")
        LinuxConnectedCustody(root)
        val lifecycle=root.resolve("lifecycle");LinuxConnectedCustody(lifecycle)
        val descriptor=root.resolve("profile.command")
        fun hash(path:Path):Digest{
            val hash=java.security.MessageDigest.getInstance("SHA-256")
            Files.newInputStream(path).use {input->
                val buffer=ByteArray(65536)
                while(true){val count=input.read(buffer);if(count<0)break;hash.update(buffer,0,count)}
            }
            return Digest.parse(java.util.HexFormat.of().formatHex(hash.digest()))
        }
        fun pin(path:Path)=obj("path" to str(path.toString()),"sha256" to digest(hash(path)))
        val cli=Path.of("/bin/true").toRealPath()
        val git=Path.of("/usr/bin/git").toRealPath()
        val nodePath=Path.of(requireNotNull(node)).toRealPath()
        LinuxAutomaticClientService.retain(descriptor,StrictJson.encode(obj(
            "formatVersion" to num(1),"root" to str(root.toString()),"plugin" to str(root.toString()),
            "node" to pin(nodePath),"cli" to pin(cli),"git" to pin(git))))
        val port=java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {it.localPort}
        val generation=UUID.randomUUID().toString()
        val capability=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32){9})
        val original=StrictJson.encode(obj("formatVersion" to num(2),"origin" to str("http://127.0.0.1:$port"),
            "capability" to str(capability),"generation" to str(generation),"profile" to str(descriptor.toRealPath().toString())))
        val owner=lifecycle.resolve("service-owner.json")
        LinuxAutomaticClientService.retain(owner,original)
        val classpath=requireNotNull(System.getProperty("writhelm.test.childClasspath"))
        val children=mutableListOf<Process>()
        fun spawn(mode:String):Process{
            val p=ProcessBuilder(Path.of(System.getProperty("java.home"),"bin/java").toString(),"-Xmx128m",
                "-XX:ActiveProcessorCount=2","-cp",classpath,RecoveryOwnershipChild::class.java.name,mode,root.toString())
                .redirectError(lifecycle.resolve("$mode-${children.size}.log").toFile()).apply{
                    environment()["WRITHELM_TEST_CLIENT_PROFILE"]=descriptor.toString()
                }.start()
            children+=p
            assertEquals("armed",p.inputStream.bufferedReader().readLine())
            return p
        }
        fun release(p:Process){p.outputStream.write(1);p.outputStream.flush()}
        fun control(operation:String):Pair<Int,ByteArray> = java.net.http.HttpClient.newHttpClient().use {http->
            val request=java.net.http.HttpRequest.newBuilder(java.net.URI("http://127.0.0.1:$port/control/$operation"))
                .timeout(java.time.Duration.ofSeconds(15)).header("Authorization","Bearer $capability")
                .header("X-Writhelm-Generation",generation).POST(java.net.http.HttpRequest.BodyPublishers.noBody()).build()
            val reply=http.send(request,java.net.http.HttpResponse.BodyHandlers.ofByteArray())
            reply.statusCode() to reply.body()
        }
        fun failed():JObject {
            val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(30)
            while(System.nanoTime()<deadline){
                try{
                    val (code,raw)=control("status")
                    if(code==200){
                        val s=StrictJson.decode(raw) as JObject
                        if(s.entries.getValue("phase").string()=="FAILED")return s
                    }
                }catch(_:Exception){/* Only authenticated management is evidence of takeover. */}
                Thread.sleep(50)
            }
            error("No authenticated failed-recovery status: $root")
        }
        var writer:Process?=null
        var stopped=false
        try{
            writer=spawn("writer")
            val instance=root.resolve("private/instance")
            val store=instance.resolve("store/data.git")
            fun head():String{
                val p=ProcessBuilder(git.toString(),"--git-dir=$store","rev-parse","HEAD").start()
                val h=p.inputStream.bufferedReader().readText().trim()
                assertTrue(p.waitFor(5,TimeUnit.SECONDS));assertEquals(0,p.exitValue());return h
            }
            val before=head()
            val profile=LinuxAutomaticClientProfile(root,root,nodePath,hash(nodePath),
                cli,hash(cli),git,hash(git),emptyMap())
            assertFalse(LinuxAutomaticTestClient.discover(profile),"No native registration may be invented")
            val recoveries=listOf(spawn("detached-recover"),spawn("detached-recover"))
            val normal=spawn("detached-normal")
            (recoveries+normal).forEach(::release)
            for(p in recoveries){assertTrue(p.waitFor(40,TimeUnit.SECONDS));assertEquals(0,p.exitValue())}
            assertTrue(normal.waitFor(40,TimeUnit.SECONDS));assertEquals(2,normal.exitValue())
            val status=failed()
            assertEquals(generation,status.entries.getValue("generation").string())
            assertEquals(JBoolean(true),status.entries.getValue("resourcesPending"))
            assertEquals("admission",status.entries.getValue("stage").string())
            assertEquals("IllegalStateException",status.entries.getValue("problem").string())
            assertContentEquals(original,LinuxAutomaticClientService.metadata(owner))
            assertFalse(Files.exists(lifecycle.resolve("service-ready.json")))
            assertTrue(writer.isAlive)
            assertFails {LinuxTestClientInstance.open(instance,SharedH1ControllerFacts().options()).close()}
            assertEquals(before,head())
            val intents=Files.list(lifecycle.resolve("events")).use {paths->
                paths.filter {it.fileName.toString().endsWith(".json")}
                    .map {StrictJson.decode(Files.readAllBytes(it)) as JObject}.toList()
            }
            val starts=intents.count {
                val s=(it.entries.getValue("state") as JObject).entries
                s.getValue("phase").string()=="STARTING"&&s.getValue("stage").string()=="admission"
            }
            assertEquals(1,starts,"Only one detached supervisor may start the original recovery attempt")
            release(writer);assertTrue(writer.waitFor(10,TimeUnit.SECONDS));assertEquals(0,writer.exitValue())
            val (stopCode,stopBytes)=control("stop")
            assertEquals(200,stopCode);assertContentEquals(original,stopBytes);stopped=true
            assertFalse(Files.exists(owner))
            assertContentEquals(original,LinuxAutomaticClientService.metadata(lifecycle.resolve("closed-$generation.json")))
            val releasedDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10)
            var socketReleased=false
            while(System.nanoTime()<releasedDeadline){
                try{
                    java.net.ServerSocket(port,8,java.net.InetAddress.getByName("127.0.0.1")).use {}
                    socketReleased=true;break
                }catch(_:java.net.BindException){Thread.sleep(50)}
            }
            assertTrue(socketReleased,"Authenticated stop must release the original control socket")
            LinuxTestClientInstance.open(instance,SharedH1ControllerFacts().options()).use {}
            assertEquals(before,head())
            Files.write(root.resolve("detached-ownership-witness.json"),StrictJson.encode(obj(
                "profile" to str("linux-real-detached-recover-and-normal-ensure"),
                "recoveryContenders" to num(2),"normalLaunchContenders" to num(1),"recoveryAttempts" to num(starts),
                "retainedGeneration" to str(generation),"storeHead" to str(before),
                "conflictingInstanceOpenRefused" to JBoolean(true),"storeHeadUnchanged" to JBoolean(true),
                "authenticatedStopAfterWriterClose" to JBoolean(true),"originalOwnerArchived" to JBoolean(true),
                "controlSocketReleasedAfterStop" to JBoolean(true),
                "nativeStop" to str("successful-test-port-not-native-fencing"))))
            println("DETACHED_OWNERSHIP_EVIDENCE $root")
        }finally{
            // Keep direct child handles for cleanup; never discover/adopt detached PIDs.
            writer?.let {if(it.isAlive)try{release(it);it.waitFor(10,TimeUnit.SECONDS)}catch(_:Exception){}}
            if(!stopped)try{control("stop")}catch(_:Exception){}
            children.filter {it.isAlive}.forEach {it.destroyForcibly()}
            children.forEach {it.waitFor(10,TimeUnit.SECONDS)}
        }
    }
}
