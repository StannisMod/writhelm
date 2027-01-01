// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.test.*

/** Real supervised management lifetime with a refusing /bin/false native port: the supervisor
 * deterministically reaches FAILED/NATIVE_STOP_REFUSED while the management HTTP server, panel
 * and heartbeat stay alive. No store, model, GUI or process identity is involved. */
object PanelSurfaceChild {
    @JvmStatic fun main(args:Array<String>){
        val root=Path.of(args[0])
        try{
            val zero=Digest.parse("0".repeat(64))
            val profile=LinuxAutomaticClientProfile(root,root,Path.of("/bin/false"),zero,
                Path.of("/bin/false"),zero,Path.of("/usr/bin/git"),zero,emptyMap())
            println("armed");System.out.flush()
            check(System.`in`.read()==1)
            LinuxSupervisedClient.run(profile,true)
        }catch(e:Exception){
            // Product-wrapper diagnosability (AutomaticClientService.kt:224-231), prescribed for
            // this driver by H1-RECOVERY-OWNERSHIP-ONE-OFF-001 (:280-284): class + top writhelm
            // frames to stderr before the exit; messages/causes stay unprinted (credential-bearing
            // payloads, LocalH1Runtime.kt:205-206).
            System.err.println("PanelSurfaceChild failed: ${e.javaClass.name}")
            e.stackTrace.filter{it.className.startsWith("dev.writhelm.")}.take(6).forEach{
                System.err.println("Failure at ${it.fileName}:${it.lineNumber}")
            }
            kotlin.system.exitProcess(2)
        }
    }
}

/** H1-SERVICE-OBSERVABILITY-001: the standing panel surface served by the service itself. */
@EnabledOnOs(OS.LINUX)
@Timeout(120)
class ServicePanelSurfaceTest {
    private val satelliteConfig="""{"compaction":{"auto":true,"keep":{"tokens":2048},"buffer":1024,"background":true},"experimental":{"order":"native"},"plugins":["/opt/plugin"]}"""

