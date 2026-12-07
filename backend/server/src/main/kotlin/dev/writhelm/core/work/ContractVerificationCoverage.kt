// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.ClauseReference
import java.util.UUID

/** Explicit contract-coverage-v1 encoding in existing readable statement/reason fields.
 * Interpretation is opt-in by the immutable task profile marker; legacy text is never parsed. */
internal const val contractCasePrefix="Planned verification obligation; not executed evidence.\n"
internal const val contractCriteriaPrefix="\n\nPlanned verification specification (not executed evidence):\n"
internal data class ContractCase(val id:String,val scenario:String,val expected:String,val testId:String,
    val method:String,val boundary:String,val stage:String,val laterStageReason:String?)

private fun contractCase(v:JsonValue):ContractCase {
    val f=v.fields("id","scenario","expected","testId","method","boundary","stage","laterStageReason")
    fun text(name:String)=f.getValue(name).string().also {workRequire(it.isNotBlank(),WorkProblem.INCOMPLETE_HANDOFF)}
    val later=f.getValue("laterStageReason").let {if(it===JNull)null else it.string()}
    return ContractCase(text("id"),text("scenario"),text("expected"),text("testId"),text("method"),
        text("boundary"),text("stage"),later).also {
        workRequire(it.id.matches(Regex("[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}")) &&
            it.testId.toByteArray(Charsets.UTF_8).size<=256 && it.method in setOf("automated","inspection") &&
            it.boundary in setOf("pure","joint","native","live","platform") &&
            it.stage in setOf("acceptance","integration","milestone") &&
            (it.stage=="acceptance" || !it.laterStageReason.isNullOrBlank()),WorkProblem.INCOMPLETE_HANDOFF)
    }
}
internal fun contractCriterionCases(criterion:WCriterion):List<ContractCase>? {
    val at=criterion.statement.lastIndexOf(contractCriteriaPrefix)
    if(at<0)return null
    val f=StrictJson.decode(criterion.statement.substring(at+contractCriteriaPrefix.length).toByteArray(Charsets.UTF_8))
        .fields("verificationProfile","cases")
    workRequire(f.getValue("verificationProfile").string()=="contract-coverage-v1",WorkProblem.INCOMPLETE_HANDOFF)
    return f.getValue("cases").list().map(::contractCase).also {cases->
        workRequire(cases.isNotEmpty() && cases.size<=16 && cases.map {it.id}.distinct().size==cases.size,WorkProblem.INCOMPLETE_HANDOFF)
    }
}
internal fun contractGateCase(gate:WGate):Pair<UUID,ContractCase>? {
    if(!gate.reason.startsWith(contractCasePrefix))return null
    val f=StrictJson.decode(gate.reason.removePrefix(contractCasePrefix).toByteArray(Charsets.UTF_8))
        .fields("verificationProfile","criterionId","case")
    workRequire(f.getValue("verificationProfile").string()=="contract-coverage-v1",WorkProblem.INCOMPLETE_HANDOFF)
    return uuid(f.getValue("criterionId")) to contractCase(f.getValue("case"))
}
internal fun remapContractCaseGate(gate:WGate,ids:Map<UUID,UUID>):WGate {
    val selected=contractGateCase(gate) ?: return gate
    val raw=StrictJson.decode(gate.reason.removePrefix(contractCasePrefix).toByteArray(Charsets.UTF_8)) as JObject
    return gate.copy(reason=contractCasePrefix+StrictJson.encode(JObject(raw.entries+
        ("criterionId" to uuid(ids.getValue(selected.first))))).toString(Charsets.UTF_8))
}
internal fun validateContractVerificationPlan(task:WTaskRevisions,plan:WVerificationPlans){
    if(ContractVerificationProcedure.marker !in task.constraints)return
    val allCases=linkedMapOf<String,ContractCase>()
    val gateCases=plan.gates.map {it to contractGateCase(it)}
    val criterionCases=plan.criteria.associate {it.id to contractCriterionCases(it)}
    plan.criteria.forEach {criterion->
        val cases=criterionCases[criterion.id]
        if(cases==null)workRequire(task.kind=="verification",WorkProblem.INCOMPLETE_HANDOFF)
        else {
            if(task.kind!="verification")workRequire(criterion.clauses.isNotEmpty() && criterion.clauses.all {
                it is WSourceVariant0Value && it.value.reference is ClauseReference
            },WorkProblem.INCOMPLETE_HANDOFF)
            cases.forEach {case->
                if(task.kind!="verification")
                    workRequire(allCases.putIfAbsent(case.id,case).let {it==null || it==case},WorkProblem.INCOMPLETE_HANDOFF)
                val gates=gateCases.filter {it.second==(criterion.id to case)}.map {it.first}
                workRequire(gates.size==1 && gates.single().criterionIds==listOf(criterion.id) &&
                    gates.single().boundary==case.boundary && gates.single().stage==case.stage &&
                    !gates.single().deferred,WorkProblem.INCOMPLETE_HANDOFF)
            }
        }
    }
    // A new plan may add cases, not silently erase or alter immutable task obligations.
    task.criteria.forEach {required->
        val planned=plan.criteria.singleOrNull {it.id==required.id} ?: throw WorkFault(WorkProblem.INCOMPLETE_HANDOFF)
        val original=contractCriterionCases(required).orEmpty()
        workRequire(criterionCases[planned.id].orEmpty().containsAll(original),WorkProblem.INCOMPLETE_HANDOFF)
    }
    gateCases.forEach {(gate,selected)->selected?.let {(criterion,case)->
        workRequire(gate.criterionIds==listOf(criterion) &&
            case in criterionCases[criterion].orEmpty(),WorkProblem.INCOMPLETE_HANDOFF)
    }}
    workRequire(task.criteria.all {criterion->plan.gates.any {it.independent && !it.deferred &&
        it.stage=="acceptance" && it.boundary=="native" && criterion.id in it.criterionIds}},WorkProblem.INCOMPLETE_HANDOFF)
}
internal fun evidenceCoversContractGate(evidence:WEvidence,clauses:List<WSource>,gate:WGate,profile:Boolean):Boolean {
    val planned=if(profile)contractGateCase(gate)?.second else null
    return evidence.boundary==gate.boundary && evidence.clauseCases.isNotEmpty() &&
        clauses.all {clause->evidence.clauseCases.any {it.clause==clause &&
            (planned==null || it.caseId==planned.id && it.testId==planned.testId)}}
}
