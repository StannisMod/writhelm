// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import dev.writhelm.core.codec.*
import java.util.UUID

/** Version 1 is an explicit identity relation, never same-name or same-description matching. */
internal data class WInheritedGate(val task:WorkReference,val plan:WorkReference,
    val sourceGateId:UUID,val derivedGateId:UUID,val criteria:List<WInheritedCriterion>)
internal data class WInheritedCriterion(val sourceId:UUID,val derivedId:UUID)
internal data class WReviewGateLineage(val candidate:WSnapshot,val selected:List<WorkReference>,
    val gates:List<WInheritedGate>,val wholeCandidateGateId:UUID)

internal fun encodeReviewGateLineage(v:WReviewGateLineage):JsonValue=obj(
    "formatVersion" to num(1),"candidate" to encodeWSnapshot(v.candidate),"wholeCandidateGateId" to uuid(v.wholeCandidateGateId),
    "selected" to workArray(v.selected,1,256,true){StrictJson.decode(identityCodec.encodeReference(it))},
    "gates" to workArray(v.gates,1,256,true){g->obj(
        "task" to StrictJson.decode(identityCodec.encodeReference(g.task)),
        "plan" to StrictJson.decode(identityCodec.encodeReference(g.plan)),
        "sourceGateId" to uuid(g.sourceGateId),"derivedGateId" to uuid(g.derivedGateId),
        "criteria" to workArray(g.criteria,1,256,true){c->obj("sourceId" to uuid(c.sourceId),"derivedId" to uuid(c.derivedId))})})

internal fun decodeReviewGateLineage(v:JsonValue):WReviewGateLineage {
    val f=v.fields("formatVersion","candidate","selected","gates","wholeCandidateGateId");shape(f.getValue("formatVersion").long()==1L)
    return WReviewGateLineage(decodeWSnapshot(f.getValue("candidate")),
        workList(f.getValue("selected"),1,256,true){identityCodec.decodeReference(StrictJson.encode(it))},
        workList(f.getValue("gates"),1,256,true){
            val g=it.fields("task","plan","sourceGateId","derivedGateId","criteria")
            WInheritedGate(identityCodec.decodeReference(StrictJson.encode(g.getValue("task"))),
                identityCodec.decodeReference(StrictJson.encode(g.getValue("plan"))),
                uuid(g.getValue("sourceGateId")),uuid(g.getValue("derivedGateId")),
                workList(g.getValue("criteria"),1,256,true){c->
                    val x=c.fields("sourceId","derivedId");WInheritedCriterion(uuid(x.getValue("sourceId")),uuid(x.getValue("derivedId")))})
        },uuid(f.getValue("wholeCandidateGateId")))
}

