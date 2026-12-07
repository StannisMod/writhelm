// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.work.*
import dev.writhelm.core.workflow.*
import java.util.UUID

/** A bounded proposal of ordinary commands. Construction has no publication or execution effects.
 * The caller supplies the planner's judgment; no semantic compatibility is inferred here. */
internal data class ComposedCandidateReviewInputs(
    val assessment:CoreCommand,
    val knowledgeManifest:CoreCommand,
    val applicability:WorkCommand,
    val reviewTask:WorkKey.TaskRevision,
    val mandatoryInputs:List<WManifestItem>,
) {
    val applicabilityKey get()=(applicability.operation as CReviseApplicabilityOperation).value.key
    val knowledgeManifestId get()=(knowledgeManifest.payload as CommandPayload.Pin).manifestId
}

internal fun reviewInputIdentity(reviewTask:WorkKey.TaskRevision,
    producers:List<Pair<WorkKey.TaskRevision,WorkReference>>,kind:String):UUID {
    val subject=StrictJson.encode(obj("task" to StrictJson.decode(identityCodec.encodeKey(reviewTask)),
        "producers" to JArray(producers.map {(task,manifest)->obj(
            "task" to StrictJson.decode(identityCodec.encodeKey(task)),
            "manifest" to StrictJson.decode(identityCodec.encodeReference(manifest)))})))
    return UUID.nameUUIDFromBytes("writhelm.candidate-review.inputs.v1\u0000$kind\u0000".toByteArray()+subject)
}

/** All selected producer inputs, not a first-producer/common-ID shortcut. This helper is also used
 * before results exist; the whole-result selector separately binds exact results and candidate. */
internal fun composeCandidateReviewInputs(
    state:H1BoundState,project:UUID,reviewTask:WorkKey.TaskRevision,
    producers:List<Pair<WorkKey.TaskRevision,WorkReference>>,rationale:String,
):ComposedCandidateReviewInputs {
    workRequire(reviewTask.projectId==project && producers.size in 1..256 &&
        producers.map {it.first}.distinct().size==producers.size,WorkProblem.INVALID_SUBJECT)
    workRequire(rationale.isNotBlank() && rationale.toByteArray(Charsets.UTF_8).size<=65536,WorkProblem.BLOCKED_INPUT)
    val work=state.work.getValue(project)
    val snapshot=state.core.snapshot(8192)
    val sources=mutableListOf<WSource>()
    val knowledge=linkedSetOf<KnowledgeReference>()
    val profiles=mutableSetOf<WorkKey.Profile>()
    for((taskKey,manifestRef) in producers){
        workRequire(taskKey.projectId==project && manifestRef.identity.family==WorkFamily.INPUT_MANIFESTS &&
            manifestRef.identity.key.projectId==project,WorkProblem.INVALID_REFERENCE)
        val task=work.task(taskKey)
        val manifest=(work.resolve(manifestRef).payload as WInputManifestsPayload).value
        workRequire(manifest.task==taskKey && manifest.base==task.base && manifest.knownGaps.isEmpty(),WorkProblem.BLOCKED_INPUT)
        val base=task.base ?: throw WorkFault(WorkProblem.NOT_READY)
        profiles+=task.executionProfile ?: throw WorkFault(WorkProblem.NOT_READY)
        val pinned=pinnedKnowledge(snapshot,base)
        workRequire(pinned.all {it.revision.document.projectId==project && state.core.validationSourceAvailable(it)},WorkProblem.BLOCKED_INPUT)
        knowledge+=pinned
        val applicabilityRef=work.reference(WorkFamily.APPLICABILITY,manifest.applicability)
        val applicability=(work.resolve(applicabilityRef).payload as WApplicabilityPayload).value
        workRequire(manifest.items.filter {it.mandatory}.all {item->
            applicability.entries.any {it.source==item.source && it.state=="applicable"}
        },WorkProblem.BLOCKED_INPUT)
        sources+=WSourceVariant2Value(WSourceVariant2("work",work.reference(WorkFamily.TASK_REVISIONS,taskKey)))
        sources+=WSourceVariant2Value(WSourceVariant2("work",manifestRef))
        sources+=WSourceVariant2Value(WSourceVariant2("work",applicabilityRef))
        sources+=manifest.declaredClosureAssessment
        sources+=manifest.items.map {it.source}
    }
    workRequire(profiles.size==1,WorkProblem.INVALID_BINDING)
    workRequire(knowledge.isNotEmpty(),WorkProblem.BLOCKED_INPUT)
    val exactSources=(sources+knowledge.map {WSourceVariant0Value(WSourceVariant0("knowledge",it))}).distinct()
    workRequire(exactSources.size<=256 && knowledge.size<=256,WorkProblem.NOT_READY)
    // Exact-set framing makes changed order/input a different composed basis. Actor/authority and
    // published outcomes still come from ordinary authenticated command admission, not these IDs.
    fun id(kind:String)=reviewInputIdentity(reviewTask,producers,kind)
    val assessmentId=id("assessment")
    val manifestId=id("knowledge-manifest")
    val appKey=WorkKey.Revision(project,id("applicability"),0)
    val assessment=CoreCommand(id("assessment-command"),project,CommandPayload.Assess(
        ConsistencyAssessment(assessmentId,project,knowledge.toList(),rationale,emptyList(),emptyList())))
    val pin=CoreCommand(id("knowledge-command"),project,CommandPayload.Pin(manifestId,reviewTask.taskId,
        knowledge.filterIsInstance<ClauseReference>(),knowledge.filterIsInstance<ContextReference>(),emptyList(),assessmentId))
    val applicability=WorkCommand(id("applicability-command"),project,CReviseApplicabilityOperation(
        CReviseApplicability(appKey,WApplicability(null,exactSources.map {source->
            WApplicabilityEntry(source,listOf("Exact selected whole-candidate review"),emptyList(),"applicable",rationale)
        },exactSources),emptyList())))
    CommandCodec().encode(assessment);CommandCodec().encode(pin)
    WorkCodec(modelVersion=work.modelVersion).encodeCommand(applicability)
    return ComposedCandidateReviewInputs(assessment,pin,applicability,reviewTask,
        exactSources.map {WManifestItem(it,true,"Exact selected producer provenance and mandatory obligations",emptyList())})
}

