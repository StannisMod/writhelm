// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.auth.CredentialVerifier
import dev.writhelm.core.auth2.CredentialScope
import dev.writhelm.core.codec.*
import dev.writhelm.core.work.*
import io.ktor.server.cio.*
import io.ktor.server.engine.*
import kotlinx.coroutines.runBlocking
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.util.UUID
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.store.CommandResult
import java.nio.channels.FileChannel
import java.security.SecureRandom

/** One installed client profile. [controlPlaneOnly] is the opt-in control-plane-only installation
 * mode (H1-PLANNER-REGISTRATION-001 A5): the service never spawns a paired native serve; planner
 * chats register through the interface on the user's own serves. The default (false, and every
 * legacy record without the field) keeps the paired topology byte-identically. */
internal data class LinuxAutomaticClientProfile(val root:Path,val plugin:Path,val node:Path,val nodeDigest:Digest,
    val cli:Path,val cliDigest:Digest,val git:Path,val gitDigest:Digest,val schemas:Map<String,String>,
    val controlPlaneOnly:Boolean=false)

internal object PackagedClientContracts {
    fun load():Map<String,String> {
        val bytes=checkNotNull(javaClass.getResourceAsStream("/writhelm/client-contracts.json")){"Packaged client contracts missing"}
            .use {it.readNBytes(1536*1024+1)}
        require(bytes.size<=1536*1024)
        val entries=(StrictJson.decode(bytes,JsonLimits(bytes=2*1024*1024,stringBytes=512*1024,tokens=100000)) as JObject).entries
        require(setOf("work-command3","knowledge-command1","work-read2","knowledge-read1").all {it in entries} && entries.size<=16)
        return entries.mapValues { (namespace,value) ->
            val raw=value.string();require(raw.toByteArray(Charsets.UTF_8).size<=512*1024)
            val contract=StrictJson.decode(raw.toByteArray(Charsets.UTF_8),JsonLimits(bytes=512*1024,stringBytes=262144,tokens=100000))
                .fields("formatVersion","kind","namespace","notice","files")
            require(contract.getValue("formatVersion").long()==1L && contract.getValue("kind").string()=="canonical-codec-source-v1" &&
                contract.getValue("namespace").string()==namespace)
            val files=(contract.getValue("files") as JArray).values;require(files.isNotEmpty() && files.size<=32)
            files.forEach {file ->val f=file.fields("path","sha256","source")
                require(!f.getValue("path").string().startsWith("/") && ".." !in f.getValue("path").string().split('/'))
                require(Digest.of(f.getValue("source").string().toByteArray(Charsets.UTF_8))==digest(f.getValue("sha256")))
            }
            raw
        }
    }
}

