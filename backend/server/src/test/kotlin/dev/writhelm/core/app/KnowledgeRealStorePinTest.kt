// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.auth.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.store.*
import dev.writhelm.core.workflow.*
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.*
import org.junit.jupiter.api.Test

/**
 * Independent pins for K-APP-04 (revision-bound exact reads), K-APP-06/O7 (publication and
 * restart preserve a whole authority state), AU-09 (whole vs core-only export) and app-level
 * PB-03, all against the real Git store behind MechanismApp.
 */
class KnowledgeRealStorePinTest {
    private class Exotic(val revision: DocumentRevision,val context: ByteArray,val x: ByteArray,val y: ByteArray)
    private fun exotic(n: Int): Exotic {
        val c="Заголовок — контекст Ω\r\n"; val x="Пункт X → проверка 条款 β\r\n"; val y="Пункт Y без финального перевода строки"
        val cb=c.toByteArray(); val xb=x.toByteArray(); val yb=y.toByteArray(); val text=cb+xb+yb
        val revision=DocumentRevision(RevisionKey(DocumentKey(project,id(20)),id(n)),Utf8Content.fromBytes(text),
            StructureIndex(listOf(ClauseSpan(ClauseId("X"),ByteSpan(cb.size,cb.size+xb.size)),ClauseSpan(ClauseId("Y"),ByteSpan(cb.size+xb.size,text.size))),listOf(ByteSpan(0,cb.size))))
        return Exotic(revision,cb,xb,yb)
    }
    /** Light read-only store ports mirroring the app genesis headers; never a second authority. */
    private fun storePorts()=StorePorts(
        mapOf("auth" to NamespaceValidator(StrictJson.decode(AuthRecordCodec().header())) { },
            "policy" to NamespaceValidator(obj("formatVersion" to num(1))) { }),
        { _,_,_,_-> },{ _,_-> })
    /** Direct filesystem observation of the loose state ref; no process is spawned by the test. */
    private fun refState(path: Path): String=Files.readString(path.resolve("data.git/refs/heads/state")).trim()

    @Test fun `revision bound reads return exact utf8 crlf and final newline bytes across restart and denial`() {
        val path=directory(); val e=exotic(100)
        AppFixture(path).use { f ->
            f.propose(e.revision)
            assertContentEquals(e.x,value(f.app.readClause(readerToken,e.revision.x())).located.content.bytes())
            assertContentEquals(e.y,value(f.app.readClause(readerToken,e.revision.y())).located.content.bytes())
            val request=f.request(packet(listOf(ReviewItem(f.next(),e.revision.x()),ReviewItem(f.next(),e.revision.y()),ReviewItem(f.next(),e.revision.contextReference())),listOf(e.revision.contextReference())))
            settled(f.answer(request))
            assertContentEquals(e.x,value(f.app.readClause(readerToken,e.revision.x())).located.content.bytes())
            settled(f.core(CommandPayload.Revoke(reader),ownerToken))
            assertEquals(WorkflowResult.Failure(WorkflowProblem.FORBIDDEN),f.app.readClause(readerToken,e.revision.x()))
            assertEquals(WorkflowResult.Failure(WorkflowProblem.FORBIDDEN),f.app.approvalTrace(readerToken,e.revision.x()))
            assertContentEquals(e.x,value(f.app.readClause(ownerToken,e.revision.x())).located.content.bytes())
        }
        MechanismApp.open(path,storeId).use { app ->
            assertContentEquals(e.x,value(app.readClause(ownerToken,e.revision.x())).located.content.bytes())
            assertContentEquals(e.y,value(app.readClause(ownerToken,e.revision.y())).located.content.bytes())
            assertEquals(WorkflowResult.Failure(WorkflowProblem.FORBIDDEN),app.readClause(readerToken,e.revision.x()))
        }
    }

