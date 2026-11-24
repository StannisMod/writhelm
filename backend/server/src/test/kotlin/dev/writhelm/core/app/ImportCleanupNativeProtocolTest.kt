// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.store.GitOid
import java.io.ByteArrayInputStream
import java.io.DataInputStream
import java.nio.file.Path
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

class ImportCleanupNativeProtocolTest {
    private fun id(n:Int)=UUID(0,n.toLong())
    private fun hash(s:String)=Digest.of(s.toByteArray())
    private val owner=ImportActor(id(3),"ses_native_cleanup",0)
    private val enrollment=ImportCleanupEnrollment(Path.of("/enrolled-source"),Path.of("/private-custody"),
        ImportNativeObject(10,11),ImportNativeObject(10,12))
    private val nativeSource=ImportNativeObject(10,13)
    private val facts=object:ImportFacts {
        override fun knowledgeAvailable(reference:KnowledgeReference)=true
        override fun sourceUnchanged(source:ImportSource)=true
        override fun cleanupConfirmed(item:ImportCleanup,evidence:Digest)=true
        override fun gitCheckpointReady(importId:UUID)=false
        override fun cleanupQuiescent(importId:UUID)=true
    }
    private fun cleaning(mixed:Boolean=false):ImportState {
        val bytes="prefix\r\nrule\r\ntail".toByteArray()
        val source=ImportSource(id(4),"AGENTS.md",
            if(mixed)ImportSourceKind.MIXED_FILE else ImportSourceKind.AGENT_FILE,
            bytes,listOf(if(mixed)ImportRange(8,14) else ImportRange(0,bytes.size)),
            if(mixed)id(5) else null)
        var state=ImportState.open(id(1),id(2),owner).begin(hash("consent"))
        if(mixed) {
            val q=ImportQuestion(id(5),ImportQuestionKind.SOURCE_BOUNDARY,source.boundarySubject,
                "Exact rule fragment",listOf("8..14"))
            state=state.ask(q).answer(q.id,q.subject,"confirmed")
        }
        state=state.source(source)
        val doc=DocumentRevision(RevisionKey(DocumentKey(id(1),id(6)),id(7)),Utf8Content.fromText("rule"),
            StructureIndex(listOf(ClauseSpan(ClauseId("RULE"),ByteSpan(0,4))),emptyList()))
        state=state.map(ImportMapping(source.id,source.digest,source.ranges.single(),
            listOf(doc.clauseReference(ClauseId("RULE")))),facts)
        state=state.survey(ImportSurvey(listOf("root surveyed"),state.sources.mapValues { it.value.digest },emptyMap(),emptyList()))
        return state.reconcile(hash("reconciled"),facts).prepareCleanup(mapOf(source.id to id(8)),facts)
    }
    private fun context(state:ImportState)=ImportEvidenceContext(id(9),GitOid("sha1","1".repeat(40)),
        state.projectId,state.importId,state.owner,hash("enrolled binding"),state.version,id(10),
        "native-cleanup",hash("command"))
    private fun DataInputStream.text():String=ByteArray(readInt()).also(::readFully).toString(Charsets.UTF_8)
    private fun DataInputStream.blob():ByteArray=ByteArray(readInt()).also(::readFully)
    private fun DataInputStream.id()=UUID(readLong(),readLong())

    @Test fun `request encodes only canonical prepared bytes and exact mixed remainder`() {
        for(mixed in listOf(false,true)) {
            val state=cleaning(mixed)
            val request=ImportCleanupNativeProtocol.effect(enrollment,ImportCleanupNativeOperation.APPLY,id(11),
                context(state),state,id(4),nativeSource)
            DataInputStream(ByteArrayInputStream(request)).use { d ->
                assertContentEquals(byteArrayOf(87,73,67,76,0,0,0,1),ByteArray(8).also(d::readFully))
                assertEquals(2,d.readInt())
                assertEquals("/enrolled-source",d.text());assertEquals("/private-custody",d.text())
                assertEquals(listOf(10L,11L,10L,12L),List(4){d.readLong()})
                assertEquals(id(11),d.id());assertEquals(id(0),d.id());assertEquals(id(8),d.id())
                d.readFully(ByteArray(32))
                assertEquals("AGENTS.md",d.text());assertEquals(10L,d.readLong());assertEquals(13L,d.readLong())
                assertEquals(if(mixed)1 else 0,d.readInt())
                assertContentEquals(state.sources.getValue(id(4)).bytes(),d.blob())
                assertContentEquals(if(mixed)"prefix\r\ntail".toByteArray() else byteArrayOf(),d.blob())
                assertEquals(-1,d.read())
            }
        }
    }
    @Test fun `foreign stale and unprepared requests are rejected`() {
        val state=cleaning()
        val context=context(state)
        for(wrong in listOf(context.copy(projectId=id(99)),context.copy(importId=id(99)),
            context.copy(owner=owner.copy(generation=1)),context.copy(basisVersion=state.version-1))) {
            assertEquals(ImportProblem.STALE,assertFailsWith<ImportFault> {
                ImportCleanupNativeProtocol.effect(enrollment,ImportCleanupNativeOperation.APPLY,id(11),
                    wrong,state,id(4),nativeSource)
            }.problem)
        }
        val unprepared=ImportState.open(id(1),id(2),owner).begin(hash("consent"))
        assertEquals(ImportProblem.INVALID_PHASE,assertFailsWith<ImportFault> {
            ImportCleanupNativeProtocol.effect(enrollment,ImportCleanupNativeOperation.APPLY,id(11),
                context(unprepared),unprepared,id(4),nativeSource)
        }.problem)
    }
    @Test fun `recovery preserves physical intent bytes across command and H changes`() {
        val state=cleaning()
        val initial=context(state)
        val continued=state.checkpoint(ImportProgress(state.version,"resume prepared effect",
            emptyList(),emptyList(),listOf(id(8)),emptyList()))
        val recovered=initial.copy(head=GitOid("sha1","2".repeat(40)),requestKey=id(90),
            fingerprint=hash("recovery command"),basisVersion=continued.version)
        val before=ImportCleanupNativeProtocol.effect(enrollment,ImportCleanupNativeOperation.APPLY,id(11),
            initial,state,id(4),nativeSource)
        val after=ImportCleanupNativeProtocol.effect(enrollment,ImportCleanupNativeOperation.CONTINUE,id(11),
            recovered,continued,id(4),nativeSource)
        assertContentEquals(before.copyOfRange(12,before.size),after.copyOfRange(12,after.size))
    }
    @Test fun `confirmed effects cannot be dispatched for execution again`() {
        val state=cleaning().confirmCleanup(id(4),hash("retained evidence"),facts)
        for(operation in listOf(ImportCleanupNativeOperation.APPLY,ImportCleanupNativeOperation.CONTINUE)) {
            assertEquals(ImportProblem.INVALID_PHASE,assertFailsWith<ImportFault> {
                ImportCleanupNativeProtocol.effect(enrollment,operation,id(11),context(state),state,id(4),nativeSource)
            }.problem)
        }
        assertTrue(ImportCleanupNativeProtocol.effect(enrollment,ImportCleanupNativeOperation.OBSERVE,id(11),
            context(state),state,id(4),nativeSource).isNotEmpty())
    }
}
