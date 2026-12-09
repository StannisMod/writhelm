// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.auth2.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.work.*
import dev.writhelm.core.workflow.*
import java.util.UUID

/** Private native-controller projection. The host transport separately authenticates its peer;
 * that authentication never substitutes for the presented bounded work credential/current H. */
internal class NativeRuntimeAccess(private val controller: UUID,private val host: UUID) {
    private fun envelope(state: H1BoundState,project: UUID,subject: WAssignmentSubject,binding: WorkReference,id: UUID,mayPrepare: Boolean): Pair<ConnectedEnvelope,WContinuations?> {
        val work=state.work.getValue(project);val k=WorkKey.Id(project,id)
        val record=work.records[WorkRecordIdentity(WorkFamily.CONTINUATIONS,k)]
        if(record==null) {
            workRequire(mayPrepare,WorkProblem.NOT_READY)
            val projected=ConnectedRuntimeFacts.provisionalEnvelope(work,state.basis,subject)
            workRequire(projected.continuation==k && projected.binding==binding,WorkProblem.INVALID_REFERENCE)
            return projected to null
        }
        val v=(record.payload as WContinuationsPayload).value
        if(v.assignment!=subject || v.binding!=binding)throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        Model2Inspector(work).requirePairs(v)
        return ConnectedRuntimeFacts.envelope(work,k,v) to v
    }
    private fun actor(state: H1BoundState,key: dev.writhelm.core.auth.PresentedCredential,project: UUID): ScopedCredential {
        val c=state.authority.authenticate(key,project) ?: throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        if(Auth2Policy(state.authority,state.projection).sessionBinding(key,project)==null)
            throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val owner=when(val scope=c.scope) {
            is CredentialScope.Controller -> scope.controllerId
            is CredentialScope.Assignment -> state.authority.delegations[scope.delegationId]?.binding?.controllerId
            else -> null
        }
        if(owner!=controller)throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        return c
    }
    fun identity(state: H1BoundState,key: dev.writhelm.core.auth.PresentedCredential,project: UUID): JsonValue {
        val c=actor(state,key,project)
        val subject=(c.scope as? CredentialScope.Assignment)?.let { scope ->
            state.authority.delegations.getValue(scope.delegationId).binding.let { WAssignmentSubject(it.assignmentId,it.executionGeneration) }
        }
        return obj("formatVersion" to num(1),"storeId" to uuid(state.storeId),"projectId" to uuid(project),
            "controllerId" to uuid(controller),"nativeHostId" to uuid(host),"principalId" to uuid(c.credential.principalId),"credentialId" to uuid(c.credential.id),
            "scope" to str(if(subject==null)"controller" else "assignment"),
            "delegationId" to ((c.scope as? CredentialScope.Assignment)?.let { uuid(it.delegationId) } ?: JNull),
            "assignmentId" to (subject?.let { uuid(it.assignmentId) } ?: JNull),
            "executionGeneration" to (subject?.let { str(it.generation.toString()) } ?: JNull))
    }
    fun sourceIdentity(state: H1BoundState,key: dev.writhelm.core.auth.PresentedCredential,project: UUID): JsonValue {
        val c=actor(state,key,project)
        if(!state.authority.allows(c,project,Capability.READ))throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        return identity(state,key,project)
    }
    /** The first stage is readable before any model-authored plan/loaded-view. */
    fun stageContext(state:H1BoundState,key:dev.writhelm.core.auth.PresentedCredential,project:UUID):JsonValue {
        val c=actor(state,key,project)
        val scope=c.scope as? CredentialScope.Assignment ?: throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        if(!state.authority.allows(c,project,Capability.READ))throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val d=state.authority.delegations.getValue(scope.delegationId).binding
        val subject=WAssignmentSubject(d.assignmentId,d.executionGeneration)
        val work=state.work.getValue(project);val a=work.assignment(subject.assignmentId)
        workRequire(a.executionGeneration==subject.generation && a.state !in setOf("completed","replaced") &&
            work.binding(subject).execution.nativeHostId==host,WorkProblem.INVALID_BINDING)
        state.requireCurrentContinuation(project,subject)
        val task=work.task(a.task)
        val checkpoint=a.checkpoint?.let{(work.resolve(it).payload as WCheckpointsPayload).value}
        workRequire(checkpoint==null || checkpoint.assignment==subject && checkpoint.task==a.task,WorkProblem.INCOMPLETE_HANDOFF)
        val completed=checkpoint?.stageResults.orEmpty();validateStageResults(task,completed)
        val frame=obj("task" to StrictJson.decode(identityCodec.encodeKey(a.task)),
            "checkpoint" to (a.checkpoint?.let {str(identityCodec.encodeReference(it).decodeToString())} ?: JNull),
            "completedStageIds" to JArray(completed.map {uuid(it.stageId)}),
            "currentStage" to (task.stages.getOrNull(completed.size)?.let(::encodeWTaskStage) ?: JNull),
            "cleanCommits" to JArray(completed.lastOrNull()?.commits.orEmpty().map(::encodeWSnapshot)))
        return obj("formatVersion" to num(1),"stageJSON" to
            if(task.stages.isEmpty())JNull else str(StrictJson.encode(frame,1024*1024).decodeToString()))
    }
    /** Private current admission bit, not a WorkGrant/status disclosure or new business authority.
     * Exact operations still require their own service transitions and native admission checks. */
    fun controllerPlanningAdmission(state:H1BoundState,key:dev.writhelm.core.auth.PresentedCredential,project:UUID):JsonValue {
        val c=actor(state,key,project)
        if(c.scope!=CredentialScope.Controller(controller) || !state.authority.allows(c,project,Capability.READ))
            throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        return obj("formatVersion" to num(1),"basis" to state.basis.json(),"controllerId" to uuid(controller),
            "canContinue" to JBoolean(WorkPermission.entries.any {state.authority.workAllows(c,project,it)}))
    }
    /** Explicit current task-graph query for one supplied immutable task reference. Public work2
     * listing intentionally excludes plans/intents/revisions; this does not relax that catalogue.
     * Every relevant record still passes current scoped disclosure before any summary is returned. */
    fun plannerTaskProgress(state:H1BoundState,key:dev.writhelm.core.auth.PresentedCredential,project:UUID,ref:WorkReference):JsonValue {
        val c=actor(state,key,project)
        if(c.scope!=CredentialScope.Controller(controller)||!state.authority.allows(c,project,Capability.READ)||
            ref.identity.family!=WorkFamily.TASK_REVISIONS||ref.identity.key.projectId!=project)
            throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val protected=H1ProtectedReads()
        protected.readWork(state,key,WorkRead.Exact(project,ref.identity,ref.digest,null))
        val work=state.work.getValue(project);val task=ref.identity.key as WorkKey.TaskRevision
        fun disclose(row:WorkRecord) {
            val facts=workRecordFacts(row)
            protected.readWork(state,key,WorkRead.Exact(project,row.identity,
                if(row.identity.family.mutable)null else facts.digest,if(row.identity.family.mutable)facts.generation else null))
        }
        val plans=work.records.values.filter {row->(row.payload as? WPlansPayload)?.value?.let {it.task==task&&it.assignment==null}==true}
        val accepted=work.records.values.filter {row->(row.payload as? WAcceptancesPayload)?.value?.task==task}
        accepted.forEach(::disclose)
        val results=accepted.map {(it.payload as WAcceptancesPayload).value.result}.toSet()
        val intents=work.records.values.filter {row->(row.payload as? WIntegrationIntentsPayload)?.value?.let {it.result in results}==true}
        workRequire(plans.size<=256&&intents.size<=256,WorkProblem.INCOMPLETE_HANDOFF)
        plans.forEach(::disclose);intents.forEach(::disclose)
        // Result publication can precede finished checkpoint: the latter may require the
        // controller's delivery acknowledgement. Observe retained memory now, not a circular
        // "finished checkpoint required before notifying its destination" condition.
        val subjects=work.records.values.mapNotNull {row->
            val a=(row.payload as? WAssignmentsPayload)?.value ?: return@mapNotNull null
            if(a.task==task && a.intendedExecution.controllerId==controller)
                WAssignmentSubject((row.identity.key as WorkKey.Id).id,a.executionGeneration)else null
        }.toSet()
        val produced=work.records.values.filter {(it.payload as? WResultsPayload)?.value?.let {r->r.task==task&&r.assignment in subjects}==true}
        val producedSubjects=produced.map {(it.payload as WResultsPayload).value.assignment}.toSet()
        val producedRefs=produced.map {work.reference(WorkFamily.RESULTS,it.identity.key)}.toSet()
        // Mandatory derived review descendants stay in this exact originating controller's
        // frontier through their canonical selected-result edges, not project-wide task discovery.
        val reviewerSubjects=work.records.values.mapNotNull {row->
            val a=(row.payload as? WAssignmentsPayload)?.value ?: return@mapNotNull null
            if(a.intendedExecution.controllerId==controller && a.intendedExecution.template=="reviewer-v1" &&
                a.reviewSubjects.any {it in producedRefs})
                WAssignmentSubject((row.identity.key as WorkKey.Id).id,a.executionGeneration)else null
        }.toSet()
        val reportedSubjects=work.records.values.mapNotNull {(it.payload as? WVerificationReportsPayload)?.value?.assignment}
            .filter {it in reviewerSubjects}.toSet()
        val outcomeSubjects=producedSubjects+reportedSubjects
        val memories=work.records.values.filter {(it.payload as? WMemoryPayload)?.value?.assignment in outcomeSubjects}
        val predecessors=memories.mapNotNull {(it.payload as WMemoryPayload).value.previous}.toSet()
        val tips=memories.filter {it.identity.key !in predecessors}
        workRequire(tips.groupBy {(it.payload as WMemoryPayload).value.assignment}.values.all {it.size==1},WorkProblem.INCOMPLETE_HANDOFF)
        val deliveries=work.records.values.mapNotNull {(it.payload as? WDeliveriesPayload)?.value}
        val notices=tips.filter {row->
            val memory=(row.payload as WMemoryPayload).value
            memory.entries.isNotEmpty() && memory.entries.any {entry->deliveries.none {
                it.assignment==memory.assignment && it.sourceCutId==memory.sourceCutId &&
                    it.destinationTask==memory.task && it.content==entry.content && it.state=="durable-delivered"
            }}
        }
        workRequire(notices.size<=256,WorkProblem.INCOMPLETE_HANDOFF)
        notices.forEach(::disclose)
        return obj("formatVersion" to num(2),"basis" to state.basis.json(),"controllerId" to uuid(controller),
            "taskReferenceJSON" to str(identityCodec.encodeReference(ref).decodeToString()),
            "plans" to JArray(plans.map {row->val plan=(row.payload as WPlansPayload).value
                obj("keyJSON" to str(identityCodec.encodeKey(row.identity.key).decodeToString()),
                    "steps" to JArray(plan.steps.map {step->obj("id" to uuid(step.id),"state" to str(step.state),
                        "blockers" to JArray(step.blockers.map(::encodeWSource)))}))}),
            "integrationStates" to JArray(intents.map {row->obj("id" to uuid((row.identity.key as WorkKey.Id).id),
                "state" to str((row.payload as WIntegrationIntentsPayload).value.state))}),
            "notices" to JArray(notices.map {row->obj("kind" to str("worker-memory-available"),
                "reference" to StrictJson.decode(identityCodec.encodeReference(work.reference(WorkFamily.MEMORY,row.identity.key))))}))
    }
    /** Current scoped admission only, not a receipt or an authorization to repeat an uncertain
     * filesystem effect. The canonical submit-result transition still performs its own checks. */
    fun retentionPermit(state:H1BoundState,key:dev.writhelm.core.auth.PresentedCredential,project:UUID,
        subject:WAssignmentSubject,executionId:UUID,result:WSnapshot):JsonValue {
        val c=actor(state,key,project)
        if(c.scope !is CredentialScope.Assignment || !state.authority.allows(c,project,Capability.READ))throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val admission=Auth2Policy(state.authority,state.projection).authorizeWork(key,WorkInvocation(project,dev.writhelm.core.auth2.WorkOperation.SUBMIT_RESULT,
            result.retainedLocatorId,AssignmentSubject(project,subject.assignmentId,subject.generation),null,null))
        if(admission?.mode!=AdmissionMode.EVALUATE)throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val work=state.work.getValue(project);val a=work.assignment(subject.assignmentId);val execution=work.binding(subject).execution
        val base=work.task(a.task).base?.code?.singleOrNull() ?: throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        if(a.state!="active" || a.currentIntent!=null || a.executionGeneration!=subject.generation ||
            a.intendedExecution.controllerId!=controller || execution.nativeHostId!=host || execution.executionId!=executionId ||
            a.intendedExecution.executionId!=executionId || base.commit==null || result.commit==null ||
            base.dirtyContentDigest!=null || result.dirtyContentDigest!=null || base.repositoryId!=result.repositoryId ||
            base.commit.algorithm!=result.commit.algorithm)throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        state.requireCurrentContinuation(project,subject)
        Model2Inspector(work).requireActivation(subject,true)
        return obj("formatVersion" to num(1),"kind" to str("retention-permitted"),"basis" to state.basis.json())
    }
    fun status(state: H1BoundState,key: dev.writhelm.core.auth.PresentedCredential,project: UUID,
        subject: WAssignmentSubject,binding: WorkReference,continuation: UUID?,safety: NativeRuntimeSafety=UnavailableNativeRuntimeSafety): JsonValue {
        val c=actor(state,key,project)
        (c.scope as? CredentialScope.Assignment)?.let { scope ->
            val b=state.authority.delegations.getValue(scope.delegationId).binding
            if(b.assignmentId!=subject.assignmentId || b.executionGeneration!=subject.generation)
                throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        }
        // No protected assignment/intent lookup after READ loss. Receipt reconciliation can still
        // use the ordinary work route under its own policy; this endpoint grants no live execution.
        if(!state.authority.allows(c,project,Capability.READ))return held(state)
        val work=state.work[project] ?: throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val a=work.assignment(subject.assignmentId)
        if(a.intendedExecution.controllerId!=controller || a.executionGeneration!=subject.generation || a.binding!=binding)
            throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val execution=work.binding(subject).execution
        if(execution.nativeHostId!=host)throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        if(a.state in setOf("completed","replaced"))return held(state)
        fun ready(delivered: Boolean): Boolean=try {
            state.requireCurrentContinuation(project,subject)
            Model2Inspector(work).requireActivation(subject,delivered)
            true
        } catch(_: WorkFault) { false }
        val currentRuntime=try {safety.safeAccess(state,subject)}catch(_:Exception){false}
        val active=a.state=="active" && a.currentIntent==null && ready(true) && currentRuntime
        val manager=c.scope is CredentialScope.Controller && state.authority.workAllows(c,project,WorkPermission.TASK_DISPATCH)
        val preparation=manager && a.state in setOf("paused","bound") && try {
            state.requireCurrentContinuation(project,subject)
            Model2Inspector(work).let { it.requireAssignmentContext(subject);it.resolvedPairs(subject) }
            true
        } catch(_: WorkFault) { false }
        val intent=a.currentIntent?.let { (work.record(WorkFamily.NATIVE_INTENTS,it).payload as WNativeIntentsPayload).value }
        val pending=intent?.outcome=="pending"
        val dispatch=manager && pending && intent!!.operation in setOf("start","resume") && ready(false) && currentRuntime
        val pause=manager && pending && intent!!.operation=="pause" && a.state in setOf("pausing","unknown")
        var delivery=false
        var attempt: UUID?=null
        var envelopeDigest: Digest?=null
        var freshEnvelope=false
        // Retained original identity is a READ projection, not new dispatch permission. Removing
        // TASK_DISPATCH must not implicitly revoke an already registered worker's active admission.
        if(continuation!=null && c.scope is CredentialScope.Controller) {
            val (original,v)=envelope(state,project,subject,binding,continuation,preparation)
            attempt=v?.effect?.attemptId
            envelopeDigest=Digest.of(original.bytes())
            freshEnvelope=preparation && (v==null || v.phase=="prepared" && v.stage=="environment" && v.effect.state=="not-issued")
            delivery=v!=null && dispatch && v.nativeIntent==a.currentIntent && v.stage=="delivery" && v.phase=="in-flight" && v.effect.state=="armed"
        }
        return obj("formatVersion" to num(1),"basis" to state.basis.json(),"active" to JBoolean(active),"prepare" to JBoolean(preparation),
            "dispatch" to JBoolean(dispatch),"pause" to JBoolean(pause),"delivery" to JBoolean(delivery),
            "quiescent" to JBoolean(!active && (preparation || dispatch) && currentRuntime),
            "freshEnvelope" to JBoolean(freshEnvelope),"freshPause" to JBoolean(manager && a.state=="active" && a.currentIntent==null),
            "bindingJSON" to str(identityCodec.encodeReference(binding).decodeToString()),
            "nativeHostId" to uuid(host),"nativeSessionId" to str(execution.nativeSessionId),
            "intentId" to (a.currentIntent?.let { uuid(it.id) } ?: JNull),
            "intentOperation" to (intent?.let { str(it.operation) } ?: JNull),
            "attemptId" to (attempt?.let(::uuid) ?: JNull),"envelopeDigest" to (envelopeDigest?.let(::digest) ?: JNull))
    }
    fun packet(state: H1BoundState,key: dev.writhelm.core.auth.PresentedCredential,project: UUID,
        subject: WAssignmentSubject,binding: WorkReference,continuation: UUID,reviewTickets:CandidateReviewTicketIssuer?=null): JsonValue {
        val c=actor(state,key,project)
        if(c.scope !is CredentialScope.Controller || !state.authority.allows(c,project,Capability.READ))throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        // Reuse exactly the same subject/host/current-policy checks as the permit, at the same H.
        val status=status(state,key,project,subject,binding,continuation) as JObject
        val digest=status.entries.getValue("envelopeDigest")
        workRequire(digest!==JNull,WorkProblem.NOT_READY)
        state.requireCurrentContinuation(project,subject)
        return obj("formatVersion" to num(1),"envelopeDigest" to digest,"bindingJSON" to str(identityCodec.encodeReference(binding).decodeToString()),
            "freshEnvelope" to status.entries.getValue("freshEnvelope"),
            "nativeHostId" to uuid(host),"nativeSessionId" to status.entries.getValue("nativeSessionId"),
            "instructions" to JArray(NativeAssignmentPacket.render(state,project,subject,reviewTickets).map { obj("key" to str(it.first),"value" to str(it.second)) }))
    }
    private fun held(state: H1BoundState)=obj("formatVersion" to num(1),"basis" to state.basis.json(),
        "active" to JBoolean(false),"prepare" to JBoolean(false),"dispatch" to JBoolean(false),"pause" to JBoolean(false),"delivery" to JBoolean(false),"quiescent" to JBoolean(false),
        "freshEnvelope" to JBoolean(false),"freshPause" to JBoolean(false),
        "bindingJSON" to JNull,"nativeHostId" to JNull,"nativeSessionId" to JNull,"intentId" to JNull,
        "intentOperation" to JNull,"attemptId" to JNull,"envelopeDigest" to JNull)
}
