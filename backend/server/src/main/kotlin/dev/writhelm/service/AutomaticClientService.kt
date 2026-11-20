// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.codec.*
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.nio.channels.FileChannel
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Protected installation configuration, not a controller/owner credential or model input. */
internal fun automaticClientProfile():LinuxAutomaticClientProfile {
    require(System.getProperty("os.name")=="Linux")
    val file=Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE"))).toAbsolutePath().normalize()
    LinuxConnectedCustody(file.parent)
    require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && file.toRealPath()==file && Files.size(file)<=2*1024*1024 &&
        (Files.getAttribute(file,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x3f==0 &&
        Files.getAttribute(file,"unix:uid",LinkOption.NOFOLLOW_LINKS)==Files.getAttribute(file.parent,"unix:uid") &&
        Files.getAttribute(file,"unix:nlink",LinkOption.NOFOLLOW_LINKS)==1)
    val f=StrictJson.decode(Files.readAllBytes(file)).fields("formatVersion","root","plugin","node","cli","git")
    require(f.getValue("formatVersion").long()==1L)
    fun pin(name:String):Pair<Path,dev.writhelm.core.knowledge.Digest>{
        val p=f.getValue(name).fields("path","sha256")
        return Path.of(p.getValue("path").string()) to digest(p.getValue("sha256"))
    }
    val node=pin("node");val cli=pin("cli");val git=pin("git")
    return LinuxAutomaticClientProfile(Path.of(f.getValue("root").string()),Path.of(f.getValue("plugin").string()),
        node.first,node.second,cli.first,cli.second,git.first,git.second,PackagedClientContracts.load())
        .also(LinuxAutomaticTestClient::validateProfile)
}

/** Linux installation-scoped capability control. A view never owns the store lifetime.
 * Unavailable/legacy control remains held; no PID adoption or marker reset. */
internal object LinuxAutomaticClientService {
    private fun marker(profile:LinuxAutomaticClientProfile)=profile.root.resolve("lifecycle/service-owner.json")
    private fun ready(profile:LinuxAutomaticClientProfile)=profile.root.resolve("lifecycle/service-ready.json")
    private fun java()=Path.of(System.getProperty("java.home")).resolve("bin/java").toRealPath()
    private fun metadata(file:Path):ByteArray {
        LinuxConnectedCustody(file.parent)
        require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && file.toRealPath()==file && Files.size(file)<=4096 &&
            (Files.getAttribute(file,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x3f==0 &&
            Files.getAttribute(file,"unix:uid",LinkOption.NOFOLLOW_LINKS)==Files.getAttribute(file.parent,"unix:uid") &&
            Files.getAttribute(file,"unix:nlink",LinkOption.NOFOLLOW_LINKS)==1)
        return Files.readAllBytes(file)
    }
    private fun retain(file:Path,bytes:ByteArray){
        FileChannel.open(file,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use {channel ->
            val buffer=java.nio.ByteBuffer.wrap(bytes);while(buffer.hasRemaining())channel.write(buffer);channel.force(true)
        }
        FileChannel.open(file.parent,StandardOpenOption.READ).use {it.force(true)}
    }
    private fun control(profile:LinuxAutomaticClientProfile,operation:String,
        profileFile:Path=Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE")))):ByteArray {
        val bytes=metadata(marker(profile))
        check((StrictJson.decode(bytes) as JObject).entries.getValue("formatVersion").long()==2L){
            "Legacy service has no protected lifecycle control; process adoption is forbidden"
        }
        val f=StrictJson.decode(bytes).fields("formatVersion","origin","capability","generation","profile")
        require(f.getValue("formatVersion").long()==2L && f.getValue("profile").string()==
            profileFile.toRealPath().toString())
        val origin=HttpProfile(f.getValue("origin").string()).origin
        java.net.http.HttpClient.newBuilder().followRedirects(java.net.http.HttpClient.Redirect.NEVER).build().use {http ->
            val request=java.net.http.HttpRequest.newBuilder(java.net.URI("$origin/control/$operation"))
                .timeout(java.time.Duration.ofSeconds(30))
                .header("Authorization","Bearer "+f.getValue("capability").string())
                .header("X-Writhelm-Generation",f.getValue("generation").string())
                .POST(java.net.http.HttpRequest.BodyPublishers.noBody()).build()
            val response=http.send(request,java.net.http.HttpResponse.BodyHandlers.ofInputStream())
            val reply=response.body().use {it.readNBytes(4097)}
            check(response.statusCode()==200 && reply.contentEquals(bytes)){"Installation control unavailable"}
        }
        return bytes
    }
    private fun readyForViews(profile:LinuxAutomaticClientProfile,profileFile:Path=Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE")))):Boolean {
        if(!Files.exists(ready(profile),LinkOption.NOFOLLOW_LINKS))return false
        return metadata(ready(profile)).contentEquals(control(profile,"ready",profileFile))
    }
    fun ensure(profile:LinuxAutomaticClientProfile){
        val marker=marker(profile)
        if(Files.exists(marker,LinkOption.NOFOLLOW_LINKS))control(profile,"ready")
        else {
            check(!Files.exists(ready(profile),LinkOption.NOFOLLOW_LINKS)){"Unreconciled service readiness witness"}
            check(!LinuxAutomaticTestClient.discover(profile)){"Existing foreground service requires its original owner's normal stop"}
            LinuxConnectedCustody(marker.parent)
            // Pinned Node supplies Linux detached spawn without a shell/setsid executable. This
            // isolates the service from terminal signals; it does NOT claim writer containment.
            val script="""
                import {spawn} from 'node:child_process';
                import {openSync,constants,fstatSync} from 'node:fs';
                const fd=openSync(process.argv[4],constants.O_CREAT|constants.O_APPEND|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
                const s=fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)||s.nlink!==1)throw Error('Unsafe service log');
                const child=spawn(process.argv[1],['-cp',process.argv[2],'dev.writhelm.service.AutomaticTestClientService'],
                  {detached:true,stdio:['ignore',fd,fd],env:{WRITHELM_TEST_CLIENT_PROFILE:process.argv[3],PATH:'/usr/bin:/bin',LANG:'C.UTF-8'}});
                child.once('error',()=>process.exit(2));child.once('spawn',()=>child.unref());
            """.trimIndent()
            val child=ProcessBuilder(profile.node.toString(),"--input-type=module","-e",script,java().toString(),
                System.getProperty("java.class.path"),Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE"))).toRealPath().toString(),
                marker.parent.resolve("service.log").toString()).redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start()
            child.outputStream.close()
            check(child.waitFor(10,TimeUnit.SECONDS) && child.exitValue()==0){"Background service launch held"}
        }
        val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(90)
        while(System.nanoTime()<deadline){
            try{if(readyForViews(profile)&&LinuxAutomaticTestClient.discover(profile))return}
            catch(_:Exception){/* no UI/fallback while authenticated readiness is incomplete */}
            Thread.sleep(100)
        }
        error("Background service readiness held")
    }
    fun stop(profile:LinuxAutomaticClientProfile,
        profileFile:Path=Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE"))),
        discover:()->Boolean={LinuxAutomaticTestClient.discover(profile)}){
        // Only an authenticated READY service can enter normal stop. Unknown startup/crash state
        // is not repaired by guessing at a PID or deleting a marker/native registration.
        check(readyForViews(profile,profileFile)&&discover()){"Service is not ready for normal stop"}
        control(profile,"stop",profileFile)
        check(!Files.exists(marker(profile),LinkOption.NOFOLLOW_LINKS) && !Files.exists(ready(profile),LinkOption.NOFOLLOW_LINKS) &&
            !Files.exists(profile.root.resolve("state/opencode/service.json"),LinkOption.NOFOLLOW_LINKS)){"Normal service stop remains held"}
    }
    fun run(profile:LinuxAutomaticClientProfile){
        val marker=marker(profile);LinuxConnectedCustody(marker.parent)
        check(!Files.exists(ready(profile),LinkOption.NOFOLLOW_LINKS)){"Unreconciled readiness witness"}
        val server=com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1",0),8)
        val capability=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(
            ByteArray(32).also {java.security.SecureRandom().nextBytes(it)})
        val generation=java.util.UUID.randomUUID().toString()
        val bytes=StrictJson.encode(obj("formatVersion" to num(2),
            "origin" to str("http://127.0.0.1:${server.address.port}"),
            "capability" to str(capability),"generation" to str(generation),
            "profile" to str(Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE"))).toRealPath().toString())))
        retain(marker,bytes)
        // Startup failure deliberately preserves the original witness for explicit reconciliation.
        val client=LinuxAutomaticTestClient.start(profile)
        val stopped=CountDownLatch(1)
        val closing=java.util.concurrent.atomic.AtomicBoolean(false)
        val cleanup={
            if(closing.compareAndSet(false,true)){
                client.close()
                check(metadata(marker).contentEquals(bytes))
                check(metadata(ready(profile)).contentEquals(bytes))
                Files.delete(ready(profile));Files.delete(marker)
                FileChannel.open(marker.parent,StandardOpenOption.READ).use {it.force(true)}
            }
        }
        Runtime.getRuntime().addShutdownHook(Thread({
            try{
                cleanup()
            }catch(_:Exception){System.err.println("Writhelm service shutdown held; original ownership witness retained")}
        },"writhelm-background-service-stop"))
        // Publish normal readiness only AFTER the owned-runtime shutdown hook is installed.
        retain(ready(profile),bytes)
        server.createContext("/control/"){exchange ->
            exchange.use {e ->
                val authenticated=java.security.MessageDigest.isEqual(
                    (e.requestHeaders.getFirst("Authorization")?:"").toByteArray(),("Bearer "+capability).toByteArray()) &&
                    e.requestHeaders.getFirst("X-Writhelm-Generation")==generation
                val operation=e.requestURI.toString()
                if(!authenticated || e.requestMethod!="POST" || operation !in setOf("/control/ready","/control/stop")){
                    e.sendResponseHeaders(403,-1)
                }else try{
                    if(operation=="/control/stop")cleanup() else check(!closing.get())
                    e.sendResponseHeaders(200,bytes.size.toLong());e.responseBody.write(bytes)
                    if(operation=="/control/stop")stopped.countDown()
                }catch(_:Exception){e.sendResponseHeaders(503,-1)}
            }
        }
        server.start()
        stopped.await()
        server.stop(1)
    }
}

/** Trusted detached lifetime owner; not a planner/model entrypoint. */
object AutomaticTestClientService {
    @JvmStatic fun main(args:Array<String>){
        try{require(args.isEmpty());LinuxAutomaticClientService.run(automaticClientProfile())}
        catch(e:Exception){
            val code=(e as? dev.writhelm.core.store.StoreFault)?.problem?.name?.takeIf {it.startsWith("GIT_")}
            System.err.println("Writhelm background service held${code?.let {": $it"}?:""}; no store reset or unmanaged fallback")
            kotlin.system.exitProcess(2)
        }
    }
}
