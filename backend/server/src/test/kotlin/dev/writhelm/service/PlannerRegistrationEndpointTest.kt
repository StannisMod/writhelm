// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Files
import java.nio.file.Path
import java.security.SecureRandom
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

/** Human-interface planner registration endpoint contract (H1-PLANNER-REGISTRATION-001,
 * owner-approved 2026-12-14). A chat on the caller's own serve is bound to the project's
 * planner only after independent serve-side observation, receives the same approval-client
 * custody records enrollment writes, re-registration of the same session is idempotent, and
 * every non-primary, mismatched or malformed shape is refused. No network is involved: the
 * serve observation is a fixture, exactly like the enrollment broker tests fake theirs. */
class PlannerRegistrationEndpointTest {
    @TempDir lateinit var root:Path

    private fun body(url:String="http://127.0.0.1:18680",password:String="pw-123",
        sessionId:String="ses_register_one",directory:Path,formatVersion:Int=1):ByteArray=
        StrictJson.encode(obj("formatVersion" to num(formatVersion),
            "serve" to obj("url" to str(url),"password" to str(password)),
            "session" to obj("id" to str(sessionId),"directory" to str(directory.toString()))))

    private fun openFixture(work:Path,
        observation:(sessionId:String)->PlannerRegistrationEndpoint.ObservedPlannerSession,
        configure:(LinuxTestClientEnrollment.Controller)->JsonValue={obj()},
        block:(LinuxTestClientEnrollment,PlannerRegistrationEndpoint,Path,ByteArray)->Unit) {
        val git=Path.of("/usr/bin/git").toRealPath()
        val privateRoot=root.resolve("private")
        LinuxTestClientInstance.open(privateRoot.resolve("instance"),
            H1Options(CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts),workModelVersion=4)).use {instance->
            val broker=LinuxTestClientEnrollment(instance.app,privateRoot.resolve("enrollment"),instance.storeId,
                instance.anchorProjectId,instance.ownerToken,LinuxTestClientRepository(git,Digest.of(Files.readAllBytes(git))),
                "http://127.0.0.1:18679") {LinuxTestClientEnrollment.ObservedTestClientSession(it,work,null)}
            val proof=ByteArray(32).also {SecureRandom().nextBytes(it)}
            val endpoint=PlannerRegistrationEndpoint(broker,privateRoot.resolve("registered-serves"),proof,{_,_,id->observation(id)},configure)
            try{block(broker,endpoint,privateRoot,proof)}finally{endpoint.close()}
        }
    }

    private fun registered(reply:ServiceReply):Map<String,JsonValue> {
        assertEquals(200,reply.status)
        val value=assertIs<JObject>(StrictJson.decode(reply.bytes())).entries
        assertEquals("planner-registered",value.getValue("kind").string())
        return value
    }

    private fun projectBody(directory:Path,formatVersion:Int=1):ByteArray=
        StrictJson.encode(obj("formatVersion" to num(formatVersion),"directory" to str(directory.toString())))

    private fun initReply(reply:ServiceReply):Map<String,JsonValue> {
        assertEquals(200,reply.status)
        val value=assertIs<JObject>(StrictJson.decode(reply.bytes())).entries
        assertEquals("project-registered",value.getValue("kind").string())
        return value
    }

    private fun projectStatus(reply:ServiceReply):Map<String,JsonValue> {
        assertEquals(200,reply.status)
        val value=assertIs<JObject>(StrictJson.decode(reply.bytes())).entries
        assertEquals("project-status",value.getValue("kind").string())
        return value
    }

    @Test fun primaryChatBindsToPlannerWithSharedCustodyAndIdempotentReRegistration() {
        val work=Files.createDirectory(root.resolve("source"))
        val configured=mutableListOf<String>()
        openFixture(work,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="build"),"all","2.4.2")},
            configure={binding ->configured.add(requireNotNull(binding.nativeSessionId));obj()}) {_,endpoint,privateRoot,_->
            val first=registered(endpoint.read(body(directory=work)))
            val projectId=first.getValue("projectId").string()
            assertEquals("ses_register_one",first.getValue("sessionID").string())
            assertEquals(work.toRealPath().toString(),first.getValue("directory").string())
            // Same approval-client custody the paired-serve admission writes.
            val hash=Digest.of("ses_register_one".toByteArray(Charsets.UTF_8)).hex
            val target=privateRoot.resolve("enrollment/approval-clients/$hash")
            val binding=assertIs<JObject>(StrictJson.decode(Files.readAllBytes(target.resolve("binding.json")))).entries
            assertEquals("ses_register_one",binding.getValue("sessionId").string())
            assertEquals(projectId,binding.getValue("projectId").string())
            assertEquals(work.toRealPath().toString(),binding.getValue("directory").string())
            assertTrue(Files.isRegularFile(target.resolve("profile.json")))
            // Protected serve-credential retention keyed by the serve origin.
            val serveHash=Digest.of("http://127.0.0.1:18680".toByteArray(Charsets.UTF_8)).hex
            val serveRecord=privateRoot.resolve("registered-serves/$serveHash.serve")
            assertTrue(Files.isRegularFile(serveRecord))
            assertEquals(0,(Files.getAttribute(serveRecord,"unix:mode") as Int) and 0x3f)
            // Re-registration of the same session is idempotent.
            val again=registered(endpoint.read(body(directory=work)))
            assertEquals(projectId,again.getValue("projectId").string())
            // A second chat of the same project shares the same planner identity.
            val second=registered(endpoint.read(body(sessionId="ses_register_two",password="pw-456",directory=work)))
            assertEquals(projectId,second.getValue("projectId").string())
            assertTrue(Files.isRegularFile(privateRoot.resolve(
                "enrollment/approval-clients/${Digest.of("ses_register_two".toByteArray(Charsets.UTF_8)).hex}/binding.json")))
            // Rotated credentials replace the record for the same origin and merge sessions.
            val record=assertIs<JObject>(StrictJson.decode(Files.readAllBytes(serveRecord))).entries
            assertEquals("pw-456",record.getValue("password").string())
            val sessions=assertIs<JArray>(record.getValue("sessions")).values.map {it.string()}.toSet()
            assertContains(sessions,"ses_register_one");assertContains(sessions,"ses_register_two")
            // B1: every registration read triggers the controller-runtime activation with the
            // enrolled controller; the idempotent re-registration re-triggers it (the runtime
            // itself must stay duplicate-free, pinned separately).
            assertEquals(listOf("ses_register_one","ses_register_one","ses_register_two"),configured)
        }
    }

    @Test fun subagentForkRevertAndUnconfirmedChatsAreRefused() {
        val work=Files.createDirectory(root.resolve("source"))
        openFixture(work,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,"ses_parent"),"primary","2.4.2")}) {_,endpoint,_,_ ->
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.read(body(directory=work))}.code)
        }
        openFixture(work,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,forked=true),"primary","2.4.2")}) {_,endpoint,_,_ ->
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.read(body(directory=work))}.code)
        }
        openFixture(work,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,reverted=true),"primary","2.4.2")}) {_,endpoint,_,_ ->
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.read(body(directory=work))}.code)
        }
        // The observation must confirm the exact requested session identity.
        openFixture(work,{_->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession("ses_different",work,null),"all","2.4.2")}) {_,endpoint,_,_ ->
            assertEquals("SESSION_UNCONFIRMED",assertFailsWith<ServiceFault>{endpoint.read(body(directory=work))}.code)
        }
    }

    @Test fun subagentModeAgentIsRefused() {
        val work=Files.createDirectory(root.resolve("source"))
        openFixture(work,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="task"),"subagent","2.4.2")}) {_,endpoint,_,_ ->
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.read(body(directory=work))}.code)
        }
    }

    @Test fun directoryMismatchIsRefused() {
        val work=Files.createDirectory(root.resolve("source"))
        val elsewhere=Files.createDirectory(root.resolve("elsewhere"))
        openFixture(work,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="build"),"all","2.4.2")}) {_,endpoint,_,_ ->
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.read(body(directory=elsewhere))}.code)
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.read(body(directory=root.resolve("missing")))}.code)
        }
    }

    @Test fun unsupportedServeVersionAndMalformedRequestsAreRefused() {
        val work=Files.createDirectory(root.resolve("source"))
        openFixture(work,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="build"),"all","2.3.0")}) {_,endpoint,_,_ ->
            assertEquals("UNSUPPORTED",assertFailsWith<ServiceFault>{endpoint.read(body(directory=work))}.code)
        }
        openFixture(work,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="build"),"all","2.4.2")}) {_,endpoint,_,_ ->
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.read(body(directory=work,formatVersion=2))}.code)
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.read(body(sessionId="not_a_session",directory=work))}.code)
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.read(body(url="http://10.0.0.5:1",directory=work))}.code)
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.read(body(password="pw\n123",directory=work))}.code)
        }
    }

    @Test fun proofChannelAndClosedEndpointBehavior() {
        val work=Files.createDirectory(root.resolve("source"))
        openFixture(work,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="build"),"all","2.4.2")}) {_,endpoint,_,proof ->
            val encoded=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(proof)
            assertTrue(endpoint.accepts(encoded))
            assertFalse(endpoint.accepts(null));assertFalse(endpoint.accepts(""));assertFalse(endpoint.accepts("A".repeat(43)))
            assertFalse(endpoint.accepts(java.util.Base64.getUrlEncoder().withoutPadding()
                .encodeToString(ByteArray(32){(it+1).toByte()})))
            endpoint.close()
            assertEquals("UNAVAILABLE",assertFailsWith<ServiceFault>{endpoint.read(body(directory=work))}.code)
            assertFalse(endpoint.accepts(encoded))
            // The draft-first surfaces refuse the same way once the endpoint is closed.
            assertEquals("UNAVAILABLE",assertFailsWith<ServiceFault>{endpoint.readProjectInit(projectBody(work))}.code)
            assertEquals("UNAVAILABLE",assertFailsWith<ServiceFault>{endpoint.readProjectStatus(projectBody(work))}.code)
            assertEquals("UNAVAILABLE",assertFailsWith<ServiceFault>{endpoint.redeem(body(directory=work))}.code)
        }
    }

    /** Task E2 contract: a project is retained silently, without any session, serve
     * observation or credential retention; re-initialization is idempotent; the read-only
     * status flips from unregistered to the retained project; a later primary session in the
     * same project redeems into the planner with the shared approval-client custody. */
    @Test fun projectInitRegistersEmptyProjectSilentlyAndIdempotently() {
        val work=Files.createDirectory(root.resolve("empty-project"))
        var observations=0
        openFixture(work,{id->observations++;PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="build"),"all","2.4.2")}) {_,endpoint,privateRoot,_ ->
            val before=projectStatus(endpoint.readProjectStatus(projectBody(work)))
            assertFalse(assertIs<JBoolean>(before.getValue("registered")).value)
            assertIs<JNull>(before.getValue("projectId"))
            assertEquals(work.toRealPath().toString(),before.getValue("directory").string())
            val init=initReply(endpoint.readProjectInit(projectBody(work)))
            assertEquals(work.toRealPath().toString(),init.getValue("directory").string())
            assertEquals(0,observations) // project-only registration never observes a serve
            assertTrue(Files.notExists(privateRoot.resolve("registered-serves")))
            // Idempotent re-initialization returns the same project.
            val again=initReply(endpoint.readProjectInit(projectBody(work)))
            assertEquals(init.getValue("projectId").string(),again.getValue("projectId").string())
            assertEquals(0,observations)
            val after=projectStatus(endpoint.readProjectStatus(projectBody(work)))
            assertTrue(assertIs<JBoolean>(after.getValue("registered")).value)
            assertEquals(init.getValue("projectId").string(),after.getValue("projectId").string())
            // The delayed effect: a primary session redeems into the silently retained project.
            val redeemed=registered(endpoint.redeem(body(directory=work)))
            assertEquals(init.getValue("projectId").string(),redeemed.getValue("projectId").string())
            assertEquals(1,observations)
            assertTrue(Files.isRegularFile(privateRoot.resolve(
                "enrollment/approval-clients/${Digest.of("ses_register_one".toByteArray(Charsets.UTF_8)).hex}/binding.json")))
        }
    }

    /** The canonical resolution is the registration one: an empty subdirectory of an existing
     * repository resolves to the repository root, so the interface emptiness check always
     * applies to the directory registration would actually cover. */
    @Test fun projectInitResolvesTheExistingRepositoryRootFromSubdirectories() {
        val git=Path.of("/usr/bin/git").toRealPath()
        LinuxTestClientRepository(git,Digest.of(Files.readAllBytes(git))).prepare(Files.createDirectory(root.resolve("repository")))
        val repoRoot=root.resolve("repository").toRealPath()
        val nested=Files.createDirectories(root.resolve("repository/nested/sub"))
        openFixture(nested,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,nested,null,agent="build"),"all","2.4.2")}) {_,endpoint,_,_ ->
            val init=initReply(endpoint.readProjectInit(projectBody(nested)))
            assertEquals(repoRoot.toString(),init.getValue("directory").string())
            val status=projectStatus(endpoint.readProjectStatus(projectBody(nested)))
            assertTrue(assertIs<JBoolean>(status.getValue("registered")).value)
            assertEquals(repoRoot.toString(),status.getValue("directory").string())
            assertEquals(init.getValue("projectId").string(),status.getValue("projectId").string())
            // A directory with no repository in its ancestors stays itself, unregistered.
            val standalone=Files.createDirectory(root.resolve("standalone"))
            val other=projectStatus(endpoint.readProjectStatus(projectBody(standalone)))
            assertFalse(assertIs<JBoolean>(other.getValue("registered")).value)
            assertIs<JNull>(other.getValue("projectId"))
            assertEquals(standalone.toRealPath().toString(),other.getValue("directory").string())
        }
    }

    /** Task E3 contract: a redemption binds only in an already-retained project, is refused
     * before any serve observation, custody write or activation when it is not, re-runs
     * idempotently, keeps the shared primary-session gate, and never removes the honest
     * interface command's ability to register a project itself (E5). */
    @Test fun redemptionBindsPrimarySessionsInRegisteredProjectsOnly() {
        val registeredDir=Files.createDirectory(root.resolve("registered"))
        val unregisteredDir=Files.createDirectory(root.resolve("unregistered"))
        var observedDirectory=registeredDir;var observations=0;var agentMode="all"
        val configured=mutableListOf<String>()
        openFixture(registeredDir,{id->observations++;PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,observedDirectory,null,agent="build"),agentMode,"2.4.2")},
            configure={binding->configured.add(requireNotNull(binding.nativeSessionId));obj()}) {_,endpoint,privateRoot,_ ->
            observedDirectory=unregisteredDir
            assertEquals("PROJECT_UNREGISTERED",assertFailsWith<ServiceFault>{endpoint.redeem(body(directory=unregisteredDir))}.code)
            assertEquals(0,observations);assertTrue(configured.isEmpty())
            assertTrue(Files.notExists(privateRoot.resolve("registered-serves")))
            assertTrue(Files.notExists(privateRoot.resolve("enrollment/approval-clients")))
            val unregistered=projectStatus(endpoint.readProjectStatus(projectBody(unregisteredDir)))
            assertFalse(assertIs<JBoolean>(unregistered.getValue("registered")).value)
            // The silent interface act retains the project; the redemption is its delayed effect.
            observedDirectory=registeredDir
            val init=initReply(endpoint.readProjectInit(projectBody(registeredDir)))
            val redeemed=registered(endpoint.redeem(body(directory=registeredDir)))
            assertEquals(init.getValue("projectId").string(),redeemed.getValue("projectId").string())
            assertEquals(1,observations);assertEquals(listOf("ses_register_one"),configured)
            assertTrue(Files.isRegularFile(privateRoot.resolve(
                "enrollment/approval-clients/${Digest.of("ses_register_one".toByteArray(Charsets.UTF_8)).hex}/binding.json")))
            assertTrue(Files.isRegularFile(privateRoot.resolve(
                "registered-serves/${Digest.of("http://127.0.0.1:18680".toByteArray(Charsets.UTF_8)).hex}.serve")))
            // Re-redemption of the same session is idempotent and re-triggers activation (B1).
            val again=registered(endpoint.redeem(body(directory=registeredDir)))
            assertEquals(init.getValue("projectId").string(),again.getValue("projectId").string())
            assertEquals(listOf("ses_register_one","ses_register_one"),configured)
            // The shared primary gate refuses subagent redemption exactly like registration.
            agentMode="subagent"
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.redeem(body(sessionId="ses_register_sub",directory=registeredDir))}.code)
            // E5: the honest interface command still registers a project the redemption refused.
            agentMode="all";observedDirectory=unregisteredDir
            val command=registered(endpoint.read(body(sessionId="ses_register_two",directory=unregisteredDir)))
            val after=projectStatus(endpoint.readProjectStatus(projectBody(unregisteredDir)))
            assertTrue(assertIs<JBoolean>(after.getValue("registered")).value)
            assertEquals(command.getValue("projectId").string(),after.getValue("projectId").string())
        }
    }

    /** E-g-7 visibility race (measured live on a scratch 2.4.2 serve): the serve's event
     * stream can announce session.created before that session is readable through
     * /api/session/:id, and a single unreadable pass used to turn the redeem re-read into a
     * permanent SESSION_UNCONFIRMED refusal the watch side never retried. The control plane
     * now re-reads the identical session bounded — three attempts — so a redemption arriving
     * inside the race window still binds, and a session that never becomes visible is
     * refused after exactly the bounded reads. */
    @Test fun redemptionReReadsASessionThatBecomesVisibleLate() {
        val work=Files.createDirectory(root.resolve("source"))
        val serve=com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1",0),0)
        var sessionCalls=0;var neverVisible=false
        fun respond(exchange:com.sun.net.httpserver.HttpExchange,payload:JsonValue) {
            val bytes=StrictJson.encode(payload)
            exchange.sendResponseHeaders(200,bytes.size.toLong());exchange.responseBody.use {it.write(bytes)}
        }
        serve.createContext("/api/session/") {exchange ->
            sessionCalls++
            val id=exchange.requestURI.path.substringAfterLast('/')
            if(neverVisible||sessionCalls<3){exchange.sendResponseHeaders(404,-1);exchange.close()}
            else respond(exchange,obj("data" to obj("id" to str(id),
                "location" to obj("directory" to str(work.toString())),"agent" to str("build"))))
        }
        serve.createContext("/api/info") {exchange ->respond(exchange,obj("version" to str("2.4.2")))}
        serve.createContext("/api/agent") {exchange ->respond(exchange,obj("data" to JArray(listOf(obj("name" to str("build"),"mode" to str("all"))))))}
        serve.start()
        val git=Path.of("/usr/bin/git").toRealPath()
        val privateRoot=root.resolve("private")
        LinuxTestClientInstance.open(privateRoot.resolve("instance"),
            H1Options(CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts),workModelVersion=4)).use {instance->
            val broker=LinuxTestClientEnrollment(instance.app,privateRoot.resolve("enrollment"),instance.storeId,
                instance.anchorProjectId,instance.ownerToken,LinuxTestClientRepository(git,Digest.of(Files.readAllBytes(git))),
                "http://127.0.0.1:18679") {LinuxTestClientEnrollment.ObservedTestClientSession(it,work,null)}
            val proof=ByteArray(32).also {SecureRandom().nextBytes(it)}
            val reader=TestClientPlannerServeReader()
            val endpoint=PlannerRegistrationEndpoint(broker,privateRoot.resolve("registered-serves"),proof,reader::observe,
                {obj()})
            try{
                // The silent interface act retains the project; the redemption is its delayed effect.
                val init=initReply(endpoint.readProjectInit(projectBody(work)))
                val redeemed=registered(endpoint.redeem(body(url="http://127.0.0.1:${serve.address.port}",directory=work)))
                assertEquals(init.getValue("projectId").string(),redeemed.getValue("projectId").string())
                assertEquals(3,sessionCalls,"the bounded re-read closed the visibility race")
                // A session that never becomes visible is refused after exactly the bounded reads.
                neverVisible=true;sessionCalls=0
                assertEquals("SESSION_UNCONFIRMED",assertFailsWith<ServiceFault>{
                    endpoint.redeem(body(url="http://127.0.0.1:${serve.address.port}",sessionId="ses_never_visible",directory=work))}.code)
                assertEquals(3,sessionCalls,"never more than the bounded re-read attempts")
            }finally{endpoint.close();reader.close();serve.stop(0)}
        }
    }

    @Test fun projectOperationsRefuseMalformedDirectories() {
        val work=Files.createDirectory(root.resolve("source"))
        openFixture(work,{id->PlannerRegistrationEndpoint.ObservedPlannerSession(
            LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="build"),"all","2.4.2")}) {_,endpoint,_,_ ->
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.readProjectInit(projectBody(work,formatVersion=2))}.code)
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.readProjectStatus(projectBody(work,formatVersion=2))}.code)
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.readProjectInit(projectBody(root.resolve("missing")))}.code)
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.readProjectStatus(projectBody(root.resolve("missing")))}.code)
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.readProjectInit(projectBody(Path.of("relative/path")))}.code)
            assertEquals("INVALID_INPUT",assertFailsWith<ServiceFault>{endpoint.readProjectStatus(projectBody(Path.of("relative/path")))}.code)
        }
    }

    @Test fun registrationRouteChecksProofAndObservesTheNamedServeOverHttp() {
        val work=Files.createDirectory(root.resolve("source"))
        var agentMode="all";var sessionAgent="build"
        val serve=com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1",0),0)
        var sessionCalls=0;var infoCalls=0;var agentCalls=0
        fun respond(exchange:com.sun.net.httpserver.HttpExchange,payload:JsonValue) {
            val bytes=StrictJson.encode(payload)
            exchange.sendResponseHeaders(200,bytes.size.toLong());exchange.responseBody.use {it.write(bytes)}
        }
        serve.createContext("/api/session/") {exchange ->
            sessionCalls++
            assertEquals("Basic "+java.util.Base64.getEncoder().encodeToString("opencode:pw-123".toByteArray()),
                exchange.requestHeaders.getFirst("Authorization"))
            val id=exchange.requestURI.path.substringAfterLast('/')
            respond(exchange,obj("data" to obj("id" to str(id),"location" to obj("directory" to str(work.toString())),
                "agent" to str(sessionAgent))))
        }
        serve.createContext("/api/info") {exchange ->infoCalls++;respond(exchange,obj("version" to str("2.4.2")))}
        serve.createContext("/api/agent") {exchange ->
            agentCalls++
            assertTrue(exchange.requestHeaders.entries.any {it.key.equals("x-opencode-directory",true) && it.value.isNotEmpty()})
            // Measured live on a stock 2.4.2 desktop serve (H1-PLANNER-REGISTRATION-001,
            // 2026-12-20): /api/agent entries carry BOTH a lowercase id ("build") and a
            // differently-cased display name ("Build"), and the session projection names its
            // agent by the id. The second entry is the 2.2.5-era shape without an id, matched
            // through its name.
            respond(exchange,obj("data" to JArray(listOf(
                obj("id" to str("build"),"name" to str("Build"),"mode" to str(agentMode)),
                obj("name" to str("legacy"),"mode" to str("primary"))))))
        }
        serve.start()
        val git=Path.of("/usr/bin/git").toRealPath()
        val privateRoot=root.resolve("private")
        LinuxTestClientInstance.open(privateRoot.resolve("instance"),
            H1Options(CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts),workModelVersion=4)).use {instance->
            val broker=LinuxTestClientEnrollment(instance.app,privateRoot.resolve("enrollment"),instance.storeId,
                instance.anchorProjectId,instance.ownerToken,LinuxTestClientRepository(git,Digest.of(Files.readAllBytes(git))),
                "http://127.0.0.1:18679") {LinuxTestClientEnrollment.ObservedTestClientSession(it,work,null)}
            val proof=ByteArray(32).also {SecureRandom().nextBytes(it)}
            val encoded=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(proof)
            val reader=TestClientPlannerServeReader()
            val endpoint=PlannerRegistrationEndpoint(broker,privateRoot.resolve("registered-serves"),proof,reader::observe,
                {obj()})
            val port=java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {it.localPort}
            val origin="http://127.0.0.1:$port"
            val adapter=HttpAdapter(WrithelmService(instance.app),HttpProfile(origin),registrationEndpoint=endpoint)
            val server=embeddedServer(CIO,host="127.0.0.1",port=port){adapter.install(this)}.start(wait=false)
            val client=java.net.http.HttpClient.newHttpClient()
            val payload=body(url="http://127.0.0.1:${serve.address.port}",directory=work)
            fun send(bytes:ByteArray=payload,secret:String?=encoded):java.net.http.HttpResponse<String> {
                val request=java.net.http.HttpRequest.newBuilder(java.net.URI("$origin/internal/register/v1"))
                    .header("Content-Type","application/json")
                if(secret!=null)request.header("X-Writhelm-Register-Proof",secret)
                return client.send(request.POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(bytes)).build(),
                    java.net.http.HttpResponse.BodyHandlers.ofString())
            }
            try {
                // Proof is checked before any serve observation or body parsing.
                assertEquals(403,send(secret=null).statusCode());assertEquals(0,sessionCalls)
                assertEquals(403,send(secret=java.util.Base64.getUrlEncoder().withoutPadding()
                    .encodeToString(ByteArray(32){(it+7).toByte()})).statusCode());assertEquals(0,sessionCalls)
                val first=send();assertEquals(200,first.statusCode())
                val reply=assertIs<JObject>(StrictJson.decode(first.body().toByteArray())).entries
                assertEquals("planner-registered",reply.getValue("kind").string())
                assertEquals("ses_register_one",reply.getValue("sessionID").string())
                // The control plane really re-read the named serve with the supplied credentials.
                assertTrue(sessionCalls>=1 && infoCalls>=1 && agentCalls>=1)
                assertEquals(first.body(),send().body()) // re-registration is idempotent
                val hash=Digest.of("ses_register_one".toByteArray(Charsets.UTF_8)).hex
                assertTrue(Files.isRegularFile(privateRoot.resolve("enrollment/approval-clients/$hash/binding.json")))
                assertTrue(Files.isRegularFile(privateRoot.resolve(
                    "registered-serves/${Digest.of("http://127.0.0.1:${serve.address.port}".toByteArray(Charsets.UTF_8)).hex}.serve")))
                val elsewhere=Files.createDirectory(root.resolve("elsewhere"))
                assertEquals(400,send(bytes=body(url="http://127.0.0.1:${serve.address.port}",directory=elsewhere)).statusCode())
                // Both identifiers of one entry key the mode table: the display name (the
                // 2.2.5-era session.agent shape) and the id (the measured 2.4.2 shape), and a
                // name-only entry still matches through its name alone.
                sessionAgent="Build"
                assertEquals(200,send().statusCode())
                sessionAgent="legacy"
                assertEquals(200,send().statusCode())
                sessionAgent="build"
                agentMode="subagent"
                assertEquals(400,send().statusCode())
                endpoint.close()
                assertEquals(403,send().statusCode())
            } finally {
                server.stop(0,5000);runBlocking {adapter.mcp.close()};endpoint.close();reader.close();serve.stop(0)
            }
        }
    }

    /** The draft-first routes are wired through the same proof channel as registration: every
     * route refuses an unproven caller before any body parsing, status is read-only,
     * initialization retains the project, redemption binds a session and is refused for an
     * unregistered directory before the named serve is observed, and a closed endpoint stops
     * answering. */
    @Test fun projectRoutesAreProofGatedAndServeTheDraftFirstOperationsOverHttp() {
        val work=Files.createDirectory(root.resolve("source"))
        val elsewhere=Files.createDirectory(root.resolve("elsewhere"))
        val serve=com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1",0),0)
        var sessionCalls=0
        fun respond(exchange:com.sun.net.httpserver.HttpExchange,payload:JsonValue) {
            val bytes=StrictJson.encode(payload)
            exchange.sendResponseHeaders(200,bytes.size.toLong());exchange.responseBody.use {it.write(bytes)}
        }
        serve.createContext("/api/session/") {exchange ->
            sessionCalls++
            val id=exchange.requestURI.path.substringAfterLast('/')
            respond(exchange,obj("data" to obj("id" to str(id),"location" to obj("directory" to str(work.toString())),
                "agent" to str("build"))))
        }
        serve.createContext("/api/info") {exchange ->respond(exchange,obj("version" to str("2.4.2")))}
        serve.createContext("/api/agent") {exchange ->
            respond(exchange,obj("data" to JArray(listOf(obj("name" to str("build"),"mode" to str("all"))))))
        }
        serve.start()
        val git=Path.of("/usr/bin/git").toRealPath()
        val privateRoot=root.resolve("private")
        LinuxTestClientInstance.open(privateRoot.resolve("instance"),
            H1Options(CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts),workModelVersion=4)).use {instance->
            val broker=LinuxTestClientEnrollment(instance.app,privateRoot.resolve("enrollment"),instance.storeId,
                instance.anchorProjectId,instance.ownerToken,LinuxTestClientRepository(git,Digest.of(Files.readAllBytes(git))),
                "http://127.0.0.1:18679") {LinuxTestClientEnrollment.ObservedTestClientSession(it,work,null)}
            val proof=ByteArray(32).also {SecureRandom().nextBytes(it)}
            val encoded=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(proof)
            val reader=TestClientPlannerServeReader()
            val endpoint=PlannerRegistrationEndpoint(broker,privateRoot.resolve("registered-serves"),proof,reader::observe,
                {obj()})
            val port=java.net.ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1")).use {it.localPort}
            val origin="http://127.0.0.1:$port"
            val adapter=HttpAdapter(WrithelmService(instance.app),HttpProfile(origin),registrationEndpoint=endpoint)
            val server=embeddedServer(CIO,host="127.0.0.1",port=port){adapter.install(this)}.start(wait=false)
            val client=java.net.http.HttpClient.newHttpClient()
            fun post(path:String,bytes:ByteArray,secret:String?=encoded):java.net.http.HttpResponse<String> {
                val request=java.net.http.HttpRequest.newBuilder(java.net.URI("$origin$path"))
                    .header("Content-Type","application/json")
                if(secret!=null)request.header("X-Writhelm-Register-Proof",secret)
                return client.send(request.POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(bytes)).build(),
                    java.net.http.HttpResponse.BodyHandlers.ofString())
            }
            fun reply(response:java.net.http.HttpResponse<String>):Map<String,JsonValue> =
                assertIs<JObject>(StrictJson.decode(response.body().toByteArray())).entries
            val serveOrigin="http://127.0.0.1:${serve.address.port}"
            try {
                // Every draft-first route checks the registration proof before anything else.
                assertEquals(403,post("/internal/project-status/v1",projectBody(work),secret=null).statusCode())
                assertEquals(403,post("/internal/project-init/v1",projectBody(work),secret=null).statusCode())
                assertEquals(403,post("/internal/redeem/v1",body(url=serveOrigin,directory=work),secret=null).statusCode())
                assertEquals(0,sessionCalls)
                // Read-only status: unregistered, then retained by the silent initialization.
                val before=reply(post("/internal/project-status/v1",projectBody(work)))
                assertEquals("project-status",before.getValue("kind").string())
                assertFalse(assertIs<JBoolean>(before.getValue("registered")).value)
                val init=reply(post("/internal/project-init/v1",projectBody(work)))
                assertEquals("project-registered",init.getValue("kind").string())
                val after=reply(post("/internal/project-status/v1",projectBody(work)))
                assertTrue(assertIs<JBoolean>(after.getValue("registered")).value)
                assertEquals(init.getValue("projectId").string(),after.getValue("projectId").string())
                // Redemption binds through the same proof channel with real serve observation.
                val redeemed=reply(post("/internal/redeem/v1",body(url=serveOrigin,directory=work)))
                assertEquals("planner-registered",redeemed.getValue("kind").string())
                assertEquals("ses_register_one",redeemed.getValue("sessionID").string())
                assertTrue(sessionCalls>=1)
                // An unregistered directory is refused before the named serve is observed.
                val observed=sessionCalls
                assertEquals(400,post("/internal/redeem/v1",body(url=serveOrigin,sessionId="ses_elsewhere",directory=elsewhere)).statusCode())
                assertEquals(observed,sessionCalls)
                assertTrue(Files.notExists(privateRoot.resolve(
                    "enrollment/approval-clients/${Digest.of("ses_elsewhere".toByteArray(Charsets.UTF_8)).hex}")))
                // The old registration route keeps its own contract unchanged.
                assertEquals(200,post("/internal/register/v1",body(url=serveOrigin,sessionId="ses_register_two",directory=work)).statusCode())
                endpoint.close()
                assertEquals(403,post("/internal/project-status/v1",projectBody(work)).statusCode())
            } finally {
                server.stop(0,5000);runBlocking {adapter.mcp.close()};endpoint.close();reader.close();serve.stop(0)
            }
        }
    }
}
