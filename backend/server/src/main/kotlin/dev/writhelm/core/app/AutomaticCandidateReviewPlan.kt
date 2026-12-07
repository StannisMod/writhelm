// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.work.*
import java.util.UUID

/** Deterministic canonical review task from the FULL service-selected result/requirement closure.
 * No profile qualification or reviewer authority is minted here. Conflicting bases/profiles and
 * oversized closures hold instead of selecting a convenient producer or truncating obligations. */
internal data class AutomaticCandidateReviewPlan(val taskCommand:WorkCommand,val manifestCommand:WorkCommand,
    val selection:JsonValue,val preparationId:UUID,val reviewId:UUID,val contextId:UUID)

internal class CandidateReviewCompositionHold:RuntimeException("REVIEW_COMPATIBILITY_ASSESSMENT_REQUIRED")
internal data class PublishedReviewComposition(val proposal:ComposedCandidateReviewInputs,val base:WBase)

internal fun candidateReviewProducers(work:WorkState,planRef:WorkReference,evidence:ObservedCandidateReviewReceipts):
    List<Pair<WorkKey.TaskRevision,WorkReference>> {
    val plan=(work.resolve(planRef).payload as WDispatchPlanPayload).value
    workRequire(plan.projectId==work.projectId && evidence.selected.isNotEmpty() &&
        plan.candidateChecks.isNotEmpty(),WorkProblem.BLOCKED_INPUT)
    val required=plan.entries.map {entry->
        val task=if(entry.futureDependencies.isEmpty())entry.task else
            dispatchClosedSelection(work,planRef,entry)?.task ?: throw WorkFault(WorkProblem.NOT_READY)
        (chooseDispatchResult(work,DispatchFutureDependency(task,"implemented")) as? DispatchResultChoice.Selected)?.result
            ?: throw WorkFault(WorkProblem.NOT_READY)
    }
    workRequire(required==evidence.selected && evidence.checks.map {it.checkId}.toSet()==
        plan.candidateChecks.map {it.checkId}.toSet(),WorkProblem.INVALID_SUBJECT)
    return evidence.selected.map {ref->
        val result=(work.resolve(ref).payload as WResultsPayload).value
        result.task to result.manifest
    }
}

internal fun candidateReviewSubject(project:UUID,planRef:WorkReference,evidence:ObservedCandidateReviewReceipts,
    checkPlanId:UUID,composed:Boolean):ByteArray {
    val fields=(obj("project" to uuid(project),"plan" to StrictJson.decode(identityCodec.encodeReference(planRef)),
        "candidate" to encodeWSnapshot(evidence.candidate),"checkPlan" to uuid(checkPlanId)) as JObject).entries
    return StrictJson.encode(if(composed)JObject(fields+("selected" to JArray(evidence.selected.map {
        StrictJson.decode(identityCodec.encodeReference(it))})))else JObject(fields))
}
internal fun composedReviewTask(work:WorkState,planRef:WorkReference,evidence:ObservedCandidateReviewReceipts,
    checkPlanId:UUID,lineageEnabled:Boolean=true)=WorkKey.TaskRevision(work.projectId,UUID.nameUUIDFromBytes(
        "${if(lineageEnabled)"writhelm.candidate-review.v4" else "writhelm.candidate-review.v3"}\u0000task\u0000".toByteArray()+
            candidateReviewSubject(work.projectId,planRef,evidence,checkPlanId,true)),0)

/** Use a published attributed all-producer composition when present. Historical shared-input
 * reviews keep their original v1/v2 bytes; missing independent-input assessment never dispatches. */
