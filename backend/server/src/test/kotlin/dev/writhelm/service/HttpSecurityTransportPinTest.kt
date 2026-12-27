// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.AppFixture
import dev.writhelm.core.app.AppOptions
import dev.writhelm.core.app.ownerToken
import dev.writhelm.core.app.packet
import dev.writhelm.core.app.plannerKey
import dev.writhelm.core.app.plannerToken
import dev.writhelm.core.app.project
import dev.writhelm.core.app.readerToken
import dev.writhelm.core.app.revision
import dev.writhelm.core.app.storeId
import dev.writhelm.core.app.x
import dev.writhelm.core.auth.CredentialVerifier
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.store.CommandResult
import dev.writhelm.core.store.LogicalOutcome
import dev.writhelm.core.store.StoreFault
import dev.writhelm.core.store.StoreProblem
import dev.writhelm.core.workflow.ReviewFollowup
import dev.writhelm.core.workflow.ReviewFollowupItem
import dev.writhelm.core.workflow.ReviewItem
import dev.writhelm.core.workflow.ReviewPacket
import dev.writhelm.core.workflow.StructuredAnswer
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import java.net.InetAddress
import java.net.Socket
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.test.*

/** Real-socket and real-HTTP transport pins for the security admission surface of HttpAdapter.
 * Every negative case checks (1) the exact HTTP status, (2) that the authoritative store state
 * (access basis plus revision/request/resolution/whole-record counts) is unchanged, and
 * (3) that no response body discloses the bearer secret. Each test keeps a positive control
 * with a valid token on the same server. Servers bind loopback port 0 only; the actual port is
 * learned from the engine connectors and the adapter is installed into the started application. */
