// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.store.*
import java.io.IOException
import java.nio.file.NoSuchFileException
import java.util.UUID

/** Implemented by the existing protected native custody/control boundary, never by model tools.
 * retain must finish durable publication before returning; partial/missing originals stay held. */
internal interface ImportObservationCustody {
    fun retain(locatorId:UUID,bytes:ByteArray)
    fun original(locatorId:UUID):ByteArray?
}
/** Trusted enrollment input. No path, owner, receipt or registration is accepted from import commands.
 * The source adapter separately verifies its actual held root on every read. */
internal data class RegisteredImportSource(val projectId:UUID,val owner:ImportActor,
    val binding:Digest,val enrollmentReceipt:Digest,val source:ImportSourceAccess)

/** Real source reads with the existing descriptor-relative adapter and protected-original contract.
 * This profile intentionally supplies NO cleanup/fencing/Git fact. It cannot authorize a deletion,
 * confirm an effect or finish an import merely because the files currently look unchanged. */
internal class ReadOnlyImportEvidence(registrations:Collection<RegisteredImportSource>,
    private val custody:ImportObservationCustody):H1ImportEvidence {
    private val registrations=java.util.List.copyOf(registrations)
    init {
        require(this.registrations.size<=4096)
        require(this.registrations.map { Triple(it.projectId,it.owner,it.binding) }.distinct().size==this.registrations.size)
    }
    override fun observe(context:ImportEvidenceContext,state:ImportState?,command:ImportCommand?):RetainedImportEvidence {
        val registration=registrations.singleOrNull {
            it.projectId==context.projectId && it.owner==context.owner && it.binding==context.rootBinding
        } ?: throw ImportFault(ImportProblem.FORBIDDEN)
        val requested=when(val p=command?.payload) {
            is ImportPayload.Source -> listOf(p.source)
            is ImportPayload.ReplaceSource -> listOf(p.source)
            is ImportPayload.Reconcile -> state?.sources.orEmpty().values.filter { state?.cleanup?.get(it.id)?.confirmedEvidence==null }
            is ImportPayload.PrepareCleanup -> state?.sources.orEmpty().values.filter { it.id !in state?.cleanup.orEmpty() }
            else -> emptyList()
        }
        try {
            val root=registration.source.rootIdentity()
            val sources=requested.map { source ->
                val read=registration.source.read(source.path)
                // pathIdentity describes the sampled path object, not an exclusion of outside writers.
                ImportSourceObservation(source.id,source.path,read.digest,read.pathIdentity)
            }
            if(root!=registration.source.rootIdentity())throw ImportSourceUnavailable()
            val retained=RetainedImportEvidence.create(UUID.randomUUID(),context,
                ImportMachineObservation("secure-directory-stream-read-only-v1",root,registration.enrollmentReceipt,
                    sources,emptyList(),null,null))
            custody.retain(retained.locatorId,retained.bytes())
            retained.verify(context,custody.original(retained.locatorId))
            return retained
        }catch(_:NoSuchFileException) {
            throw ImportFault(ImportProblem.SOURCE_CHANGED)
        }catch(_:ImportSourceUnavailable) {
            fail(StoreProblem.UNAVAILABLE)
        }catch(_:IOException) {
            fail(StoreProblem.UNAVAILABLE)
        }
    }
    override fun original(context:ImportEvidenceContext,locatorId:UUID):ByteArray?=custody.original(locatorId)
}