    @Test fun panelObservesFailedLifetimeHeartbeatsAndAppliesSettingsWhileManagementStaysAlive(){
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_APP_TEST_ROOT"))),"panel-surface-")
        LinuxConnectedCustody(root)
        val lifecycle=root.resolve("lifecycle");LinuxConnectedCustody(lifecycle)
        fun writeConfig(relative:String){
            val file=root.resolve(relative)
            Files.createDirectories(file.parent,PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
            Files.write(file,satelliteConfig.toByteArray(Charsets.UTF_8))
            Files.setPosixFilePermissions(file,PosixFilePermissions.fromString("rw-------"))
        }
        writeConfig("config/opencode/opencode.json");writeConfig("gui-942/config/opencode/opencode.json")
        val descriptor=root.resolve("profile.command");Files.writeString(descriptor,"test-only profile")
        val port=java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {it.localPort}
        val generation=UUID.randomUUID().toString()
        val capability=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32){11})
        val original=StrictJson.encode(obj("formatVersion" to num(2),"origin" to str("http://127.0.0.1:$port"),
            "capability" to str(capability),"generation" to str(generation),"profile" to str(descriptor.toRealPath().toString())))
        LinuxAutomaticClientService.retain(lifecycle.resolve("service-owner.json"),original)
        val childClasspath=requireNotNull(System.getProperty("writhelm.test.childClasspath"))
        val child=ProcessBuilder(Path.of(System.getProperty("java.home"),"bin/java").toString(),
            "-Xmx128m","-XX:ActiveProcessorCount=2","-cp",childClasspath,PanelSurfaceChild::class.java.name,root.toString())
            .redirectError(lifecycle.resolve("panel-child.log").toFile())
            .apply {environment()["WRITHELM_TEST_CLIENT_PROFILE"]=descriptor.toString()}.start()
        val client=java.net.http.HttpClient.newBuilder().followRedirects(java.net.http.HttpClient.Redirect.NEVER).build()
        fun request(method:String,path:String,body:String="",token:String?=capability,generationHeader:String?=null)
            :java.net.http.HttpResponse<String>{
            val builder=java.net.http.HttpRequest.newBuilder(java.net.URI("http://127.0.0.1:$port$path"))
                .timeout(java.time.Duration.ofSeconds(10))
            if(token!=null)builder.header("Authorization","Bearer $token")
            if(generationHeader!=null)builder.header("X-Writhelm-Generation",generationHeader)
            if(body.isNotEmpty())builder.header("Content-Type","application/json")
            return client.send(builder.method(method,if(body.isEmpty())java.net.http.HttpRequest.BodyPublishers.noBody()
                else java.net.http.HttpRequest.BodyPublishers.ofString(body)).build(),java.net.http.HttpResponse.BodyHandlers.ofString())
        }
        fun control(operation:String)=request("POST","/control/$operation",generationHeader=generation)
        fun json(response:java.net.http.HttpResponse<String>)=StrictJson.decode(response.body().toByteArray()) as JObject
        fun until(seconds:Long,condition:()->Boolean){
            val end=System.nanoTime()+TimeUnit.SECONDS.toNanos(seconds)
            while(System.nanoTime()<end){if(condition())return;Thread.sleep(50)}
            error("Panel surface condition not reached")
        }
        try{
            assertEquals("armed",child.inputStream.bufferedReader().readLine())
            child.outputStream.write(1);child.outputStream.flush()
            // Secret-free shell without auth; the capability never appears in it.
            var shell:java.net.http.HttpResponse<String>?=null
            until(30){try{shell=request("GET","/panel",token=null);shell!!.statusCode()==200}catch(_:Exception){false}}
            assertEquals(200,shell!!.statusCode())
            assertTrue(shell!!.body().contains("панель сервиса"))
            assertFalse(shell!!.body().contains(capability))
            assertTrue(shell!!.headers().firstValue("Content-Security-Policy").orElse("").contains("connect-src 'self'"))
            assertEquals(405,request("POST","/panel",body="x").statusCode())
            assertEquals(404,request("GET","/panel/nope").statusCode())
            // Data endpoints authenticate with the installation capability.
            assertEquals(403,request("GET","/panel/status.json",token=null).statusCode())
            assertEquals(403,request("GET","/panel/status.json",token="wrong").statusCode())
            // Deterministic failed recovery, observed live with heartbeat, events and trace tail.
            var status=request("GET","/panel/status.json")
            until(30){try{status=request("GET","/panel/status.json");json(status).entries.getValue("phase").string()=="FAILED"}catch(_:Exception){false}}
            assertEquals(200,status.statusCode())
            val fields=json(status).entries
            assertEquals(generation,fields.getValue("generation").string())
            assertEquals("NATIVE_STOP_REFUSED",fields.getValue("problem").string())
            assertEquals("admission",fields.getValue("stage").string())
            val heartbeat=fields.getValue("heartbeat") as JObject
            val firstSeq=(heartbeat.entries.getValue("seq") as JNumber).value
            assertTrue(firstSeq>=1,"A fresh service beats before any application effect")
            assertTrue((fields.getValue("events") as JArray).values.size>=2)
            val tail=(fields.getValue("traceTail") as JArray).values
            assertTrue(tail.any {(it as JString).value.contains("generation=$generation")})
            assertTrue(tail.any {(it as JString).value.contains("NATIVE_STOP_REFUSED")})
            // Five-second cadence while the management lifetime stays alive.
            until(15){try{val next=request("GET","/panel/status.json")
                ((json(next).entries.getValue("heartbeat") as JObject).entries.getValue("seq") as JNumber).value>firstSeq}
                catch(_:Exception){false}}
            // Settings surface: view, allowlisted apply, and refusals that leave /control intact.
            val view=request("GET","/panel/settings")
            assertEquals(200,view.statusCode())
            assertEquals(2,(json(view).entries.getValue("targets") as JArray).values.size)
            assertEquals(JBoolean(true),(((json(view).entries.getValue("targets") as JArray).values.first()
                as JObject).entries.getValue("values") as JObject).entries.getValue("compaction.background"))
            assertEquals(403,request("POST","/panel/settings","""{"path":"permissions","value":[]}""").statusCode())
            val bad=request("POST","/panel/settings","""{"path":"permissions","value":[]}""",generationHeader=generation)
            assertEquals(400,bad.statusCode())
            assertEquals("SETTING_NOT_ALLOWLISTED",json(bad).entries.getValue("code").string())
            assertEquals(403,request("POST","/panel/settings","""{"path":"compaction.auto","value":false}""",
                token="wrong",generationHeader=generation).statusCode())
            assertEquals(200,control("status").statusCode())
            val applied=request("POST","/panel/settings","""{"path":"compaction.background","value":false}""",
                generationHeader=generation)
            assertEquals(200,applied.statusCode())
            assertEquals(2,(json(applied).entries.getValue("applied") as JArray).values.size)
            for(relative in listOf("config/opencode/opencode.json","gui-942/config/opencode/opencode.json"))
                assertEquals(JBoolean(false),((StrictJson.decode(Files.readAllBytes(root.resolve(relative))) as JObject)
                    .entries.getValue("compaction") as JObject).entries.getValue("background"))
            assertEquals(2,Files.readAllLines(lifecycle.resolve("panel-audit.jsonl")).count {it.isNotBlank()})
            assertEquals(200,control("status").statusCode(),"A panel refusal must not affect /control")
            // Ungraceful death keeps the on-disk witnesses and stops the cadence with the process.
            child.destroyForcibly();assertTrue(child.waitFor(10,TimeUnit.SECONDS))
            Thread.sleep(5500)
            val first=StrictJson.decode(Files.readAllBytes(lifecycle.resolve("heartbeat.json"))) as JObject
            Thread.sleep(5500)
            val second=StrictJson.decode(Files.readAllBytes(lifecycle.resolve("heartbeat.json"))) as JObject
            assertEquals((first.entries.getValue("seq") as JNumber).value,(second.entries.getValue("seq") as JNumber).value,
                "No further beats may appear after the process died")
            assertEquals("FAILED",(StrictJson.decode(Files.readAllBytes(lifecycle.resolve("service-status.json"))) as JObject)
                .entries.getValue("phase").string())
            try{request("GET","/panel/status.json");fail("A dead service must not answer its own panel")}
            catch(_:Exception){}
        }finally{
            if(child.isAlive){child.destroyForcibly();child.waitFor(10,TimeUnit.SECONDS)}
            client.close()
        }
    }
}
