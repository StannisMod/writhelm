// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.AppFixture
import dev.writhelm.core.app.ownerToken
import dev.writhelm.core.app.planner
import dev.writhelm.core.app.plannerKey
import dev.writhelm.core.app.plannerToken
import dev.writhelm.core.app.project
import dev.writhelm.core.app.readerToken
import dev.writhelm.core.app.revision
import dev.writhelm.core.app.storeId
import dev.writhelm.core.auth.AuthPayload
import dev.writhelm.core.auth.CredentialVerifier
import dev.writhelm.core.codec.*
import dev.writhelm.core.store.CommandResult
import dev.writhelm.core.store.LogicalOutcome
import io.ktor.client.plugins.sse.SSE
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.modelcontextprotocol.kotlin.sdk.client.Client
import io.modelcontextprotocol.kotlin.sdk.client.StreamableHttpClientTransport
import io.modelcontextprotocol.kotlin.sdk.types.*
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.util.UUID
import kotlin.test.*

/** Real MCP protocol pins over the /mcp HTTP transport: the official Kotlin SDK client exercises
 * the positive tool surface, and hand-built JSON-RPC messages exercise the lifecycle/refusal
 * rules the SDK never sends. Negative cases check the exact HTTP status, unchanged authoritative
 * store state, and absence of the bearer secret from every response body. The server binds
 * loopback port 0 only; the actual port comes from the engine connectors. */
