// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.store.GitOid
import java.nio.file.Files
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

/** Actual descriptor-relative source reads. Custody is an explicit TEST double, not installed
 * native transport/persistence qualification, and no source write/cleanup operation exists here. */
class ReadOnlyImportEvidenceTest {
    private fun id(n:Int)=UUID(0,n.toLong())
    private fun hash(s:String)=Digest.of(s.toByteArray())
    private val owner=ImportActor(id(4),"ses_registered_import",0)
    private val context=ImportEvidenceContext(id(1),GitOid("sha1","1".repeat(40)),id(2),id(3),owner,
        hash("enrolled root binding"),1,id(5),"import_record_source",hash("command"))
    private class Custody:ImportObservationCustody {
        val originals=linkedMapOf<UUID,ByteArray>()
        var hideOriginals=false
        override fun retain(locatorId:UUID,bytes:ByteArray) { check(originals.putIfAbsent(locatorId,bytes.copyOf())==null) }
        override fun original(locatorId:UUID)=if(hideOriginals)null else originals[locatorId]?.copyOf()
    }
    private fun command(source:ImportSource)=ImportCommand(context.projectId,context.importId,context.requestKey,1,0,ImportPayload.Source(source))
    private fun registration(root:java.nio.file.Path)=RegisteredImportSource(context.projectId,owner,context.rootBinding,
        hash("trusted enrollment receipt"),ImportSourceAccess(root))

    @Test fun `non Git source uses real bytes not caller digest and history needs no current source`() {
        val root=directory();val path=root.resolve("instructions.md")
        Files.writeString(path,"Original rule.\n")
        assertFalse(Files.exists(root.resolve(".git")))
        val source=ImportSource(id(6),"instructions.md",ImportSourceKind.AGENT_FILE,"Original rule.\n".toByteArray(),
            listOf(ImportRange(0,15)))
        val custody=Custody();val provider=ReadOnlyImportEvidence(listOf(registration(root)),custody)
        val first=provider.observe(context,null,command(source))
        assertEquals(source.digest,first.verify(context,provider.original(context,first.locatorId)).sources.single().digest)
        Files.writeString(path,"Changed rule.\n")
        val fresh=provider.observe(context,null,command(source))
        assertNotEquals(source.digest,fresh.verify(context,provider.original(context,fresh.locatorId)).sources.single().digest)
        // A restart can verify the old observation without any current source registration/file.
        Files.delete(path)
        val historyOnly=ReadOnlyImportEvidence(emptyList(),custody)
        assertEquals(source.digest,first.verify(context,historyOnly.original(context,first.locatorId)).sources.single().digest)
        assertFailsWith<ImportFault> { historyOnly.observe(context,null,command(source)) }
    }
    @Test fun `missing custody original holds first admission and foreign logical bindings cannot read the root`() {
        val root=directory();Files.writeString(root.resolve("rule.md"),"rule")
        val source=ImportSource(id(6),"rule.md",ImportSourceKind.AGENT_FILE,"rule".toByteArray(),listOf(ImportRange(0,4)))
        val custody=Custody();val provider=ReadOnlyImportEvidence(listOf(registration(root)),custody)
        listOf(context.copy(projectId=id(90)),context.copy(rootBinding=hash("other root")),
            context.copy(owner=owner.copy(sessionId="ses_other")),context.copy(owner=owner.copy(generation=1))).forEach {
            assertEquals(ImportProblem.FORBIDDEN,assertFailsWith<ImportFault> { provider.observe(it,null,command(source)) }.problem)
        }
        assertTrue(custody.originals.isEmpty())
        custody.hideOriginals=true
        assertEquals(ImportProblem.INCOMPLETE,assertFailsWith<ImportFault> { provider.observe(context,null,command(source)) }.problem)
        assertEquals("rule",Files.readString(root.resolve("rule.md")))
    }
    @Test fun `read only observer never echoes caller cleanup completion or fencing claims`() {
        val root=directory();Files.writeString(root.resolve("rule.md"),"rule")
        val custody=Custody();val provider=ReadOnlyImportEvidence(listOf(registration(root)),custody)
        val command=ImportCommand(context.projectId,context.importId,context.requestKey,1,0,
            ImportPayload.ConfirmCleanup(id(6),hash("caller claims deletion")))
        val retained=provider.observe(context,null,command)
        val observed=retained.verify(context,provider.original(context,retained.locatorId))
        assertTrue(observed.effects.isEmpty());assertNull(observed.fence);assertNull(observed.git)
        assertEquals("rule",Files.readString(root.resolve("rule.md")))
    }
}
