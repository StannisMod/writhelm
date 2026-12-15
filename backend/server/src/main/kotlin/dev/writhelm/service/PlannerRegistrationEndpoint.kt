// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.protectedRuntimeBytes
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.time.Duration
import java.util.Base64
import java.util.UUID

/** Human-interface planner registration (H1-PLANNER-REGISTRATION-001, owner-approved design
 * 2026-12-14). Serves POST /internal/register/v1: binds a chat that lives on the user's own
 * serve to the project's planner. Reached only from interface command paths (palette/slash
 * command, new-chat offer, TUI launch); no writhelm_* tool exposes this route, so no session,
 * worker or subagent can register itself or another chat as the planner. The caller names its
 * own serve's endpoint and password; the control plane independently re-reads that serve with
 * those credentials before writing anything: the session must exist there, be a top-level
 * primary chat (no parent session, not a fork/revert, non-subagent agent mode when the agent
 * is identifiable) and its directory must match the request. Registration reuses the enrollment
 * broker, so the chat receives the same approval-client custody records the paired-serve
 * admission writes, and re-registering the same session in the same project is idempotent.
 * The endpoint also triggers the same controller-runtime activation the paired activate-session
 * used to trigger (B1): the supplied callback runs after enrollment and serve retention, so a
 * successfully registered planner is immediately reachable through the controller runtime.
 * The reply carries no credential material. The serve's credentials are retained protected,
 * keyed by the serve origin, for later control-plane observation of registered serves. */