@Timeout(60)
class McpProtocolContractPinTest {
    @Test fun realSdkClientPublishesReadsAndFiltersToolsByCurrentCapability()=McpPinServer().use { s ->
        val proposed=revision(30)
        s.f.propose(proposed)
        val secret=plannerToken.substringAfterLast('.')
        val plannerHttp=io.ktor.client.HttpClient(io.ktor.client.engine.cio.CIO) { install(SSE) }
        val readerHttp=io.ktor.client.HttpClient(io.ktor.client.engine.cio.CIO) { install(SSE) }
        val plannerSdk=Client(Implementation("k4-planner-client","1"))
        val readerSdk=Client(Implementation("k4-reader-client","1"))
        val plannerTransport=StreamableHttpClientTransport(plannerHttp,s.origin+"/mcp") {
            headers.append("Authorization","Bearer $plannerToken")
        }.apply { protocolVersion="2025-11-25" }
        val readerTransport=StreamableHttpClientTransport(readerHttp,s.origin+"/mcp") {
            headers.append("Authorization","Bearer $readerToken")
        }.apply { protocolVersion="2025-11-25" }
        runBlocking {
            try {
                plannerSdk.connect(plannerTransport)
                assertEquals(setOf("writhelm_read","writhelm_command"),plannerSdk.listTools().tools.map { it.name }.toSet())
                val readArguments=WireJson.json.parseToJsonElement(
                    """{"read":${readEnvelope("read_revision",obj("revisionKey" to revisionKey(proposed.key),"revisionDigest" to digest(proposed.digest)))}}""").jsonObject
                val read=plannerSdk.callTool(CallToolRequest(CallToolRequestParams(name="writhelm_read",arguments=readArguments)))
                assertEquals(false,read.isError)
                assertEquals(proposed.content.text(),read.structuredContent!!.getValue("data").jsonObject.getValue("body").jsonPrimitive.content)
                // The compatibility text copy must agree with structuredContent byte-for-byte.
                val text=read.content.filterIsInstance<TextContent>().single().text
                assertEquals(read.structuredContent,WireJson.json.parseToJsonElement(text) as JsonElement?)
                assertFalse(text.contains(secret))
                val command=CommandCodec().encode(CoreCommand(UUID.randomUUID(),project,CommandPayload.Propose(revision(31)))).decodeToString()
                val commandArguments=WireJson.json.parseToJsonElement("""{"command":$command}""").jsonObject
                val published=plannerSdk.callTool(CallToolRequest(CallToolRequestParams(name="writhelm_command",arguments=commandArguments)))
                assertEquals(false,published.isError)
                assertEquals(false,published.structuredContent!!.getValue("commandReplayed").jsonPrimitive.boolean)
                val replayed=plannerSdk.callTool(CallToolRequest(CallToolRequestParams(name="writhelm_command",arguments=commandArguments)))
                assertEquals(false,replayed.isError)
                assertEquals(true,replayed.structuredContent!!.getValue("commandReplayed").jsonPrimitive.boolean)
                // Tool listing is filtered by the CURRENT usable capabilities of each principal.
                readerSdk.connect(readerTransport)
                assertEquals(setOf("writhelm_read"),readerSdk.listTools().tools.map { it.name }.toSet())
                plannerTransport.terminateSession()
                readerTransport.terminateSession()
                val state=McpPinState(s.f)
                assertEquals(2,state.revisions)
                assertEquals(0,state.requests)
                assertEquals(0,state.resolutions)
            } finally {
                plannerSdk.close()
                readerSdk.close()
                plannerHttp.close()
                readerHttp.close()
            }
        }
    }
    @Test fun initializeVersionHeadersAndSessionBindingAreEnforcedOverRealHttp()=McpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val before=McpPinState(s.f)
        val init=s.mcp(initializeRequest())
        assertEquals(200,init.statusCode(),init.body())
        assertTrue(init.body().contains("2025-11-25"))
        val session=init.headers().firstValue("Mcp-Session-Id").orElseThrow()
        // A tool request before the initialized notification is a protocol error, not a dispatch.
        val early=s.mcp("""{"jsonrpc":"2.0","id":1,"method":"tools/list"}""",sessionId=session,version="2025-11-25")
        assertEquals(200,early.statusCode())
        assertTrue(early.body().contains("-32600"),early.body())
        val ready=s.mcp(initializedNotification(),sessionId=session,version="2025-11-25")
        assertEquals(202,ready.statusCode())
        assertEquals("",ready.body())
        val listed=s.mcp("""{"jsonrpc":"2.0","id":2,"method":"tools/list"}""",sessionId=session,version="2025-11-25")
        assertEquals(200,listed.statusCode())
        assertTrue(listed.body().contains("writhelm_read"),listed.body())
        // Reuse of a typed RPC id never dispatches a second business operation.
        val reused=s.mcp("""{"jsonrpc":"2.0","id":2,"method":"tools/list"}""",sessionId=session,version="2025-11-25")
        assertEquals(200,reused.statusCode())
        assertTrue(reused.body().contains("-32600"),reused.body())
        val wrongVersion=s.mcp("""{"jsonrpc":"2.0","id":3,"method":"tools/list"}""",sessionId=session,version="2025-06-18")
        assertEquals(400,wrongVersion.statusCode())
        val missingVersion=s.mcp("""{"jsonrpc":"2.0","id":3,"method":"tools/list"}""",sessionId=session)
        assertEquals(400,missingVersion.statusCode())
        val unknownSession=s.mcp("""{"jsonrpc":"2.0","id":3,"method":"tools/list"}""",sessionId="11111111-1111-1111-1111-111111111111",version="2025-11-25")
        assertEquals(404,unknownSession.statusCode())
        // initialize must not carry a session header.
        val initializeWithSession=s.mcp(initializeRequest(),sessionId=session)
        assertEquals(400,initializeWithSession.statusCode())
        // Requesting an older version still negotiates the one supported version.
        val older=s.mcp(initializeRequest("2025-03-26"))
        assertEquals(200,older.statusCode(),older.body())
        assertTrue(older.body().contains("2025-11-25"),older.body())
        val negotiated=older.headers().firstValue("Mcp-Session-Id").orElseThrow()
        val readySecond=s.mcp(initializedNotification(),sessionId=negotiated,version="2025-11-25")
        assertEquals(202,readySecond.statusCode())
        // The session is bound to principal/project: the owner token cannot reuse it.
        val ownerOnPlannerSession=s.mcp("""{"jsonrpc":"2.0","id":5,"method":"tools/list"}""",token=ownerToken,sessionId=negotiated,version="2025-11-25")
        assertEquals(403,ownerOnPlannerSession.statusCode())
        assertTrue(ownerOnPlannerSession.body().contains("\"code\":\"FORBIDDEN\""),ownerOnPlannerSession.body())
        // DELETE ends only the protocol session; the same id afterwards is 404.
        assertEquals(204,s.endSession(plannerToken,negotiated).statusCode())
        val afterDelete=s.mcp("""{"jsonrpc":"2.0","id":6,"method":"tools/list"}""",sessionId=negotiated,version="2025-11-25")
        assertEquals(404,afterDelete.statusCode())
        // Malformed JSON is a protocol parse error with HTTP 200, not a transport fault.
        val malformed=s.mcp("{")
        assertEquals(200,malformed.statusCode())
        assertTrue(malformed.body().contains("-32700"),malformed.body())
        // An envelope that is not JSON-RPC 2.0 is refused without any session effect.
        val notJsonRpc=s.mcp("""{"jsonrpc":"1.0","id":7,"method":"ping"}""",sessionId=session,version="2025-11-25")
        assertEquals(200,notJsonRpc.statusCode())
        assertTrue(notJsonRpc.body().contains("-32600"),notJsonRpc.body())
        val responses=listOf(init,early,ready,listed,reused,wrongVersion,missingVersion,unknownSession,
            initializeWithSession,older,readySecond,ownerOnPlannerSession,afterDelete,malformed,notJsonRpc)
        responses.forEach { assertFalse(it.body().contains(secret)) }
        before.assertUnchanged(McpPinState(s.f))
    }
    @Test fun notificationsAreAcceptedWithoutBodyAndNeverExecuteTools()=McpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val before=McpPinState(s.f)
        val init=s.mcp(initializeRequest())
        assertEquals(200,init.statusCode(),init.body())
        val session=init.headers().firstValue("Mcp-Session-Id").orElseThrow()
        val ready=s.mcp(initializedNotification(),sessionId=session,version="2025-11-25")
        assertEquals(202,ready.statusCode())
        assertEquals("",ready.body())
        // A cancellation notification carries untrusted text: accepted, no body, no state effect.
        val cancelled=s.mcp("""{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":123,"reason":"SECRET_REASON_MARKER_XYZ"}}""",
            sessionId=session,version="2025-11-25")
        assertEquals(202,cancelled.statusCode())
        assertEquals("",cancelled.body())
        val command=CommandCodec().encode(CoreCommand(UUID.randomUUID(),project,CommandPayload.Propose(revision(30)))).decodeToString()
        // A mutation disguised as a notification cannot execute a tool command.
        val disguised=s.mcp("""{"jsonrpc":"2.0","method":"tools/call","params":{"name":"writhelm_command","arguments":{"command":$command}}}""",
            sessionId=session,version="2025-11-25")
        assertEquals(202,disguised.statusCode())
        assertEquals("",disguised.body())
        before.assertUnchanged(McpPinState(s.f))
        // The identical envelope as a real request does publish exactly once.
        val real=s.mcp("""{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"writhelm_command","arguments":{"command":$command}}}""",
            sessionId=session,version="2025-11-25")
        assertEquals(200,real.statusCode(),real.body())
        assertTrue(real.body().contains("\"isError\":false"),real.body())
        assertTrue(real.body().contains("\"commandReplayed\":false"),real.body())
        val after=McpPinState(s.f)
        assertEquals(before.revisions+1,after.revisions)
        assertEquals(before.requests,after.requests)
        assertEquals(before.resolutions,after.resolutions)
        // The untrusted reason never surfaces in any later response.
        val listed=s.mcp("""{"jsonrpc":"2.0","id":10,"method":"tools/list"}""",sessionId=session,version="2025-11-25")
        assertEquals(200,listed.statusCode())
        assertFalse(listed.body().contains("SECRET_REASON_MARKER_XYZ"))
        listOf(cancelled,disguised,real,listed).forEach { response ->
            assertFalse(response.body().contains("SECRET_REASON_MARKER_XYZ"))
            assertFalse(response.body().contains(secret))
        }
    }
    @Test fun toolDomainFailuresAreIsErrorWhileProtocolFailuresAreJsonRpcErrors()=McpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val before=McpPinState(s.f)
        val init=s.mcp(initializeRequest())
        assertEquals(200,init.statusCode(),init.body())
        val session=init.headers().firstValue("Mcp-Session-Id").orElseThrow()
        val ready=s.mcp(initializedNotification(),sessionId=session,version="2025-11-25")
        assertEquals(202,ready.statusCode())
        // The outer envelope must preserve the 1.0 number token until strict domain decoding.
        val valid=CommandCodec().encode(CoreCommand(UUID.randomUUID(),project,CommandPayload.Propose(revision(30)))).decodeToString()
        val invalid=valid.replace("\"formatVersion\":1","\"formatVersion\":1.0")
        val refused=s.mcp("""{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"writhelm_command","arguments":{"command":$invalid}}}""",
            sessionId=session,version="2025-11-25")
        assertEquals(200,refused.statusCode(),refused.body())
        assertTrue(refused.body().contains("\"isError\":true"),refused.body())
        assertTrue(refused.body().contains("INVALID_INPUT"),refused.body())
        assertTrue(refused.body().contains("\"result\""),refused.body())
        // An unknown envelope method is a JSON-RPC error, never an approval or default fallback.
        val unknownMethod=s.mcp("""{"jsonrpc":"2.0","id":12,"method":"bogus/method"}""",sessionId=session,version="2025-11-25")
        assertEquals(200,unknownMethod.statusCode())
        assertTrue(unknownMethod.body().contains("-32601"),unknownMethod.body())
        // An unknown tool name follows the pinned SDK rule: a tool-level failure result.
        val unknownTool=s.mcp("""{"jsonrpc":"2.0","id":15,"method":"tools/call","params":{"name":"writhelm_bogus","arguments":{"read":$anyReadEnvelope}}}""",
            sessionId=session,version="2025-11-25")
        assertEquals(200,unknownTool.statusCode(),unknownTool.body())
        assertTrue(unknownTool.body().contains("\"isError\":true"),unknownTool.body())
        assertTrue(unknownTool.body().contains("\"result\""),unknownTool.body())
        // Arguments beyond the closed tool schema are a tool failure, not a dispatch.
        val extraArgument=s.mcp("""{"jsonrpc":"2.0","id":13,"method":"tools/call","params":{"name":"writhelm_read","arguments":{"read":$anyReadEnvelope,"extra":1}}}""",
            sessionId=session,version="2025-11-25")
        assertEquals(200,extraArgument.statusCode(),extraArgument.body())
        assertTrue(extraArgument.body().contains("\"isError\":true"),extraArgument.body())
        assertTrue(extraArgument.body().contains("INVALID_INPUT"),extraArgument.body())
        before.assertUnchanged(McpPinState(s.f))
        // Positive control: the exact envelope with the integer token publishes once.
        val accepted=s.mcp("""{"jsonrpc":"2.0","id":14,"method":"tools/call","params":{"name":"writhelm_command","arguments":{"command":$valid}}}""",
            sessionId=session,version="2025-11-25")
        assertEquals(200,accepted.statusCode(),accepted.body())
        assertTrue(accepted.body().contains("\"isError\":false"),accepted.body())
        assertTrue(accepted.body().contains("\"commandReplayed\":false"),accepted.body())
        assertEquals(before.revisions+1,McpPinState(s.f).revisions)
        listOf(refused,unknownMethod,unknownTool,extraArgument,accepted).forEach { assertFalse(it.body().contains(secret)) }
    }
    @Test fun sessionCountBoundRefusesExplicitlyAndAFreedSlotAcceptsNewSessions()=McpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val before=McpPinState(s.f)
        val sessions=mutableListOf<String>()
        repeat(8) {
            val opened=s.mcp(initializeRequest())
            assertEquals(200,opened.statusCode(),opened.body())
            sessions+=opened.headers().firstValue("Mcp-Session-Id").orElseThrow()
        }
        assertEquals(8,sessions.toSet().size)
        val refused=s.mcp(initializeRequest())
        assertEquals(503,refused.statusCode())
        assertTrue(refused.body().contains("UNAVAILABLE"),refused.body())
        // Ending one session frees exactly one slot for a new initialize.
        assertEquals(204,s.endSession(plannerToken,sessions.first()).statusCode())
        val reopened=s.mcp(initializeRequest())
        assertEquals(200,reopened.statusCode(),reopened.body())
        // Protocol sessions are disposable state: the store never moved.
        before.assertUnchanged(McpPinState(s.f))
        assertFalse(refused.body().contains(secret))
    }

    @Test fun sessionLifetimeBoundExpiresAt300SecondsAndReleasesSlotExplicitly()=AppFixture().use { f ->
        var nowMs=0L
        val mcp=McpAdapter(WrithelmService(f.app),now={nowMs})
        try {
            runBlocking {
                val stateBefore=McpPinState(f)
                val init=mcp.post(plannerToken,null,null,initializeRequest().toByteArray())
                assertEquals(200,init.status);val sid=checkNotNull(init.sessionId)
                assertEquals(202,mcp.post(plannerToken,sid,"2025-11-25",initializedNotification().toByteArray()).status)
                // Positive control: at born+299_999 ms the session still serves a request.
                nowMs=299_999L
                val alive=mcp.post(plannerToken,sid,"2025-11-25","""{"jsonrpc":"2.0","id":"alive-1","method":"ping"}""".toByteArray())
                assertEquals(200,alive.status)
                // At exactly born+300_000 ms the bounded lifetime is exceeded: explicit 404 end and slot release.
                nowMs=300_000L
                val expired=runCatching { mcp.post(plannerToken,sid,"2025-11-25",
                    """{"jsonrpc":"2.0","id":"after-expiry","method":"ping"}""".toByteArray()) }.exceptionOrNull()
                assertIs<ServiceFault>(expired);assertEquals(404,expired.status)
                val expiredAgain=runCatching { mcp.delete(plannerToken,sid,"2025-11-25") }.exceptionOrNull()
                assertIs<ServiceFault>(expiredAgain)
                assertEquals(404,expiredAgain.status,"expired session must already be removed from the live session table")
                val freshIds=(1..8).map {
                    val r=mcp.post(plannerToken,null,null,initializeRequest().toByteArray())
                    assertEquals(200,r.status);checkNotNull(r.sessionId)
                }
                assertEquals(8,freshIds.toSet().size);assertTrue(sid !in freshIds)
                stateBefore.assertUnchanged(McpPinState(f))
            }
        } finally { runBlocking { mcp.close() } }
    }

    @Test fun sessionRpcIdHistoryBoundEndsSessionAt256IdsAndAllowsReinitialize()=AppFixture().use { f ->
        val mcp=McpAdapter(WrithelmService(f.app))
        try {
            runBlocking {
                val stateBefore=McpPinState(f)
                suspend fun initSession():String {
                    val r=mcp.post(plannerToken,null,null,initializeRequest().toByteArray())
                    assertEquals(200,r.status);return checkNotNull(r.sessionId)
                }
                val sid=initSession()
                assertEquals(202,mcp.post(plannerToken,sid,"2025-11-25",initializedNotification().toByteArray()).status)
                // "s:init" plus "n:2".."n:256" = exactly 256 distinct recorded IDs: all accepted.
                for(i in 2..256) {
                    val r=mcp.post(plannerToken,sid,"2025-11-25","""{"jsonrpc":"2.0","id":$i,"method":"ping"}""".toByteArray())
                    assertEquals(200,r.status,"request #$i within the 256-ID bound must succeed")
                }
                // Replay of an already-recorded ID is refused as -32600 without prematurely ending the session.
                val replay=mcp.post(plannerToken,sid,"2025-11-25","""{"jsonrpc":"2.0","id":2,"method":"ping"}""".toByteArray())
                assertEquals(200,replay.status)
                assertTrue(replay.body.decodeToString().contains("-32600"),replay.body.decodeToString())
                // The 257th distinct ID crosses the bound: session explicitly ended with 404 NOT_FOUND and removed.
                val overflow=runCatching { mcp.post(plannerToken,sid,"2025-11-25",
                    """{"jsonrpc":"2.0","id":257,"method":"ping"}""".toByteArray()) }.exceptionOrNull()
                assertIs<ServiceFault>(overflow);assertEquals(404,overflow.status)
                val gone=runCatching { mcp.delete(plannerToken,sid,"2025-11-25") }.exceptionOrNull()
                assertIs<ServiceFault>(gone)
                assertEquals(404,gone.status,"overflowed session must no longer exist for DELETE")
                // Explicit reinitialize creates a clean replacement session that serves requests normally.
                val replacement=initSession()
                assertTrue(replacement!=sid)
                assertEquals(202,mcp.post(plannerToken,replacement,"2025-11-25",initializedNotification().toByteArray()).status)
                val ok=mcp.post(plannerToken,replacement,"2025-11-25","""{"jsonrpc":"2.0","id":1,"method":"ping"}""".toByteArray())
                assertEquals(200,ok.status)
                stateBefore.assertUnchanged(McpPinState(f))
            }
        } finally { runBlocking { mcp.close() } }
    }
    @Test fun initializeCapabilitySurfaceAndClientMetadataNonDereferenceArePinned() {
        val canary=ServerSocket(0,1,InetAddress.getByName("127.0.0.1"))
        try {
            // Positive control: canary listener is reachable; any URL/icon dereference would connect here.
            Socket(InetAddress.getByName("127.0.0.1"),canary.localPort).use { canary.accept().close() }
            canary.soTimeout=400
            McpPinServer().use { s ->
                val before=McpPinState(s.f)
                val url="http://127.0.0.1:${canary.localPort}"
                val initBody=StrictJson.encode(obj("jsonrpc" to str("2.0"),"id" to str("init-cap"),"method" to str("initialize"),
                    "params" to obj("protocolVersion" to str("2025-11-25"),"capabilities" to obj(),
                        "clientInfo" to obj("name" to str(url+"/client"),"version" to str("1"),
                            "websiteUrl" to str(url+"/site"),"icons" to JArray(listOf(obj("src" to str("$url/icon.png"),"mimeType" to str("image/png"))))),
                        "_meta" to obj("iconUrl" to str("$url/meta.png"),"links" to JArray(listOf(str(url+"/u"))))))).decodeToString()
                val init=s.mcp(initBody)
                assertEquals(200,init.statusCode(),init.body())
                assertTrue(init.headers().firstValue("Content-Type").orElse("").startsWith("application/json"),init.headers().toString())
                // No fabricated OAuth discovery/metadata endpoints (explicit static-token profile, not OAuth 2.1 flow).
                for(p in listOf("/.well-known/oauth-authorization-server","/.well-known/oauth-protected-resource")) {
                    val req=HttpRequest.newBuilder(URI(s.origin+p)).header("Authorization","Bearer $plannerToken").GET().build()
                    val resp=java.net.http.HttpClient.newHttpClient().send(req,HttpResponse.BodyHandlers.ofString())
                    assertEquals(404,resp.statusCode(),"$p must not be fabricated: ${resp.body()}")
                }
                val root=WireJson.json.parseToJsonElement(init.body()).jsonObject
                val result=root.getValue("result").jsonObject
                assertEquals("2025-11-25",result.getValue("protocolVersion").jsonPrimitive.content)
                val caps=result.getValue("capabilities").jsonObject
                assertEquals(false,caps.getValue("tools").jsonObject.getValue("listChanged").jsonPrimitive.boolean,caps.toString())
                for(k in listOf("tasks","resources","prompts","logging","completions","experimental"))
                    assertTrue(caps[k]==null || caps[k]==JsonNull,"capability $k must not be advertised: $caps")
                val ext=caps["extensions"]
                assertTrue(ext==null || ext==JsonNull || (ext is JsonObject && ext.isEmpty()),"no extension capability surface: $caps")
                val session=init.headers().firstValue("Mcp-Session-Id").orElseThrow()
                assertEquals(202,s.mcp(initializedNotification(),sessionId=session,version="2025-11-25").statusCode())
                val listed=s.mcp("""{"jsonrpc":"2.0","id":1,"method":"tools/list"}""",sessionId=session,version="2025-11-25")
                assertEquals(200,listed.statusCode(),listed.body())
                assertTrue(listed.body().contains("writhelm_read") && listed.body().contains("writhelm_command"),listed.body())
                // Canary listener received zero connections during initialize/handshake/tools-list.
                assertFailsWith<SocketTimeoutException> { canary.accept().close() }
                before.assertUnchanged(McpPinState(s.f))
            }
        } finally { canary.close() }
    }
    @Test fun rotationPreservesSessionForNewCredentialAndDeniesOldKeyOverRealHttp()=McpPinServer().use { s ->
        val init=s.mcp(initializeRequest())
        assertEquals(200,init.statusCode(),init.body())
        val session=init.headers().firstValue("Mcp-Session-Id").orElseThrow()
        assertEquals(202,s.mcp(initializedNotification(),sessionId=session,version="2025-11-25").statusCode())
        // Rotate planner credential in the real store via owner MANAGE authority (same principal/project/scope).
        val newCredId=UUID.randomUUID();val newSecret=ByteArray(32){(it+50).toByte()}
        val rot=s.f.auth(AuthPayload.RotateCredential(plannerKey,0L,newCredId,
            CredentialVerifier.digest(storeId,project,planner,newCredId,newSecret)),ownerToken)
        assertIs<LogicalOutcome.Success>(assertIs<CommandResult.Settled>(rot).receipt.outcome)
        val newToken=CredentialVerifier.token(storeId,newCredId,newSecret)

        // Old key is denied (401) and that refusal does not tear down the protocol session.
        val oldOnSession=s.mcp("""{"jsonrpc":"2.0","id":2,"method":"tools/list"}""",token=plannerToken,sessionId=session,version="2025-11-25")
        assertEquals(401,oldOnSession.statusCode(),oldOnSession.body())
        // New active credential of the SAME principal/project uses the SAME session without reinitialize.
        val listed=s.mcp("""{"jsonrpc":"2.0","id":3,"method":"tools/list"}""",token=newToken,sessionId=session,version="2025-11-25")
        assertEquals(200,listed.statusCode(),listed.body())
        assertTrue(listed.body().contains("writhelm_command"),listed.body())
        // Domain call uses the current new credential, not a cached initial token.
        val readEnv=StrictJson.encode(obj("formatVersion" to num(1),"projectId" to JNull,
            "operation" to str("list_projects"),"subject" to obj("cursor" to JNull,"pageSize" to num(8)))).decodeToString()
        val called=s.mcp("""{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"writhelm_read","arguments":{"read":$readEnv}}}""",
            token=newToken,sessionId=session,version="2025-11-25")
        assertEquals(200,called.statusCode(),called.body())
        assertTrue(called.body().contains("\"isError\":false"),called.body())
    }
    @Test fun crossTransportSharedKeyProducesSingleEffectAndConsistentReplayOverRealHttp()=McpPinServer().use { s ->
        val init=s.mcp(initializeRequest());assertEquals(200,init.statusCode(),init.body())
        val session=init.headers().firstValue("Mcp-Session-Id").orElseThrow()
        assertEquals(202,s.mcp(initializedNotification(),sessionId=session,version="2025-11-25").statusCode())
        val before=McpPinState(s.f)
        val sharedKey=UUID.randomUUID()
        val cmd=CommandCodec().encode(CoreCommand(sharedKey,project,CommandPayload.Propose(revision(53)))).decodeToString()

        // First effect via MCP tool call.
        val mcpFirst=s.mcp("""{"jsonrpc":"2.0","id":20,"method":"tools/call","params":{"name":"writhelm_command","arguments":{"command":$cmd}}}""",
            sessionId=session,version="2025-11-25")
        assertEquals(200,mcpFirst.statusCode(),mcpFirst.body())
        assertTrue(mcpFirst.body().contains("\"isError\":false") && mcpFirst.body().contains("\"commandReplayed\":false"),mcpFirst.body())

        // Same domain command bytes retried over HTTP command route: replayed receipt, identical identity/fingerprint, no second effect.
        val httpReplay=s.httpCommand(cmd)
        assertEquals(200,httpReplay.statusCode(),httpReplay.body())
        assertTrue(httpReplay.body().contains("\"kind\":\"settled\"") && httpReplay.body().contains("\"commandReplayed\":true"),httpReplay.body())
        val fp=StrictJson.decode(httpReplay.body().toByteArray()) as JObject
        val mcpRoot=WireJson.json.parseToJsonElement(mcpFirst.body()).jsonObject.getValue("result").jsonObject.getValue("structuredContent").jsonObject
        val mcpIdentity=StrictJson.decode(mcpRoot.getValue("identity").toString().toByteArray())
        assertEquals(String(StrictJson.encode(mcpIdentity)),String(StrictJson.encode(fp.entries.getValue("identity"))))
        assertEquals(mcpRoot.getValue("fingerprint").jsonPrimitive.content,fp.entries.getValue("fingerprint").string())

        // Identity conflict under the SAME CommandIdentity (same operation propose_revision and same requestKey):
        // change only the revision content inside the command payload. HTTP 409 IDENTITY_CONFLICT, MCP isError=true.
        val otherPayload=CommandCodec().encode(CoreCommand(sharedKey,project,CommandPayload.Propose(revision(54)))).decodeToString()
        val httpConflict=s.httpCommand(otherPayload)
        assertEquals(409,httpConflict.statusCode(),httpConflict.body())
        assertTrue(httpConflict.body().contains("IDENTITY_CONFLICT"),httpConflict.body())
        val mcpConflict=s.mcp("""{"jsonrpc":"2.0","id":21,"method":"tools/call","params":{"name":"writhelm_command","arguments":{"command":$otherPayload}}}""",
            sessionId=session,version="2025-11-25")
        assertEquals(200,mcpConflict.statusCode(),mcpConflict.body())
        assertTrue(mcpConflict.body().contains("\"isError\":true") && mcpConflict.body().contains("IDENTITY_CONFLICT"),mcpConflict.body())

        assertEquals(before.revisions+1,McpPinState(s.f).revisions)
        assertEquals(before.requests,McpPinState(s.f).requests)
        assertEquals(before.resolutions,McpPinState(s.f).resolutions)
    }
    @Test fun protocolRestartLosesSessionsButRetainsReceiptForNewRpcRetryOverRealHttp()=AppFixture().use { f ->
        val command=CommandCodec().encode(CoreCommand(UUID.randomUUID(),project,CommandPayload.Propose(revision(52)))).decodeToString()
        val sid1:String
        val afterPublish:McpPinState
        SharedMcpServer(f).use { s1 ->
            val init=s1.mcp(initializeRequest());assertEquals(200,init.statusCode(),init.body())
            sid1=init.headers().firstValue("Mcp-Session-Id").orElseThrow()
            assertEquals(202,s1.mcp(initializedNotification(),sessionId=sid1,version="2025-11-25").statusCode())
            val pub=s1.mcp("""{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"writhelm_command","arguments":{"command":$command}}}""",
                sessionId=sid1,version="2025-11-25")
            assertEquals(200,pub.statusCode(),pub.body())
            assertTrue(pub.body().contains("\"isError\":false") && pub.body().contains("\"commandReplayed\":false"),pub.body())
            afterPublish=McpPinState(f)
        }
        SharedMcpServer(f).use { s2 ->
            // Protocol session from before restart is gone (404); domain receipts survived.
            val oldSession=s2.mcp("""{"jsonrpc":"2.0","id":11,"method":"tools/list"}""",sessionId=sid1,version="2025-11-25")
            assertEquals(404,oldSession.statusCode(),oldSession.body())
            val init=s2.mcp(initializeRequest());assertEquals(200,init.statusCode(),init.body())
            val sid2=init.headers().firstValue("Mcp-Session-Id").orElseThrow()
            assertNotEquals(sid1,sid2)
            assertEquals(202,s2.mcp(initializedNotification(),sessionId=sid2,version="2025-11-25").statusCode())
            // Same domain command (same requestKey/envelope) with a NEW outer RPC id replays the original receipt once.
            val retry=s2.mcp("""{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"writhelm_command","arguments":{"command":$command}}}""",
                sessionId=sid2,version="2025-11-25")
            assertEquals(200,retry.statusCode(),retry.body())
            assertTrue(retry.body().contains("\"isError\":false"),retry.body())
            assertTrue(retry.body().contains("\"commandReplayed\":true"),retry.body())
            afterPublish.assertUnchanged(McpPinState(f))
        }
    }
}