@Timeout(60)
class HttpSecurityTransportPinTest {
    @Test fun authorizationVariantsRefuseUniformlyBeforeBodyParsing()=HttpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val before=HttpPinState(s.f)
        val ok=s.call("POST","/api/v1/reads",listProjectsBody)
        assertEquals(200,ok.statusCode(),ok.body())
        assertFalse(ok.body().contains(secret))
        val missing=s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,token=null)
        assertEquals(401,statusOf(missing))
        assertTrue(bodyOf(missing).contains("\"code\":\"UNAUTHENTICATED\""),bodyOf(missing))
        val duplicate=s.raw("POST","/api/v1/reads",listOf("Authorization: Bearer $plannerToken","Authorization: Bearer $plannerToken"),listProjectsBody,token=null)
        assertEquals(401,statusOf(duplicate))
        val joined=s.raw("POST","/api/v1/reads",listOf("Authorization: Bearer $plannerToken, Bearer $plannerToken"),listProjectsBody,token=null)
        assertEquals(401,statusOf(joined))
        // Secret bytes stay case-sensitive: the first base64url letter is upper case, flip it.
        val flippedToken=plannerToken.dropLast(secret.length)+"b"+secret.substring(1)
        val flipped=s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,token=flippedToken)
        assertEquals(401,statusOf(flipped))
        assertTrue(bodyOf(flipped).contains("\"code\":\"UNAUTHENTICATED\""),bodyOf(flipped))
        val idOnly=s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,token="wh1.$storeId.$plannerKey")
        assertEquals(401,statusOf(idOnly))
        val unknownCredentialToken=CredentialVerifier.token(storeId,UUID.randomUUID(),ByteArray(32) { 7 })
        val unknownCredential=s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,token=unknownCredentialToken)
        assertEquals(401,statusOf(unknownCredential))
        val foreignStoreToken=CredentialVerifier.token(UUID(0,999L),plannerKey,ByteArray(32) { 6 })
        val foreignStore=s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,token=foreignStoreToken)
        assertEquals(401,statusOf(foreignStore))
        // Uniform failure is byte-identical across unknown/bad/foreign-store/malformed forms: no credential-existence signal.
        val exact401=StrictJson.encode(obj("formatVersion" to num(1),"kind" to str("error"),"code" to str("UNAUTHENTICATED"))).decodeToString()
        listOf(missing,duplicate,joined,flipped,idOnly,unknownCredential,foreignStore).forEach { r ->
            assertEquals(401,statusOf(r));assertEquals(exact401,bodyOf(r),"byte-identical 401 envelope without credential-existence details")
        }
        // Server bind profile refuses wildcard and non-loopback origins (and non-http schemes for this plaintext loopback profile).
        assertFailsWith<IllegalArgumentException> { HttpProfile("http://0.0.0.0:8080") }
        assertFailsWith<IllegalArgumentException> { HttpProfile("http://192.0.2.10:8080") }
        assertFailsWith<IllegalArgumentException> { HttpProfile("https://127.0.0.1:8080") }
        // Authentication admission wins over an unbounded declared body: 401, never 413 or 415.
        val declared=s.raw("POST","/api/v1/reads",listOf("Content-Length: 99999999"),"",token=foreignStoreToken)
        assertEquals(401,statusOf(declared))
        val refusals=bodyOf(missing)+bodyOf(duplicate)+bodyOf(joined)+bodyOf(flipped)+bodyOf(idOnly)+bodyOf(unknownCredential)+bodyOf(foreignStore)+bodyOf(declared)
        assertFalse(refusals.contains(secret))
        assertFalse(refusals.contains(plannerToken))
        assertFalse(refusals.contains(plannerKey.toString()))
        before.assertUnchanged(HttpPinState(s.f))
    }
    @Test fun nonBearerSevenCharPrefixesRefuseBeforeBodyParsingAndLeaveStateUnchanged()=HttpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val exact401=StrictJson.encode(obj("formatVersion" to num(1),"kind" to str("error"),"code" to str("UNAUTHENTICATED"))).decodeToString()
        // RFC 6750 / AU-10 row 9: case-insensitive "bearer" with one space is the only scheme;
        // a 7-character non-Bearer prefix followed by the exact 121-char token must never be sliced into it.
        assertEquals(200,statusOf(s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,scheme="bearer")))
        assertEquals(200,s.call("POST","/api/v1/reads",listProjectsBody).statusCode())
        val before=HttpPinState(s.f)
        val prefixed=listOf(
            s.raw("POST","/api/v1/reads",listOf("Authorization: 1234567$plannerToken"),listProjectsBody,token=null),
            s.raw("POST","/api/v1/reads",listOf("Authorization: BasicX $plannerToken"),listProjectsBody,token=null),
            s.raw("POST","/api/v1/reads",listOf("Authorization: BearerX$plannerToken"),listProjectsBody,token=null),
            s.raw("POST","/api/v1/reads",listOf("Authorization: Digest $plannerToken"),listProjectsBody,token=null),
            s.raw("POST","/api/v1/reads",listOf("Authorization: $plannerToken"),listProjectsBody,token=null),
            s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,scheme="Basic")
        )
        for(r in prefixed) {
            assertEquals(401,statusOf(r),r)
            assertEquals(exact401,bodyOf(r),"byte-identical 401 envelope without credential-existence details")
        }
        val declared=s.raw("POST","/api/v1/reads",listOf("Authorization: 1234567$plannerToken","Content-Length: 99999999"),"",token=null)
        assertEquals(401,statusOf(declared),declared)
        assertEquals(exact401,bodyOf(declared))
        val mcpInit="""{"jsonrpc":"2.0","id":"pin-bearer-init","method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"bearer-scheme-pin","version":"1"}}}"""
        val mcpAccept=listOf("Accept: application/json, text/event-stream")
        assertEquals(200,statusOf(s.raw("POST","/mcp",mcpAccept,mcpInit,token=plannerToken,scheme="Bearer")))
        val mcpBad=listOf("1234567$plannerToken","BasicX $plannerToken","Digest $plannerToken").map { hdr ->
            s.raw("POST","/mcp",mcpAccept+listOf("Authorization: $hdr"),mcpInit,token=null)
        }
        for(r in mcpBad) {
            assertEquals(401,statusOf(r),r)
            assertEquals(exact401,bodyOf(r))
        }
        val all=bodyOf(declared)+prefixed.joinToString("") { bodyOf(it) }+mcpBad.joinToString("") { bodyOf(it) }
        assertFalse(all.contains(secret));assertFalse(all.contains(plannerToken));assertFalse(all.contains(plannerKey.toString()))
        before.assertUnchanged(HttpPinState(s.f))
    }
    @Test fun hostOriginAndCredentialRouteMisuseRefuseBeforeDispatch()=HttpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val before=HttpPinState(s.f)
        val foreignHost=s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,host="evil.example.com")
        assertEquals(403,statusOf(foreignHost))
        val wrongPortHost=s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,host="127.0.0.1:1")
        assertEquals(403,statusOf(wrongPortHost))
        val nullOrigin=s.call("POST","/api/v1/reads",listProjectsBody,headers=listOf("Origin" to "null"))
        assertEquals(403,nullOrigin.statusCode())
        val foreignOrigin=s.call("POST","/api/v1/reads",listProjectsBody,headers=listOf("Origin" to "http://evil.example.com"))
        assertEquals(403,foreignOrigin.statusCode())
        // A credential-bearing query alternative is refused even with a valid bearer header.
        val queryToken=s.call("POST","/api/v1/reads?token=$secret",listProjectsBody)
        assertEquals(403,queryToken.statusCode())
        val cookieToken=s.call("POST","/api/v1/reads",listProjectsBody,headers=listOf("Cookie" to "token=$secret"))
        assertEquals(403,cookieToken.statusCode())
        val forwardedIdentity=s.call("POST","/api/v1/reads",listProjectsBody,headers=listOf("X-Forwarded-For" to "127.0.0.2","X-Forwarded-User" to "owner"))
        assertEquals(403,forwardedIdentity.statusCode())
        val forwarded=s.call("POST","/api/v1/reads",listProjectsBody,headers=listOf("Forwarded" to "for=192.0.2.60"))
        assertEquals(403,forwarded.statusCode())
        // Absent Origin is allowed for the same authenticated nonbrowser handling.
        val plain=s.call("POST","/api/v1/reads",listProjectsBody)
        assertEquals(200,plain.statusCode())
        val refusals=bodyOf(foreignHost)+bodyOf(wrongPortHost)+nullOrigin.body()+foreignOrigin.body()+queryToken.body()+cookieToken.body()+forwardedIdentity.body()+forwarded.body()
        assertTrue(refusals.contains("\"code\":\"FORBIDDEN\""))
        assertFalse(refusals.contains(secret))
        assertFalse(refusals.contains(plannerToken))
        before.assertUnchanged(HttpPinState(s.f))
    }
    @Test fun exactOriginCookieQueryBodyAndCorsBoundariesArePinned()=HttpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val before=HttpPinState(s.f)
        fun check(r: String,expected: Int,code: String) {
            assertEquals(expected,statusOf(r),r)
            assertTrue(bodyOf(r).contains("\"code\":\"$code\""),r)
            assertFalse(r.substringBefore("\r\n\r\n").contains("Access-Control-",ignoreCase=true),"no CORS header on data plane: $r")
            assertFalse(r.contains(secret),"secret never reflected: $r")
            assertFalse(r.contains(plannerToken),"token never reflected: $r")
        }
        // Positive controls: exact configured same Origin (any header-name case) and absent Origin succeed.
        for(r in listOf(s.raw("POST","/api/v1/reads",listOf("Origin: ${s.origin}"),listProjectsBody),
            s.raw("POST","/api/v1/reads",listOf("origin: ${s.origin}"),listProjectsBody),
            s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody))) {
            assertEquals(200,statusOf(r),r)
            assertFalse(r.substringBefore("\r\n\r\n").contains("Access-Control-",ignoreCase=true),"no CORS header on 200")
        }
        // Bearer scheme matching is HTTP case-insensitive, while token bytes stay case-sensitive.
        for(scheme in listOf("bearer","bEaReR","BEARER")) {
            val r=s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,token=plannerToken,scheme=scheme)
            assertEquals(200,statusOf(r),"scheme $scheme must authenticate: $r")
            assertFalse(r.substringBefore("\r\n\r\n").contains("Access-Control-",ignoreCase=true))
        }
        check(s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,token=plannerToken,scheme="Basic"),401,"UNAUTHENTICATED")
        val lowerSecret=plannerToken.takeLast(43).lowercase()
        assertTrue(lowerSecret!=plannerToken.takeLast(43),"non-vacuous case change in secret segment")
        check(s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,token=plannerToken.dropLast(43)+lowerSecret,scheme="bearer"),401,"UNAUTHENTICATED")
        // Loopback bind and same-origin Origin never substitute for bearer authentication.
        check(s.raw("POST","/api/v1/reads",listOf("Origin: ${s.origin}"),listProjectsBody,token=null),401,"UNAUTHENTICATED")
        check(s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,token=null),401,"UNAUTHENTICATED")
        // Ambiguous, non-exact Origin, any cookie and any query refuse before dispatch.
        check(s.raw("POST","/api/v1/reads",listOf("Origin: ${s.origin}","Origin: ${s.origin}"),listProjectsBody),403,"FORBIDDEN")
        check(s.raw("POST","/api/v1/reads",listOf("Origin: ${s.origin}/"),listProjectsBody),403,"FORBIDDEN")
        check(s.raw("POST","/api/v1/reads",listOf("Cookie: theme=dark"),listProjectsBody),403,"FORBIDDEN")
        check(s.raw("POST","/api/v1/reads?foo=bar",emptyList(),listProjectsBody),403,"FORBIDDEN")
        // Credential-bearing body alternative never authenticates and is refused by the closed subject.
        val bodyWithToken=StrictJson.encode(obj("formatVersion" to num(1),"projectId" to JNull,
            "operation" to str("list_projects"),"subject" to obj("cursor" to JNull,"pageSize" to num(8),"token" to str(plannerToken)))).decodeToString()
        check(s.raw("POST","/api/v1/reads",emptyList(),bodyWithToken,token=null),401,"UNAUTHENTICATED")
        check(s.raw("POST","/api/v1/reads",emptyList(),bodyWithToken),400,"INVALID_INPUT")
        before.assertUnchanged(HttpPinState(s.f))
    }
    @Test fun integrityFaultMapsToExactSafe500WithoutStateChangeAndCleanRetry() {
        val failReads=AtomicBoolean(false)
        HttpPinServer(options=AppOptions(fileRead={ if(failReads.get()) throw StoreFault(StoreProblem.INTEGRITY) })).use { s ->
            val secret=plannerToken.substringAfterLast('.')
            // Positive control: an ordinary command publishes normally before the fault is armed.
            val c1=CommandCodec().encode(CoreCommand(UUID.randomUUID(),project,CommandPayload.Propose(revision(41)))).decodeToString()
            val ok1=s.call("POST","/api/v1/commands",c1)
            assertEquals(200,ok1.statusCode(),ok1.body())
            assertTrue(ok1.body().contains("\"commandReplayed\":false"),ok1.body())
            val before=HttpPinState(s.f)

            // Arm StoreFault(INTEGRITY) on StoreSnapshot.file (execute reads policy/receipt through it).
            failReads.set(true)
            val c2=CommandCodec().encode(CoreCommand(UUID.randomUUID(),project,CommandPayload.Propose(revision(42)))).decodeToString()
            val failed=s.raw("POST","/api/v1/commands",emptyList(),c2)
            assertEquals(500,statusOf(failed),failed)
            assertEquals(StrictJson.encode(obj("formatVersion" to num(1),"kind" to str("error"),"code" to str("INTEGRITY"))).decodeToString(),
                bodyOf(failed),"exact safe diagnostics envelope with no detail/stack fields")
            assertFalse(failed.contains(secret),"secret never leaked in 500")
            assertFalse(failed.contains(plannerToken),"token never leaked in 500")
            assertFalse(failed.substringBefore("\r\n\r\n").contains("Access-Control-",ignoreCase=true))

            // Disarming without clearing store proves the 500 left no hidden effect or partial receipt.
            failReads.set(false)
            before.assertUnchanged(HttpPinState(s.f))
            val retry=s.call("POST","/api/v1/commands",c2)
            assertEquals(200,retry.statusCode(),retry.body())
            assertTrue(retry.body().contains("\"commandReplayed\":false"),retry.body())
            assertEquals(before.revisions+1,HttpPinState(s.f).revisions)
        }
    }
    @Test fun routeMethodMediaAndProtocolSurfaceAreExact()=HttpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val before=HttpPinState(s.f)
        val getCommands=s.call("GET","/api/v1/commands")
        assertEquals(405,getCommands.statusCode())
        val getReads=s.call("GET","/api/v1/reads")
        assertEquals(405,getReads.statusCode())
        val getMcp=s.call("GET","/mcp")
        assertEquals(405,getMcp.statusCode())
        val putMcp=s.call("PUT","/mcp","{}")
        assertEquals(405,putMcp.statusCode())
        val deleteReads=s.call("DELETE","/api/v1/reads")
        assertEquals(405,deleteReads.statusCode())
        val unknownPath=s.call("POST","/api/v1/bogus","{}")
        assertEquals(404,unknownPath.statusCode())
        val wrongMedia=s.call("POST","/api/v1/reads",listProjectsBody,media="text/plain")
        assertEquals(415,wrongMedia.statusCode())
        val encodedBody=s.call("POST","/api/v1/reads",listProjectsBody,headers=listOf("Content-Encoding" to "gzip"))
        assertEquals(415,encodedBody.statusCode())
        val missingStreamAccept=s.call("POST","/mcp",httpMcpInitializeBody,headers=listOf("Accept" to "application/json"))
        assertEquals(406,missingStreamAccept.statusCode())
        val positive=s.call("POST","/api/v1/reads",listProjectsBody)
        assertEquals(200,positive.statusCode())
        val refusals=getCommands.body()+getReads.body()+getMcp.body()+putMcp.body()+deleteReads.body()+unknownPath.body()+wrongMedia.body()+encodedBody.body()+missingStreamAccept.body()
        assertTrue(refusals.contains("\"code\":\"INVALID_INPUT\""))
        assertTrue(refusals.contains("\"code\":\"NOT_FOUND\""))
        assertFalse(refusals.contains(secret))
        before.assertUnchanged(HttpPinState(s.f))
    }
    @Test fun ingressBudgetsRefuseBeforeBodyReading()=HttpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val before=HttpPinState(s.f)
        // Aggregate header bytes beyond 16384 with every line under the engine line limit.
        val pads=(1..4).map { n -> "X-Pad-$n: "+"a".repeat(6000) }
        val aggregate=s.raw("POST","/api/v1/reads",pads,listProjectsBody)
        assertEquals(413,statusOf(aggregate))
        assertTrue(bodyOf(aggregate).contains("\"code\":\"INGRESS_TOO_LARGE\""),bodyOf(aggregate))
        // A single header line beyond 8192 is refused by the HTTP engine or the adapter boundary.
        val oversizedLine=s.raw("POST","/api/v1/reads",listOf("X-Pad-Huge: "+"a".repeat(9000)),listProjectsBody)
        val oversizedStatus=statusOf(oversizedLine)
        assertTrue(oversizedStatus==400 || oversizedStatus==413,"engine/adapter layering: $oversizedStatus")
        val readsLength=s.raw("POST","/api/v1/reads",listOf("Content-Type: application/json","Content-Length: 20000"),"")
        assertEquals(413,statusOf(readsLength))
        assertTrue(bodyOf(readsLength).contains("\"code\":\"INGRESS_TOO_LARGE\""),bodyOf(readsLength))
        val commandsLength=s.raw("POST","/api/v1/commands",listOf("Content-Type: application/json","Content-Length: "+(9*1024*1024)),"")
        assertEquals(413,statusOf(commandsLength))
        // Media admission precedes the length budget: wrong type plus huge length is 415.
        val mediaFirst=s.raw("POST","/api/v1/reads",listOf("Content-Type: text/plain","Content-Length: 20000"),"")
        assertEquals(415,statusOf(mediaFirst))
        val positive=s.call("POST","/api/v1/reads",listProjectsBody)
        assertEquals(200,positive.statusCode())
        val oversizedRefusals=bodyOf(aggregate)+bodyOf(readsLength)+bodyOf(commandsLength)+bodyOf(mediaFirst)
        assertFalse(oversizedRefusals.contains(secret))
        before.assertUnchanged(HttpPinState(s.f))
    }
    @Test fun absentExactReadsAre404AndDigestMismatchIs400()=HttpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val first=revision(30)
        val other=revision(31)
        s.f.propose(first)
        s.f.propose(other)
        val before=HttpPinState(s.f)
        val absentRequest=s.call("POST","/api/v1/reads",httpReadEnvelope("read_request",obj("id" to uuid(UUID.randomUUID()))))
        assertEquals(404,absentRequest.statusCode())
        assertTrue(absentRequest.body().contains("\"code\":\"NOT_FOUND\""),absentRequest.body())
        val absentRevision=s.call("POST","/api/v1/reads",httpReadEnvelope("read_revision",
            obj("revisionKey" to revisionKey(RevisionKey(DocumentKey(project,UUID.randomUUID()),UUID.randomUUID())),"revisionDigest" to digest(other.digest))))
        assertEquals(404,absentRevision.statusCode())
        assertTrue(absentRevision.body().contains("\"code\":\"NOT_FOUND\""),absentRevision.body())
        val digestMismatch=s.call("POST","/api/v1/reads",httpReadEnvelope("read_revision",
            obj("revisionKey" to revisionKey(first.key),"revisionDigest" to digest(other.digest))))
        assertEquals(400,digestMismatch.statusCode())
        assertTrue(digestMismatch.body().contains("\"code\":\"INVALID_INPUT\""),digestMismatch.body())
        val exact=s.call("POST","/api/v1/reads",httpReadEnvelope("read_revision",
            obj("revisionKey" to revisionKey(first.key),"revisionDigest" to digest(first.digest))))
        assertEquals(200,exact.statusCode())
        val data=StrictJson.decode(exact.body().toByteArray()).fields("formatVersion","kind","basis","operation","data").getValue("data")
        assertEquals(first.content.text(),(data as JObject).entries.getValue("body").string())
        val absentRefusals=absentRequest.body()+absentRevision.body()+digestMismatch.body()
        assertFalse(absentRefusals.contains(secret))
        before.assertUnchanged(HttpPinState(s.f))
    }
    @Test fun domainRejection409CarriesConfirmedOutcomeAndDiffersFromIdentityConflictOverHttp()=HttpPinServer().use { s ->
        val secret=plannerToken.substringAfterLast('.')
        val r=revision(43)
        s.f.propose(r)
        fun src(c:String?)=obj("kind" to str("revision"),"revisionKey" to revisionKey(r.key),
            "revisionDigest" to digest(r.digest),"clauseId" to (c?.let(::str) ?: JNull))
        val draft=obj("items" to JArray(listOf(obj("id" to uuid(UUID.randomUUID()),"target" to src("X"),"before" to JNull))),
            "question" to str("Review exact proposal?"),"scope" to str("Synthetic scope"),
            "rationale" to str("One source closure"),"consequences" to JArray(listOf(str("Named inputs only"))),
            "alternatives" to JArray(listOf(str("Request changes"))),"uncertainties" to JArray(emptyList()),
            "contexts" to JArray(if(r.structure.context.isEmpty())emptyList() else listOf(src(null))),
            "dependencies" to JArray(emptyList()),"informationGaps" to JArray(emptyList()))
        val requestKey=UUID.randomUUID();val requestId=UUID.randomUUID()
        val rejectCmd=CommandCodec().encode(CoreCommand(requestKey,project,CommandPayload.SubmitReview(requestId,draft,true))).decodeToString()

        val rejected=s.call("POST","/api/v1/commands",rejectCmd)
        assertEquals(409,rejected.statusCode(),rejected.body())
        val rj=StrictJson.decode(rejected.body().toByteArray()) as JObject
        assertEquals(setOf("formatVersion","kind","identity","fingerprint","validatedAt","authenticatedByCredentialId",
            "outcome","commandReplayed","publication"),rj.entries.keys)
        assertEquals("settled",rj.entries.getValue("kind").string())
        assertEquals("false",StrictJson.encode(rj.entries.getValue("commandReplayed")).decodeToString())
        val outcome=rj.entries.getValue("outcome") as JObject
        assertEquals("rejected",outcome.entries.getValue("kind").string())
        assertEquals("UNAPPROVED_INPUT",outcome.entries.getValue("code").string())
        assertTrue(rj.entries.getValue("publication") !is JNull,"published domain rejection names its canonical publication basis")
        val afterReject=HttpPinState(s.f)

        // Retrying the exact same rejected command under current authority replays the SAME receipt (commandReplayed true).
        val replay=s.call("POST","/api/v1/commands",rejectCmd)
        assertEquals(409,replay.statusCode(),replay.body())
        assertTrue(replay.body().contains("\"commandReplayed\":true"),replay.body())
        assertTrue(replay.body().contains("\"fingerprint\":\"${rj.entries.getValue("fingerprint").string()}\""),replay.body())

        // Same CommandIdentity (principal, project, submit_review operation, requestKey) with a changed payload field
        // (requireReady true -> false) is identity conflict: HTTP 409 with a DIFFERENT code and NO confirmed outcome.
        val conflictBytes=CommandCodec().encode(CoreCommand(requestKey,project,CommandPayload.SubmitReview(requestId,draft,false))).decodeToString()
        val conflict=s.call("POST","/api/v1/commands",conflictBytes)
        assertEquals(409,conflict.statusCode(),conflict.body())
        assertEquals(StrictJson.encode(obj("formatVersion" to num(1),"kind" to str("error"),"code" to str("IDENTITY_CONFLICT"))).decodeToString(),
            conflict.body())
        afterReject.assertUnchanged(HttpPinState(s.f))

        // Positive control after refusals: a fresh valid command still publishes exactly once.
        val ok=s.call("POST","/api/v1/commands",CommandCodec().encode(CoreCommand(UUID.randomUUID(),project,CommandPayload.Propose(revision(45)))).decodeToString())
        assertEquals(200,ok.statusCode(),ok.body())
        assertEquals(afterReject.revisions+1,HttpPinState(s.f).revisions)
        assertEquals(afterReject.requests,HttpPinState(s.f).requests)
        listOf(rejected,replay,conflict,ok).forEach { assertFalse(it.body().contains(secret)) }
    }
    @Test fun serviceDerivedFollowupProjectionComesFromCanonicalOldRecordsOverRealHttp()=HttpPinServer().use { s ->
        fun submitRequest(p: ReviewPacket): dev.writhelm.core.workflow.ApprovalRequest {
            val rid=UUID.randomUUID()
            val r=s.f.core(CommandPayload.Request(rid,p))
            assertTrue(r is CommandResult.Settled && r.receipt.outcome is LogicalOutcome.Success,"request settles: $r")
            return assertIs<dev.writhelm.core.workflow.WorkflowResult.Success<dev.writhelm.core.workflow.ApprovalRequest>>(
                s.f.app.readRequest(ownerToken,project,rid)).value
        }
        val rOld=revision(60,"X0");s.f.propose(rOld)
        val oldItemId=UUID.randomUUID()
        val oldReq=submitRequest(packet(listOf(ReviewItem(oldItemId,rOld.x())),listOf(rOld.contextReference())))
        val res=s.f.core(CommandPayload.Resolve(oldReq.id,oldReq.digest,oldReq.packet.digest,
            StructuredAnswer.ChangesRequired(mapOf(oldItemId to "OLD-ITEM-COMMENT-EXACT-MARKER"))),ownerToken)
        assertTrue(res is CommandResult.Settled && res.receipt.outcome is LogicalOutcome.Success,"prior ChangesRequired resolves cleanly: $res")

        val rNew=revision(61,"X1");s.f.propose(rNew)
        val nextItemId=UUID.randomUUID();val nextItem=ReviewItem(nextItemId,rNew.x())
        val link=ReviewFollowup(oldReq.id,oldReq.digest,oldReq.packet.digest,listOf(
            ReviewFollowupItem(oldItemId,nextItemId,"revised","Update exact X scope.")))
        val fPacket=ReviewPacket(listOf(nextItem),"Follow-up exact scope?","Follow-up scope","Exact prior links",
            listOf("Changes X"),listOf("Keep"),emptyList(),listOf(rNew.contextReference()),emptyList(),emptyList(),link)
        val nextReq=submitRequest(fPacket)

        fun bundleBody(id: UUID,rd: Digest,pd: Digest)=StrictJson.encode(obj("formatVersion" to num(1),"projectId" to uuid(project),
            "operation" to str("read_review_bundle"),"subject" to obj("id" to uuid(id),"requestDigest" to digest(rd),"packetDigest" to digest(pd)))).decodeToString()

        val before=HttpPinState(s.f)
        val oldBundle=s.call("POST","/api/v1/reads",bundleBody(oldReq.id,oldReq.digest,oldReq.packet.digest))
        assertEquals(200,oldBundle.statusCode(),oldBundle.body())
        val newBundle=s.call("POST","/api/v1/reads",bundleBody(nextReq.id,nextReq.digest,nextReq.packet.digest))
        assertEquals(200,newBundle.statusCode(),newBundle.body())

        val oldData=StrictJson.decode(oldBundle.body().toByteArray()) as JObject
        val oldMaterials=(oldData.entries.getValue("data") as JObject).entries.getValue("materials")
        val newData=(StrictJson.decode(newBundle.body().toByteArray()) as JObject).entries.getValue("data") as JObject
        val newMaterials=newData.entries.getValue("materials")
        val fjRaw=newData.entries.getValue("followupJSON").string()
        val fj=StrictJson.decode(fjRaw.toByteArray()) as JObject
        assertEquals(setOf("link","request","resolution","materials"),fj.entries.keys)
        // Re-review materials come from the OLD canonical request, never echoed from the NEW packet.
        assertEquals(String(StrictJson.encode(oldMaterials)),String(StrictJson.encode(fj.entries.getValue("materials"))))
        assertNotEquals(String(StrictJson.encode(newMaterials)),String(StrictJson.encode(fj.entries.getValue("materials"))))
        // Old comments come from the canonical prior resolution record retained by the service.
        assertTrue(fjRaw.contains("OLD-ITEM-COMMENT-EXACT-MARKER"),"old resolution comment retained in derived followupJSON: $fjRaw")
        assertTrue(fj.entries.getValue("resolution") !is JNull)
        val fjLink=fj.entries.getValue("link") as JObject
        assertEquals(String(StrictJson.encode(uuid(oldReq.id))),String(StrictJson.encode(fjLink.entries.getValue("requestId"))))
        before.assertUnchanged(HttpPinState(s.f))

        // Negative: wrong packetDigest on exact follow-up read refuses with HTTP 400 and leaves authoritative state unchanged.
        val badDigest=s.call("POST","/api/v1/reads",bundleBody(nextReq.id,nextReq.digest,Digest.of("wrong".toByteArray())))
        assertEquals(400,badDigest.statusCode(),badDigest.body())
        assertFalse(badDigest.body().contains(plannerToken.substringAfterLast('.')))
        before.assertUnchanged(HttpPinState(s.f))
    }
    @Test fun authTokenAndCancellationReasonNeverAppearInTraceSurfaces() {
        fun initializeBodyStr()="""{"jsonrpc":"2.0","id":"init-trace","method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"trace-pin","version":"1"}}}"""
        // Transport and MCP adapters hold no reference to the lifecycle trace sink at all.
        listOf(HttpAdapter::class.java,McpAdapter::class.java).forEach { cls ->
            assertTrue(cls.declaredFields.none { ServiceTrace::class.java.isAssignableFrom(it.type) },
                "${cls.simpleName} must not reference ServiceTrace")
            cls.declaredConstructors.forEach { c -> assertTrue(c.parameterTypes.none { ServiceTrace::class.java.isAssignableFrom(it) }) }
        }
        val traceRoot=Files.createTempDirectory("au07-trace-pin-")
        try {
            val trace=ServiceTrace.open(traceRoot,debug=true,maxBytes=65536,rotations=1)
            HttpPinServer().use { s ->
                val secret=plannerToken.substringAfterLast('.')
                val canarySecret="C".repeat(43)
                val canaryToken="wh1.$storeId.${UUID(0L,4242L)}.$canarySecret"
                // Real HTTP 401 with valid-shaped unknown secret and malformed bearer canary.
                val listProjectsBody=StrictJson.encode(obj("formatVersion" to num(1),"projectId" to uuid(project),
                    "operation" to str("list_projects"),"subject" to obj("cursor" to JNull,"pageSize" to num(8)))).decodeToString()
                val r1=s.raw("POST","/api/v1/reads",emptyList(),listProjectsBody,token=canaryToken)
                assertEquals(401,statusOf(r1))
                val r2=s.raw("POST","/api/v1/reads",listOf("Origin: http://evil.example"),listProjectsBody,token=plannerToken)
                assertEquals(403,statusOf(r2))
                // Real MCP notifications/cancelled with a secret canary reason string.
                val acceptHdr=listOf("Accept" to "application/json, text/event-stream")
                val init=s.call("POST","/mcp",initializeBodyStr(),token=plannerToken,headers=acceptHdr)
                assertEquals(200,init.statusCode(),init.body())
                val sid=init.headers().firstValue("Mcp-Session-Id").orElseThrow()
                val hdrs=acceptHdr+listOf("Mcp-Session-Id" to sid,"MCP-Protocol-Version" to "2025-11-25")
                assertEquals(202,s.call("POST","/mcp","""{"jsonrpc":"2.0","method":"notifications/initialized"}""",headers=hdrs).statusCode())
                val cancelMarker="CANCEL_SECRET_CANARY_MARKER_991_XYZ"
                val cancel=s.call("POST","/mcp","""{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":4,"reason":"$cancelMarker"}}""",headers=hdrs)
                assertEquals(202,cancel.statusCode(),cancel.body())
                assertFalse(cancel.body().contains(cancelMarker))
                assertFalse(bodyOf(r1).contains(canarySecret));assertFalse(bodyOf(r1).contains(plannerToken))
                // Feed only production-shaped supervisor/panel lifecycle facts (fixed codes, no payloads/URIs with secrets).
                trace.transition(SupervisorStatus(SupervisorPhase.FAILED,1,"native-start","NATIVE_STOP_REFUSED",true))
                trace.defect("panel","PANEL_REFUSED");trace.defect("control","CONTROL_REFUSED")
                trace.info("service","stop control-stop requested")
                val logsDir=traceRoot.resolve("private/logs")
                val files=Files.list(logsDir).use { st -> st.toList() }
                assertTrue(files.isNotEmpty())
                val allText=buildString { files.forEach { append(Files.readString(it)).append('\n') } }
                listOf(plannerToken,secret,canaryToken,canarySecret,cancelMarker,"Authorization","Bearer ","list_projects").forEach { needle ->
                    assertFalse(allText.contains(needle),"trace must not contain '$needle': $allText")
                }
            }
        } finally {
            Files.walk(traceRoot).use { st -> st.sorted(Comparator.reverseOrder()).forEach { Files.deleteIfExists(it) } }
        }
    }

    @Test fun readOnlyCredentialCannotCommandOverTransport()=HttpPinServer().use { s ->
        val command=CommandCodec().encode(CoreCommand(UUID.randomUUID(),project,CommandPayload.Propose(revision(30)))).decodeToString()
        val before=HttpPinState(s.f)
        val refused=s.call("POST","/api/v1/commands",command,token=readerToken)
        assertEquals(403,refused.statusCode())
        assertTrue(refused.body().contains("\"code\":\"FORBIDDEN\""),refused.body())
        assertFalse(refused.body().contains(readerToken.substringAfterLast('.')))
        // No revision and no rejection receipt were allocated by the refused command.
        before.assertUnchanged(HttpPinState(s.f))
        val accepted=s.call("POST","/api/v1/commands",command)
        assertEquals(200,accepted.statusCode())
        assertTrue(accepted.body().contains("\"commandReplayed\":false"),accepted.body())
        val after=HttpPinState(s.f)
        assertEquals(before.revisions+1,after.revisions)
        assertEquals(before.requests,after.requests)
        assertEquals(before.resolutions,after.resolutions)
        val readerRead=s.call("POST","/api/v1/reads",listProjectsBody,token=readerToken)
        assertEquals(200,readerRead.statusCode())
    }
}