/** One-time trusted package installer. It emits paths/pins and a wrapper, never per-project IDs. */
object AutomaticTestClientInstall {
    /** Trailing installer flag selecting the control-plane-only installation mode
     * (H1-PLANNER-REGISTRATION-001 A5): the service starts without spawning a paired native
     * serve. The string is reserved: a policies-file argument can never be named this. */
    private const val CONTROL_PLANE_ONLY_ARGUMENT="control-plane-only"
    @JvmStatic fun main(args:Array<String>){
        try {
            require(args.size in 6..8 && System.getProperty("os.name")=="Linux")
            val controlPlaneOnly=args.size>6 && args.last()==CONTROL_PLANE_ONLY_ARGUMENT
            require(args.size in 6..7 || controlPlaneOnly){"Unexpected installer argument"}
            val paths=args.take(6).map {Path.of(it).toAbsolutePath().normalize()}
            fun hash(file:Path):Digest {val md=java.security.MessageDigest.getInstance("SHA-256")
                Files.newInputStream(file).use {input ->val bytes=ByteArray(65536);while(true){val n=input.read(bytes);if(n<0)break;md.update(bytes,0,n)}}
                return Digest.parse(md.digest().joinToString(""){"%02x".format(it)})}
            val profile=LinuxAutomaticClientProfile(paths[0],paths[1],paths[2],hash(paths[2]),paths[3],hash(paths[3]),paths[4],hash(paths[4]),
                PackagedClientContracts.load(),controlPlaneOnly)
            var deployments:List<JsonValue>?=null
            val policiesArgument=if(args.size>=7 && !(args.size==7 && controlPlaneOnly))args[6] else null
            val policies=if(policiesArgument!=null){val file=Path.of(policiesArgument).toRealPath()
                require(Files.size(file)<=1024*1024)
                val value=StrictJson.decode(Files.readAllBytes(file),JsonLimits(bytes=1024*1024,stringBytes=262144,tokens=100000))
                val extended=(value as? JObject)?.entries?.containsKey("executionDeployments")==true
                val f=if(extended)value.fields("formatVersion","policies","executionDeployments")else value.fields("formatVersion","policies")
                if(extended)deployments=f.getValue("executionDeployments").list()
                require(f.getValue("formatVersion").long()==1L);f.getValue("policies").list()}else emptyList()
            println(install(profile,paths[5],policies,deployments))
        }catch(e:Exception){
            System.err.println("Writhelm test-client installation held; existing installation was not reset")
            // Product-wrapper diagnosability (AutomaticClientService.kt:224-231): class + top
            // writhelm frames; raw messages/causes stay unprinted (credential-bearing payloads,
            // LocalH1Runtime.kt:205-206).
            System.err.println("Installation hold: ${e.javaClass.name}")
            e.stackTrace.filter{it.className.startsWith("dev.writhelm.")}.take(6).forEach {
                System.err.println("Hold at ${it.fileName}:${it.lineNumber}")
            }
            kotlin.system.exitProcess(2)
        }
    }
    /** Retained install-profile record bytes. The default keeps the exact legacy six-field shape
     * and byte order; the opt-in mode appends controlPlaneOnly=true as its only extension. */
    internal fun installProfileRecord(profile:LinuxAutomaticClientProfile):ByteArray {
        fun pin(path:Path,checksum:Digest)=obj("path" to str(path.toString()),"sha256" to digest(checksum))
        val fields=linkedMapOf("formatVersion" to num(1),"root" to str(profile.root.toString()),"plugin" to str(profile.plugin.toString()),
            "node" to pin(profile.node,profile.nodeDigest),"cli" to pin(profile.cli,profile.cliDigest),"git" to pin(profile.git,profile.gitDigest))
        if(profile.controlPlaneOnly)fields["controlPlaneOnly"]=JBoolean(true)
        return StrictJson.encode(JObject(fields))
    }
    internal fun install(profile:LinuxAutomaticClientProfile,launcher:Path,approvedProjectChecks:List<JsonValue> = emptyList(),
        executionDeployments:List<JsonValue>? = null):Path {
        require(Runtime.version().feature()==21){"This test-client launcher requires the tested JDK21 profile"}
        LinuxAutomaticTestClient.validateProfile(profile)
        require(launcher.isAbsolute && launcher.toRealPath()==launcher && Files.isRegularFile(launcher) && Files.isExecutable(launcher))
        require(Files.size(launcher)<=65536 && Files.readString(launcher).contains("dev.writhelm.service.AutomaticTestClient")){
            "Installer requires the generated Writhelm application launcher, not a bare native client"
        }
        require(profile.schemas==PackagedClientContracts.load()){ "Installer accepts only packaged canonical contracts" }
        if(approvedProjectChecks.isNotEmpty())AutomaticProjectCheckDeployment(profile.root.resolve("installation")).approve(approvedProjectChecks)
        val directory=profile.root.resolve("installation");val custody=LinuxConnectedCustody(directory)
        PackagedImportCleanup(directory).install()
        if(executionDeployments!=null){
            require(executionDeployments.size<=32)
            executionDeployments.forEach {it.fields("profileRecordJSON","executionJSON","contextPolicyJSON").values.forEach {value ->
                require(value.string().toByteArray(Charsets.UTF_8).size<=262144)
            }}
            custody.retain(UUID.nameUUIDFromBytes("writhelm.test-client.execution-deployments.v1".toByteArray(Charsets.UTF_8)),
                "command",StrictJson.encode(obj("formatVersion" to num(1),"deployments" to JArray(executionDeployments))))
        }
        val id=UUID.nameUUIDFromBytes("writhelm.test-client.install-profile.v1".toByteArray())
        val bytes=installProfileRecord(profile)
        custody.retain(id,"command",bytes)
        val descriptor=directory.resolve("$id.command")
        fun quoted(value:String)="'"+value.replace("'","'\\''")+"'"
        val javaHome=Path.of(System.getProperty("java.home")).toRealPath()
        val script=("#!/bin/sh\nJAVA_HOME="+quoted(javaHome.toString())+"\nexport JAVA_HOME\nWRITHELM_TEST_CLIENT_PROFILE="+quoted(descriptor.toString())+"\nexport WRITHELM_TEST_CLIENT_PROFILE\nexec "+quoted(launcher.toString())+" \"\$@\"\n").toByteArray(Charsets.UTF_8)
        val wrapper=directory.resolve("writhelm")
        if(Files.exists(wrapper,LinkOption.NOFOLLOW_LINKS)) {
            require(Files.isRegularFile(wrapper,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(wrapper) && Files.size(wrapper)==script.size.toLong() &&
                (Files.getAttribute(wrapper,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x3f==0 &&
                Files.getAttribute(wrapper,"unix:uid",LinkOption.NOFOLLOW_LINKS)==Files.getAttribute(directory,"unix:uid") &&
                Files.getAttribute(wrapper,"unix:nlink",LinkOption.NOFOLLOW_LINKS)==1 && Files.readAllBytes(wrapper).contentEquals(script) && Files.isExecutable(wrapper))
        } else {
            FileChannel.open(wrapper,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------"))).use {channel ->
                val buffer=java.nio.ByteBuffer.wrap(script);while(buffer.hasRemaining())channel.write(buffer);channel.force(true)
            }
            FileChannel.open(directory,StandardOpenOption.READ).use {it.force(true)}
        }
        return wrapper
    }
}

/** Read-only onboarding accepts non-Git folders; import never initializes source Git. */
internal fun prepareAutomaticClientProject(directory:Path,clientRoot:Path,git:Path,gitDigest:Digest):Path {
    val work=directory.toRealPath()
    require(clientRoot.isAbsolute && !work.startsWith(clientRoot) && !clientRoot.startsWith(work))
    LinuxTestClientRepository(git,gitDigest).discover(work)
    return work
}

/** Controller-runtime configuration source selection (H1-PLANNER-REGISTRATION-001 B1): a
 * controller registered through the planner interface observes its own serve through the
 * retained .serve record — the control-plane-only mode's reason to exist, since no paired serve
 * is ever spawned there — while admission-born controllers keep the paired registration-file
 * environment byte-identically. The serve lookup is bounded and retained-only: registration
 * retains the record before activation runs, a relaunching desktop rotates origins so the
 * newest record naming the session selects the most recently confirmed serve, and a controller
 * with no record naming its session was born from the paired admission path. */
internal fun controllerRuntimeConfiguration(profile:LinuxAutomaticClientProfile,registration:Path,nativeOrigin:String,
    privateRoot:Path):(LinuxTestClientEnrollment.Controller,Path)->RuntimeConfigurationObservation {
    fun currentNativeVersion():String {
        // Control-plane-only mode (A5): the registration file never exists; the paired
        // runtime configuration this version read serves is deferred (never invoked by
        // the registration path) and refuses clearly if something still reaches it.
        check(!profile.controlPlaneOnly){"Paired native runtime configuration is unavailable in a control-plane-only installation"}
        val value=StrictJson.decode(protectedRuntimeBytes(registration.parent,registration,65536)) as JObject
        return value.entries.getValue("version").string().also {
            require(it in setOf("2.2.5","2.4.2")){"Unsupported native registration version"}
        }
    }
    return {binding,controllerRoot ->
        val serve=binding.nativeSessionId?.let {registeredServeForSession(privateRoot.resolve("registered-serves"),it)}
        if(serve!=null)LinuxNativeRuntimeEnvironment(serve,binding.workRoot,profile.plugin,controllerRoot,
            profile.cliDigest,privateRoot)
        else LinuxNativeRuntimeEnvironment(nativeOrigin,registration,binding.workRoot,profile.plugin,controllerRoot,
            PinnedNativeExecutable(currentNativeVersion(),profile.cliDigest),privateRoot)
    }
}

/** Installed wrapper selects one private profile; the only user argument is the project folder. */
object AutomaticTestClient {
    @JvmStatic fun main(args:Array<String>){
        try {
            require(args.size==1)
            val management=args.single() in setOf("--stop-service","--service-status","--retry-service","--recover-service","--audit-store")
            val profile=automaticClientProfile(!management)
            if(args.single()=="--stop-service"){LinuxAutomaticClientService.stop(profile);return}
            if(args.single()=="--audit-store"){
                for(name in listOf("lifecycle/service-owner.json","lifecycle/service-ready.json","state/opencode/service.json"))
                    check(!Files.exists(profile.root.resolve(name),LinkOption.NOFOLLOW_LINKS)){"Stop the managed installation before offline audit"}
                val instance=profile.root.resolve("private/instance")
                check(Files.isDirectory(instance.resolve("store/data.git"),LinkOption.NOFOLLOW_LINKS)){"Audit cannot initialize a store"}
                // The offline audit must open the store with the writer's full namespace
                // surface (imports namespace + retained stage-boundary originals root),
                // exactly like the running application builds its facts; a bare
                // SharedH1ControllerFacts() open refuses any store holding imports
                // records (GitCommandStore validatePhysicalPath -> StoreFault UNSUPPORTED).
                val auditPrivateRoot=profile.root.resolve("private")
                LinuxTestClientInstance.open(instance,SharedH1ControllerFacts(
                    InstalledImportRuntime(auditPrivateRoot.resolve("imports")),auditPrivateRoot.resolve("controllers"))
                    .options()).use {it.app.auditHistory()}
                println("Historical audit passed; no canonical changes or semantic assessment published")
                return
            }
            if(args.single()=="--service-status"){System.out.write(LinuxAutomaticClientService.status(profile));return}
            if(args.single()=="--retry-service"){System.out.write(LinuxAutomaticClientService.retry(profile));return}
            if(args.single()=="--recover-service"){System.out.write(LinuxAutomaticClientService.recoverStartup(profile));return}
            val directory=prepareAutomaticClientProject(Path.of(args.single()),profile.root,profile.git,profile.gitDigest)
            LinuxAutomaticClientService.ensure(profile)
            check(checkNotNull(LinuxAutomaticTestClient.openExistingUI(profile,directory)).waitFor()==0){"Native UI refused"}
        }catch(error:Exception){
            val code=(error as? dev.writhelm.core.store.StoreFault)?.problem?.name?.takeIf {it.startsWith("GIT_")}
            System.err.println("Writhelm test-client startup held${code?.let {": $it"}?:""}; no unmanaged fallback was launched")
            System.err.println("Installation management: --service-status, --retry-service, --recover-service; offline diagnostic: --audit-store")
            // Fixed code locations only. Exception messages/causes can contain credential-bearing
            // transport payloads and are deliberately not printed into the terminal.
            error.stackTrace.filter {it.className.startsWith("dev.writhelm.")}.take(3).forEach {
                System.err.println("Startup hold at ${it.fileName}:${it.lineNumber}")
            }
            kotlin.system.exitProcess(2)
        }
    }
}

/** Normal-lifecycle Linux test-client launcher. Configuration contains installed paths/pins and
 * schemas, never canonical identities/owner keys. Unknown prior native ownership remains held;
 * this is not abnormal-process/writer recovery qualification or a permissive executor profile. */
internal class LinuxAutomaticTestClient private constructor(private val profile:LinuxAutomaticClientProfile,
    val nativeOrigin:String,val serviceOrigin:String,private val environment:Map<String,String>,
    private val instance:LinuxTestClientInstance,private val facts:SharedH1ControllerFacts,
    private val stopService:()->Unit):AutoCloseable {
    private var closed=false
    val connectedControllers:Set<UUID> get()=facts.connectedControllers()
    val nativeRegistration:Path get()=profile.root.resolve("state/opencode/service.json")
    /** Actual native UI; no prompt, model selection, bootstrap phrase or owner credential argument. */
    fun openUI(directory:Path):Process {
        check(!closed);return startUI(profile,environment,directory)
    }
    @Synchronized override fun close(){if(closed)return;closed=true;try{stopService()}finally{instance.close()}}
    companion object {
        private fun environment(profile:LinuxAutomaticClientProfile):Map<String,String> {
            val root=profile.root
            return mapOf("HOME" to root.resolve("home").toString(),"PATH" to "${profile.node.parent}:/usr/bin:/bin","LANG" to "C.UTF-8",
            "XDG_CONFIG_HOME" to root.resolve("config").toString(),"XDG_DATA_HOME" to root.resolve("data").toString(),
            "XDG_STATE_HOME" to root.resolve("state").toString(),"XDG_CACHE_HOME" to root.resolve("cache").toString(),
            "XDG_RUNTIME_DIR" to root.resolve("runtime").toString(),"OPENCODE_DESKTOP_TEST_ROOT" to root.toString(),
            "OPENCODE_DB" to root.resolve("data/opencode/client.db").toString(),"WRITHELM_PRIMARY_ROOT" to root.resolve("private").toString())
        }
        private fun startUI(profile:LinuxAutomaticClientProfile,environment:Map<String,String>,directory:Path):Process {
            val work=prepareAutomaticClientProject(directory,profile.root,profile.git,profile.gitDigest)
            pinned(profile.cli,profile.cliDigest)
            val builder=ProcessBuilder(profile.cli.toString(),work.toString()).directory(work.toFile()).inheritIO()
            builder.environment().clear();builder.environment().putAll(environment);return builder.start()
        }
        /** UI-process environment. A control-plane-only installation (A5) owns no serve of its own:
         * the native CLI owns the serve the TUI registers through, and that serve's registration
         * must never enter the service's state zone (state/opencode/service.json is the service
         * start pre-check and --stop-service invariant), so the UI gets its own protected state
         * home beside it. The paired topology keeps the shared environment exactly as before. */
        private fun uiEnvironment(profile:LinuxAutomaticClientProfile):Map<String,String> {
            if(!profile.controlPlaneOnly)return environment(profile)
            val state=profile.root.resolve("state-ui")
            LinuxConnectedCustody(state)
            return environment(profile)+("XDG_STATE_HOME" to state.toString())
        }
        fun openExistingUI(profile:LinuxAutomaticClientProfile,directory:Path):Process? =
            if(profile.controlPlaneOnly||discover(profile))startUI(profile,uiEnvironment(profile),directory)else null
        /** Authenticated discovery only: never open a second APP or forward its owner credential. */
        fun discover(profile:LinuxAutomaticClientProfile):Boolean {
            val registration=profile.root.resolve("state/opencode/service.json")
            if(!Files.exists(registration,LinkOption.NOFOLLOW_LINKS))return false
            LinuxConnectedCustody(profile.root)
            fun read(file:Path):JObject {
                LinuxConnectedCustody(file.parent)
                require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && file.toRealPath()==file && Files.size(file)<=2*1024*1024 &&
                    (Files.getAttribute(file,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x3f==0 &&
                    Files.getAttribute(file,"unix:uid",LinkOption.NOFOLLOW_LINKS)==Files.getAttribute(file.parent,"unix:uid") &&
                    Files.getAttribute(file,"unix:nlink",LinkOption.NOFOLLOW_LINKS)==1)
                return StrictJson.decode(Files.readAllBytes(file)) as JObject
            }
            val bootstrap=read(profile.root.resolve("private/bootstrap/automatic-bootstrap-${Digest.of("current".toByteArray()).hex}.json"))
            val service=bootstrap.entries.getValue("serviceOrigin").string();val native=bootstrap.entries.getValue("nativeOrigin").string()
            HttpProfile(service);HttpProfile(native)
            val client=java.net.http.HttpClient.newHttpClient()
            fun get(url:String,header:String,value:String):JsonValue {
                val request=java.net.http.HttpRequest.newBuilder(java.net.URI(url)).header(header,value).timeout(java.time.Duration.ofSeconds(10)).GET().build()
                val response=client.send(request,java.net.http.HttpResponse.BodyHandlers.ofInputStream())
                val bytes=response.body().use {it.readNBytes(65537)}
                check(response.statusCode()==200 && bytes.size<=65536){"Existing test-client readiness held"}
                return StrictJson.decode(bytes)
            }
            val ready=get(service+"/internal/enrollment/v1","X-Writhelm-Enrollment-Proof",bootstrap.entries.getValue("enrollmentProof").string())
                .fields("formatVersion","kind","storeId")
            require(ready.getValue("formatVersion").long()==1L && ready.getValue("kind").string()=="test-client-ready" &&
                ready.getValue("storeId")==bootstrap.entries.getValue("storeId"))
            val registered=read(registration)
            require(registered.entries.getValue("url").string()==native)
            val auth="Basic "+java.util.Base64.getEncoder().encodeToString(("opencode:"+registered.entries.getValue("password").string()).toByteArray())
            val info=get(native+"/api/info","Authorization",auth) as JObject
            require(info.entries.getValue("version").string() in setOf("2.2.5","2.4.2"))
            require((info.entries.getValue("urls") as JArray).values.any {java.net.URI(it.string()).let {u ->"${u.scheme}://${u.rawAuthority}"==native}})
            return true
        }
        private fun pinned(file:Path,expected:Digest){
            require(file.isAbsolute && file.toRealPath()==file && Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS))
            val hash=java.security.MessageDigest.getInstance("SHA-256")
            Files.newInputStream(file).use {input ->val bytes=ByteArray(65536);while(true){val n=input.read(bytes);if(n<0)break;hash.update(bytes,0,n)}}
            require(Digest.parse(hash.digest().joinToString(""){"%02x".format(it)})==expected){"Installed executable pin mismatch"}
        }
        internal fun validateProfile(profile:LinuxAutomaticClientProfile){
            require(System.getProperty("os.name")=="Linux" && profile.root.isAbsolute && profile.root.normalize()==profile.root)
            require(profile.root!=profile.root.root)
            // Match native custody's ancestor policy BEFORE emitting a supposedly usable install
            // profile or creating owner credentials. Do not chmod/repair an existing shared root.
            val uid=(Files.getAttribute(Path.of("/proc/self"),"unix:uid") as Number).toLong()
            var current=profile.root.root
            for(part in profile.root){
                current=current.resolve(part)
                if(!Files.exists(current,LinkOption.NOFOLLOW_LINKS))break
                require(Files.isDirectory(current,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(current))
                val owner=(Files.getAttribute(current,"unix:uid",LinkOption.NOFOLLOW_LINKS) as Number).toLong()
                val mode=(Files.getAttribute(current,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Number).toInt()
                require(owner==0L || owner==uid)
                require(mode and 0x12==0 || owner==0L && mode and 0x200!=0){"Unsafe test-client data ancestor"}
            }
            if(Files.exists(profile.root,LinkOption.NOFOLLOW_LINKS)){
                require((Files.getAttribute(profile.root,"unix:uid",LinkOption.NOFOLLOW_LINKS) as Number).toLong()==uid &&
                    (Files.getAttribute(profile.root,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Number).toInt() and 0x3f==0)
            }
            pinned(profile.node,profile.nodeDigest);pinned(profile.cli,profile.cliDigest)
            require(profile.git.isAbsolute)
            // Git is an updatable system dependency. Its old recorded digest is historical only;
            // actual operations perform profile-specific capability checks, not executable repinning.
            require(profile.cliDigest in setOf(
                Digest.parse("8d060e1d2fbb9bb44cf09ae6ed1f3f6a7cff070b5227e2f90970132b23a92050"), // 2.2.5
                Digest.parse("523b1502d1d556998b0904235cef65eb1d8cf8362b4e2faa7ae7a170c9a44cd4") // Flathub 2.4.2 bundled CLI
            ))
            require(profile.plugin.isAbsolute && profile.plugin.toRealPath()==profile.plugin && profile.schemas.isNotEmpty())
            installedModule(profile,".");installedModule(profile,"./tui");installedModule(profile,"./bootstrap")
        }
        private fun installedModule(profile:LinuxAutomaticClientProfile,exportName:String):Path {
            val manifest=profile.plugin.resolve("package.json")
            require(Files.isRegularFile(manifest,LinkOption.NOFOLLOW_LINKS) && Files.size(manifest)<=65536)
            val pkg=StrictJson.decode(Files.readAllBytes(manifest)) as JObject
            val exports=pkg.entries.getValue("exports") as JObject
            val relative=exports.entries.getValue(exportName).string()
            require(relative.startsWith("./") && ".." !in relative.split('/'))
            val module=profile.plugin.resolve(relative).normalize()
            require(module.startsWith(profile.plugin) && module.toRealPath()==module && Files.isRegularFile(module,LinkOption.NOFOLLOW_LINKS))
            return module
        }
        fun start(profile:LinuxAutomaticClientProfile,stage:(String)->Unit={},
                  children:OwnedServiceChildren=OwnedServiceChildren(),
                  events:((kind:String,detail:String)->Unit)?=null):LinuxAutomaticTestClient {
            stage("profile-validation")
            validateProfile(profile)
            val custody=LinuxConnectedCustody(profile.root)
            fun directory(name:String)=profile.root.resolve(name).also {LinuxConnectedCustody(it)}
            val home=directory("home");val config=directory("config/opencode");directory("data");directory("state");directory("cache");directory("runtime");directory("logs")
            directory("state/opencode");directory("data/opencode")
            val privateRoot=directory("private")
            val facts=SharedH1ControllerFacts(InstalledImportRuntime(privateRoot.resolve("imports")),privateRoot.resolve("controllers"))
            stage("store-open")
            val instance=LinuxTestClientInstance.open(privateRoot.resolve("instance"),facts.options())
            var closeRuntime:(()->Unit)?=null;var nativeStarted=false
            val environment=environment(profile)
            fun cli(vararg args:String){
                val problem=if(args.contentEquals(arrayOf("service","start")))"NATIVE_START"
                    else if(args.contentEquals(arrayOf("service","stop")))"NATIVE_STOP" else "NATIVE_CONFIGURATION"
                stage(if(args.contentEquals(arrayOf("service","start")))"native-start"
                    else if(args.contentEquals(arrayOf("service","stop")))"native-stop" else "native-configuration")
                val builder=ProcessBuilder(profile.cli.toString(),*args).directory(home.toFile())
                    .redirectOutput(ProcessBuilder.Redirect.appendTo(profile.root.resolve("logs/native-cli.log").toFile())).redirectErrorStream(true)
                builder.environment().clear();builder.environment().putAll(environment)
                val child=children.retain(builder.start())
                if(!child.waitFor(90,java.util.concurrent.TimeUnit.SECONDS)){
                    // Direct control of this invocation's original child handle, never PID adoption.
                    child.destroy()
                    if(!child.waitFor(15,java.util.concurrent.TimeUnit.SECONDS))throw ServicePhaseFault(problem+"_COMPLETION_PENDING")
                    throw ServicePhaseFault(problem+"_TIMEOUT")
                }
                children.completed(child)
                if(child.exitValue()!=0)throw ServicePhaseFault(problem+"_REFUSED")
            }
            try {
                val id=UUID.nameUUIDFromBytes("writhelm.test-client.origins.v1".toByteArray())
                val record=profile.root.resolve("$id.dispatch")
                val origins=if(Files.exists(record,LinkOption.NOFOLLOW_LINKS)){
                    require(Files.isRegularFile(record,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(record) && Files.size(record)<=1024)
                    Files.readAllBytes(record)
                }else {
                    java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {serviceSocket ->
                        java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {nativeSocket ->
                            StrictJson.encode(obj("serviceOrigin" to str("http://127.0.0.1:${serviceSocket.localPort}"),
                                "nativeOrigin" to str("http://127.0.0.1:${nativeSocket.localPort}")))
                        }
                    }
                }
                custody.retain(id,"dispatch",origins)
                val selected=StrictJson.decode(origins).fields("serviceOrigin","nativeOrigin")
                val serviceOrigin=selected.getValue("serviceOrigin").string();val nativeOrigin=selected.getValue("nativeOrigin").string()
                HttpProfile(serviceOrigin);HttpProfile(nativeOrigin)
                val registration=profile.root.resolve("state/opencode/service.json")
                check(!Files.exists(registration,LinkOption.NOFOLLOW_LINKS)){"Previous native registration requires reconciliation"}
                val executionPolicy=profile.root.resolve("installation").resolve(
                    "${UUID.nameUUIDFromBytes("writhelm.test-client.execution-deployments.v1".toByteArray(Charsets.UTF_8))}.command")
                val extra=if(Files.exists(executionPolicy,LinkOption.NOFOLLOW_LINKS)){
                    require(Files.isRegularFile(executionPolicy,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(executionPolicy) && Files.size(executionPolicy)<=1024*1024)
                    val policy=StrictJson.decode(protectedRuntimeBytes(executionPolicy.parent,executionPolicy,1024*1024)).fields("formatVersion","deployments")
                    require(policy.getValue("formatVersion").long()==1L)
                    arrayOf("executionDeployments" to policy.getValue("deployments"))
                }else emptyArray()
                stage("bootstrap-preparation")
                val provision=obj(*extra,"root" to str(privateRoot.toString()),"forbiddenAreas" to JArray(listOf(str(home.toString()))),
                    "storeId" to uuid(instance.storeId),"serviceOrigin" to str(serviceOrigin),"nativeOrigin" to str(nativeOrigin),
                    "nativeRegistrationFile" to str(registration.toString()),"clientPolicyFile" to str(config.resolve("opencode.json").toString()),
                    "plugin" to str(profile.plugin.toString()),"schemas" to JObject(profile.schemas.mapValues {str(it.value)}))
                val code="const {readFileSync}=await import('node:fs');const server=(await import(process.argv[2])).default;const tui=(await import(process.argv[3])).default;if(!server||typeof server.effect!=='function'||!tui||typeof tui.setup!=='function')throw Error('Mandatory client plugin definitions unavailable');const {provisionAutomaticPrimary}=await import(process.argv[1]);await provisionAutomaticPrimary(JSON.parse(readFileSync(0,'utf8')))"
                val installer=ProcessBuilder(profile.node.toString(),"--input-type=module","-e",code,installedModule(profile,"./bootstrap").toUri().toString(),
                    installedModule(profile,".").toUri().toString(),installedModule(profile,"./tui").toUri().toString())
                    .redirectOutput(profile.root.resolve("logs/provision.log").toFile()).redirectErrorStream(true)
                installer.environment().clear();installer.environment().putAll(environment)
                val child=children.retain(installer.start())
                var inputFailure:java.io.IOException?=null
                try{child.outputStream.use {it.write(StrictJson.encode(provision))}}
                catch(error:java.io.IOException){inputFailure=error}
                if(!child.waitFor(35,java.util.concurrent.TimeUnit.SECONDS))throw ServicePhaseFault("BOOTSTRAP_COMPLETION_PENDING")
                children.completed(child)
                if(child.exitValue()!=0)throw ServicePhaseFault("BOOTSTRAP_REFUSED")
                if(inputFailure!=null)throw ServicePhaseFault("BOOTSTRAP_INPUT_DELIVERY_FAILED")
                val bootstrap=privateRoot.resolve("bootstrap/automatic-bootstrap-${Digest.of("current".toByteArray()).hex}.json")
                val proof=java.util.Base64.getUrlDecoder().decode((StrictJson.decode(Files.readAllBytes(bootstrap)) as JObject).entries.getValue("enrollmentProof").string())
                val observer:(String)->LinuxTestClientEnrollment.ObservedTestClientSession={session ->
                    // Control-plane-only mode (A5): no paired serve exists, so the registration file
                    // this closure would read never appears. Keep the construction lazy (it is only
                    // invoked by the paired admission path) and refuse per-call honestly instead of
                    // surfacing a bare absent-file fault; the planner-registration endpoint observes
                    // serves through its own independent reader and is unaffected.
                    check(!profile.controlPlaneOnly){"Paired-serve observation is unavailable in a control-plane-only installation"}
                    val native=StrictJson.decode(Files.readAllBytes(registration)) as JObject
                    require(native.entries.getValue("url").string()==nativeOrigin)
                    val authorization="Basic "+java.util.Base64.getEncoder().encodeToString(("opencode:"+native.entries.getValue("password").string()).toByteArray())
                    TestClientNativeSessions(nativeOrigin,authorization).observe(session)
                }
                stage("enrollment-preparation")
                val broker=LinuxTestClientEnrollment(instance.app,privateRoot.resolve("enrollment"),instance.storeId,instance.anchorProjectId,instance.ownerToken,
                    LinuxTestClientRepository(profile.git,profile.gitDigest,privateRoot.resolve("repository-preparation")),serviceOrigin,observer)
                // Human-interface planner registration (H1-PLANNER-REGISTRATION-001): same broker
                // and custody as enrollment, but the session is observed on the caller's own
                // serve with the credentials supplied by the interface command, never discovered.
                val passive=AutomaticPassiveDeployment(profile.root.resolve("worktrees"),privateRoot,profile.git,profile.gitDigest)
                 val projectChecks=AutomaticProjectCheckDeployment(profile.root.resolve("installation"))
                 val importCleanup=PackagedImportCleanup(profile.root.resolve("installation"))
                 val router=NativeRuntimeEndpointRouter();val manager=SharedH1ControllerRuntime(instance.app,router,privateRoot.resolve("controllers"),facts,
                    configuration=controllerRuntimeConfiguration(profile,registration,nativeOrigin,privateRoot),
                    provisionPassive={binding,controllerRoot->
                        passive.provision(binding.projectId,binding.controllerId,binding.workRoot,controllerRoot)
                         projectChecks.provision(binding.workRoot,controllerRoot,requireNotNull(PassiveRuntimeLayout.read(controllerRoot)).worktreeParent)
                         importCleanup.provision(binding.workRoot,controllerRoot,
                              privateRoot.resolve("import-resources").resolve(binding.projectId.toString()))},
                     importOnboarding=broker::importOnboarding)
                // The planner-registration endpoint is constructed after the manager: its B1
                // configure callback is the same controller-runtime activation the paired
                // activate-session triggers, and the serve reader/endpoint live exactly as long
                // as the rest of the stack. B2: the registration-time activation additionally
                // retains the registered-controller locator a satellite worker runtime reads,
                // but only for controllers a retained .serve record names (the same lookup-only
                // mechanism the runtime configuration uses); admission-born activations stay
                // byte-identical and retain nothing extra.
                val plannerServeReader=TestClientPlannerServeReader()
                // One canonical activation closure (B1/B2 + H1-CONTROLLER-STARTUP-REPLAY-001):
                // the registration endpoint's configure callback and the startup replay below
                // run exactly the same retained-controller activation.
                val activation=registeredControllerActivation(manager,privateRoot,instance.storeId,serviceOrigin)
                val plannerRegistration=PlannerRegistrationEndpoint(broker,privateRoot.resolve("registered-serves"),proof,plannerServeReader::observe,
                    activation)
                val endpoint=try{TestClientEnrollmentEndpoint(broker,proof,manager::configure){
                    val access=instance.app.inspectAccess(instance.ownerToken)
                    require(access.storeId==instance.storeId && access.projectId==instance.anchorProjectId &&
                        access.scope==CredentialScope.Project && dev.writhelm.core.workflow.Capability.MANAGE in access.capabilities)
                    instance.storeId
                }}finally{proof.fill(0)}
                val http=HttpAdapter(WrithelmService(instance.app),HttpProfile(serviceOrigin),enrollmentEndpoint=endpoint,
                    registrationEndpoint=plannerRegistration,nativeEndpoints=router)
                val server=embeddedServer(CIO,host="127.0.0.1",port=java.net.URI(serviceOrigin).port){http.install(this)}
                closeRuntime={endpoint.close();plannerRegistration.close();plannerServeReader.close();manager.close();server.stop(0,5000);runBlocking{http.mcp.close()}}
                stage("application-http-start")
                server.start(wait=false)
                // Startup replay (H1-CONTROLLER-STARTUP-REPLAY-001): a restart must not leave the
                // native router empty for controllers that were already activated — their
                // retained enrollment bindings and dispatches are re-run through the same
                // activation registration uses, after the HTTP server is up so the service is
                // never withheld for a replay, and per-controller holds are traced, never fatal.
                stage("controller-replay")
                replayRetainedControllers(broker,privateRoot,activation) {kind,detail ->events?.invoke(kind,detail)}
                if(profile.controlPlaneOnly){
                    // Control-plane-only installation (H1-PLANNER-REGISTRATION-001 A5, owner design
                    // decision 7): the service is a pure control plane. No paired native serve is
                    // configured or spawned; the bootstrap still names the reserved nativeOrigin and
                    // the never-existing registration file, and planner chats register through the
                    // interface on their own serves. The ready marker is written as usual by the
                    // supervisor once this start returns; nothing here cli-stops a never-started serve.
                    return LinuxAutomaticTestClient(profile,nativeOrigin,serviceOrigin,environment,instance,facts){
                        closeRuntime?.invoke()
                    }
                }
                cli("service","set","port",java.net.URI(nativeOrigin).port.toString())
                nativeStarted=true;cli("service","start")
                return LinuxAutomaticTestClient(profile,nativeOrigin,serviceOrigin,environment,instance,facts){
                    try{cli("service","stop")}finally{closeRuntime?.invoke()}
                }
            }catch(error:Throwable){
                try{children.stopAndJoin();if(nativeStarted)cli("service","stop")}
                finally{try{closeRuntime?.invoke()}finally{instance.close()}}
                throw error
            }
        }
    }
}

/** Shared service facts are routed by canonical assignment/controller identity, never by whichever
 * session connected last. Unattributed/unconnected observations remain unavailable. */
internal class SharedH1ControllerFacts(private val imports:InstalledImportRuntime?=null,
    private val controllerRoot:Path?=null):H1RuntimeFacts {
    private data class Peer(val project:UUID,val native:HttpConnectedNativeControl,val facts:H1RuntimeFacts,val retention:RetentionEffectQualification,val safety:NativeRuntimeSafety,val reviews:CandidateReviewTicketIssuer?,val host:UUID?,
        val preparedSource:((H1RuntimeFacts,UUID)->H1RuntimeFacts)?=null,val includesOriginSource:Boolean=false)    private val peers=java.util.concurrent.ConcurrentHashMap<UUID,Peer>()
    private val workerPeers=java.util.concurrent.ConcurrentHashMap<Pair<UUID,UUID>,Peer>()
    @Synchronized fun install(project:UUID,controller:UUID,native:HttpConnectedNativeControl,facts:H1RuntimeFacts,retention:RetentionEffectQualification,
        safety:NativeRuntimeSafety=UnavailableNativeRuntimeSafety,reviews:CandidateReviewTicketIssuer?=null,host:UUID?=null,
        preparedSource:((H1RuntimeFacts,UUID)->H1RuntimeFacts)?=null) {
        val prior=peers.putIfAbsent(controller,Peer(project,native,facts,retention,safety,reviews,host,preparedSource))
        require(prior==null || prior.native===native && prior.project==project && prior.host==host) { "Controller connection already installed" }
    }
    /** Bootstrap-owned observation routing only; never an enrollment or qualification fact. A
     * primary with an explicit host must already exist for the exact originating controller. */
    @Synchronized fun installWorker(project:UUID,controller:UUID,host:UUID,native:HttpConnectedNativeControl,facts:H1RuntimeFacts,
        retention:RetentionEffectQualification,safety:NativeRuntimeSafety=UnavailableNativeRuntimeSafety,includesOriginSource:Boolean=false) {
        val primary=requireNotNull(peers[controller]) { "Originating controller observation required" }
        require(primary.project==project && primary.host!=null && primary.host!=host)
        val prior=workerPeers.putIfAbsent(controller to host,Peer(project,native,facts,retention,safety,null,host,
            includesOriginSource=includesOriginSource))
        require(prior==null || prior.native===native) { "Worker observation already installed" }
    }
    @Synchronized fun removeWorker(controller:UUID,host:UUID){workerPeers.remove(controller to host)}
    @Synchronized fun upgradeWorker(project:UUID,controller:UUID,host:UUID,native:HttpConnectedNativeControl,
        facts:H1RuntimeFacts,retention:RetentionEffectQualification,safety:NativeRuntimeSafety) {
        val primary=requireNotNull(peers[controller]);val prior=requireNotNull(workerPeers[controller to host])
        require(primary.project==project && prior.project==project && prior.native===native && prior.host==host)
        // Replace the observation identity, invalidating in-flight positive passive observations.
        workerPeers[controller to host]=Peer(project,native,facts,retention,safety,null,host,includesOriginSource=true)
    }
    fun reviewIssuer(controller:UUID)=peers[controller]?.reviews
    fun reviewSafety(state:H1BoundState,subject:WAssignmentSubject)=safeAccess(state,subject)
    @Synchronized fun remove(controller:UUID){peers.remove(controller);workerPeers.keys.removeIf {it.first==controller};imports?.remove(controller)}
    private fun executionPeer(controller:UUID,host:UUID):Peer? {
        val primary=peers[controller] ?: return null
        // Legacy isolated compositions did not provide a primary host. They cannot install worker
        // observations; their original single-host behavior is preserved.
        if(primary.host==null || primary.host==host)return primary
        return workerPeers[controller to host]
    }
    fun enrollImports(binding:LinuxTestClientEnrollment.Controller,host:UUID,operational:Path,native:HttpConnectedNativeControl) {
        imports?.enroll(binding,host,operational,native,imports.resources(binding.projectId))
    }
    fun connectedControllers():Set<UUID> = peers.keys.toSet()
    private fun retention(state:H1BoundState,project:UUID,subject:WAssignmentSubject,execution:UUID,result:WSnapshot):Boolean {return try {
        val assignment=state.work[project]?.assignment(subject.assignmentId) ?: return false
        val peer=executionPeer(assignment.intendedExecution.controllerId,assignment.intendedExecution.nativeHostId) ?: return false
        peer.project==project && peer.retention.qualified(state,project,subject,execution,result) &&
            executionPeer(assignment.intendedExecution.controllerId,assignment.intendedExecution.nativeHostId)===peer
    }catch(_:Exception){false}}
    private fun safeAccess(state:H1BoundState,subject:WAssignmentSubject):Boolean {return try {
        val matches=state.work.entries.mapNotNull { (project,work) ->
            val assignment=work.records[WorkRecordIdentity(WorkFamily.ASSIGNMENTS,WorkKey.Id(project,subject.assignmentId))]
                ?.payload as? WAssignmentsPayload ?: return@mapNotNull null
            val peer=executionPeer(assignment.value.intendedExecution.controllerId,assignment.value.intendedExecution.nativeHostId) ?: return@mapNotNull null
            if(peer.project!=project)null else Triple(assignment.value.intendedExecution.controllerId,assignment.value.intendedExecution.nativeHostId,peer)
        }
        val selected=matches.singleOrNull() ?: return false
        selected.third.safety.safeAccess(state,subject) && executionPeer(selected.first,selected.second)===selected.third
    }catch(_:Exception){false}}
    private fun stageOriginal(controller:UUID,request:UUID,fingerprint:Digest):JsonValue? {
        val root=controllerRoot?.resolve("controller-$controller")?.resolve("native") ?: return null
        val key=StrictJson.encode(JArray(listOf(uuid(request),digest(fingerprint))))
        val file=root.resolve("stage-boundary-${Digest.of(key).hex}.json")
        if(!Files.exists(file,LinkOption.NOFOLLOW_LINKS))return null
        return str(protectedRuntimeBytes(root,file,65536).toString(Charsets.UTF_8))
    }
    fun options()=H1Options(this,workModelVersion=4,importEvidence=imports,importCleanupPlans=imports,
        stageBoundaryOriginal=::stageOriginal,
        controllerSafety=object:NativeControllerRuntimeSafety {
            override fun safeAccess(state:H1BoundState,controller:UUID)=false // An exact selected profile is mandatory.
            override fun safeAccess(state:H1BoundState,controller:UUID,profile:WorkKey.Profile):Boolean=try {
                val peer=peers[controller]
                if(peer==null||peer.project!=profile.projectId)false else {
                    val identity=peer.native.startupIdentity()
                    uuid(identity.getValue("controllerId"))==controller &&
                        peer.native.controllerAdmission(state,peer.project,identity.getValue("sessionID").string(),
                            profile,identity.getValue("epoch").string())
                }
            }catch(_:Exception){false}
        },
        nativeSafety=NativeRuntimeSafety(::safeAccess),retentionEffectQualification=RetentionEffectQualification(::retention),candidateReviewTickets={controller->peers[controller]?.reviews},candidateAssemblyProofByController={ operation,controller ->
        peers[controller]?.native?.candidateAssemblyProof(operation)
    })
    override fun capture(state:H1BoundState,command:WorkCommand):H1ObservedFacts {
        val work=state.work[command.projectId] ?: return UnavailableH1RuntimeFacts.capture(state,command)
        val invocation=H1JointReduction().invocation(command)
        val assignment=invocation.assignment?.assignmentId ?: when(val operation=command.operation) {
            is CBindAssignmentOperation -> operation.value.assignmentId
            is CRequestNativeTransitionOperation -> operation.value.assignmentId
            is CObserveNativeTransitionOperation -> operation.value.assignmentId
            is CRebindAssignmentOperation -> operation.value.assignmentId
            is CCompleteAssignmentOperation -> operation.value.assignmentId
            is CReplaceIsolatedAssignmentOperation -> operation.value.old.key.id
            else -> null
        }
        val controller=invocation.controllerId ?: assignment?.let { work.assignment(it).intendedExecution.controllerId } ?:
            (command.operation as? CPinInputManifestOperation)?.let { operation ->
                operation.value.data.items.mapNotNull { (it.source as? WSourceVariant2Value)?.value?.reference }
                    .filter {it.identity.family==WorkFamily.RESULTS}.map {ref->
                        val result=(work.resolve(ref).payload as WResultsPayload).value
                        work.binding(result.assignment).intendedExecution.controllerId
                    }.distinct().singleOrNull()
            } ?:
            (command.operation as? CCreateTaskRevisionOperation)?.let { operation ->
                work.records.values.mapNotNull { (it.payload as? WAssignmentsPayload)?.value }
                    .filter { it.task==operation.value.key }.map { it.intendedExecution.controllerId }.distinct().singleOrNull()
            }
        val intended=(command.operation as? CReserveAssignmentOperation)?.value?.intendedExecution ?:
            assignment?.let {work.assignment(it).intendedExecution}
        val peer=if(intended!=null)executionPeer(intended.controllerId,intended.nativeHostId)else controller?.let(peers::get)
        return if(peer!=null && peer.project==command.projectId) {
            val primary=(intended?.controllerId ?: controller)?.let(peers::get)
            val selected=if(primary!=null && primary!==peer && !peer.includesOriginSource && primary.project==command.projectId && intended!=null)
                primary.preparedSource?.invoke(peer.facts,intended.nativeHostId) ?: peer.facts else peer.facts
            val observed=selected.capture(state,command)
            val stillSelected=if(intended!=null)executionPeer(intended.controllerId,intended.nativeHostId)===peer
                else controller?.let(peers::get)===peer
            if(stillSelected && (primary==null || (intended?.controllerId ?: controller)?.let(peers::get)===primary))observed
            else CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts).capture(state,command)
        }
            else CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts).capture(state,command)
    }
}

/** Trusted shared-instance runtime activation. Configuration is retained before endpoint creation;
 * it is not an activation/qualification assertion. Connection checks scoped native authority and
 * logical host capability, and every controller shares the same APP publisher. */
internal class SharedH1ControllerRuntime(private val app:H1Application,private val router:NativeRuntimeEndpointRouter,
    private val root:Path,private val observations:SharedH1ControllerFacts,
    private val observeNativeProcess:(HttpConnectedNativeControl,String)->Boolean={ native,epoch ->
         native.observeHostCapability(epoch)!=null
    },private val configuration:(LinuxTestClientEnrollment.Controller,Path)->RuntimeConfigurationObservation={_,_->RuntimeConfigurationObservation {null}},
     private val provisionPassive:(LinuxTestClientEnrollment.Controller,Path)->Unit={_,_->},
     private val importOnboarding:(LinuxTestClientEnrollment.Controller,UUID)->Unit={_,_->}):AutoCloseable {
    private val custody=LinuxConnectedCustody(root)
    private data class Running(val native:HttpConnectedNativeControl,val connection:LocalH1ControllerConnection,
        val project:UUID,val sourceRoot:Path,val hosts:ConnectedNativeHostRouter)
    private val running=linkedMapOf<UUID,Running>()
    private data class Worker(val profile:Map<String,JsonValue>,val observed:Map<String,JsonValue>,
        val native:HttpConnectedNativeControl,var passiveConnected:Boolean=false,var executionConnected:Boolean=false,
        var configuration:RuntimeConfigurationObservation?=null)
    private val workers=java.util.concurrent.ConcurrentHashMap<UUID,Worker>()
    private var closed=false
    @Synchronized fun configure(binding:LinuxTestClientEnrollment.Controller):JsonValue {
        check(!closed)
        val access=app.inspectAccess(binding.token)
        require(access.projectId==binding.projectId && access.principalId==binding.principalId && access.scope==CredentialScope.Controller(binding.controllerId))
        val record=root.resolve("${binding.controllerId}.dispatch")
        val bytes=if(Files.exists(record,LinkOption.NOFOLLOW_LINKS)) {
            require(Files.isRegularFile(record,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(record) && Files.size(record)<=16384)
            Files.readAllBytes(record)
        } else {
            val random=SecureRandom()
            fun proof()=ByteArray(32).also(random::nextBytes).let { secret ->
                try{java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(secret)}finally{secret.fill(0)}
            }
            val port=java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {it.localPort}
            StrictJson.encode(obj("root" to str(root.resolve("controller-${binding.controllerId}").toString()),"hostId" to uuid(UUID.randomUUID()),
                "transportOrigin" to str("http://127.0.0.1:$port"),"serviceProof" to str(proof()),"transportProof" to str(proof())))
        }
        custody.retain(binding.controllerId,"dispatch",bytes)
        val profile=StrictJson.decode(bytes).fields("root","hostId","transportOrigin","serviceProof","transportProof")
        val operational=Path.of(profile.getValue("root").string())
        require(operational==root.resolve("controller-${binding.controllerId}") && !operational.startsWith(binding.workRoot) && !binding.workRoot.startsWith(operational))
        LinuxConnectedCustody(operational)
        provisionPassive(binding,operational)
        if(binding.controllerId !in running) {
            val native=HttpConnectedNativeControl(profile.getValue("transportOrigin").string(),java.util.Base64.getUrlDecoder().decode(profile.getValue("transportProof").string()))
            observations.enrollImports(binding,uuid(profile.getValue("hostId")),operational,native)
            importOnboarding(binding,uuid(profile.getValue("hostId")))
            val hosts=ConnectedNativeHostRouter().also {it.register(uuid(profile.getValue("hostId")),native)}
            val reports=operational.resolve("reports");LinuxConnectedCustody(reports)
            val connection=LocalH1ControllerConnection(app,native,operational,binding.projectId,binding.controllerId,uuid(profile.getValue("hostId")),binding.token,
                LinuxOwnedDirectoryPreparation(emptyList()),OwnedCheckCustody(reports,emptyMap()),
                { facts,retention,safety,reviews,source ->observations.install(binding.projectId,binding.controllerId,native,facts,retention,safety,reviews,uuid(profile.getValue("hostId")),source) },observeNativeProcess,
                configuration(binding,operational),{epoch ->NativeCheckpointPreparation(NativeRecordedWorkArea(operational,binding.workRoot,root.parent,epoch))},
                connectedNative=hosts,reviewTicketSafety=NativeRuntimeSafety(observations::reviewSafety),
                reviewReceiverRoot={ticket->
                    if(ticket.execution.nativeHostId==uuid(profile.getValue("hostId")))operational.resolve("native")
                    else workers[binding.controllerId]?.takeIf {it.executionConnected &&
                        uuid(it.profile.getValue("hostId"))==ticket.execution.nativeHostId}
                        ?.let {Path.of(it.profile.getValue("root").string()).resolve("native")}
                },reviewReceiverEpoch={target,primaryEpoch->
                    if(target==uuid(profile.getValue("hostId")))primaryEpoch
                    else workers[binding.controllerId]?.takeIf {it.executionConnected && uuid(it.profile.getValue("hostId"))==target}
                        ?.observed?.getValue("epoch")?.string()
                })
            val endpoint=WrithelmService(app).nativeEndpointWithWorkerHostProfile(binding.projectId,binding.controllerId,uuid(profile.getValue("hostId")),
                java.util.Base64.getUrlDecoder().decode(profile.getValue("serviceProof").string()),connection::connectNative,
                workerHostProfile={token->reconcileWorkerHostProfile(binding,token)})
            try {router.register(binding.controllerId,endpoint);running[binding.controllerId]=Running(native,connection,binding.projectId,binding.workRoot,hosts)}
            catch(error:Throwable){observations.remove(binding.controllerId);endpoint.close();connection.close();native.close();throw error}
        }
        return JObject(profile)
    }
    /** Prepare protected metadata for a separate execution host, AFTER observing the original
     * chat-bound primary. This starts no process, creates no native session, registers no planner
     * and contributes no readiness/qualification fact. Existing primary bootstrap bytes stay exact. */
    @Synchronized fun prepareWorkerHostProfile(binding:LinuxTestClientEnrollment.Controller,token:String=binding.token):JsonValue {
        check(!closed)
        val access=app.inspectAccess(token)
        if(access.projectId!=binding.projectId || access.principalId!=binding.principalId ||
            access.scope!=CredentialScope.Controller(binding.controllerId))throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val credential=CredentialVerifier.parse(token)?.use {it.credentialId}
        if(credential!=binding.credentialId)throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        app.coordinationCapture(token,binding.projectId)
        val primary=requireNotNull(running[binding.controllerId]) { "Original primary connection required" }
        require(primary.project==binding.projectId && primary.sourceRoot==binding.workRoot &&
            binding.workRoot.toRealPath()==binding.workRoot) { "Original controller work root required" }
        require(binding.controllerId in observations.connectedControllers()) { "Original primary is not connected" }
        val origin=primary.native.startupIdentity()
        require(uuid(origin.getValue("controllerId"))==binding.controllerId &&
            uuid(origin.getValue("principalId"))==binding.principalId &&
            uuid(origin.getValue("credentialId"))==binding.credentialId)
        val originHost=uuid(origin.getValue("hostId"));val originSession=origin.getValue("sessionID").string()
        val originEpoch=origin.getValue("epoch").string()
        require(originSession.matches(Regex("ses_[A-Za-z0-9_-]{1,128}")) &&
            originEpoch.matches(Regex("[0-9a-f]{64}")) && observeNativeProcess(primary.native,originEpoch))
        val primaryPath=root.resolve("${binding.controllerId}.dispatch")
        val primaryBytes=Files.readAllBytes(primaryPath)
        val primaryProfile=StrictJson.decode(primaryBytes).fields("root","hostId","transportOrigin","serviceProof","transportProof")
        require(uuid(primaryProfile.getValue("hostId"))==originHost)
        val area=root.resolve("worker-${binding.controllerId}")
        require(!area.startsWith(binding.workRoot) && !binding.workRoot.startsWith(area))
        val profileRoot=root.resolve("worker-host-profiles")
        val profileCustody=LinuxConnectedCustody(profileRoot)
        val record=profileRoot.resolve("${binding.controllerId}.dispatch")
        val bytes=if(Files.exists(record,LinkOption.NOFOLLOW_LINKS)) {
            require(Files.isRegularFile(record,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(record) && Files.size(record)<=16384)
            Files.readAllBytes(record)
        }else {
            val random=SecureRandom()
            fun proof()=ByteArray(32).also(random::nextBytes).let {secret->
                try{java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(secret)}finally{secret.fill(0)}
            }
            val port=java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {it.localPort}
            StrictJson.encode(obj("formatVersion" to num(1),"kind" to str("worker-host-profile-v1"),
                "storeId" to uuid(requireNotNull(access.storeId)),"projectId" to uuid(binding.projectId),"controllerId" to uuid(binding.controllerId),
                "originHostId" to uuid(originHost),"originSessionID" to str(originSession),"originEpoch" to str(originEpoch),
                "workRoot" to str(binding.workRoot.toString()),"root" to str(area.toString()),"hostId" to uuid(UUID.randomUUID()),
                "transportOrigin" to str("http://127.0.0.1:$port"),"serviceProof" to str(proof()),"transportProof" to str(proof())))
        }
        profileCustody.retain(binding.controllerId,"dispatch",bytes)
        val p=StrictJson.decode(bytes).fields("formatVersion","kind","storeId","projectId","controllerId",
            "originHostId","originSessionID","originEpoch","workRoot","root","hostId","transportOrigin","serviceProof","transportProof")
        require(p.getValue("formatVersion").long()==1L && p.getValue("kind").string()=="worker-host-profile-v1" &&
            uuid(p.getValue("storeId"))==access.storeId && uuid(p.getValue("projectId"))==binding.projectId &&
            uuid(p.getValue("controllerId"))==binding.controllerId && uuid(p.getValue("originHostId"))==originHost &&
            p.getValue("originSessionID").string()==originSession && p.getValue("originEpoch").string().matches(Regex("[0-9a-f]{64}")) &&
            p.getValue("workRoot").string()==binding.workRoot.toString() && p.getValue("root").string()==area.toString() &&
            uuid(p.getValue("hostId"))!=originHost)
        // originEpoch is the original observation, never a current start permit after reconnect.
        val transport=java.net.URI(p.getValue("transportOrigin").string())
        require(transport.scheme=="http" && transport.host=="127.0.0.1" && transport.port in 1..65535 &&
            transport.rawUserInfo==null && transport.rawQuery==null && transport.rawFragment==null &&
            transport.rawPath.isNullOrEmpty() && p.getValue("transportOrigin")!=primaryProfile.getValue("transportOrigin"))
        val proofs=listOf("serviceProof","transportProof").map {name->
            val value=p.getValue(name).string()
            require(value.matches(Regex("[A-Za-z0-9_-]{43}")) &&
                java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(java.util.Base64.getUrlDecoder().decode(value))==value &&
                value!=primaryProfile.getValue("serviceProof").string() && value!=primaryProfile.getValue("transportProof").string())
            value
        }
        require(proofs.distinct().size==2)
        LinuxConnectedCustody(area)
        require(Files.readAllBytes(primaryPath).contentEquals(primaryBytes)) { "Primary bootstrap changed during worker profile preparation" }
        return JObject(p)
    }
    /** Ordinary reconnect of an already selected host. Retained bootstrap is only a selector:
     * observe the actual protected transport again before reinstalling its endpoint. This creates
     * neither a session nor execution permission and never falls back to the primary host. */
    @Synchronized private fun reconcileWorkerHostProfile(binding:LinuxTestClientEnrollment.Controller,token:String):JsonValue {
        val profile=prepareWorkerHostProfile(binding,token)
        val retained=root.resolve("worker-bootstrap-observations/${binding.controllerId}.dispatch")
        if(!workers.containsKey(binding.controllerId) && Files.exists(retained,LinkOption.NOFOLLOW_LINKS)){
            protectedRuntimeBytes(retained.parent,retained,16384)
            observeUnassignedWorkerHost(binding)
        }
        return profile
    }
    /** Actual authenticated bootstrap observation only. It intentionally installs NO worker
     * qualification/safety facts, execution route, planner, or reconciliation engine. */
    @Synchronized fun observeUnassignedWorkerHost(binding:LinuxTestClientEnrollment.Controller):JsonValue {
        val profile=(prepareWorkerHostProfile(binding) as JObject).entries
        val (observed,api)=HttpConnectedNativeControl(profile.getValue("transportOrigin").string(),
            java.util.Base64.getUrlDecoder().decode(profile.getValue("transportProof").string())).use {
                it.unassignedWorkerStartup() to it.workerNativeApi()
            }
        for(name in listOf("storeId","projectId","controllerId","hostId","originHostId","originSessionID","originEpoch","workRoot"))
            require(observed.getValue(name)==profile.getValue(name)) { "Worker bootstrap identity mismatch" }
        val epoch=Digest.of(StrictJson.encode(JArray(listOf(str("native-logical-host-v2"),profile.getValue("storeId"),
            profile.getValue("projectId"),profile.getValue("hostId"))))).hex
        require(observed.getValue("epoch").string()==epoch)
        require(api.getValue("hostId")==profile.getValue("hostId") && api.getValue("epoch").string()==epoch)
        val operational=Path.of(profile.getValue("root").string())
        val registrationFile=operational.resolve("native-profile/state/opencode/service.json")
        val registration=StrictJson.decode(protectedRuntimeBytes(registrationFile.parent,registrationFile,65536)) as JObject
        require(registration.entries.getValue("url")==api.getValue("nativeOrigin")) { "Worker native API link mismatch" }
        require(StrictJson.encode(prepareWorkerHostProfile(binding)).contentEquals(StrictJson.encode(JObject(profile)))) {
            "Original controller/profile changed during worker bootstrap observation"
        }
        val custody=LinuxConnectedCustody(root.resolve("worker-bootstrap-observations"))
        custody.retain(binding.controllerId,"dispatch",StrictJson.encode(JObject(observed)))
        LinuxConnectedCustody(root.resolve("worker-native-api-observations")).retain(UUID.nameUUIDFromBytes(
            "worker-native-api:${binding.controllerId}:${api.getValue("nativeOrigin").string()}".toByteArray()),"dispatch",StrictJson.encode(JObject(api)))
        val prior=workers[binding.controllerId]
        if(prior==null){
            val native=HttpConnectedNativeControl(profile.getValue("transportOrigin").string(),
                java.util.Base64.getUrlDecoder().decode(profile.getValue("transportProof").string()))
            val worker=Worker(profile,observed,native)
            val endpoint=WrithelmService(app).nativeWorkerExecutionEndpoint(binding.projectId,binding.controllerId,uuid(profile.getValue("hostId")),
                java.util.Base64.getUrlDecoder().decode(profile.getValue("serviceProof").string()),
                {token->connectPassiveWorkerPreparation(binding,token)},{token->connectWorkerExecution(binding,token)})
            try {
                router.registerWorkerHost(binding.controllerId,uuid(profile.getValue("hostId")),endpoint)
                workers[binding.controllerId]=worker
            }catch(error:Throwable){endpoint.close();native.close();throw error}
        }else require(StrictJson.encode(JObject(prior.profile)).contentEquals(StrictJson.encode(JObject(profile))))
        return JObject(observed)
    }
    /** Separate explicit admission step: passive reservation/preparation ONLY. No configuration,
     * start, ACTIVE, retention effect, writer proof, worker engine or planner is installed here. */
    @Synchronized private fun connectPassiveWorkerPreparation(binding:LinuxTestClientEnrollment.Controller,token:String) {
        val p=(prepareWorkerHostProfile(binding,token) as JObject).entries
        val worker=requireNotNull(workers[binding.controllerId])
        require(StrictJson.encode(JObject(worker.profile)).contentEquals(StrictJson.encode(JObject(p))))
        require(StrictJson.encode(JObject(worker.native.unassignedWorkerStartup())).contentEquals(StrictJson.encode(JObject(worker.observed))))
        if(worker.passiveConnected)return
        val primary=requireNotNull(running[binding.controllerId]);val source=primary.native.startupIdentity()
        val sourceEpoch=source.getValue("epoch").string();val sourceHost=uuid(source.getValue("hostId"))
        val sourceSession=source.getValue("sessionID").string()
        require(sourceHost==uuid(p.getValue("originHostId")) && sourceSession==p.getValue("originSessionID").string() &&
            sourceEpoch==p.getValue("originEpoch").string())
        val host=uuid(p.getValue("hostId"));val epoch=worker.observed.getValue("epoch").string()
        val origin=Model2ControllerExecution(binding.controllerId,
            UUID.nameUUIDFromBytes("writhelm-native-controller:${binding.controllerId}:$sourceHost:$sourceSession:$sourceEpoch".toByteArray(Charsets.UTF_8)),
            sourceHost,sourceSession)
        val environment=ControllerProfileEnvironment(binding.projectId,binding.controllerId,host,epoch,{
            try {
                if(!StrictJson.encode(JObject(worker.native.unassignedWorkerStartup())).contentEquals(StrictJson.encode(JObject(worker.observed))))null
                else ObservedNativeProcess("2.2.5",Digest.of("native-logical-host-v2:2.2.5".toByteArray()),epoch)
            }catch(_:Exception){null}
        },{null}) // deliberate: no execution configuration/admission on this passive connection
        val qualification=ControllerPhaseAdmission(binding.projectId,environment)
        val prepared=NativePreparationFacts(CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts),worker.native,epoch,origin,sourceEpoch)
        val sourceFacts=NativePreparedSourceFacts(prepared,primary.native,origin,sourceEpoch,host)
        val facts=qualification.executionFacts(ReservationProofFacts(sourceFacts,DeclaredPrebindingInputVerifier(sourceFacts)))
        observations.installWorker(binding.projectId,binding.controllerId,host,worker.native,facts,
            RetentionEffectQualification {_,_,_,_,_->false},qualification,includesOriginSource=true)
        val bootstrap=root.resolve("controller-${binding.controllerId}/bootstrap");LinuxConnectedCustody(bootstrap)
        val selection=StrictJson.encode(obj("formatVersion" to num(1),"kind" to str("split-worker-selection-v1"),
            "workerProfileJSON" to str(StrictJson.encode(JObject(p)).decodeToString())))
        val selected=bootstrap.resolve("worker-host-selection-${Digest.of("current".toByteArray()).hex}.json")
        if(Files.exists(selected,LinkOption.NOFOLLOW_LINKS)){
            require(protectedRuntimeBytes(bootstrap,selected,65536).contentEquals(selection)) { "Worker selection conflict" }
        }else {
            FileChannel.open(selected,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use {channel->
                val bytes=java.nio.ByteBuffer.wrap(selection);while(bytes.hasRemaining())channel.write(bytes);channel.force(true)
            }
            FileChannel.open(bootstrap,StandardOpenOption.READ).use {it.force(true)}
        }
        worker.passiveConnected=true
    }
    @Synchronized private fun connectWorkerExecution(binding:LinuxTestClientEnrollment.Controller,token:String) {
        val p=(prepareWorkerHostProfile(binding,token) as JObject).entries
        val worker=requireNotNull(workers[binding.controllerId])
        require(worker.passiveConnected && StrictJson.encode(JObject(worker.profile)).contentEquals(StrictJson.encode(JObject(p))))
        val runtime=worker.native.workerRuntimeIdentity()
        for(name in listOf("hostId","controllerId","originHostId","originSessionID"))require(runtime.getValue(name)==p.getValue(name))
        val epoch=worker.observed.getValue("epoch").string()
        require(runtime.getValue("epoch").string()==epoch)
        if(worker.executionConnected)return
        val primary=requireNotNull(running[binding.controllerId]);val source=primary.native.startupIdentity()
        val sourceHost=uuid(source.getValue("hostId"));val sourceSession=source.getValue("sessionID").string()
        val sourceEpoch=source.getValue("epoch").string()
        require(sourceHost==uuid(p.getValue("originHostId")) && sourceSession==p.getValue("originSessionID").string() &&
            sourceEpoch==p.getValue("originEpoch").string())
        val host=uuid(p.getValue("hostId"));val operational=Path.of(p.getValue("root").string())
        val api=worker.native.workerNativeApi();require(api.getValue("hostId")==p.getValue("hostId") && api.getValue("epoch").string()==epoch)
        val registration=operational.resolve("native-profile/state/opencode/service.json")
        val nativeOrigin=api.getValue("nativeOrigin").string()
        require((StrictJson.decode(protectedRuntimeBytes(registration.parent,registration,65536)) as JObject).entries.getValue("url").string()==nativeOrigin)
        val primaryRoot=root.resolve("controller-${binding.controllerId}")
        val observedWorker=LinuxNativeRuntimeEnvironment(nativeOrigin,registration,binding.workRoot,operational.resolve("native-profile/plugin"),operational,
            PinnedNativeExecutable("2.2.5",Digest.parse("8d060e1d2fbb9bb44cf09ae6ed1f3f6a7cff070b5227e2f90970132b23a92050")),root.parent)
        val observedSource=configuration(binding,primaryRoot)
        val observed=object:RuntimeConfigurationObservation {
            override fun observe(current:String):Digest? {
                if(current!=epoch)return null
                val workerDigest=observedWorker.observe(epoch) ?: return null
                val sourceDigest=observedSource.observe(sourceEpoch) ?: return null
                return Digest.of(StrictJson.encode(obj("worker" to digest(workerDigest),"origin" to digest(sourceDigest))))
            }
            override fun close(){observedWorker.close();observedSource.close()}
        }
        try {
            val origin=Model2ControllerExecution(binding.controllerId,UUID.nameUUIDFromBytes(
                "writhelm-native-controller:${binding.controllerId}:$sourceHost:$sourceSession:$sourceEpoch".toByteArray(Charsets.UTF_8)),sourceHost,sourceSession)
            val environment=ControllerProfileEnvironment(binding.projectId,binding.controllerId,host,epoch,{
                try {
                    val current=worker.native.workerRuntimeIdentity()
                    if(current.getValue("epoch").string()!=epoch || current.getValue("hostId")!=p.getValue("hostId") ||
                        current.getValue("originHostId")!=p.getValue("originHostId") || current.getValue("originSessionID")!=p.getValue("originSessionID"))null
                    else ObservedNativeProcess("2.2.5",Digest.of("native-logical-host-v2:2.2.5".toByteArray()),epoch)
                }catch(_:Exception){null}
            },{observed.observe(epoch)},NativeExecutionProbe {state,subject,purpose->
                worker.native.executionAdmission(state,binding.projectId,subject,purpose,epoch)})
            val qualification=ControllerPhaseAdmission(binding.projectId,environment)
            val reviews=observations.reviewIssuer(binding.controllerId)
            val decisions=CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts)
            val prepared=NativePreparationFacts(NativeContextFacts(decisions,worker.native,epoch,origin,reviews),worker.native,epoch,origin,sourceEpoch)
            val started=NativeInitialFacts(prepared,worker.native,epoch,reviews)
            val retained=NativeResultRetentionFacts(started,worker.native,qualification)
            val diff=NativeResultDiffFacts(retained,NativeResultDiffTransportProof(worker.native,epoch))
            val sources=NativePreparedSourceFacts(diff,primary.native,origin,sourceEpoch,host)
            val reviewInputs=NativeCandidateReviewInputFacts(sources,NativeCandidateReviewReceipts(primaryRoot.resolve("native")),primary.native,qualification)
            val bound=NativeDeclaredStartInputFacts(reviewInputs,binding.controllerId,reviews)
            val inputs=ReservationProofFacts(bound,DeclaredPrebindingInputVerifier(bound))
            require(StrictJson.encode(prepareWorkerHostProfile(binding,token)).contentEquals(StrictJson.encode(JObject(p))))
            val currentRuntime=worker.native.workerRuntimeIdentity()
            require(currentRuntime.getValue("hostId")==p.getValue("hostId") && currentRuntime.getValue("epoch").string()==epoch)
            observations.upgradeWorker(binding.projectId,binding.controllerId,host,worker.native,qualification.executionFacts(inputs),qualification,qualification)
            primary.hosts.register(host,worker.native)
            worker.configuration=observed;worker.executionConnected=true
        }catch(error:Throwable){observed.close();throw error}
    }
    @Synchronized override fun close() {
        if(closed)return
        closed=true
        running.forEach { (controller,value) -> observations.remove(controller);value.hosts.close();value.connection.close();value.native.close() }
        running.clear();workers.values.forEach {it.configuration?.close();it.native.close()};workers.clear();router.close()
    }
}

/** Per-controller connection on an already owned shared APP/store. Closing a controller never
 * closes another controller's publisher/HTTP service. Qualification behavior is unchanged. */
internal class LocalH1ControllerConnection(private val app:H1Application,
    private val native: HttpConnectedNativeControl,private val root: Path,private val project: UUID,
    private val controller: UUID,private val host: UUID,private val token: String,
     private val preparation: LinuxOwnedDirectoryPreparation,private val checks: OwnedCheckCustody,
     private val installFacts: (H1RuntimeFacts,RetentionEffectQualification,NativeRuntimeSafety,CandidateReviewTicketIssuer,
         (H1RuntimeFacts,UUID)->H1RuntimeFacts)->Unit,
     private val observeNativeProcess:(HttpConnectedNativeControl,String)->Boolean,
     private val configuration:RuntimeConfigurationObservation=RuntimeConfigurationObservation {null},
      private val preparationForEpoch:((String)->ConnectedPreparation)?=null,
       private val connectedNative:ConnectedNativeControl=native,
       private val reviewTicketSafety:NativeRuntimeSafety?=null,
       private val reviewReceiverRoot:((CandidateReviewTicket)->Path?)?=null,
       private val reviewReceiverEpoch:((UUID,String)->String?)?=null): AutoCloseable {
    private var engine: ConnectedWorkEngine?=null
    private var closed=false
    /** Run after the explicitly configured in-process native peer is listening. No worker is
     * launched here; original commands/unknown effects are recovered by a fresh canonical scan. */
    @Synchronized fun connectNative() {
        check(!closed)
        if(engine!=null)return // duplicate startup handshake never constructs a second engine
        val access=app.inspectAccess(token)
        require(access.scope==CredentialScope.Controller(controller) && access.projectId==project)
        app.coordinationCapture(token,project) // actual current READ + TASK_DISPATCH, not role labels
        val identity=native.startupIdentity()
        val credential=CredentialVerifier.parse(token)?.use { it.credentialId } ?: error("bounded credential required")
        require(uuid(identity.getValue("hostId"))==host && uuid(identity.getValue("controllerId"))==controller &&
            uuid(identity.getValue("principalId"))==access.principalId && uuid(identity.getValue("credentialId"))==credential)
        val session=identity.getValue("sessionID").string();require(session.matches(Regex("ses_[A-Za-z0-9_-]{1,128}")))
        val epoch=identity.getValue("epoch").string();require(epoch.matches(Regex("[0-9a-f]{64}")))
        // Match the existing pinned native-host executable independently through /proc. A selector
        // from the authenticated peer is not itself a process or profile qualification.
        require(observeNativeProcess(native,epoch)) { "authenticated native host capability unavailable" }
        val areas=(identity.getValue("workRoots") as? JArray)?.values ?: error("actual native areas required")
        require(areas.isNotEmpty() && areas.size<=257)
        areas.forEach { val area=Path.of(it.string()).toRealPath();require(!root.startsWith(area) && !area.startsWith(root)) }
        val execution=UUID.nameUUIDFromBytes("writhelm-native-controller:$controller:$host:$session:$epoch".toByteArray(Charsets.UTF_8))
        val provenance=Model2ControllerExecution(controller,execution,host,session)
        val environment=ControllerProfileEnvironment(project,controller,host,epoch,
            {native.observeHostCapability(epoch)},
             {configuration.observe(epoch)},NativeExecutionProbe {state,subject,purpose->native.executionAdmission(state,project,subject,purpose,epoch)})
        val qualification=ControllerPhaseAdmission(project,environment)
        val reviewTickets=ServiceCandidateReviewTickets(root.resolve("review-tickets"),controller,
            NativeCandidateReviewReceipts(root.resolve("native"),reviewReceiverRoot),reviewTicketSafety?:qualification,epoch,
            reviewReceiverEpoch?.let {lookup->{ticket->lookup(ticket.execution.nativeHostId,epoch)}})
        val profileFacts=CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts)
        val nativeFacts=NativeInitialFacts(NativePreparationFacts(NativeContextFacts(profileFacts,native,epoch,provenance,reviewTickets),native,epoch),native,epoch,reviewTickets)
        val retained=NativeResultRetentionFacts(nativeFacts,native,qualification)
        val resultFacts=NativeResultDiffFacts(retained,NativeResultDiffTransportProof(native,epoch))
        val preparedSources=NativePreparedSourceFacts(resultFacts,native,provenance,epoch)
        val reviewInputs=NativeCandidateReviewInputFacts(preparedSources,NativeCandidateReviewReceipts(root.resolve("native")),native,qualification)
        val boundInputs=NativeDeclaredStartInputFacts(reviewInputs,controller,reviewTickets)
        val sourceInputs=NativeReservationSourceFacts(boundInputs) {state,command,snapshot->
            qualification.reservationInputs(state,command)&&native.reservationSource(snapshot)}
        val inputs=ReservationProofFacts(sourceInputs,DeclaredPrebindingInputVerifier(sourceInputs))
        val selectedPreparation=preparationForEpoch?.invoke(epoch) ?: preparation
        installFacts(qualification.executionFacts(ConnectedRuntimeFacts(inputs,selectedPreparation,connectedNative,
            provenance,checks::observed)),qualification,qualification,
            reviewTickets,{delegate,targetHost->NativePreparedSourceFacts(delegate,native,provenance,epoch,targetHost)})
        engine=ConnectedWorkEngine(app,project,{token},selectedPreparation,connectedNative,LinuxConnectedCustody(root.resolve("engine")))
    }
    @Synchronized fun holds()=engine?.holds.orEmpty()
    @Synchronized override fun close() {
        if(closed)return
        closed=true
        engine?.close()
        configuration.close()
    }
}

/** Explicit local component composition, not a K-RUN launcher/recovery qualification. The owner
 * GUI remains separate. The only retained key used here is a bounded controller credential supplied
 * by trusted client storage, never an owner/project key, model option, route or command-line field. */
internal class LocalH1Runtime private constructor(val app: H1Application,private val http: HttpAdapter,
    private val endpoint: NativeRuntimeEndpoint,private val server: EmbeddedServer<*,*>,
    private val native: HttpConnectedNativeControl,root: Path,project: UUID,
    controller: UUID,host: UUID,token: String,
    preparation: LinuxOwnedDirectoryPreparation,checks: OwnedCheckCustody,
    installFacts: (H1RuntimeFacts)->Unit,
    observeNativeProcess:(HttpConnectedNativeControl,String)->Boolean): AutoCloseable {
    private val connection=LocalH1ControllerConnection(app,native,root,project,controller,host,token,preparation,checks,{facts,_,_,_,_->installFacts(facts)},observeNativeProcess)
    private var closed=false
    @Synchronized fun connectNative()=connection.connectNative()
    @Synchronized fun holds()=connection.holds()
    @Synchronized override fun close() {
        if(closed)return
        closed=true
        connection.close()
        server.stop(0,5000)
        runBlocking { http.mcp.close() }
        endpoint.close();native.close();app.close()
    }
     companion object {
         private fun observedNativeProcess(native:HttpConnectedNativeControl,epoch:String):Boolean =
             native.observeHostCapability(epoch)!=null
        private fun outside(root: Path,area: Path) {
            require(!root.startsWith(area) && !area.startsWith(root)) { "runtime custody overlaps managed data/work area" }
        }
        /** Linux-only protected operational root. Existing insecure ancestry is refused BEFORE
         * creating children, never repaired by chmod. Other platforms have no fallback adapter. */
        private fun directory(path: Path): Path {
            require(System.getProperty("os.name")=="Linux" && path.isAbsolute && path==path.normalize())
            val uid=Files.getAttribute(Path.of("/proc/self"),"unix:uid") as Int
            var current=path.root
            path.forEach { component ->
                current=current.resolve(component)
                if(!Files.exists(current,LinkOption.NOFOLLOW_LINKS))try{Files.createDirectory(current,
                    PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))}
                catch(error:FileAlreadyExistsException){
                    // A concurrent launch — recovery racing a normal start, or two recoveries — can create
                    // this level between the exists-check and the mkdir (the exact measured kill-window of
                    // the ServiceTrace race, 656125f9); the loser must adopt the winner's level, created by
                    // this same code with the same explicit owner-only attribute, instead of dying and
                    // killing the launch. Only a real directory is adoptable; anything else at the path is a
                    // genuine installation defect and still refuses. The per-level owner/mode validation
                    // below re-refuses insecure or foreign levels. No chmod repair, ever.
                    if(!Files.isDirectory(current,LinkOption.NOFOLLOW_LINKS))throw error
                }
                require(Files.isDirectory(current,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(current))
                val owner=Files.getAttribute(current,"unix:uid",LinkOption.NOFOLLOW_LINKS) as Int
                val mode=Files.getAttribute(current,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int
                require(owner in setOf(0,uid) && (mode and 0x12==0 || owner==0 && mode and 0x200!=0))
            }
            val mode=Files.getAttribute(path,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int
            require(Files.getAttribute(path,"unix:uid",LinkOption.NOFOLLOW_LINKS)==uid && mode and 0x3f==0 && path.toRealPath()==path)
            return path
        }
        private fun secretRecord(root: Path,kind: String,key: String): Map<String,JsonValue> {
            require(Files.isDirectory(root,LinkOption.NOFOLLOW_LINKS))
            directory(root)
            val path=root.resolve("$kind-${Digest.of(key.toByteArray(Charsets.UTF_8)).hex}.json")
            require(Files.isRegularFile(path,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(path) && Files.size(path)<=4096)
            require(Files.getAttribute(path,"unix:uid",LinkOption.NOFOLLOW_LINKS)==Files.getAttribute(root,"unix:uid") &&
                Files.getAttribute(path,"unix:nlink",LinkOption.NOFOLLOW_LINKS)==1 &&
                (Files.getAttribute(path,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x3f==0)
            val before=Files.readAttributes(path,java.nio.file.attribute.BasicFileAttributes::class.java,LinkOption.NOFOLLOW_LINKS)
            val bytes=Files.newByteChannel(path,setOf(StandardOpenOption.READ,LinkOption.NOFOLLOW_LINKS)).use { channel ->
                java.nio.channels.Channels.newInputStream(channel).readNBytes(4097)
            }
            val after=Files.readAttributes(path,java.nio.file.attribute.BasicFileAttributes::class.java,LinkOption.NOFOLLOW_LINKS)
            require(bytes.size<=4096 && bytes.size.toLong()==before.size() && before.fileKey()==after.fileKey() &&
                before.size()==after.size() && before.lastModifiedTime()==after.lastModifiedTime())
            return (StrictJson.decode(bytes,JsonLimits(bytes=4096)) as? JObject)?.entries ?: error("protected record unavailable")
        }
        /** Read only exact Node-owned scoped-key/peer records from qualified private custody.
         * No raw key/proof in CLI arguments, configuration exports, canonical Git or work tools. */
        fun openFromNativeCustody(storeDirectory: Path,storeId: UUID,project: UUID,controller: UUID,host: UUID,origin: String,
            nativeOrigin: String,nativeCustodyRoot: Path,credentialId: UUID,operationalRoot: Path,managedWorkAreas: Collection<Path>,
             registrations: List<OwnedPreparationRegistration> = emptyList(),
             observeNativeProcess:(HttpConnectedNativeControl,String)->Boolean=::observedNativeProcess): LocalH1Runtime {
            require(managedWorkAreas.isNotEmpty())
            managedWorkAreas.forEach { outside(nativeCustodyRoot,it.toRealPath()) }
            outside(nativeCustodyRoot,storeDirectory.toRealPath())
            val key=JObject(secretRecord(nativeCustodyRoot,"credential",credentialId.toString())).fields(
                "formatVersion","kind","storeId","projectId","principalId","credentialId","token")
            require(key.getValue("formatVersion").long()==1L && key.getValue("kind").string()=="native-scoped-key-v1" &&
                uuid(key.getValue("storeId"))==storeId && uuid(key.getValue("projectId"))==project && uuid(key.getValue("credentialId"))==credentialId)
             val token=key.getValue("token").string()
            (CredentialVerifier.parse(token) ?: error("protected credential unavailable")).use {
                require(it.storeId==storeId && it.credentialId==credentialId)
            }
            fun proof(name: String): ByteArray {
                val fields=JObject(secretRecord(nativeCustodyRoot,"native-peer",name)).fields("formatVersion","kind","secret")
                require(fields.getValue("formatVersion").long()==1L && fields.getValue("kind").string()=="native-peer-proof-v1")
                val text=fields.getValue("secret").string();require(text.matches(Regex("[A-Za-z0-9_-]{43}")))
                return java.util.Base64.getUrlDecoder().decode(text).also { require(it.size==32 && java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(it)==text) }
            }
             val profilePath=nativeCustodyRoot.resolve("service-work-profile-${Digest.of("current".toByteArray(Charsets.UTF_8)).hex}.json")
             val modelVersion=if(!Files.exists(profilePath,LinkOption.NOFOLLOW_LINKS))2 else {
                 val selected=JObject(secretRecord(nativeCustodyRoot,"service-work-profile","current")).fields("formatVersion","modelVersion")
                 require(selected.getValue("formatVersion").long()==1L && selected.getValue("modelVersion").long()==4L)
                 4 // explicit protected selection; never auto-migrate a legacy store
             }
             val serviceProof=proof("service")
            try {
                val nativeProof=proof("transport")
                try { return open(storeDirectory,storeId,project,controller,host,origin,nativeOrigin,serviceProof,nativeProof,
                     token,operationalRoot,managedWorkAreas,registrations,uuid(key.getValue("principalId")),modelVersion,observeNativeProcess) }
                finally { nativeProof.fill(0) }
            } finally { serviceProof.fill(0) }
        }
        fun open(storeDirectory: Path,storeId: UUID,project: UUID,controller: UUID,host: UUID,origin: String,
            nativeOrigin: String,serviceProof: ByteArray,nativeProof: ByteArray,controllerToken: String,
            operationalRoot: Path,managedWorkAreas: Collection<Path>,registrations: List<OwnedPreparationRegistration> = emptyList(),
             expectedPrincipal: UUID?=null,workModelVersion:Int=2,
             observeNativeProcess:(HttpConnectedNativeControl,String)->Boolean=::observedNativeProcess): LocalH1Runtime {
            val profile=HttpProfile(origin);HttpProfile(nativeOrigin)
            require(managedWorkAreas.isNotEmpty())
            managedWorkAreas.forEach { outside(operationalRoot.toAbsolutePath().normalize(),it.toRealPath()) }
            val root=directory(operationalRoot);outside(root,storeDirectory.toRealPath())
             val facts=java.util.concurrent.atomic.AtomicReference<H1RuntimeFacts?>()
             require(workModelVersion in setOf(2,4))
             val peer=java.util.concurrent.atomic.AtomicReference<HttpConnectedNativeControl?>()
             val app=H1Application.open(storeDirectory,storeId,H1Options(H1RuntimeFacts { state,command ->
                 facts.get()?.capture(state,command) ?: UnavailableH1RuntimeFacts.capture(state,command)
             },workModelVersion=workModelVersion,candidateAssemblyProof={ operation ->
                 if(workModelVersion==4 && facts.get()!=null)peer.get()?.candidateAssemblyProof(operation) else null
             }))
            var native: HttpConnectedNativeControl?=null
            var endpoint: NativeRuntimeEndpoint?=null
            var http: HttpAdapter?=null
            try {
                val access=app.inspectAccess(controllerToken)
                require(access.scope==CredentialScope.Controller(controller) && access.projectId==project &&
                    (expectedPrincipal==null || access.principalId==expectedPrincipal))
                 native=HttpConnectedNativeControl(nativeOrigin,nativeProof)
                 peer.set(native)
                val composition=java.util.concurrent.atomic.AtomicReference<LocalH1Runtime?>()
                endpoint=WrithelmService(app).nativeEndpoint(project,controller,host,serviceProof) {
                    (composition.get() ?: throw ServiceFault("UNAVAILABLE",503)).connectNative()
                }
                http=HttpAdapter(WrithelmService(app),profile,nativeEndpoint=endpoint)
                registrations.forEach { outside(root,it.root.toRealPath()) }
                val preparation=LinuxOwnedDirectoryPreparation(registrations)
                val checks=OwnedCheckCustody(directory(root.resolve("reports")),emptyMap())
                val installed=http
                val uri=java.net.URI(origin)
                val server=embeddedServer(CIO,host=uri.host.removeSurrounding("[","]"),port=uri.port) { installed.install(this) }.start(wait=false)
                return LocalH1Runtime(app,http,endpoint,server,native,root,project,controller,host,controllerToken,
                     preparation,checks,{ facts.set(it) },observeNativeProcess)
                    .also { composition.set(it) }
            } catch(error: Exception) {
                http?.let { runBlocking { it.mcp.close() } };endpoint?.close();native?.close();app.close();throw error
            }
        }
    }
}