internal class PlannerRegistrationEndpoint(private val broker:LinuxTestClientEnrollment,
    private val serveCustody:Path,proof:ByteArray,
    private val observe:(origin:String,authorization:String,sessionId:String)->ObservedPlannerSession,
    private val configure:((LinuxTestClientEnrollment.Controller)->JsonValue)?=null):AutoCloseable {
    private val proof=proof.copyOf().also {require(it.size==32)}
    @Volatile private var closed=false
    /** Serve-side observation input for one registration: the session identity read from the
     * caller's own serve, the session agent's mode (null when the serve does not name an agent)
     * and the serve's application version. */
    internal data class ObservedPlannerSession(val session:LinuxTestClientEnrollment.ObservedTestClientSession,
        val agentMode:String?,val serveVersion:String)
    fun accepts(raw:String?):Boolean {
        if(closed || raw==null || !raw.matches(Regex("[A-Za-z0-9_-]{43}")))return false
        val supplied=try {Base64.getUrlDecoder().decode(raw)}catch(_:IllegalArgumentException){return false}
        return try {supplied.size==32 && Base64.getUrlEncoder().withoutPadding().encodeToString(supplied)==raw &&
            java.security.MessageDigest.isEqual(proof,supplied)}finally{supplied.fill(0)}
    }
    fun read(bytes:ByteArray):ServiceReply {
        if(closed)stop("UNAVAILABLE",503)
        val request=StrictJson.decode(bytes,JsonLimits(bytes=8192,stringBytes=4096,collection=16,tokens=128))
        val f=request.fields("formatVersion","serve","session")
        if(f.getValue("formatVersion").long()!=1L)stop("INVALID_INPUT",400)
        val serve=f.getValue("serve").fields("url","password")
        val session=f.getValue("session").fields("id","directory")
        val url=serve.getValue("url").string()
        val password=serve.getValue("password").string()
        val sessionId=session.getValue("id").string()
        val directory=Path.of(session.getValue("directory").string())
        try {HttpProfile(url)}catch(_:Exception){stop("INVALID_INPUT",400)} // same literal-loopback rule as every service channel
        if(password.length !in 1..256 || password.any {it=='\r' || it=='\n'})stop("INVALID_INPUT",400)
        if(!sessionId.matches(Regex("ses_[A-Za-z0-9_-]{1,240}")))stop("INVALID_INPUT",400)
        if(!directory.isAbsolute)stop("INVALID_INPUT",400)
        val canonicalDirectory=try {directory.toRealPath()}catch(_:Exception){stop("INVALID_INPUT",400)}
        val authorization="Basic "+Base64.getEncoder().encodeToString(("opencode:"+password).toByteArray())
        val observed=try {observe(url,authorization,sessionId)}catch(fault:ServiceFault){throw fault}
            catch(_:java.io.IOException){stop("UNAVAILABLE",503)}
            catch(_:Exception){stop("SESSION_UNCONFIRMED",400)}
        if(observed.session.id!=sessionId)stop("SESSION_UNCONFIRMED",400)
        if(observed.session.parentSessionId!=null || observed.session.forked || observed.session.reverted)stop("INVALID_INPUT",400)
        if(observed.agentMode=="subagent")stop("INVALID_INPUT",400)
        if(observed.serveVersion !in setOf("2.2.5","2.4.2"))stop("UNSUPPORTED",400)
        val observedDirectory=try {observed.session.directory.toRealPath()}catch(_:Exception){stop("INVALID_INPUT",400)}
        if(observedDirectory!=canonicalDirectory)stop("INVALID_INPUT",400)
        val controller=broker.enrollObservedSession(observed.session)
        retainServe(url,password,observed.serveVersion,sessionId,canonicalDirectory)
        // Controller-runtime activation the paired activate-session used to trigger (B1 D3):
        // after the shared enrollment and serve retention the registered planner reaches
        // /internal/native/v1 like any admission-born controller, without a paired serve. The
        // activation runs AFTER the serve record is retained, so the controller-runtime
        // configuration already resolves this registration's credentials. A failure fails the
        // registration honestly while every retained record stays in place; re-registration
        // re-runs enrollment and activation idempotently, so the partial state recovers.
        val activation=configure ?: stop("UNAVAILABLE",503)
        try {activation(controller)}
        catch(fault:ServiceFault){throw fault}
        catch(cancel:kotlinx.coroutines.CancellationException){throw cancel}
        catch(_:Exception){stop("UNAVAILABLE",503)}
        return ServiceReply(200,obj("formatVersion" to num(1),"kind" to str("planner-registered"),
            "sessionID" to str(sessionId),"projectId" to uuid(controller.projectId),
            "directory" to str(canonicalDirectory.toString())))
    }
    /** Protected serve-credential retention, keyed by the serve origin. Per-launch desktop
     * serves rotate ports and passwords, so an existing record for the same origin is replaced
     * atomically and the registered-session set is merged; the latest complete record is always
     * the observable one. Crash-left staged files are never promoted or deleted by a later call. */
    private fun retainServe(url:String,password:String,version:String,sessionId:String,projectDirectory:Path) {
        require(serveCustody.isAbsolute && !serveCustody.startsWith(projectDirectory) && !projectDirectory.startsWith(serveCustody))
        Files.createDirectories(serveCustody,PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
        require(Files.isDirectory(serveCustody,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(serveCustody) &&
            (Files.getAttribute(serveCustody,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Int) and 0x3f==0 &&
            Files.getAttribute(serveCustody,"unix:uid",LinkOption.NOFOLLOW_LINKS)==Files.getAttribute(Path.of("/proc/self"),"unix:uid"))
        val name=Digest.of(url.toByteArray(Charsets.UTF_8)).hex
        val file=serveCustody.resolve("$name.serve")
        val sessions=LinkedHashSet<String>()
        if(Files.exists(file,LinkOption.NOFOLLOW_LINKS)) {
            val old=(StrictJson.decode(protectedRuntimeBytes(serveCustody,file,65536)) as? JObject)?.entries
                ?: stop("UNAVAILABLE",503)
            (old.getValue("sessions") as? JArray)?.values?.forEach {value ->if(value is JString)sessions.add(value.string())}
        }
        sessions.add(sessionId);require(sessions.size<=64)
        val record=StrictJson.encode(obj("formatVersion" to num(1),"kind" to str("registered-serve"),
            "url" to str(url),"password" to str(password),"version" to str(version),
            "sessions" to JArray(sessions.map {str(it)})))
        val staged=serveCustody.resolve(".${name}.${UUID.randomUUID()}.installing")
        FileChannel.open(staged,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use { channel ->
            val buffer=ByteBuffer.wrap(record);while(buffer.hasRemaining())channel.write(buffer);channel.force(true)
        }
        try {Files.move(staged,file,StandardCopyOption.REPLACE_EXISTING,StandardCopyOption.ATOMIC_MOVE)}
        catch(_:java.nio.file.AtomicMoveNotSupportedException){Files.deleteIfExists(staged);stop("UNAVAILABLE",503)}
        FileChannel.open(serveCustody,StandardOpenOption.READ).use {it.force(true)}
    }
    override fun close(){closed=true;proof.fill(0)}
}

/** Independent re-read of the caller's own serve with caller-supplied credentials: the same
 * authenticated session projection the paired-serve observer uses (TestClientNativeSessions),
 * plus the session's agent mode and the serve's application version that the registration
 * contract requires. No serve discovery, no redirect following, no model call; authentication
 * material is never returned in replies. */
internal class TestClientPlannerServeReader:AutoCloseable {
    private val client=HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER)
        .connectTimeout(Duration.ofSeconds(5)).build()
    private fun get(origin:String,authorization:String,path:String,directory:java.nio.file.Path?):ByteArray {
        val builder=HttpRequest.newBuilder(URI(origin+path)).timeout(Duration.ofSeconds(8))
            .header("Authorization",authorization)
        if(directory!=null)builder.header("x-opencode-directory",
            URLEncoder.encode(directory.toString(),Charsets.UTF_8).replace("+","%20"))
        val response=client.send(builder.GET().build(),HttpResponse.BodyHandlers.ofInputStream())
        val bytes=response.body().use {it.readNBytes(2*1024*1024+1)}
        if(response.statusCode()!=200 || bytes.size>2*1024*1024)throw ServiceFault("UNAVAILABLE",503)
        return bytes
    }
    fun observe(origin:String,authorization:String,sessionId:String):PlannerRegistrationEndpoint.ObservedPlannerSession {
        val session=try {TestClientNativeSessions(origin,authorization).observe(sessionId)}
            catch(error:java.io.IOException){throw ServiceFault("UNAVAILABLE",503)}
            catch(error:ServiceFault){throw error}
            catch(_:Exception){throw ServiceFault("SESSION_UNCONFIRMED",400)}
        val version=try {
            (StrictJson.decode(get(origin,authorization,"/api/info",null),
                JsonLimits(bytes=65536,stringBytes=16384,collection=64,tokens=4096)) as JObject).entries.getValue("version").string()
        }catch(error:ServiceFault){throw error}catch(_:Exception){throw ServiceFault("UNAVAILABLE",503)}
        val agentMode=if(session.agent==null)null else {
            val data=try {
                (StrictJson.decode(get(origin,authorization,"/api/agent",session.directory),
                    JsonLimits(bytes=2*1024*1024,stringBytes=1024*1024,collection=4096,tokens=100000)) as JObject).entries.getValue("data") as? JArray
            }catch(error:ServiceFault){throw error}catch(_:Exception){throw ServiceFault("UNAVAILABLE",503)}
                ?: throw ServiceFault("SESSION_UNCONFIRMED",400)
            val modes=HashMap<String,String>()
            data.values.forEach {item ->
                if(item is JObject) {
                    val name=item.entries["name"]?.string();val mode=item.entries["mode"]?.string()
                    if(name!=null && mode!=null)modes[name]=mode
                }
            }
            modes[session.agent] ?: throw ServiceFault("SESSION_UNCONFIRMED",400)
        }
        return PlannerRegistrationEndpoint.ObservedPlannerSession(session,agentMode,version)
    }
    override fun close(){client.close()}
}