internal fun automaticCandidateReviewPlan(state:H1BoundState,project:UUID,planRef:WorkReference,
    evidence:ObservedCandidateReviewReceipts,checkPlanId:UUID,retainedTask:WorkKey.TaskRevision?=null):AutomaticCandidateReviewPlan {
    val work=state.work.getValue(project)
    val producers=candidateReviewProducers(work,planRef,evidence)
    val fresh=composedReviewTask(work,planRef,evidence,checkPlanId)
    val lineageEnabled=retainedTask==null || retainedTask==fresh
    val review=composedReviewTask(work,planRef,evidence,checkPlanId,lineageEnabled)
    if(retainedTask!=null && retainedTask!=review){
        val original=automaticCandidateReviewPlan(work,planRef,evidence,checkPlanId)
        workRequire((original.taskCommand.operation as CCreateTaskRevisionOperation).value.key==retainedTask,
            WorkProblem.INVALID_BINDING)
        return original
    }
    val applicability=WorkKey.Revision(project,reviewInputIdentity(review,producers,"applicability"),0)
    val retained=work.records[WorkRecordIdentity(WorkFamily.APPLICABILITY,applicability)]
    if(retained!=null){
        val declared=(retained.payload as WApplicabilityPayload).value
        val rationale=declared.entries.map {it.reason}.distinct().singleOrNull()
            ?: throw CandidateReviewCompositionHold()
        val proposal=composeCandidateReviewInputs(state,project,review,producers,rationale)
        val base=publishedComposedReviewBase(state,project,proposal,evidence.candidate)
        return automaticCandidateReviewPlan(work,planRef,evidence,checkPlanId,PublishedReviewComposition(proposal,base),lineageEnabled)
    }
    val terms=producers.map {work.task(it.first)}
    val inputs=producers.map {(work.resolve(it.second).payload as WInputManifestsPayload).value}
    if(terms.map {it.base?.copy(code=emptyList())}.distinct().size!=1 ||
        inputs.map {it.applicability}.distinct().size!=1 || inputs.map {it.declaredClosureAssessment}.distinct().size!=1)
        throw CandidateReviewCompositionHold()
    return automaticCandidateReviewPlan(work,planRef,evidence,checkPlanId,lineageEnabled=lineageEnabled)
}

