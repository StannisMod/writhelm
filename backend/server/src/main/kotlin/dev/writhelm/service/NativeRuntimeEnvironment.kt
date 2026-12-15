// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import java.net.URI
import java.net.URLEncoder
import java.net.http.*
import java.nio.file.*
import java.security.MessageDigest
import java.time.Duration
import java.util.Base64
import java.util.UUID

internal fun interface RuntimeConfigurationObservation:AutoCloseable {
    fun observe(epoch:String):Digest?
    override fun close() {}
}

/** Same private deployment record consumed by native-runtime.ts. No model-supplied root/agent/pin. */
internal data class PassiveRuntimeLayout(val repository:UUID,val worktreeParent:Path,val git:Path,val gitDigest:Digest,val bytes:ByteArray) {
    companion object {
        fun read(controllerRoot:Path):PassiveRuntimeLayout? {
            val root=controllerRoot.resolve("bootstrap")
            val file=root.resolve("passive-profile-${Digest.of("current".toByteArray()).hex}.json")
            if(!Files.exists(file,LinkOption.NOFOLLOW_LINKS))return null
            val raw=protectedRuntimeBytes(root,file,65536)
            val f=StrictJson.decode(raw).fields("formatVersion","repositoryId","worktreeParent","git","agents")
            require(f.getValue("formatVersion").long()==1L)
            val git=f.getValue("git").fields("path","sha256")
            val agents=f.getValue("agents").fields("executor-v1","reviewer-v1")
            require(agents.values.all {it.string().isNotBlank()})
            val parent=Path.of(f.getValue("worktreeParent").string());val executable=Path.of(git.getValue("path").string())
            require(parent.isAbsolute && parent.toRealPath()==parent && executable.isAbsolute &&
                Files.isDirectory(parent,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(parent) &&
                Files.getAttribute(parent,"unix:uid")==Files.getAttribute(Path.of("/proc/self"),"unix:uid") &&
                (Files.getAttribute(parent,"unix:mode") as Int) and 0x12==0)
            return PassiveRuntimeLayout(uuid(f.getValue("repositoryId")),parent,executable,digest(git.getValue("sha256")),raw)
        }
    }
}

/** One retained registered-serve record (H1-PLANNER-REGISTRATION-001): the protected file the
 * planner-registration endpoint wrote, with its closed-shape fields already validated. The
 * password exists only inside protected reads and observation headers, never in replies,
 * retained dispatches or logs. */
internal class RegisteredServeRecord(val file:Path,val url:String,internal val password:String,
    val version:String,internal val sessions:List<String>)

/** Closed-shape reader of one retained registered-serve record: exactly the fields the
 * planner-registration endpoint writes, the same literal-loopback url, password and version
 * rules the endpoint enforced before retention, and at most 64 registered sessions. Malformed
 * or foreign records fail honestly; no caller may fall back to another credential source. */
internal fun registeredServeRecord(file:Path):RegisteredServeRecord {
    val fields=(StrictJson.decode(protectedRuntimeBytes(file.parent,file,65536)) as JObject).entries
    require(fields.keys==setOf("formatVersion","kind","url","password","version","sessions") &&
        fields.getValue("formatVersion").long()==1L && fields.getValue("kind").string()=="registered-serve")
    val url=fields.getValue("url").string();HttpProfile(url)
    val password=fields.getValue("password").string()
    require(password.length in 1..256 && password.none {it=='\r' || it=='\n'})
    val version=fields.getValue("version").string();require(version in setOf("2.2.5","2.4.2"))
    val sessions=(fields.getValue("sessions") as? JArray)?.values ?: error("Registered serve sessions unavailable")
    require(sessions.size<=64 && sessions.all {it is JString && it.string().matches(Regex("ses_[A-Za-z0-9_-]{1,240}"))})
    return RegisteredServeRecord(file,url,password,version,sessions.map {it.string()})
}

/** Bounded selection of the retained serve record naming one registered session (B1): planner
 * registration retains one protected record per serve origin listing at most 64 sessions, and a
 * relaunching desktop rotates origins, so the NEWEST record naming the session is the most
 * recently confirmed serve. No record naming the session means the controller was born from the
 * paired admission path. The scan is bounded (records are few, at most 128 retained origins);
 * saturation holds honestly instead of silently truncating into a wrong credential source. */
internal fun registeredServeForSession(serveCustody:Path,sessionId:String):RegisteredServeRecord? {
    require(sessionId.matches(Regex("ses_[A-Za-z0-9_-]{1,240}")))
    if(!Files.isDirectory(serveCustody,LinkOption.NOFOLLOW_LINKS))return null
    val records=Files.list(serveCustody).use {stream ->stream.filter {file ->
        val name=file.fileName.toString();name.endsWith(".serve") && !name.startsWith(".")}.toList()}
    require(records.size<=128){"Registered serve custody is unbounded"}
    val ordered=records.sortedWith(compareByDescending<Path> {Files.getLastModifiedTime(it,LinkOption.NOFOLLOW_LINKS)}
        .thenByDescending {it.fileName.toString()})
    for(record in ordered) {
        val serve=registeredServeRecord(record)
        if(serve.sessions.contains(sessionId))return serve
    }
    return null
}

/** Independent service-side observation of actual authenticated native configuration, deployed plugin
 * bytes, system-Git compatibility and storage identity. A catalogue cannot observe itself. This is not evidence that
 * permissions/accounting/compaction/durability BEHAVE correctly: the registered checks supply that.
 * Bodies may contain provider configuration; only their digest leaves this adapter, never raw JSON. */
internal class LinuxNativeRuntimeEnvironment private constructor(private val nativeOrigin:String,
    private val pairedRegistration:Path?,private val serveRecord:RegisteredServeRecord?,
    private val sourceRoot:Path,private val pluginRoot:Path,private val controllerRoot:Path,
    private val pin:PinnedNativeExecutable,private val privateRoot:Path):RuntimeConfigurationObservation {
    /** Paired-installation credential source (unchanged): the native CLI's own registration file,
     * re-read per observation. */
    constructor(nativeOrigin:String,registration:Path,sourceRoot:Path,pluginRoot:Path,controllerRoot:Path,
        pin:PinnedNativeExecutable,privateRoot:Path):this(nativeOrigin,registration,null,sourceRoot,pluginRoot,controllerRoot,pin,privateRoot)
    /** Registered-serve credential source (H1-PLANNER-REGISTRATION-001 B1): the protected .serve
     * record retained by planner registration. The observed origin comes from the record and the
     * executable pin carries the record's validated version; the record is re-read per observation
     * exactly like the paired file, so a replaced record on the same origin is picked up while a
     * rotated (dead) origin keeps failing honestly, never falling back to the paired file. */
    constructor(serve:RegisteredServeRecord,sourceRoot:Path,pluginRoot:Path,controllerRoot:Path,
        executableDigest:Digest,privateRoot:Path):this(serve.url,null,serve,sourceRoot,pluginRoot,controllerRoot,
        PinnedNativeExecutable(serve.version,executableDigest),privateRoot)
    private fun authorization():String {
        val serve=serveRecord
        if(serve!=null) {
            val current=registeredServeRecord(serve.file)
            require(current.url==nativeOrigin)
            return "Basic "+Base64.getEncoder().encodeToString(("opencode:"+current.password).toByteArray())
        }
        val paired=requireNotNull(pairedRegistration)
        val f=(StrictJson.decode(protectedRuntimeBytes(paired.parent,paired,65536)) as JObject).entries
        require(f.getValue("url").string()==nativeOrigin)
        return "Basic "+Base64.getEncoder().encodeToString(("opencode:"+f.getValue("password").string()).toByteArray())
    }
    private val http=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).followRedirects(HttpClient.Redirect.NEVER).build()
    // Trusted startup selects this installed artifact. Recapture must not silently bless changed
    // plugin bytes in the same process merely because they produce another configuration digest.
    private val deployedPlugin=Digest.of(StrictJson.encode(pluginFiles(),2*1024*1024))
    private fun get(path:String,authorization:String):ByteArray {
        val request=HttpRequest.newBuilder(URI(nativeOrigin+path)).timeout(Duration.ofSeconds(5))
            .header("Authorization",authorization).header("x-opencode-directory",URLEncoder.encode(sourceRoot.toString(),Charsets.UTF_8).replace("+","%20")).GET().build()
        val response=http.send(request,HttpResponse.BodyHandlers.ofInputStream())
        val bytes=response.body().use {it.readNBytes(2*1024*1024+1)}
        require(response.statusCode()==200 && bytes.size<=2*1024*1024)
        return bytes
    }
    private fun hash(file:Path,maximum:Long):Digest {
        require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && file.toRealPath()==file && Files.size(file) in 1..maximum)
        val before=Files.readAttributes(file,"unix:dev,ino,size,lastModifiedTime,ctime",LinkOption.NOFOLLOW_LINKS)
        val digest=MessageDigest.getInstance("SHA-256");var total=0L
        Files.newInputStream(file,LinkOption.NOFOLLOW_LINKS).use {input ->
            val buffer=ByteArray(65536)
            while(true){val n=input.read(buffer);if(n<0)break;total+=n;require(total<=maximum);digest.update(buffer,0,n)}
        }
        require(before==Files.readAttributes(file,"unix:dev,ino,size,lastModifiedTime,ctime",LinkOption.NOFOLLOW_LINKS))
        return Digest.parse(digest.digest().joinToString(""){"%02x".format(it)})
    }
    private fun pluginFiles():JsonValue {
        require(pluginRoot.isAbsolute && pluginRoot.toRealPath()==pluginRoot)
        val manifest=pluginRoot.resolve("package.json");require(Files.size(manifest)<=65536)
        val pkg=StrictJson.decode(Files.readAllBytes(manifest)) as JObject
        val relative=(pkg.entries.getValue("exports") as JObject).entries.getValue(".").string()
        require(relative.startsWith("./") && ".." !in relative.split('/'))
        val parent=pluginRoot.resolve(relative).normalize().parent
        require(parent.startsWith(pluginRoot) && parent.toRealPath()==parent)
        val files=mutableListOf(manifest);var size=0L
        Files.walk(parent).use {paths ->paths.forEach {file ->
            require(!Files.isSymbolicLink(file))
            if(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && file.fileName.toString().substringAfterLast('.') in setOf("js","cjs","json"))files.add(file)
            require(files.size<=512)
        }}
        return JArray(files.distinct().sortedBy {it.toString()}.map {file ->
            size+=Files.size(file);require(size<=64L*1024*1024)
            obj("path" to str(pluginRoot.relativize(file).toString()),"sha256" to digest(hash(file,4L*1024*1024)))
        })
    }
    override fun observe(epoch:String):Digest? {return try {
        require(System.getProperty("os.name")=="Linux" && sourceRoot.toRealPath()==sourceRoot)
        HttpProfile(nativeOrigin)
        val layout=PassiveRuntimeLayout.read(controllerRoot) ?: return null
        val git=dev.writhelm.core.store.LinuxSystemGit.observe(layout.git,dev.writhelm.core.store.LinuxSystemGit.Profile.WORKTREE)
        require(listOf(privateRoot,sourceRoot).none {layout.worktreeParent.startsWith(it)||it.startsWith(layout.worktreeParent)})
        val authorization=authorization()
        val info=(StrictJson.decode(get("/api/info",authorization)) as JObject).entries
        require(info.getValue("version").string()==pin.version)
        val config=get("/api/config?location%5Bdirectory%5D="+URLEncoder.encode(sourceRoot.toString(),Charsets.UTF_8),authorization)
        val agents=get("/api/agent",authorization)
        val limits=JsonLimits(bytes=2*1024*1024,stringBytes=1024*1024,collection=65536,tokens=200000)
        require(StrictJson.decode(config,limits) is JArray)
        val agentEnvelope=StrictJson.decode(agents,limits) as JObject
        require(agentEnvelope.entries.getValue("data") is JArray)
        // Raw response digests conservatively invalidate on any effective/source ordering change.
        val gitRoot=sourceRoot.resolve(".git");require(Files.isDirectory(gitRoot,LinkOption.NOFOLLOW_LINKS) && gitRoot.toRealPath()==gitRoot)
        val storage=Files.getFileStore(gitRoot);require(!storage.isReadOnly)
        val checks=AutomaticProjectCheckDeployment(privateRoot.parent.resolve("installation")).observe(sourceRoot,controllerRoot,layout.worktreeParent)
        val explicitCheckFile=controllerRoot.resolve("bootstrap/project-check-profile-${Digest.of("current".toByteArray()).hex}.json")
        val explicitChecks=if(Files.exists(explicitCheckFile,LinkOption.NOFOLLOW_LINKS))Digest.of(protectedRuntimeBytes(explicitCheckFile.parent,explicitCheckFile,1024*1024)) else null
        require(checks==null || explicitChecks==null)
        val currentPlugin=pluginFiles();require(Digest.of(StrictJson.encode(currentPlugin,2*1024*1024))==deployedPlugin)
        val observed=obj("formatVersion" to num(1),"configuration" to digest(Digest.of(config)),"agents" to digest(Digest.of(agents)),
            "projectChecks" to ((checks?:explicitChecks)?.let(::digest) ?: JNull),
            "deployment" to digest(Digest.of(layout.bytes)),"plugin" to currentPlugin,"repositoryId" to uuid(layout.repository),
            "git" to obj("path" to str(layout.git.toString()),"compatibility" to str(git.profile)),
            "source" to str(sourceRoot.toString()),"sourceIdentity" to str(Files.readAttributes(gitRoot,java.nio.file.attribute.BasicFileAttributes::class.java).fileKey().toString()),
            "worktreeParent" to str(layout.worktreeParent.toString()),"worktreeIdentity" to str(Files.readAttributes(layout.worktreeParent,java.nio.file.attribute.BasicFileAttributes::class.java).fileKey().toString()),
            "storageName" to str(storage.name()),"storageType" to str(storage.type()))
        val after=(StrictJson.decode(get("/api/info",authorization)) as JObject).entries
        require(after.getValue("version").string()==pin.version)
        Digest.of(StrictJson.encode(observed,2*1024*1024))
    }catch(_:Exception){null}}
    override fun close(){http.close()}
}