/** Read the actual published composed knowledge/applicability bytes after ordinary commands settle.
 * A proposed command, nonblank rationale or local receipt cache is not a published assessment. */
internal fun publishedComposedReviewBase(state:H1BoundState,project:UUID,proposal:ComposedCandidateReviewInputs,
    candidate:WSnapshot):WBase {
    val snapshot=state.core.snapshot(8192)
    val manifest=snapshot.manifests[proposal.knowledgeManifestId] ?: throw WorkFault(WorkProblem.NOT_READY)
    val pin=proposal.knowledgeManifest.payload as CommandPayload.Pin
    val assessment=(proposal.assessment.payload as CommandPayload.Assess).assessment
    val stored=snapshot.assessments[assessment.id] ?: throw WorkFault(WorkProblem.NOT_READY)
    val sameAssessment=CommandCodec().encode(CoreCommand(proposal.assessment.requestKey,project,
        CommandPayload.Assess(stored.assessment))).contentEquals(CommandCodec().encode(proposal.assessment))
    workRequire(sameAssessment && manifest.consumerId==proposal.reviewTask.taskId &&
        manifest.projectId==project && manifest.assessmentId==assessment.id &&
        manifest.createdBy==stored.actor.principalId && manifest.clauses==pin.clauses &&
        manifest.contexts==pin.contexts && manifest.dependencies==pin.dependencies,WorkProblem.INVALID_BINDING)
    val work=state.work.getValue(project)
    val actual=(work.record(WorkFamily.APPLICABILITY,proposal.applicabilityKey).payload as WApplicabilityPayload).value
    workRequire(actual==(proposal.applicability.operation as CReviseApplicabilityOperation).value.data,WorkProblem.INVALID_BINDING)
    val record=CoreRecordCodec.records(snapshot).single {it.family=="manifests" && uuid(it.key)==manifest.id}
    val digest=Digest.of(StrictJson.encode(CoreRecordCodec.envelope(record.family,record.key,record.payload())))
    val base=WBase(listOf(candidate),manifest.id,digest)
    workRequire(pinnedKnowledge(snapshot,base).all {state.core.validationSourceAvailable(it)},WorkProblem.BLOCKED_INPUT)
    return base
}
