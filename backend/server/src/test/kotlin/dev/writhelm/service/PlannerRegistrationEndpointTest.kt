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
        }
    }

    @Test fun registrationRouteChecksProofAndObservesTheNamedServeOverHttp() {
        val work=Files.createDirectory(root.resolve("source"))
        var agentMode="all"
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
                "agent" to str("build"))))
        }
        serve.createContext("/api/info") {exchange ->infoCalls++;respond(exchange,obj("version" to str("2.4.2")))}
        serve.createContext("/api/agent") {exchange ->
            agentCalls++
            assertTrue(exchange.requestHeaders.entries.any {it.key.equals("x-opencode-directory",true) && it.value.isNotEmpty()})
            respond(exchange,obj("data" to JArray(listOf(obj("name" to str("build"),"mode" to str(agentMode))))))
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
                agentMode="subagent"
                assertEquals(400,send().statusCode())
                endpoint.close()
                assertEquals(403,send().statusCode())
            } finally {
                server.stop(0,5000);runBlocking {adapter.mcp.close()};endpoint.close();reader.close();serve.stop(0)
            }
        }
    }
}
