// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.Digest
import java.util.UUID

/** Synthetic machine observations in TEST custody, not installed qualification.
 * Verification uses retained ORIGINAL facts even if today's fixture flags change. */
internal open class SyntheticImportEvidence:H1ImportEvidence {
    private val originals=linkedMapOf<UUID,ByteArray>()
    var gitReady=false
    var effectsReady=false
    var observationCalls=0
        private set
    private fun hash(s:String)=Digest.of(s.toByteArray())
    override fun observe(context:ImportEvidenceContext,state:ImportState?,command:ImportCommand?):RetainedImportEvidence {
        observationCalls++
        val supplied=when(val p=command?.payload) {
            is ImportPayload.Source -> p.source
            is ImportPayload.ReplaceSource -> p.source
            else -> null
        }
        val sources=(state?.sources.orEmpty()+listOfNotNull(supplied).associateBy { it.id }).values.map {
            ImportSourceObservation(it.id,it.path,it.digest,hash("synthetic file object ${it.id}"))
        }
        val confirmation=command?.payload as? ImportPayload.ConfirmCleanup
        val effects=if(effectsReady)state?.cleanup.orEmpty().values.map {
            ImportEffectObservation(it.sourceId,it.intentId,it.before,it.after,
                it.confirmedEvidence ?: confirmation?.takeIf { p->p.source==it.sourceId }?.evidence ?: hash("synthetic unobserved effect"))
        }else emptyList()
        val git=if(gitReady && state!=null)ImportGitObservation("not-a-git-project",cleanupPlanDigest(state),null,null,null,null)else null
        val retained=RetainedImportEvidence.create(UUID.randomUUID(),context,ImportMachineObservation("synthetic-test-only",
            hash("synthetic root object"),hash("synthetic root registration"),sources,effects,
            ImportFenceObservation(context.owner.generation,hash("synthetic logical writer fence")),git))
        check(originals.put(retained.locatorId,retained.bytes())==null)
        return retained
    }
    override fun original(context:ImportEvidenceContext,locatorId:UUID):ByteArray?=originals[locatorId]?.copyOf()
}