/** One real CIO engine bound to an ephemeral loopback port. The adapter profile needs the actual
 * port, so routing is installed into the started application after the connectors resolve. */
private class HttpPinServer(options: AppOptions=AppOptions()): AutoCloseable {
    val f=AppFixture(options=options)
    val engine=embeddedServer(CIO,host="127.0.0.1",port=0) { }.start(wait=false)
    val port:Int=runBlocking { engine.engine.resolvedConnectors().first().port }
    val origin="http://127.0.0.1:$port"
    val adapter=HttpAdapter(WrithelmService(f.app),HttpProfile(origin))
    private val client=HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).connectTimeout(java.time.Duration.ofSeconds(5)).build()
    init { adapter.install(engine.application) }
    fun call(method: String,path: String,body: String="",token: String=plannerToken,media: String="application/json",
        headers: List<Pair<String,String>> = emptyList()): HttpResponse<String> {
        val builder=HttpRequest.newBuilder(URI(origin+path)).timeout(java.time.Duration.ofSeconds(20))
            .header("Authorization","Bearer $token").header("Content-Type",media)
        headers.forEach { (k,v) -> builder.header(k,v) }
        val publisher=if(body.isEmpty())HttpRequest.BodyPublishers.noBody() else HttpRequest.BodyPublishers.ofString(body)
        return client.send(builder.method(method,publisher).build(),HttpResponse.BodyHandlers.ofString())
    }
    /** Hand-written HTTP/1.1 for cases the standard client cannot express (raw Host, duplicate
     * headers, declared lengths). Always Connection: close and a bounded read timeout. */
    fun raw(method: String,path: String,headers: List<String>,body: String="",token: String?=plannerToken,
        host: String="127.0.0.1:$port",scheme: String="Bearer"): String {
        val head=buildString {
            append(method);append(' ');append(path);append(" HTTP/1.1\r\n")
            append("Host: ").append(host).append("\r\n")
            token?.let { append("Authorization: ").append(scheme).append(' ').append(it).append("\r\n") }
            if(body.isNotEmpty())append("Content-Type: application/json\r\nContent-Length: ").append(body.toByteArray().size).append("\r\n")
            headers.forEach { append(it);append("\r\n") }
            append("Connection: close\r\n\r\n")
        }
        return Socket(InetAddress.getByName("127.0.0.1"),port).use { socket ->
            socket.soTimeout=10_000
            socket.getOutputStream().write((head+body).toByteArray())
            socket.getOutputStream().flush()
            // Half-close: the engine's request pipeline completes a body copy at EOF, so the
            // server can finish the exchange and close even when the declared length was never sent.
            socket.shutdownOutput()
            socket.getInputStream().readBytes().decodeToString()
        }
    }
    override fun close() {
        runBlocking { adapter.mcp.close() }
        engine.stop(0,5000)
        client.close()
        f.close()
    }
}