    @Test fun `whole service export spans every namespace while core only export stays core with identical bytes`() {
        val path=directory()
        val f=AppFixture(path)
        val a=revision(100)
        f.propose(a)
        val request=f.request(packet(listOf(ReviewItem(f.next(),a.x()),ReviewItem(f.next(),a.y()),ReviewItem(f.next(),a.contextReference())),listOf(a.contextReference())))
        settled(f.answer(request))
        val assessment=f.assess(refs(a))
        f.pin(listOf(a.x(),a.y()),listOf(a.contextReference()),assessment)
        val core=mutableMapOf<String,ByteArray>()
        CoreSnapshotCodec().export(f.app.captureRead(readerToken).workflow) { entry -> core[entry.path]=entry.bytes() }
        f.close()
        assertTrue(core.keys.all { it.startsWith("core/") })
        assertTrue("core/format.json" in core.keys)
        assertTrue(core.keys.any { it.startsWith("core/bodies/") })
        assertTrue(core.keys.any { it.startsWith("core/records/revisions/") })
        assertTrue(core.keys.any { it.startsWith("core/records/manifests/") })
        assertFalse(core.keys.any { it.startsWith("auth/") || it.startsWith("policy/") || it.startsWith("commands/") || it=="store.json" })
        GitCommandStore.open(path,storeId,storePorts()).use { s ->
            s.read(project,ReadAccess { _,_->true }) { snapshot ->
                val whole=snapshot.entries.keys
                assertTrue(core.keys.all { it in whole })
                listOf("store.json","core/format.json","auth/format.json","policy/format.json","policy/admission.json","commands/format.json").forEach { p -> assertTrue(p in whole,p) }
                assertTrue(whole.any { it.startsWith("auth/records/") })
                assertTrue(whole.any { it.startsWith("commands/receipts/") })
                core.forEach { (p,b) -> assertContentEquals(b,snapshot.file(p)!!) }
            }
        }
    }

    @Test fun `a settled command publishes body approval provenance and receipt as one whole state`() {
        val path=directory()
        val f=AppFixture(path)
        val a=revision(100)
        f.propose(a)
        val request=f.request(packet(listOf(ReviewItem(f.next(),a.x()),ReviewItem(f.next(),a.y()),ReviewItem(f.next(),a.contextReference())),listOf(a.contextReference())))
        settled(f.answer(request))
        val assessment=f.assess(refs(a))
        val manifestId=f.next(); val pinKey=f.next()
        val before=f.app.captureRead(readerToken).access.basis
        val result=settled(f.core(CommandPayload.Pin(manifestId,f.next(),listOf(a.x(),a.y()),listOf(a.contextReference()),emptyList(),assessment),plannerToken,pinKey))
        assertEquals(before,result.receipt.validatedAt)
        assertEquals(f.app.captureRead(readerToken).access.basis,result.publication)
        val manifest=value(f.app.readManifest(readerToken,project,manifestId))
        assertEquals(request.id,manifest.provenance.getValue(a.x()).requestId)
        val trace=value(f.app.approvalTrace(readerToken,a.x()))
        assertEquals(request.id,trace.requestId); assertEquals(owner,trace.approvedBy)
        f.close()
        val pinPath=dev.writhelm.core.store.CommandIdentity(planner,project,"pin_consumer",pinKey).path
        GitCommandStore.open(path,storeId,storePorts()).use { s ->
            s.read(project,ReadAccess { _,_->true }) { snapshot ->
                val receipt=JournalCodec.decode(snapshot.file(pinPath)!!,pinPath)
                assertEquals(storeId,receipt.storeId)
                assertEquals(planner,receipt.identity.principalId)
                assertEquals(pinKey,receipt.identity.requestKey)
                assertEquals(1,receipt.fingerprintVersion)
                val outcome=assertIs<LogicalOutcome.Success>(receipt.outcome)
                assertEquals("pin_consumer",outcome.operation); assertFalse(outcome.domainReplayed)
                assertEquals(manifestId,uuid(outcome.result))
                assertEquals(listOf(RecordKey("core","manifests",uuid(manifestId)).path),receipt.writes.map { it.path })
                assertContentEquals("Scope\nX0\nY0\n".toByteArray(),snapshot.file(bodyPath(a.content.digest))!!)
                assertTrue(snapshot.entries.keys.any { it.startsWith("core/records/approvals/") })
            }
        }
    }