/** One real CIO engine bound to an ephemeral loopback port; routing is installed into the started
 * application once the actual connector port is known, so the adapter profile matches the bind. */
private class McpPinServer: AutoCloseable {
    val f=AppFixture()
    val engine=embeddedServer(CIO,host="127.0.0.1",port=0) { }.start(wait=false)
    val port:Int=runBlocking { engine.engine.resolvedConnectors().first().port }
    val origin="http://127.0.0.1:$port"
    val adapter=HttpAdapter(WrithelmService(f.app),HttpProfile(origin))
    private val client=HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).connectTimeout(java.time.Duration.ofSeconds(5)).build()
    init { adapter.install(engine.application) }
    fun mcp(body: String,token: String=plannerToken,sessionId: String?=null,version: String?=null,
        accept: String="application/json, text/event-stream"): HttpResponse<String> {
        val builder=HttpRequest.newBuilder(URI(origin+"/mcp")).timeout(java.time.Duration.ofSeconds(20))
            .header("Authorization","Bearer $token").header("Accept",accept).header("Content-Type","application/json")
        sessionId?.let { builder.header("MCP-Session-Id",it) }
        version?.let { builder.header("MCP-Protocol-Version",it) }
        return client.send(builder.POST(HttpRequest.BodyPublishers.ofString(body)).build(),HttpResponse.BodyHandlers.ofString())
    }
    fun httpCommand(command: String,token: String=plannerToken): HttpResponse<String> {
        val builder=HttpRequest.newBuilder(URI(origin+"/api/v1/commands")).timeout(java.time.Duration.ofSeconds(20))
            .header("Authorization","Bearer $token").header("Content-Type","application/json")
        return client.send(builder.POST(HttpRequest.BodyPublishers.ofString(command)).build(),HttpResponse.BodyHandlers.ofString())
    }
    fun endSession(token: String,sessionId: String): HttpResponse<String> {
        val builder=HttpRequest.newBuilder(URI(origin+"/mcp")).timeout(java.time.Duration.ofSeconds(20))
            .header("Authorization","Bearer $token").header("MCP-Session-Id",sessionId).header("MCP-Protocol-Version","2025-11-25")
        return client.send(builder.DELETE().build(),HttpResponse.BodyHandlers.ofString())
    }
    override fun close() {
        runBlocking { adapter.mcp.close() }
        engine.stop(0,5000)
        client.close()
        f.close()
    }
}

