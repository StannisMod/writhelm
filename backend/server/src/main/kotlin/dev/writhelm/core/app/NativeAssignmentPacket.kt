// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.auth.CredentialStatus
import dev.writhelm.core.auth2.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.work.*
import java.util.UUID
import dev.writhelm.core.auth.PresentedCredential
import dev.writhelm.core.workflow.Capability

/** Exact fixed assignment/base instructions, not a transcript or a replacement for residual
 * checkpoint extraction. Sources are selected from the existing delegated task/base closure;
 * mutable progress and controller-only blocker/assessment records are not recursively copied. */
internal object NativeAssignmentPacket {
    /** Service-prepared fixed assignment context, independent of launch, runtime qualification,
     * progress/checkpoint initialization and native tool permissions. No dispatch/ACTIVE permit. */
    fun read(state:H1BoundState,key:PresentedCredential,project:UUID,controller:UUID,host:UUID,
        reviewTickets:CandidateReviewTicketIssuer?=null):JsonValue {
        val actor=state.authority.authenticate(key,project) ?: throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val scope=actor.scope as? CredentialScope.Assignment ?: throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        if(!state.authority.allows(actor,project,Capability.READ))throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val delegated=state.authority.delegations[scope.delegationId]?.binding
            ?: throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        if(delegated.controllerId!=controller)throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val subject=WAssignmentSubject(delegated.assignmentId,delegated.executionGeneration)
        val work=state.work.getValue(project);val a=work.assignment(subject.assignmentId)
        val binding=work.binding(subject)
        workRequire(a.executionGeneration==subject.generation && a.state !in setOf("completed","replaced") &&
            a.delegationId==scope.delegationId && binding.execution.principalId==actor.credential.principalId &&
            binding.execution.credentialId==actor.credential.id &&
            a.intendedExecution.controllerId==controller && binding.execution.nativeHostId==host,WorkProblem.INVALID_BINDING)
        val packet=render(state,project,subject,reviewTickets)
        return obj("formatVersion" to num(2),"basis" to state.basis.json(),
            "assignmentId" to uuid(subject.assignmentId),"executionGeneration" to str(subject.generation.toString()),
            "recordGeneration" to str(a.generation.toString()),"handoffDeliveries" to nativeHandoffDeliveries(work,subject),
            "bindingJSON" to str(identityCodec.encodeReference(requireNotNull(a.binding)).decodeToString()),
            "profileRecordJSON" to str(WorkCodec().encodeRecord(work.record(WorkFamily.PROFILES,binding.profile),true).decodeToString()),
            "packet" to str(StrictJson.encode(JArray(packet.map {obj("key" to str(it.first),"value" to str(it.second))}),2*1024*1024).decodeToString()))
    }
    fun render(state: H1BoundState,project: UUID,subject: WAssignmentSubject,reviewTickets:CandidateReviewTicketIssuer?=null): List<Pair<String,String>> {
        state.requireCurrentContinuation(project,subject)
        val work=state.work.getValue(project);val a=work.assignment(subject.assignmentId)
        val worker=state.authority.credentials.values.firstOrNull { it.scope==CredentialScope.Assignment(a.delegationId!!) &&
            it.credential.status==CredentialStatus.ACTIVE && it.credential.replacedBy==null } ?: throw WorkFault(WorkProblem.NOT_READY)
        val allowed=H1ProtectedReads().closure(state,worker).taskAndBase
        val knowledge=state.core.snapshot(8192)
        val pinned=pinnedKnowledge(knowledge,work.subjectProjection(subject).base)
        val designs=work.task(a.task).approvedDesign.toSet()
        val catalog=RevisionCatalog(knowledge.revisions)
        val entries=linkedMapOf<String,String>()
        fun add(kind: String,identity: ByteArray,body: JsonValue) {
            val text=StrictJson.encode(body,256*1024).decodeToString()
            val key="writhelm-$kind-${Digest.of(identity).hex}"
            workRequire(entries[key]==null || entries[key]==text,WorkProblem.DIGEST_MISMATCH)
            entries[key]=text
            workRequire(entries.size<=256 && entries.values.sumOf { it.toByteArray(Charsets.UTF_8).size.toLong() }<=2*1024*1024,WorkProblem.INCOMPLETE_HANDOFF)
        }
        val task=work.task(a.task)
        if(task.stages.isNotEmpty()){
            val basis=obj("task" to StrictJson.decode(identityCodec.encodeKey(a.task)),
                "stages" to JArray(task.stages.map(::encodeWTaskStage)),
                "scopeRule" to str("Execute only the current planner-defined result stage. Stage classification and instructions select its declared scope; source availability does not make every SOP global. Preserve all genuinely task-wide obligations. Record attributed self-check for every criterion and exact observed clean committed snapshots before advancing. Retain the final stage checkpoint as an observed source in the result retrospective; self-check is not independent review or acceptance."))
            add("task-stage",StrictJson.encode(basis),basis)
        }
        allowed.forEach { resource -> when(resource) {
            is ProtectedResource.ImmutableWork -> {
                workRequire(resource.reference.identity.family !in setOf(WorkFamily.CONDITIONS,WorkFamily.CONDITION_CONFIRMATIONS,
                    WorkFamily.CONTROLLER_CONTINUATIONS),WorkProblem.BLOCKED_INPUT)
                val r=work.resolve(resource.reference)
                add("record",identityCodec.encodeReference(resource.reference),StrictJson.decode(WorkCodec(modelVersion=work.modelVersion).encodeRecord(r,true),
                    JsonLimits(bytes=4*1024*1024,stringBytes=262144,depth=128,collection=4096,tokens=500000)))
            }
            is ProtectedResource.WorkBody -> {
                val body=work.bodies[resource.body.digest] ?: throw WorkFault(WorkProblem.MISSING_BODY)
                workRequire(body.sizeBytes==resource.body.byteLength,WorkProblem.DIGEST_MISMATCH)
                add("body",identityCodec.encodeBodyReference(resource.body),obj("digest" to digest(body.digest),"body" to str(body.text())))
            }
            is ProtectedResource.Knowledge -> {
                val ref=resource.reference
                workRequire(state.core.validationSourceAvailable(ref),WorkProblem.BLOCKED_INPUT)
                val fragments=when(ref) {
                    is ClauseReference -> listOf((catalog.read(ref) as? ReadResult.Found)?.value?.located ?: throw WorkFault(WorkProblem.BLOCKED_INPUT))
                    is ContextReference -> (catalog.read(ref) as? ReadResult.Found)?.value?.fragments ?: throw WorkFault(WorkProblem.BLOCKED_INPUT)
                }
                val role=when(ref) { in pinned -> "accepted-base-source";in designs -> "approved-design";else -> "declared-input-not-automatically-a-norm" }
                add("source",StrictJson.encode(reference(ref)),obj("reference" to reference(ref),"role" to str(role),"fragments" to JArray(fragments.map {
                    obj("start" to num(it.span.start),"end" to num(it.span.endExclusive),"text" to str(it.content.text()))
                })))
            }
            is ProtectedResource.LegacyRecord -> {
                val r=CoreRecordCodec.records(knowledge).single { it.family=="manifests" && uuid(it.key)==resource.id }
                val body=CoreRecordCodec.envelope(r.family,r.key,r.payload())
                workRequire(Digest.of(StrictJson.encode(body))==resource.digest,WorkProblem.DIGEST_MISMATCH)
                add("base",StrictJson.encode(body),body)
            }
            else -> Unit // Mutable assignment status/progress is restored separately, not frozen as base.
        } }
        if(ContractVerificationProcedure.marker in work.task(a.task).constraints){
            val identity=identityCodec.encodeKey(a.task)
            add("verification-procedure",identity,obj("profile" to str("contract-coverage-v1"),
                "workerDelivery" to str(ContractVerificationProcedure.workerDelivery),
                "independentAssessment" to str(ContractVerificationProcedure.testAdequacy)))
        }
        if(a.intendedExecution.template=="reviewer-v1") {
            val issuer=reviewTickets ?: throw WorkFault(WorkProblem.NOT_READY)
            val ticket=issuer.forAssignment(subject) ?: throw WorkFault(WorkProblem.NOT_READY)
            workRequire(ticket.project==project && ticket.controller==a.intendedExecution.controllerId && ticket.binding==a.binding &&
                ticket.execution==work.binding(subject).execution && issuer.currentReceipts(state,ticket) &&
                candidateReviewExcludedPrincipals(state,project,ticket.controller,ticket.selected).toSet()==ticket.excludedPrincipals.toSet() &&
                ticket.execution.principalId !in ticket.excludedPrincipals,WorkProblem.NOT_READY)
            val bytes=CandidateReviewTicketCodec().encode(ticket)
            add("candidate-review-ticket",bytes,obj("ticket" to StrictJson.decode(bytes),
                "obligations" to str("Review the exact immutable candidate commit/tree in this service ticket against all mandatory task/input/verification requirements. Do not edit the candidate or integrate/publish it. Capture the fresh source cut with the ticket contextId, and publish a canonical verification report for exactly the selected subjects using the service tools. Include the ticket candidate in readOnlySnapshotBasis. Blocking findings must retain concrete scenario, expected/actual behavior and evidence. Missing required input, check or snapshot access holds review; never infer a pass.")))
        }
        workRequire(entries.isNotEmpty(),WorkProblem.INCOMPLETE_HANDOFF)
        return entries.toSortedMap().entries.map { it.key to it.value }
    }
}