    @Test fun `publication failure before the ref update leaves the old whole state fenced as unknown`() {
        val path=directory()
        val driver=PublicationDriver { _,_,_ -> throw StoreFault(StoreProblem.UNAVAILABLE) }
        val f=AppFixture(path,genesis(),AppOptions(publication=driver))
        val a=revision(100); val key=f.next()
        val bytes=CommandCodec().encode(CoreCommand(key,project,CommandPayload.Propose(a)))
        val before=refState(path)
        assertIs<CommandResult.Unknown>(f.app.execute(plannerToken,bytes))
        assertTrue(Files.exists(path.resolve("publication-in-flight")))
        assertEquals(before,refState(path))
        assertIs<CommandResult.Unknown>(f.app.execute(plannerToken,bytes))
        assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault> { f.app.readClause(readerToken,a.x()) }.problem)
        f.close()
        assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault> { MechanismApp.open(path,storeId) }.problem)
        assertTrue(Files.exists(path.resolve("runtime-active")))
    }

    @Test fun `ambiguous reply after a real update reconciles to the original receipt without duplicate`() {
        val path=directory()
        val driver=PublicationDriver { git,h,c -> git.update(h,c).checked(); GitReply(1,byteArrayOf(),"injected reply loss".toByteArray()) }
        val f=AppFixture(path,genesis(),AppOptions(publication=driver))
        val a=revision(100); val key=f.next()
        val bytes=CommandCodec().encode(CoreCommand(key,project,CommandPayload.Propose(a)))
        val first=settled(f.app.execute(plannerToken,bytes))
        assertTrue(first.commandReplayed); assertNull(first.publication)
        assertContentEquals("X0\n".toByteArray(),value(f.app.readClause(readerToken,a.x())).located.content.bytes())
        val published=refState(path)
        val second=settled(f.app.execute(plannerToken,bytes))
        assertTrue(second.commandReplayed)
        assertEquals(first.receipt.path,second.receipt.path)
        assertEquals(first.receipt.fingerprint,second.receipt.fingerprint)
        assertEquals(published,refState(path))
        f.close()
        MechanismApp.open(path,storeId).use { app ->
            assertContentEquals("X0\n".toByteArray(),value(app.readClause(ownerToken,a.x())).located.content.bytes())
        }
        GitCommandStore.open(path,storeId,storePorts()).use { s ->
            assertEquals(1,s.read(project,ReadAccess { _,_->true }) { it.entries.keys.count { p -> p.startsWith("commands/receipts/") } })
        }
    }

    @Test fun `lost response after a real update keeps the new state durable but fenced`() {
        val path=directory()
        val driver=PublicationDriver { git,h,c -> git.update(h,c).checked(); throw StoreFault(StoreProblem.RECOVERY_REQUIRED) }
        val f=AppFixture(path,genesis(),AppOptions(publication=driver))
        val a=revision(100); val key=f.next()
        val bytes=CommandCodec().encode(CoreCommand(key,project,CommandPayload.Propose(a)))
        val before=refState(path)
        assertIs<CommandResult.Unknown>(f.app.execute(plannerToken,bytes))
        assertNotEquals(before,refState(path))
        assertTrue(Files.exists(path.resolve("publication-in-flight")))
        f.close()
        assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault> { MechanismApp.open(path,storeId) }.problem)
    }

    @Test fun `same key different operations stay independent app commands and revoked replay is denied`() {
        val path=directory()
        val f=AppFixture(path)
        val a=revision(100); val b=revision(101,"X1"); val key=f.next()
        val first=settled(f.core(CommandPayload.Propose(a),plannerToken,key))
        assertFalse(first.commandReplayed)
        val second=settled(f.core(CommandPayload.Assess(ConsistencyAssessment(f.next(),project,refs(a),"Точная синтетическая оценка согласованности",emptyList(),emptyList())),plannerToken,key))
        assertFalse(second.commandReplayed)
        assertNotEquals(first.receipt.path,second.receipt.path)
        val replay=settled(f.core(CommandPayload.Propose(a),plannerToken,key))
        assertTrue(replay.commandReplayed)
        assertIs<CommandResult.IdentityConflict>(f.core(CommandPayload.Propose(b),plannerToken,key))
        assertEquals(WorkflowResult.Failure(WorkflowProblem.INVALID_REFERENCE),f.app.readClause(readerToken,b.x()))
        val revokeKey=f.next()
        settled(f.core(CommandPayload.Revoke(planner),ownerToken,revokeKey))
        assertIs<CommandResult.Denied>(f.app.execute(plannerToken,CommandCodec().encode(CoreCommand(key,project,CommandPayload.Propose(a)))))
        f.close()
        val revokePath=dev.writhelm.core.store.CommandIdentity(owner,project,"revoke_access",revokeKey).path
        GitCommandStore.open(path,storeId,storePorts()).use { s ->
            s.read(project,ReadAccess { _,_->true }) { snapshot ->
                val receipt=JournalCodec.decode(snapshot.file(revokePath)!!,revokePath)
                val paths=receipt.writes.map { it.path }
                assertEquals(2,paths.size)
                assertTrue(paths.any { it.startsWith("auth/records/grant-guards/") })
                assertTrue(paths.any { it.startsWith("core/records/grants/") })
            }
        }
    }
}
