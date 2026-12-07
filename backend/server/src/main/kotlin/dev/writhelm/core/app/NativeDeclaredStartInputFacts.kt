// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.work.*
import java.util.UUID

/** C4: current declared-packet materialization for REQUEST start, never native delivery or semantic
 * discovery certification. Actual held-packet, execution admission, ACTIVE and release stay separate.
 * The adapter has no write/native/provider capability and returns unchanged facts on every gap. */
internal class NativeDeclaredStartInputFacts(private val delegate:H1RuntimeFacts,private val controller:UUID,
    private val reviews:CandidateReviewTicketIssuer?=null):H1RuntimeFacts {
    override fun capture(state:H1BoundState,command:WorkCommand):H1ObservedFacts {
        val original=delegate.capture(state,command)
        if(original.basis!=state.basis)return original
        val op=(command.operation as? CRequestNativeTransitionOperation)?.value ?: return original
        if(op.transition!="start")return original
        return try {
            val work=state.work.getValue(command.projectId)
            val assignment=work.assignment(op.assignmentId)
            if(assignment.state!="bound"||assignment.binding==null||assignment.execution==null||
                assignment.intendedExecution.controllerId!=controller)return original
            val subject=WAssignmentSubject(op.assignmentId,assignment.executionGeneration)
            state.requireCurrentContinuation(command.projectId,subject)
            val task=work.task(assignment.task)
            val base=task.base ?: return original
            if(base.code.any {it !in original.facts.retainedSnapshots})return original
            val pinned=pinnedKnowledge(state.core.snapshot(8192),base)
            if(pinned.any {!state.core.validationSourceAvailable(it)}||
                task.approvedDesign.any {!state.core.validationSourceAvailable(it)||!state.core.validationDecisionApproved(it)})return original
            val manifest=(work.resolve(assignment.manifest).payload as WInputManifestsPayload).value
            val known=original.facts.knowledgeSources+pinned+task.approvedDesign
            fun available(source:WSource):Boolean=when(source){
                is WSourceVariant0Value -> source.value.reference in known && state.core.validationSourceAvailable(source.value.reference)
                is WSourceVariant1Value -> source.value.artifact in original.facts.retainedSnapshots
                is WSourceVariant2Value -> {
                    val row=work.resolve(source.value.reference)
                    val result=(row.payload as? WResultsPayload)?.value
                    (result==null || result.artifacts.isNotEmpty()&&result.artifacts.all {it in original.facts.retainedSnapshots}&&
                        WorkSubmittedDiff(result.task,result.artifacts,result.changes) in original.facts.submittedDiffs)&&
                        workLinks(row.payload).bodies.all {work.bodies[it.digest]?.sizeBytes==it.byteLength}
                }
            }
            if(!available(manifest.declaredClosureAssessment)||manifest.items.any {item->
                item.mandatory&&(!available(item.source)||item.exactFragments.any {work.bodies[it.digest]?.sizeBytes!=it.byteLength})
            })return original
            val packet=NativeAssignmentPacket.render(state,command.projectId,subject,reviews)
            val profile=(work.record(WorkFamily.PROFILES,assignment.profile).payload as WProfilesPayload).value
            val budget=profile.contextTokens-profile.outputReserveTokens-profile.toolReserveTokens-profile.compactionReserveTokens
            // Additional conservative byte envelope, not universal tokenizer certification. Actual
            // native request accounting/budget admission still independently gates inference.
            val bytes=StrictJson.encode(JArray(packet.map {obj("key" to str(it.first),"value" to str(it.second))}),2*1024*1024).size
            if(budget<=0||bytes.toLong()>budget)return original
            H1ObservedFacts(original.basis,original.facts.copy(knowledgeSources=known,
                approvedDecisions=original.facts.approvedDecisions+task.approvedDesign,
                verifiedPackets=original.facts.verifiedPackets+assignment.manifest),
                original.qualifiedProfiles,original.executionAdmission)
        }catch(_:Exception){original}
    }
}
