// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.auth2.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.store.*
import dev.writhelm.core.work.*
import dev.writhelm.service.*
import io.ktor.server.cio.*
import io.ktor.server.engine.*
import kotlinx.coroutines.runBlocking
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.security.SecureRandom
import java.util.Base64
import org.junit.jupiter.api.Test
import kotlin.test.*

/** Real private HTTP/current-H/auth/Git boundary; native activation observations remain fixtures. */
class NativeRuntimeEndpointTest {
    @Test fun retentionGenerationUsesExactCurrentScopeAndRejectsMalformedOrForeignGenerationBeforeAnyEffect() {
        val f=ReviewAppFixture()
        // Explicit synthetic effect qualification; this read-only protocol test performs no retention.
        f.publishedActiveApp(retentionEffectQualification=RetentionEffectQualification { _,_,subject,_,_->subject==WAssignmentSubject(f.assignment,0) }).use { app -> Boundary(f,app).use { b ->
            fun request(generation:String)=obj("formatVersion" to num(1),"operation" to str("retention-permit"),
                "projectId" to uuid(project),"assignmentId" to uuid(f.assignment),"executionGeneration" to str(generation),
                "executionId" to uuid(f.intended.executionId),"snapshotJSON" to str(StrictJson.encode(encodeWSnapshot(f.snapshot)).decodeToString()))
            assertEquals(200,b.call(request("0")).statusCode())
            assertEquals(403,b.call(request("1")).statusCode())
            for(generation in listOf("-1","01","1.5","9223372036854775808"))
                assertEquals(400,b.call(request(generation)).statusCode(),generation)
            assertEquals(403,b.call(request("0"),plannerToken).statusCode())
            assertEquals("active",app.coordinationCapture(plannerToken,project).work.assignment(f.assignment).state)
        } }
    }
    private class Boundary(val f: ReviewAppFixture,val app: H1Application,host: java.util.UUID=f.intended.nativeHostId,
        controller: java.util.UUID=f.controller,onConnect: (()->Unit)?=null,
        onWorkerExecution:((String)->Unit)?=null): AutoCloseable {
        val proof=ByteArray(32).also { SecureRandom().nextBytes(it) }
        val encoded=Base64.getUrlEncoder().withoutPadding().encodeToString(proof)
        val endpoint=NativeRuntimeEndpoint(app,project,controller,host,proof,onConnect,
            onWorkerExecutionConnect=onWorkerExecution)
        val port=ServerSocket(0,1,InetAddress.getByName("127.0.0.1")).use { it.localPort }
        val origin="http://127.0.0.1:$port"
        val adapter=HttpAdapter(WrithelmService(app),HttpProfile(origin),nativeEndpoint=endpoint)
        val server=embeddedServer(CIO,host="127.0.0.1",port=port) { adapter.install(this) }.start(wait=false)
        val client=HttpClient.newHttpClient()
        fun call(body: JsonValue,token: String=token(f.workerKey),proof: String?=encoded): HttpResponse<ByteArray> {
            val builder=HttpRequest.newBuilder(URI(origin+"/internal/native/v1"))
                .header("Authorization","Bearer $token").header("Content-Type","application/json")
            if(proof!=null)builder.header("X-Writhelm-Native-Proof",proof)
            return client.send(builder.POST(HttpRequest.BodyPublishers.ofByteArray(StrictJson.encode(body))).build(),HttpResponse.BodyHandlers.ofByteArray())
        }
        fun identity()=obj("formatVersion" to num(1),"operation" to str("identity"),"projectId" to uuid(project))
        fun status(generation: String="0",assignment: java.util.UUID=f.assignment): JObject {
            val binding=app.coordinationCapture(plannerToken,project).work.assignment(f.assignment).binding!!
            return obj("formatVersion" to num(1),"operation" to str("status"),"projectId" to uuid(project),
                "assignmentId" to uuid(assignment),"executionGeneration" to str(generation),
                "bindingJSON" to str(identityCodec.encodeReference(binding).decodeToString()),"continuationId" to JNull)
        }
        fun initial():JObject=JObject(status().entries-"continuationId"+mapOf(
            "operation" to str("initial-context"),"intentId" to uuid(id(111))))
        override fun close() { server.stop(100,1000);runBlocking { adapter.mcp.close() };endpoint.close();proof.fill(0) }
    }
    @Test fun assignedRecipientReadsFullServiceInitialPacketBeforeActiveWithoutRuntimeOrToolPermission() {
        val f=ReviewAppFixture()
        // Profile has NO tool permissions and safety is unavailable. Neither is a context-read gate.
        f.publishedPendingStartApp().use { app ->Boundary(f,app).use { b ->
            val before=app.inspectAccess(plannerToken).basis
            val request=b.initial()
            fun read(who:String):Map<String,JsonValue> {
                val response=b.call(request,who);assertEquals(200,response.statusCode(),response.body().decodeToString())
                return (StrictJson.decode(response.body()) as JObject).entries
            }
            val controller=read(plannerToken);val worker=read(token(f.workerKey))
            val fixedRequest=JObject(b.identity().entries+("operation" to str("assignment-context")))
            val fixed=b.call(fixedRequest)
            assertEquals(200,fixed.statusCode(),fixed.body().decodeToString())
            val fixedFields=(StrictJson.decode(fixed.body()) as JObject).entries
            assertEquals(worker.getValue("packetJSON"),fixedFields.getValue("packet"))
            assertEquals(worker.getValue("profileJSON"),fixedFields.getValue("profileRecordJSON"))
            assertFalse(fixedFields.containsKey("dispatch"));assertFalse(fixedFields.containsKey("active"))
            assertEquals(403,b.call(fixedRequest,plannerToken).statusCode(),"Fixed worker context requires its actual recipient")
            assertEquals(400,b.call(JObject(fixedRequest.entries+("assignmentId" to uuid(id(49999))))).statusCode(),
                "Recipient assignment is derived by service, never a caller-selected ID")
            for(field in listOf("envelopeJSON","envelopeDigest","packetJSON","profileJSON","assignmentJSON","intentJSON"))
                assertEquals(controller.getValue(field),worker.getValue(field),"Same service-assembled $field, not a worker-filtered packet")
            assertTrue((StrictJson.decode(worker.getValue("packetJSON").string().toByteArray()) as JArray).values.isNotEmpty())
            assertEquals(JBoolean(false),worker.getValue("dispatch"))
            assertEquals(JBoolean(false),worker.getValue("active"))
            assertEquals("bound",app.coordinationCapture(plannerToken,project).work.assignment(f.assignment).state)
            assertEquals(before,app.inspectAccess(plannerToken).basis,"Reading cannot publish a start/ACTIVE transition")
            assertEquals(403,b.call(request,ownerToken).statusCode(),"A stronger unrelated scope is not the recipient")
            assertEquals(403,b.call(request,proof=null).statusCode())
            assertEquals(403,b.call(JObject(request.entries+("assignmentId" to uuid(id(49999))))).statusCode())
            assertEquals(403,b.call(JObject(request.entries+("executionGeneration" to str("1")))).statusCode())
            assertEquals(403,b.call(JObject(request.entries+("intentId" to uuid(f.intent)))).statusCode(),
                "The preparation intent is not an initial-start context")
            Boundary(f,app,host=id(49997)).use { foreign->assertEquals(403,foreign.call(request).statusCode()) }
            Boundary(f,app,controller=id(49998)).use { foreign->assertEquals(403,foreign.call(request).statusCode()) }
            assertEquals(before,app.inspectAccess(plannerToken).basis,"All wrong-recipient refusals are read-only")
            assertIs<CommandResult.Settled>(app.execute(ownerToken,CommandCodec().encode(CoreCommand(id(49005),project,CommandPayload.Revoke(f.worker)))))
            assertEquals(403,b.call(request).statusCode(),"Revoked recipient gets no protected packet")
            assertEquals(403,b.call(fixedRequest).statusCode())
        } }
    }
    @Test fun activeInitialPacketReadStillDoesNotGrantWorkerDispatchOrDependOnIssuerDispatchGrant() {
        val f=ReviewAppFixture()
        val safety=NativeRuntimeSafety {_,subject->subject==WAssignmentSubject(f.assignment,0)}
        f.publishedActiveApp(nativeSafety=safety).use {app->Boundary(f,app).use {b->
            val request=b.initial()
            val remove=Auth3Command(id(49006),project,Auth3Payload.ReplaceWorkGrants(planner,0,
                workGrantDigest(project,planner,WorkPermission.entries.toSet()),WorkPermission.entries.toSet()-WorkPermission.TASK_DISPATCH))
            assertIs<CommandResult.Settled>(app.execute(ownerToken,Auth3CommandCodec().encode(remove)))
            val before=app.inspectAccess(plannerToken).basis
            val response=b.call(request);assertEquals(200,response.statusCode(),response.body().decodeToString())
            val fields=(StrictJson.decode(response.body()) as JObject).entries
            assertEquals(JBoolean(false),fields.getValue("dispatch"))
            assertEquals(JBoolean(true),fields.getValue("active"))
            assertTrue(fields.getValue("packetJSON").string().isNotEmpty())
            assertEquals(before,app.inspectAccess(plannerToken).basis)
        }}
    }
    @Test fun fixedPacketDoesNotRequireStartIntentWorkerProgressOrExecutionSafety() {
        val f=ReviewAppFixture()
        f.publishedBoundApp().use {app->Boundary(f,app).use {b->
            val before=app.coordinationCapture(plannerToken,project)
            assertNull(before.work.assignment(f.assignment).currentIntent)
            assertTrue(before.work.records.values.none {(it.payload as? dev.writhelm.core.work.WPlansPayload)?.value?.assignment!=null})
            val request=JObject(b.identity().entries+("operation" to str("assignment-context")))
            val response=b.call(request);assertEquals(200,response.statusCode(),response.body().decodeToString())
            val fields=(StrictJson.decode(response.body()) as JObject).entries
            assertEquals(f.assignment,uuid(fields.getValue("assignmentId")))
            assertTrue((StrictJson.decode(fields.getValue("packet").string().toByteArray()) as JArray).values.isNotEmpty())
            val after=app.coordinationCapture(plannerToken,project)
            assertEquals(before.basis,after.basis)
            assertNull(after.work.assignment(f.assignment).currentIntent)
            assertEquals("bound",after.work.assignment(f.assignment).state)
        }}
    }
    @Test fun privateHostProofAndActualScopedCredentialAreBothRequired() {
        val f=ReviewAppFixture();f.publishedActiveApp().use { app -> Boundary(f,app).use { b ->
            assertEquals(403,b.call(b.identity(),proof=null).statusCode())
            assertEquals(403,b.call(b.identity(),proof="A".repeat(43)).statusCode())
            assertEquals(403,b.call(b.identity(),token=ownerToken).statusCode())
            val worker=b.call(b.identity());assertEquals(200,worker.statusCode())
            val fields=(StrictJson.decode(worker.body()) as JObject).entries
            assertEquals("assignment",fields.getValue("scope").string())
            assertEquals(f.workerKey,uuid(fields.getValue("credentialId")))
            assertEquals(f.assignment,uuid(fields.getValue("assignmentId")))
            assertFalse(worker.body().decodeToString().contains(token(f.workerKey)))
            assertEquals("controller",(StrictJson.decode(b.call(b.identity(),plannerToken).body()) as JObject).entries.getValue("scope").string())
        } }
    }
    @Test fun workerExecutionConnectionRequiresActualCurrentOriginControllerNotAssignmentOrBootstrapProxy() {
        val f=ReviewAppFixture();var connections=0
        f.publishedActiveApp().use {app->Boundary(f,app,onWorkerExecution={actual->
            assertEquals(plannerToken,actual)
            app.coordinationCapture(actual,project)
            connections++
        }).use {b->
            val request=JObject(b.identity().entries+("operation" to str("connect-worker-execution")))
            assertEquals(403,b.call(request).statusCode())
            assertEquals(403,b.call(request,ownerToken).statusCode())
            assertEquals(403,b.call(request,plannerToken,proof=null).statusCode())
            assertEquals(0,connections)
            val connected=b.call(request,plannerToken);assertEquals(200,connected.statusCode())
            assertEquals("assignment-execution-connected",(StrictJson.decode(connected.body()) as JObject).entries.getValue("kind").string())
            assertEquals(1,connections)
            val remove=Auth3Command(id(49007),project,Auth3Payload.ReplaceWorkGrants(planner,0,
                workGrantDigest(project,planner,WorkPermission.entries.toSet()),WorkPermission.entries.toSet()-WorkPermission.TASK_DISPATCH))
            assertIs<CommandResult.Settled>(app.execute(ownerToken,Auth3CommandCodec().encode(remove)))
            assertEquals(403,b.call(request,plannerToken).statusCode())
            assertEquals(1,connections,"Lost source dispatch cannot activate the worker")
        }}
    }
    @Test fun activePermitDoesNotCascadeIssuerDispatchRevocationIntoWorkerAuthority() {
        val f=ReviewAppFixture()
        // Explicit test observation, not a permissive production default or a native qualification.
        val safety=NativeRuntimeSafety { _,subject ->subject==WAssignmentSubject(f.assignment,0) }
        f.publishedActiveApp(nativeSafety=safety).use { app -> Boundary(f,app).use { b ->
            val request=b.status()
            fun flags(who: String)=(StrictJson.decode(b.call(request,who).also { assertEquals(200,it.statusCode()) }.body()) as JObject).entries
            assertEquals(JBoolean(true),flags(token(f.workerKey)).getValue("active"))
            val remove=Auth3Command(id(49001),project,Auth3Payload.ReplaceWorkGrants(planner,0,
                workGrantDigest(project,planner,WorkPermission.entries.toSet()),WorkPermission.entries.toSet()-WorkPermission.TASK_DISPATCH))
            assertIs<CommandResult.Settled>(app.execute(ownerToken,Auth3CommandCodec().encode(remove)))
            assertEquals(JBoolean(true),flags(token(f.workerKey)).getValue("active"))
            assertEquals(JBoolean(true),flags(plannerToken).getValue("active"))
            assertEquals(JBoolean(false),flags(plannerToken).getValue("dispatch"))
        } }
    }
    @Test fun canonicalActiveWithoutCurrentRuntimeSafetyDoesNotGrantAnActivePermit() {
        val f=ReviewAppFixture();f.publishedActiveApp().use { app ->Boundary(f,app).use { b ->
            val before=app.inspectAccess(plannerToken).basis
            val reply=b.call(b.status());assertEquals(200,reply.statusCode())
            val flags=(StrictJson.decode(reply.body()) as JObject).entries
            assertEquals(JBoolean(false),flags.getValue("active"))
            assertEquals(JBoolean(false),flags.getValue("dispatch"))
            assertEquals(before,app.inspectAccess(plannerToken).basis)
        } }
    }
    @Test fun currentReadLossAndWrongSubjectNeverBecomeAnActiveLabelPermit() {
        val f=ReviewAppFixture();f.publishedActiveApp().use { app -> Boundary(f,app).use { b ->
            val request=b.status()
            assertEquals(403,b.call(b.status(assignment=id(49999))).statusCode())
            assertEquals(403,b.call(b.status(generation="1")).statusCode())
            assertEquals(400,b.call(b.status(generation="9223372036854775808")).statusCode())
            assertEquals(400,b.call(JObject(request.entries+("actor" to str("owner")))).statusCode())
            assertIs<CommandResult.Settled>(app.execute(ownerToken,CommandCodec().encode(CoreCommand(id(49002),project,CommandPayload.Revoke(f.worker)))))
            val response=b.call(request);assertEquals(200,response.statusCode())
            val fields=(StrictJson.decode(response.body()) as JObject).entries
            assertEquals(JBoolean(false),fields.getValue("active"));assertSame(JNull,fields.getValue("bindingJSON"))
            // Authentication/protocol identity is distinct from protected READ and still supports
            // the ordinary current-policy exact-receipt route; this endpoint grants no execution.
            assertEquals(200,b.call(b.identity()).statusCode())
            assertEquals(403,b.call(JObject(b.identity().entries+("operation" to str("source-identity")))).statusCode())
        } }
    }
    @Test fun authenticatedPeerProofCannotSubstituteAnotherNativeHostOrController() {
        val f=ReviewAppFixture();f.publishedActiveApp().use { app ->
            Boundary(f,app,host=id(49997)).use { b -> assertEquals(403,b.call(b.status()).statusCode()) }
            Boundary(f,app,controller=id(49998)).use { b -> assertEquals(403,b.call(b.identity()).statusCode()) }
        }
    }
    @Test fun runtimeConnectIsPrivateCurrentControllerOnlyAndNotAnOwnerOrWorkerProxy() {
        val f=ReviewAppFixture();var calls=0
        f.publishedActiveApp().use { app -> Boundary(f,app,onConnect={calls++}).use { b ->
            val connect=JObject(b.identity().entries+("operation" to str("connect")))
            assertEquals(403,b.call(connect).statusCode())
            assertEquals(403,b.call(connect,ownerToken).statusCode())
            assertEquals(403,b.call(connect,plannerToken,proof=null).statusCode())
            assertEquals(0,calls)
            assertEquals(200,b.call(connect,plannerToken).statusCode());assertEquals(1,calls)
            val remove=CoreCommand(id(49003),project,CommandPayload.Revoke(planner))
            assertIs<CommandResult.Settled>(app.execute(ownerToken,CommandCodec().encode(remove)))
            assertEquals(403,b.call(connect,plannerToken).statusCode());assertEquals(1,calls)
        } }
    }
    @Test fun withheldDispatchHoldsRuntimeWithoutRemovingIndependentPlannerRead() {
        val f=ReviewAppFixture()
        f.publishedActiveApp().use { app -> Boundary(f,app,onConnect={app.coordinationCapture(plannerToken,project)}).use { b ->
            val remove=Auth3Command(id(49004),project,Auth3Payload.ReplaceWorkGrants(planner,0,
                workGrantDigest(project,planner,WorkPermission.entries.toSet()),WorkPermission.entries.toSet()-WorkPermission.TASK_DISPATCH))
            assertIs<CommandResult.Settled>(app.execute(ownerToken,Auth3CommandCodec().encode(remove)))
            val response=b.call(JObject(b.identity().entries+("operation" to str("connect"))),plannerToken)
            assertEquals(200,response.statusCode())
            assertEquals("runtime-held",(StrictJson.decode(response.body()) as JObject).entries.getValue("kind").string())
            assertEquals(200,b.call(JObject(b.identity().entries+("operation" to str("source-identity"))),plannerToken).statusCode())
        } }
    }
}
