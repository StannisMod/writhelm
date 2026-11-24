// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.importing.*
import java.util.UUID
import dev.writhelm.core.knowledge.Digest

internal fun interface ImportGitCheckpoints { fun current(importId:UUID,cleanupPlan:Digest):ImportGitObservation? }
internal fun interface ImportOwnershipFences {
    fun currentFence(context:ImportEvidenceContext,state:ImportState):ImportFenceObservation?
}

/** Real retained cleanup receipts supplement actual read-only source observations.
 * Historical audit reads only the final immutable observation original. A settled
 * effect receipt is NOT current fencing or a Git checkpoint. */
internal class CooperativeImportEvidence(private val sources:H1ImportEvidence,
    private val plans:H1ImportCleanupPlans,private val receipts:ImportCleanupReceipts,
    private val custody:ImportObservationCustody,private val git:ImportGitCheckpoints?=null,
    private val ownership:ImportOwnershipFences?=null):H1ImportEvidence {
    override fun observe(context:ImportEvidenceContext,state:ImportState?,command:ImportCommand?):RetainedImportEvidence {
        val original=sources.observe(context,state,command)
        val base=original.verify(context,sources.original(context,original.locatorId))
        val requested=(command?.payload as? ImportPayload.ConfirmCleanup)?.source
        val effects=if(state!=null && requested!=null) {
            val item=state.cleanup[requested] ?: throw ImportFault(ImportProblem.INCOMPLETE)
            val receipt=receipts.cleanupReceiptOriginal(item.intentId) ?: throw ImportFault(ImportProblem.INCOMPLETE)
            listOf(plans.effect(context,state,item,receipt))
        }else emptyList()
        val retained=RetainedImportEvidence.create(UUID.randomUUID(),context,ImportMachineObservation(
            "linux-cooperative-retained-effects-v1",base.rootIdentity,base.rootReceipt,base.sources,effects,
            if(command?.payload is ImportPayload.ActivateOwnership && state!=null)ownership?.currentFence(context,state) else null,
            if(command?.payload is ImportPayload.Complete && state!=null)git?.current(state.importId,cleanupPlanDigest(state)) else null))
        custody.retain(retained.locatorId,retained.bytes())
        retained.verify(context,custody.original(retained.locatorId))
        return retained
    }
    override fun original(context:ImportEvidenceContext,locatorId:UUID)=custody.original(locatorId)
}