internal fun automaticCandidateReviewPlan(work:WorkState,planRef:WorkReference,evidence:ObservedCandidateReviewReceipts,
    checkPlanId:UUID,composition:PublishedReviewComposition?=null,lineageEnabled:Boolean=composition!=null):AutomaticCandidateReviewPlan {
    val plan=(work.resolve(planRef).payload as WDispatchPlanPayload).value
    require(plan.projectId==work.projectId && evidence.selected.isNotEmpty() && plan.candidateChecks.isNotEmpty())
    val required=plan.entries.map {entry ->
        val task=if(entry.futureDependencies.isEmpty())entry.task else requireNotNull(dispatchClosedSelection(work,planRef,entry)).task
        (chooseDispatchResult(work,DispatchFutureDependency(task,"implemented")) as DispatchResultChoice.Selected).result
    }
    require(required==evidence.selected && evidence.checks.map {it.checkId}.toSet()==plan.candidateChecks.map {it.checkId}.toSet())
    val subject=candidateReviewSubject(work.projectId,planRef,evidence,checkPlanId,composition!=null || lineageEnabled)
    val tasks=evidence.selected.map {(work.resolve(it).payload as WResultsPayload).value.task}
    val terms=tasks.map {work.task(it)}
    val coverageProfile=terms.any {ContractVerificationProcedure.marker in it.constraints}
    // New procedure gets distinct operation identities. Never reinterpret a historical v1 review.
    val domain=if(lineageEnabled)"writhelm.candidate-review.v4" else if(composition!=null)"writhelm.candidate-review.v3" else if(coverageProfile)"writhelm.candidate-review.v2" else "writhelm.candidate-review.v1"
    fun id(kind:String)=UUID.nameUUIDFromBytes("$domain\u0000$kind\u0000".toByteArray()+subject)
    val taskKey=WorkKey.TaskRevision(work.projectId,id("task"),0)
    val verificationKey=WorkKey.Revision(work.projectId,id("verification-plan"),0)
    val manifestKey=WorkKey.Id(work.projectId,id("manifest"))
    val profile=terms.map {requireNotNull(it.executionProfile)}.distinct().single()
    val base=composition?.base ?: terms.map {requireNotNull(it.base).copy(code=emptyList())}.distinct().single().copy(code=listOf(evidence.candidate))
    if(composition!=null)require(taskKey==composition.proposal.reviewTask)
    val criteria=mutableListOf<WCriterion>();val gates=mutableListOf<WGate>();val inputs=mutableListOf<WManifestItem>()
    val inherited=mutableListOf<WInheritedGate>()
    val manifests=tasks.map {task ->
        val result=(work.resolve(evidence.selected[tasks.indexOf(task)]).payload as WResultsPayload).value
        (work.resolve(result.manifest).payload as WInputManifestsPayload).value
    }
    require(manifests.all {it.knownGaps.isEmpty()})
    if(composition==null)require(manifests.map {it.applicability}.distinct().size==1 && manifests.map {it.declaredClosureAssessment}.distinct().size==1)
    else inputs+=composition.proposal.mandatoryInputs
    tasks.zip(terms).forEach { (key,task) ->
        val reference=work.reference(WorkFamily.TASK_REVISIONS,key)
        val source=WSourceVariant2Value(WSourceVariant2("work",reference))
        val ids=task.criteria.associate {criterion ->criterion.id to id("criterion:${key.taskId}:${key.revision}:${criterion.id}")}
        criteria+=task.criteria.map {it.copy(id=ids.getValue(it.id),clauses=(it.clauses+source).distinct())}
        val verification=requireNotNull(task.verificationPlan)
        val original=(work.record(WorkFamily.VERIFICATION_PLANS,verification).payload as WVerificationPlansPayload).value
        gates+=original.gates.map {
            val inherited=if(coverageProfile && ContractVerificationProcedure.marker in task.constraints)remapContractCaseGate(it,ids) else it
            inherited.copy(id=id("gate:${key.taskId}:${key.revision}:${it.id}"),criterionIds=it.criterionIds.map(ids::getValue),independent=true,groupId=null)
        }
        if(lineageEnabled)original.gates.forEach {gate->
            inherited+=WInheritedGate(reference,work.reference(WorkFamily.VERIFICATION_PLANS,verification),
                gate.id,id("gate:${key.taskId}:${key.revision}:${gate.id}"),
                gate.criterionIds.map {WInheritedCriterion(it,ids.getValue(it))})
        }
        inputs+=WManifestItem(source,true,"Exact producer task requirements",emptyList())
        inputs+=WManifestItem(WSourceVariant2Value(WSourceVariant2("work",work.reference(WorkFamily.VERIFICATION_PLANS,verification))),true,"Exact producer verification plan",emptyList())
    }
    evidence.selected.forEach {inputs+=WManifestItem(WSourceVariant2Value(WSourceVariant2("work",it)),true,"Required all-result review subject",emptyList())}
    inputs+=manifests.flatMap {it.items}.map {it.copy(mandatory=true)}
    inputs+=WManifestItem(WSourceVariant1Value(WSourceVariant1("artifact",evidence.candidate)),true,"Exact immutable all-result candidate",emptyList())
    val whole=WCriterion(id("whole-diff-criterion"),wholeCandidateStatement,emptyList())
    criteria+=whole
    gates+=WGate(id("whole-diff-gate"),listOf(whole.id),"native",true,"acceptance",null,false,"Independent whole-candidate semantic review; checks alone do not establish it")
    if(coverageProfile){
        val adequacy=WCriterion(id("test-adequacy-criterion"),ContractVerificationProcedure.testAdequacy,
            terms.flatMap {it.criteria}.flatMap {it.clauses}.distinct())
        criteria+=adequacy
        gates+=WGate(id("test-adequacy-gate"),listOf(adequacy.id),"native",true,"acceptance",null,false,
            "Independent assessment of test adequacy and declared coverage on the exact candidate, including unchanged baseline tests")
    }
    require(criteria.size<=256 && gates.size<=256)
    val review=terms.first().copy(kind="verification",state="executable",objective="Independently review the exact all-result candidate against every selected task and mandatory input",
        base=base,scope=WScope("The exact immutable whole candidate and all selected task/base/input/check requirements",
            "Only the reviewer's own report and scratch; never candidate or producer work areas","Concrete findings and explicit review limits; no acceptance or integration",
            (terms.flatMap {it.scope.exclusions}+listOf("Candidate edits","Producer plan/state changes","Acceptance, integration and publication")).distinct()),
        constraints=(terms.flatMap {it.constraints}+"Preserve every selected task's mandatory obligations; missing or conflicting input holds review").distinct(),
        escalation=(terms.flatMap {it.escalation}+"Escalate missing mandatory input, ambiguous profile/base or uncertain original native effects; do not invent readiness").distinct(),
        dependencies=tasks.zip(evidence.selected).map {(task,result)->WDependency(task,"implemented",result,emptyList(),"Exact required result for independent candidate review")},
         criteria=criteria,expectedOutput="Canonical verification report on the complete immutable candidate, with concrete findings and explicit limits; no integration authority"+
             if(coverageProfile)". Include criterion/case coverage, test-oracle and test-adequacy assessment, actual run references and uncovered obligations." else "",
        executionProfile=profile,verificationPlan=verificationKey,approvedDesign=terms.flatMap {it.approvedDesign}.distinct(),unresolved=emptyList())
    val applicability=composition?.proposal?.applicabilityKey ?: manifests.first().applicability
    val closure=if(composition==null)manifests.first().declaredClosureAssessment else
        WSourceVariant2Value(WSourceVariant2("work",work.reference(WorkFamily.APPLICABILITY,applicability)))
    val manifest=WInputManifests(taskKey,base,applicability,inputs.distinct(),closure,emptyList())
    val row=WorkRecord(WorkRecordIdentity(WorkFamily.INPUT_MANIFESTS,manifestKey),WInputManifestsPayload(manifest))
    val codec=WorkCodec(modelVersion=work.modelVersion)
    val manifestRef=WorkReference(row.identity,codec.digest(row))
    val create=WorkCommand(id("create-command"),work.projectId,CCreateTaskRevisionOperation(CCreateTaskRevision(taskKey,review,
        CCreateTaskRevisionNewVerificationPlan(verificationKey,WVerificationPlans(taskKey,null,criteria,gates,"Service-derived complete candidate review requirements",emptyList(),
            if(lineageEnabled)WReviewGateLineage(evidence.candidate,evidence.selected,inherited,id("whole-diff-gate"))else null)),emptyList())))
    val pin=WorkCommand(id("manifest-command"),work.projectId,CPinInputManifestOperation(CPinInputManifest(manifestKey,manifest,emptyList())))
    codec.encodeCommand(create);codec.encodeCommand(pin) // enforce existing closed schemas/bounds
    val selection=obj("task" to StrictJson.decode(identityCodec.encodeKey(taskKey)),"manifest" to StrictJson.decode(identityCodec.encodeReference(manifestRef)),
        "profile" to StrictJson.decode(identityCodec.encodeKey(profile)),"resources" to JArray(listOf(obj("resource" to StrictJson.decode(identityCodec.encodeKey(WorkKey.Resource(work.projectId,id("workspace-resource")))),"expectedGeneration" to JNull))),
        "reviewSubjects" to JArray(evidence.selected.map {StrictJson.decode(identityCodec.encodeReference(it))}))
    return AutomaticCandidateReviewPlan(create,pin,selection,id("preparation"),id("review"),id("context"))
}