private fun statusOf(response: String): Int {
    val line=response.substringBefore("\r\n")
    return line.split(" ").getOrNull(1)?.toIntOrNull() ?: fail("unparseable status line: $line")
}
private fun bodyOf(response: String)=response.substringAfter("\r\n\r\n","")

/** Authoritative state snapshot: access basis plus core record cardinalities. */
private class HttpPinState(f: AppFixture) {
    private val view=f.app.captureRead(plannerToken)
    val basis=view.access.basis
    private val snapshot=view.workflow.snapshot()
    val revisions=snapshot.revisions.size
    val requests=snapshot.requests.size
    val resolutions=snapshot.resolutions.size
    val records=CoreRecordCodec.records(snapshot).toList().size
    fun assertUnchanged(later: HttpPinState) {
        assertEquals(basis,later.basis,"authoritative basis moved")
        assertEquals(revisions,later.revisions,"revision records moved")
        assertEquals(requests,later.requests,"request records moved")
        assertEquals(resolutions,later.resolutions,"resolution records moved")
        assertEquals(records,later.records,"core record count moved")
    }
}

private val listProjectsBody=StrictJson.encode(obj("formatVersion" to num(1),"projectId" to JNull,
    "operation" to str("list_projects"),"subject" to obj("cursor" to JNull,"pageSize" to num(8)))).decodeToString()
private val httpMcpInitializeBody="""{"jsonrpc":"2.0","id":"init","method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"k4-pin-client","version":"1"}}}"""
private fun httpReadEnvelope(op: String,subject: JsonValue): String=
    StrictJson.encode(obj("formatVersion" to num(1),"projectId" to uuid(project),"operation" to str(op),"subject" to subject)).decodeToString()