/** Fresh HTTP/MCP adapter and CIO server over an existing shared AppFixture (protocol restart without closing the store). */
private class SharedMcpServer(val f: AppFixture): AutoCloseable {
    val engine=embeddedServer(CIO,host="127.0.0.1",port=0) { }.start(wait=false)
    val port:Int=runBlocking { engine.engine.resolvedConnectors().first().port }
    val origin="http://127.0.0.1:$port"
    val adapter=HttpAdapter(WrithelmService(f.app),HttpProfile(origin))
    private val client=HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).connectTimeout(java.time.Duration.ofSeconds(5)).build()
    init { adapter.install(engine.application) }
    fun mcp(body: String,token: String=plannerToken,sessionId: String?=null,version: String?=null,
        accept: String="application/json, text/event-stream"): HttpResponse<String> {
        val builder=HttpRequest.newBuilder(URI(origin+"/mcp")).timeout(java.time.Duration.ofSeconds(20))
            .header("Authorization","Bearer $token").header("Accept",accept).header("Content-Type","application/json")
        sessionId?.let { builder.header("MCP-Session-Id",it) }
        version?.let { builder.header("MCP-Protocol-Version",it) }
        return client.send(builder.POST(HttpRequest.BodyPublishers.ofString(body)).build(),HttpResponse.BodyHandlers.ofString())
    }
    override fun close() {
        runBlocking { adapter.mcp.close() }
        engine.stop(0,5000)
        client.close()
    }
}

