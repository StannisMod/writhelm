// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.store.GitOid
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

class ImportMachineEvidenceTest {
    private fun id(n:Int)=UUID(0,n.toLong())
    private fun hash(s:String)=Digest.of(s.toByteArray())
    private val context=ImportEvidenceContext(id(1),GitOid("sha1","1".repeat(40)),id(2),id(3),
        ImportActor(id(4),"ses_import_fixture",0),hash("root binding"),2,id(5),"import_record_source",hash("command"))
    private val observation=ImportMachineObservation("synthetic-test-only",hash("root identity"),hash("root registration"),
        listOf(ImportSourceObservation(id(6),"instructions.md",hash("exact input"),hash("file object"))),
        emptyList(),null,null)
    private fun retained()=RetainedImportEvidence.create(id(7),context,observation)

    @Test fun `exact retained original verifies after codec roundtrip without keys or live files`() {
        val original=retained()
        val restored=RetainedImportEvidence.decode(StrictJson.decode(original.bytes()))
        assertContentEquals(original.bytes(),restored.bytes())
        assertEquals(observation.sources,restored.verify(context,original.bytes()).sources)
        assertEquals(setOf("formatVersion","locatorId","digest","payload"),(restored.json() as JObject).entries.keys)
    }
    @Test fun `digest alone or a changed canonical observation cannot impersonate native custody`() {
        val original=retained()
        assertEquals(ImportProblem.INCOMPLETE,assertFailsWith<ImportFault> {
            original.verify(context,null)
        }.problem)
        val forged=RetainedImportEvidence.create(original.locatorId,context,
            ImportMachineObservation("synthetic-test-only",hash("different root"),hash("root registration"),
                observation.sources,emptyList(),null,null))
        // Even a structurally valid replacement with a recomputed digest is not the retained original.
        val restored=RetainedImportEvidence.decode(StrictJson.decode(forged.bytes()))
        assertEquals(ImportProblem.INCOMPLETE,assertFailsWith<ImportFault> {
            restored.verify(context,original.bytes())
        }.problem)
        val envelope=original.json() as JObject
        assertFailsWith<CodecFault> { RetainedImportEvidence.decode(JObject(envelope.entries+("digest" to digest(hash("forged"))))) }
    }
    @Test fun `an authentic original cannot be replayed for another H command root project or generation`() {
        val original=retained()
        listOf(context.copy(head=GitOid("sha1","2".repeat(40))),context.copy(storeId=id(50)),
            context.copy(projectId=id(51)),context.copy(importId=id(52)),context.copy(requestKey=id(53)),
            context.copy(rootBinding=hash("other root")),context.copy(basisVersion=3),
            context.copy(owner=context.owner.copy(generation=1)),
            context.copy(owner=context.owner.copy(sessionId="ses_other")),
            context.copy(fingerprint=hash("other command")),context.copy(operation="import_prepare_cleanup")).forEach {
            assertEquals(ImportProblem.STALE,assertFailsWith<ImportFault> { original.verify(it,original.bytes()) }.problem)
        }
    }
}
