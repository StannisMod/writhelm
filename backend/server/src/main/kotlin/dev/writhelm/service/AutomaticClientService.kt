// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.LinuxConnectedCustody
import dev.writhelm.core.codec.*
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.nio.channels.FileChannel
import java.util.concurrent.TimeUnit

/** Protected installation configuration, not a controller/owner credential or model input. */
/** Closed-shape install-profile mode reader (H1-PLANNER-REGISTRATION-001 A5): records without
 * the opt-in field keep the exact legacy key set and read as the default paired topology; a
 * record carrying the field must carry it as `true` — the installer never writes any other
 * value, so a present-but-false or non-boolean field is a malformed record, not a mode. */
internal fun automaticClientProfileMode(value:JsonValue):Boolean {
    val entries=(value as? JObject)?.entries ?: refuse(CodecProblem.INVALID_SHAPE)
    return when(entries.keys){
        setOf("formatVersion","root","plugin","node","cli","git")->false
        setOf("formatVersion","root","plugin","node","cli","git","controlPlaneOnly")->
            (entries.getValue("controlPlaneOnly") as? JBoolean)?.value==true || refuse(CodecProblem.INVALID_SHAPE)
        else->refuse(CodecProblem.INVALID_SHAPE)
    }
}
internal fun automaticClientProfile(validateForStart:Boolean=true):LinuxAutomaticClientProfile {
    require(System.getProperty("os.name")=="Linux")
    val file=Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE"))).toAbsolutePath().normalize()
    LinuxConnectedCustody(file.parent)
    require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && file.toRealPath()==file && Files.size(file)<=2*1024*1024 &&
        (Files.getAttribute(file,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x3f==0 &&
        Files.getAttribute(file,"unix:uid",LinkOption.NOFOLLOW_LINKS)==Files.getAttribute(file.parent,"unix:uid") &&
        Files.getAttribute(file,"unix:nlink",LinkOption.NOFOLLOW_LINKS)==1)
    val decoded=StrictJson.decode(Files.readAllBytes(file))
    val controlPlaneOnly=automaticClientProfileMode(decoded)
    val f=(decoded as JObject).entries
    require(f.getValue("formatVersion").long()==1L)
    fun pin(name:String):Pair<Path,dev.writhelm.core.knowledge.Digest>{
        val p=f.getValue(name).fields("path","sha256")
        return Path.of(p.getValue("path").string()) to digest(p.getValue("sha256"))
    }
    val node=pin("node");val cli=pin("cli");val git=pin("git")
    return LinuxAutomaticClientProfile(Path.of(f.getValue("root").string()),Path.of(f.getValue("plugin").string()),
        node.first,node.second,cli.first,cli.second,git.first,git.second,
        if(validateForStart)PackagedClientContracts.load() else emptyMap(),controlPlaneOnly)
        .also {
            if(validateForStart)LinuxAutomaticTestClient.validateProfile(it)
            else {
                check(it.root.isAbsolute && it.root.normalize()==it.root && it.root!=it.root.root &&
                    Files.isDirectory(it.root,LinkOption.NOFOLLOW_LINKS) && it.root.toRealPath()==it.root)
                LinuxConnectedCustody(it.root)
            }
        }
}

/** Linux installation-scoped capability control. A view never owns the store lifetime.
 * Unavailable/legacy control remains held; no PID adoption or marker reset. */
internal object LinuxAutomaticClientService {
    private fun marker(profile:LinuxAutomaticClientProfile)=profile.root.resolve("lifecycle/service-owner.json")
    private fun ready(profile:LinuxAutomaticClientProfile)=profile.root.resolve("lifecycle/service-ready.json")
    private fun java()=Path.of(System.getProperty("java.home")).resolve("bin/java").toRealPath()
    internal fun metadata(file:Path):ByteArray = LinuxServiceResourceGuard.withLock(file.parent) {
        require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && file.toRealPath()==file && Files.size(file)<=4096 &&
            (Files.getAttribute(file,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x3f==0 &&
            Files.getAttribute(file,"unix:uid",LinkOption.NOFOLLOW_LINKS)==Files.getAttribute(file.parent,"unix:uid") &&
            Files.getAttribute(file,"unix:nlink",LinkOption.NOFOLLOW_LINKS)==1)
        Files.readAllBytes(file)
    }
    internal fun retain(file:Path,bytes:ByteArray)=LinuxServiceResourceGuard.withLock(file.parent){
        val staged=file.resolveSibling(".${file.fileName}.${java.util.UUID.randomUUID()}.incoming")
        FileChannel.open(staged,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use {channel ->
            val buffer=java.nio.ByteBuffer.wrap(bytes);while(buffer.hasRemaining())channel.write(buffer);channel.force(true)
        }
        // Exclusive create publishes complete bytes; ordinary rename may replace a concurrent owner.
        try{Files.createLink(file,staged)}
        catch(error:FileAlreadyExistsException){Files.delete(staged);throw error}
        Files.delete(staged)
        FileChannel.open(file.parent,StandardOpenOption.READ).use {it.force(true)}
    }
    private fun control(profile:LinuxAutomaticClientProfile,operation:String,
        profileFile:Path=Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE"))),
        echo:Boolean=true):ByteArray {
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
                .timeout(java.time.Duration.ofSeconds(if(operation=="stop")150 else 30))
                .header("Authorization","Bearer "+f.getValue("capability").string())
                .header("X-Writhelm-Generation",f.getValue("generation").string())
                .POST(java.net.http.HttpRequest.BodyPublishers.noBody()).build()
            val response=http.send(request,java.net.http.HttpResponse.BodyHandlers.ofInputStream())
            val reply=response.body().use {it.readNBytes(4097)}
            check(response.statusCode()==200 && reply.size<=4096 && (!echo || reply.contentEquals(bytes))){"Installation control unavailable"}
            if(!echo)return reply
        }
        return bytes
    }
    private fun readyForViews(profile:LinuxAutomaticClientProfile,profileFile:Path=Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE")))):Boolean {
        if(!Files.exists(ready(profile),LinkOption.NOFOLLOW_LINKS))return false
        return metadata(ready(profile)).contentEquals(control(profile,"ready",profileFile))
    }
    fun ensure(profile:LinuxAutomaticClientProfile){
        val marker=marker(profile)
        if(Files.exists(marker,LinkOption.NOFOLLOW_LINKS)){
            try{control(profile,"ready")}
            catch(_:Exception){
                val current=(StrictJson.decode(status(profile)) as JObject).entries.getValue("phase").string()
                check(current in setOf("IDLE","STARTING","READY")){"Managed application needs recovery"}
            }
        }
        else {
            check(!Files.exists(ready(profile),LinkOption.NOFOLLOW_LINKS)){"Unreconciled service readiness witness"}
            val discovered=try{LinuxAutomaticTestClient.discover(profile)}
                catch(error:Exception){if(Files.exists(marker,LinkOption.NOFOLLOW_LINKS))false else throw error}
            check(!discovered || Files.exists(marker,LinkOption.NOFOLLOW_LINKS)){
                "Existing foreground service requires its original owner's normal stop"
            }
            LinuxConnectedCustody(marker.parent)
            // Pinned Node supplies Linux detached spawn without a shell/setsid executable. This
            // isolates the service from terminal signals; it does NOT claim writer containment.
            if(!Files.exists(marker,LinkOption.NOFOLLOW_LINKS))launch(profile,false)
        }
        val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(90)
        while(System.nanoTime()<deadline){
            try{
                // A control-plane-only installation (A5) owns no paired native serve to discover:
                // authenticated lifecycle readiness alone settles it. The default paired topology
                // keeps requiring the discovered registration exactly as before.
                if(readyForViews(profile)&&(profile.controlPlaneOnly||LinuxAutomaticTestClient.discover(profile)))return
            }catch(_:Exception){/* no UI/fallback while authenticated readiness is incomplete */}
            val failed=try{(StrictJson.decode(status(profile)) as JObject).entries.getValue("phase").string()=="FAILED"}
                catch(_:Exception){false}
            check(!failed){"Managed application startup failed; inspect installation status"}
            Thread.sleep(100)
        }
        error("Background service readiness held; management remains available")
    }
    private fun launch(profile:LinuxAutomaticClientProfile,recover:Boolean){
            val script="""
                import {spawn} from 'node:child_process';
                import {openSync,constants,fstatSync} from 'node:fs';
                const fd=openSync(process.argv[4],constants.O_CREAT|constants.O_APPEND|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
                const s=fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)||s.nlink!==1)throw Error('Unsafe service log');
                 const child=spawn(process.argv[1],['-cp',process.argv[2],'dev.writhelm.service.AutomaticTestClientService',...JSON.parse(process.argv[5])],
                  {detached:true,stdio:['ignore',fd,fd],env:{WRITHELM_TEST_CLIENT_PROFILE:process.argv[3],PATH:'/usr/bin:/bin',LANG:'C.UTF-8'}});
                child.once('error',()=>process.exit(2));child.once('spawn',()=>child.unref());
            """.trimIndent()
            val child=ProcessBuilder(profile.node.toString(),"--input-type=module","-e",script,java().toString(),
                System.getProperty("java.class.path"),Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE"))).toRealPath().toString(),
                 profile.root.resolve("lifecycle/service.log").toString(),if(recover)"[\"--recover-startup\"]" else "[]")
                .redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start()
            child.outputStream.close()
            check(child.waitFor(10,TimeUnit.SECONDS) && child.exitValue()==0){"Background service launch held"}
    }
    fun status(profile:LinuxAutomaticClientProfile):ByteArray{
        val bytes=control(profile,"status",echo=false)
        val fields=StrictJson.decode(bytes).fields("formatVersion","generation","phase","attempt","stage","problem","resourcesPending")
        val expected=StrictJson.decode(metadata(marker(profile)))
            .fields("formatVersion","origin","capability","generation","profile")
        check(fields.getValue("formatVersion").long()==1L &&
            fields.getValue("generation")==expected.getValue("generation") &&
            fields.getValue("phase").string() in SupervisorPhase.entries.map{it.name} &&
            fields.getValue("attempt").long()>=0 &&
            fields.getValue("stage").string().matches(Regex("[a-z][a-z0-9-]{0,63}")) &&
            (fields.getValue("problem")==JNull || fields.getValue("problem").string().matches(Regex("[A-Za-z0-9_]{1,64}"))) &&
            fields.getValue("resourcesPending") is JBoolean)
        return bytes
    }
    fun retry(profile:LinuxAutomaticClientProfile):ByteArray{
        control(profile,"retry")
        return status(profile)
    }
    fun recoverStartup(profile:LinuxAutomaticClientProfile):ByteArray {
        try{return status(profile)}catch(_:Exception){/* Try only exact retained socket ownership below. */}
        val bytes=metadata(marker(profile))
        val f=StrictJson.decode(bytes).fields("formatVersion","origin","capability","generation","profile")
        check(f.getValue("formatVersion").long()==2L && !Files.exists(ready(profile),LinkOption.NOFOLLOW_LINKS))
        launch(profile,true)
        val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(20)
        while(System.nanoTime()<deadline){
            try{return status(profile)}catch(_:Exception){Thread.sleep(100)}
        }
        error("Recovery control resource unavailable; original generation is retained")
    }
    fun stop(profile:LinuxAutomaticClientProfile,
        profileFile:Path=Path.of(requireNotNull(System.getenv("WRITHELM_TEST_CLIENT_PROFILE"))),
        discover:()->Boolean={LinuxAutomaticTestClient.discover(profile)}){
        // READY legacy control or the new authenticated supervisor may perform normal stop.
        // No PID adoption, marker reset or unauthenticated failed-start cleanup.
        val normal=try{readyForViews(profile,profileFile)&&discover()}catch(_:Exception){false}
        if(!normal){
            val state=StrictJson.decode(control(profile,"status",profileFile,echo=false))
                .fields("formatVersion","generation","phase","attempt","stage","problem","resourcesPending")
            check(state.getValue("formatVersion").long()==1L &&
                state.getValue("generation")==(StrictJson.decode(metadata(marker(profile))) as JObject).entries.getValue("generation") &&
                state.getValue("phase").string() in setOf("IDLE","STARTING","READY","FAILED","STOPPING"))
        }
        control(profile,"stop",profileFile)
        check(!Files.exists(marker(profile),LinkOption.NOFOLLOW_LINKS) && !Files.exists(ready(profile),LinkOption.NOFOLLOW_LINKS) &&
            !Files.exists(profile.root.resolve("state/opencode/service.json"),LinkOption.NOFOLLOW_LINKS)){"Normal service stop remains held"}
    }
    fun run(profile:LinuxAutomaticClientProfile,recoverStartup:Boolean=false,traceDebug:Boolean=false){
        LinuxSupervisedClient.run(profile,recoverStartup,traceDebug)
    }

}

/** Trusted detached lifetime owner; not a planner/model entrypoint. */
object AutomaticTestClientService {
    @JvmStatic fun main(args:Array<String>){
        try{
            val recover=args.contains("--recover-startup")
            val traceDebug=args.contains("--trace-debug")
            // Fixed start flags only: original recovery, optional bounded trace debug.
            require(args.all {it=="--recover-startup"||it=="--trace-debug"}&&args.size<=(if(recover)1 else 0)+(if(traceDebug)1 else 0)&&args.size<=2)
            LinuxAutomaticClientService.run(automaticClientProfile(false),recover,traceDebug)
        }
        catch(e:Exception){
            val code=(e as? dev.writhelm.core.store.StoreFault)?.problem?.name?.takeIf {it.startsWith("GIT_")}
            System.err.println("Writhelm background service held${code?.let {": $it"}?:""}; no store reset or unmanaged fallback")
            e.stackTrace.filter{it.className.startsWith("dev.writhelm.")}.take(6).forEach {
                System.err.println("Management hold at ${it.fileName}:${it.lineNumber}")
            }
            kotlin.system.exitProcess(2)
        }
    }
}