/** Authoritative state snapshot: access basis plus core record cardinalities. */
private class McpPinState(f: AppFixture) {
    private val view=f.app.captureRead(plannerToken)
    val basis=view.access.basis
    private val snapshot=view.workflow.snapshot()
    val revisions=snapshot.revisions.size
    val requests=snapshot.requests.size
    val resolutions=snapshot.resolutions.size
    val records=CoreRecordCodec.records(snapshot).toList().size
    fun assertUnchanged(later: McpPinState) {
        assertEquals(basis,later.basis,"authoritative basis moved")
        assertEquals(revisions,later.revisions,"revision records moved")
        assertEquals(requests,later.requests,"request records moved")
        assertEquals(resolutions,later.resolutions,"resolution records moved")
        assertEquals(records,later.records,"core record count moved")
    }
}

private fun initializeRequest(version: String="2025-11-25"): String=
    """{"jsonrpc":"2.0","id":"init","method":"initialize","params":{"protocolVersion":"$version","capabilities":{},"clientInfo":{"name":"k4-pin-client","version":"1"}}}"""
private fun initializedNotification(): String="""{"jsonrpc":"2.0","method":"notifications/initialized"}"""
/** Envelope content is irrelevant for the closed argument-set refusal; a valid shape is used. */
private val anyReadEnvelope=StrictJson.encode(obj("formatVersion" to num(1),"projectId" to uuid(project),
    "operation" to str("list_projects"),"subject" to obj("cursor" to JNull,"pageSize" to num(8)))).decodeToString()
private fun readEnvelope(op: String,subject: JsonValue): String=
    StrictJson.encode(obj("formatVersion" to num(1),"projectId" to uuid(project),"operation" to str(op),"subject" to subject)).decodeToString()