/** Validate on admission/restore AND acceptance. A caller-supplied relation grants nothing. */
internal fun WorkState.validateReviewGateLineage(plan:WVerificationPlans) {
    val lineage=plan.lineage ?: return
    val review=task(plan.task)
    workRequire(review.kind=="verification" && review.base?.code==listOf(lineage.candidate) &&
        lineage.candidate.dirtyContentDigest==null && lineage.candidate.commit!=null,WorkProblem.INVALID_SUBJECT)
    val selected=lineage.selected.toSet()
    val whole=plan.gates.singleOrNull {it.id==lineage.wholeCandidateGateId} ?: throw WorkFault(WorkProblem.BLOCKED_INPUT)
    workRequire(whole.independent && whole.boundary=="native" && whole.stage=="acceptance" && !whole.deferred && whole.groupId==null &&
        whole.id !in lineage.gates.map {it.derivedGateId} && whole.criterionIds.any {id->
            plan.criteria.any {it.id==id && it.statement==wholeCandidateStatement}
        },WorkProblem.BLOCKED_INPUT)
    workRequire(selected.size==lineage.selected.size && review.dependencies.size==selected.size &&
        review.dependencies.mapNotNull {it.selectedResult}.toSet()==selected,WorkProblem.INVALID_SUBJECT)
    val sources=lineage.selected.map {ref->
        val result=(resolve(ref).payload as? WResultsPayload)?.value ?: throw WorkFault(WorkProblem.INVALID_SUBJECT)
        val t=task(result.task)
        workRequire(review.dependencies.any {it.producer==result.task && it.selectedResult==ref && it.readiness=="implemented"},WorkProblem.INVALID_SUBJECT)
        val key=t.verificationPlan ?: throw WorkFault(WorkProblem.INVALID_REFERENCE)
        Triple(reference(WorkFamily.TASK_REVISIONS,result.task),reference(WorkFamily.VERIFICATION_PLANS,key),
            (record(WorkFamily.VERIFICATION_PLANS,key).payload as WVerificationPlansPayload).value)
    }
    workRequire(sources.map {it.first}.distinct().size==sources.size,WorkProblem.INVALID_SUBJECT)
    val expected=sources.flatMap {(t,p,v)->v.gates.map {Triple(t,p,it.id)}}.toSet()
    workRequire(lineage.gates.map {Triple(it.task,it.plan,it.sourceGateId)}.toSet()==expected &&
        lineage.gates.size==expected.size && lineage.gates.map {it.derivedGateId}.distinct().size==lineage.gates.size,
        WorkProblem.BLOCKED_INPUT)
    val criterionLinks=lineage.gates.flatMap {gate->gate.criteria.map {Triple(gate.task,it.sourceId,it.derivedId)}}
    workRequire(criterionLinks.groupBy {it.first to it.second}.values.all {xs->xs.map {it.third}.distinct().size==1} &&
        criterionLinks.groupBy {it.third}.values.all {xs->xs.map {it.first to it.second}.distinct().size==1},WorkProblem.BLOCKED_INPUT)
    lineage.gates.forEach {link->
        val original=sources.single {it.first==link.task && it.second==link.plan}.third
        val gate=original.gates.single {it.id==link.sourceGateId}
        val derived=plan.gates.singleOrNull {it.id==link.derivedGateId} ?: throw WorkFault(WorkProblem.BLOCKED_INPUT)
        workRequire(link.criteria.map {it.sourceId}.toSet()==gate.criterionIds.toSet() &&
            link.criteria.map {it.derivedId}.toSet()==derived.criterionIds.toSet() &&
            link.criteria.size==gate.criterionIds.size &&
            link.criteria.map {it.derivedId}.distinct().size==link.criteria.size &&
            derived.boundary==gate.boundary && derived.stage==gate.stage && derived.independent &&
            derived.deferred==gate.deferred && derived.groupId==null,WorkProblem.BLOCKED_INPUT)
        link.criteria.forEach {c->
            val source=original.criteria.single {it.id==c.sourceId}
            val target=plan.criteria.singleOrNull {it.id==c.derivedId} ?: throw WorkFault(WorkProblem.BLOCKED_INPUT)
            workRequire(source.statement==target.statement &&
                target.clauses.toSet()==(source.clauses+WSourceVariant2Value(WSourceVariant2("work",link.task))).toSet(),
                WorkProblem.BLOCKED_INPUT)
        }
    }
}

internal fun WorkState.inheritedGateCovered(result:WorkReference,sourcePlan:WorkKey.Revision,gate:WGate,
    report:WVerificationReports):Boolean {
    val derived=(record(WorkFamily.VERIFICATION_PLANS,report.plan).payload as WVerificationPlansPayload).value
    val lineage=derived.lineage ?: return false
    validateReviewGateLineage(derived)
    if(report.task!=derived.task || result !in lineage.selected || report.subjects.toSet()!=lineage.selected.toSet() ||
        report.subjects.size!=lineage.selected.size ||
        report.readOnlySnapshotBasis.none {it is WSourceVariant1Value && it.value.artifact==lineage.candidate})return false
    if(lineage.selected.any {
        val producer=(resolve(it).payload as WResultsPayload).value.producer
        producer.principalId==report.reviewer.principalId || producer.executionId==report.reviewer.executionId
    })return false
    val task=(resolve(result).payload as WResultsPayload).value.task
    val link=lineage.gates.singleOrNull {it.task==reference(WorkFamily.TASK_REVISIONS,task) &&
        it.plan==reference(WorkFamily.VERIFICATION_PLANS,sourcePlan) && it.sourceGateId==gate.id} ?: return false
    // A partial whole-candidate report cannot discharge an original gate via lineage.
    return link.derivedGateId in report.gateIds &&
        derived.gates.filterNot {it.deferred}.all {it.id in report.gateIds}
}

internal const val wholeCandidateStatement="The complete immutable candidate satisfies every mandatory selected task/input without unrelated changes"
