// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import dev.writhelm.core.codec.*
import java.util.UUID

/** Immutable result-oriented stages belong to the exact task contract, not the worker's mutable
 * plan. Classification is planner-defined; no invented universal SOP taxonomy. */
internal data class WTaskStage(
    val id:UUID,
    val result:String,
    val classification:List<String>,
    val instructions:List<String>,
    val inputs:List<WSource>,
    val selfCheckCriteria:List<String>,
)

/** Self-check is attributed producer testimony, never independent acceptance. */
internal data class WStageSelfCheck(val criterion:Int,val outcome:String,val report:String,val evidence:List<WSource>)
internal data class WStageResult(val stageId:UUID,val result:String,val selfCheck:List<WStageSelfCheck>,
    val remainingProblems:List<String>,val commits:List<WSnapshot>)

internal fun encodeWStageResult(v:WStageResult):JsonValue {
    shape(v.selfCheck.size in 1..256 && v.selfCheck.map { it.criterion }.distinct().size==v.selfCheck.size)
    return obj("stageId" to uuid(v.stageId),"result" to workTextValue(v.result),
        "selfCheck" to JArray(v.selfCheck.map {
            shape(it.criterion in 0..255 && it.outcome in setOf("passed","failed"))
            obj("criterion" to num(it.criterion),"outcome" to str(it.outcome),"report" to workTextValue(it.report),
                "evidence" to workArray(it.evidence,0,256,false,::encodeWSource))
        }),"remainingProblems" to stageTexts(v.remainingProblems,0),
        "commits" to workArray(v.commits,0,256,false) {
            shape(it.commit!=null && it.dirtyContentDigest==null)
            encodeWSnapshot(it)
        })
}
internal fun decodeWStageResult(value:JsonValue):WStageResult {
    val f=value.fields("stageId","result","selfCheck","remainingProblems","commits")
    val checks=workList(f.getValue("selfCheck"),1,256,false) {
        val c=it.fields("criterion","outcome","report","evidence")
        WStageSelfCheck(c.getValue("criterion").int(),c.getValue("outcome").string(),
            workText(c.getValue("report"),1,65536),workList(c.getValue("evidence"),0,256,false,::decodeWSource))
    }
    return WStageResult(uuid(f.getValue("stageId")),workText(f.getValue("result"),1,65536),checks,
        workList(f.getValue("remainingProblems"),0,256,false) {workText(it,1,65536)},
        workList(f.getValue("commits"),0,256,false,::decodeWSnapshot)).also { encodeWStageResult(it) }
}
internal fun stageResults(results:List<WStageResult>,legacy:JsonValue):JsonValue {
    if(results.isEmpty())return legacy
    shape(results.size<=256 && results.map { it.stageId }.distinct().size==results.size)
    return JObject((legacy as JObject).entries+("stageResults" to JArray(results.map(::encodeWStageResult))))
}
internal fun decodeStageResults(value:JsonValue,legacy:(JsonValue)->WCheckpoints):WCheckpoints {
    val f=(value as? JObject)?.entries ?: refuse(CodecProblem.INVALID_SHAPE)
    val results=f["stageResults"] ?: return legacy(value)
    val parsed=workList(results,1,256,false,::decodeWStageResult)
    shape(parsed.map { it.stageId }.distinct().size==parsed.size)
    return legacy(JObject(f-"stageResults")).copy(stageResults=parsed)
}

internal fun encodeWTaskStage(v:WTaskStage):JsonValue = obj(
    "id" to uuid(v.id),"result" to workTextValue(v.result),
    "classification" to stageTexts(v.classification,1),
    "instructions" to stageTexts(v.instructions,1),
    "inputs" to workArray(v.inputs,0,256,false,::encodeWSource),
    "selfCheckCriteria" to stageTexts(v.selfCheckCriteria,1),
)
private fun workTextValue(v:String):JsonValue {
    shape(v.isNotBlank() && v.length<=65536)
    return str(v)
}
private fun stageTexts(values:List<String>,minimum:Int):JsonValue =
    workArray(values,minimum,256,false,::workTextValue)

internal fun decodeWTaskStage(value:JsonValue):WTaskStage {
    val f=value.fields("id","result","classification","instructions","inputs","selfCheckCriteria")
    fun texts(name:String)=workList(f.getValue(name),1,256,false) { workText(it,1,65536).also { s->shape(s.isNotBlank()) } }
    return WTaskStage(uuid(f.getValue("id")),workText(f.getValue("result"),1,65536).also {shape(it.isNotBlank())},
        texts("classification"),texts("instructions"),
        workList(f.getValue("inputs"),0,256,false,::decodeWSource),texts("selfCheckCriteria"))
}
internal fun taskStages(value:WTaskRevisions,legacy:JsonValue):JsonValue {
    if(value.stages.isEmpty())return legacy // Exact legacy byte encoding, not an empty extension field.
    shape(value.stages.size<=256 && value.stages.map { it.id }.distinct().size==value.stages.size)
    return JObject((legacy as JObject).entries+("stages" to JArray(value.stages.map(::encodeWTaskStage))))
}
internal fun decodeTaskStages(value:JsonValue,legacy:(JsonValue)->WTaskRevisions):WTaskRevisions {
    val f=(value as? JObject)?.entries ?: refuse(CodecProblem.INVALID_SHAPE)
    val stages=f["stages"] ?: return legacy(value)
    val parsed=workList(stages,1,256,false,::decodeWTaskStage)
    shape(parsed.map { it.id }.distinct().size==parsed.size)
    return legacy(JObject(f-"stages")).copy(stages=parsed)
}

/** Structural identity/coverage only: passing self-check text is still producer testimony. */
internal fun validateStageResults(task:WTaskRevisions,results:List<WStageResult>) {
    shape(results.size<=task.stages.size)
    val repositories=task.base?.code.orEmpty().map { it.repositoryId }
    shape(repositories.distinct().size==repositories.size)
    results.forEachIndexed { index,result ->
        val stage=task.stages[index]
        shape(result.stageId==stage.id && result.selfCheck.map { it.criterion }.toSet()==stage.selfCheckCriteria.indices.toSet())
        shape(result.selfCheck.all { it.outcome=="passed" })
        shape(result.commits.map { it.repositoryId }.toSet()==repositories.toSet() &&
            result.commits.map { it.repositoryId }.distinct().size==result.commits.size)
        encodeWStageResult(result)
    }
}

/** Bind final result consumers to an immutable completed-stage checkpoint,
 * never the assignment's subsequently mutable checkpoint pointer. */
internal fun validateStageHandoff(task:WTaskRevisions,results:List<WStageResult>,artifacts:List<WSnapshot>,
    checkpoint:WorkReference,observations:List<WSource>) {
    validateStageResults(task,results)
    workRequire(task.stages.isNotEmpty() && results.size==task.stages.size &&
        results.last().commits.toSet()==artifacts.toSet() &&
        artifacts.distinct().size==artifacts.size,WorkProblem.INCOMPLETE_HANDOFF)
    workRequire(observations.any {
        (it as? WSourceVariant2Value)?.value?.reference==checkpoint
    },WorkProblem.INCOMPLETE_HANDOFF)
}

internal fun validateStageAdvance(task:WTaskRevisions,prior:List<WStageResult>,next:List<WStageResult>,handoff:String) {
    validateStageResults(task,next)
    workRequire(next.size in prior.size..prior.size+1 &&
        next.take(prior.size)==prior,WorkProblem.INVALID_TRANSITION)
    if(task.stages.isNotEmpty() && handoff=="finished")
        workRequire(next.size==task.stages.size,WorkProblem.INCOMPLETE_HANDOFF)
}

/** Review access follows selected immutable result provenance, not producer
 * assignment state or arbitrary checkpoint references in other records. */
internal fun stageReviewCheckpoints(task:WTaskRevisions,result:WResults,retrospective:WRetrospectives,
    resolve:(WorkReference)->WCheckpoints):Set<WorkReference> {
    if(task.stages.isEmpty())return emptySet()
    workRequire(retrospective.task==result.task && retrospective.assignment==result.assignment,WorkProblem.INVALID_SUBJECT)
    val refs=retrospective.observations.mapNotNull {
        (it.observed as? WSourceVariant2Value)?.value?.reference?.takeIf {ref->ref.identity.family==WorkFamily.CHECKPOINTS}
    }.filter {ref->
        val checkpoint=resolve(ref)
        if(checkpoint.task!=result.task || checkpoint.assignment!=result.assignment ||
            checkpoint.stageResults.size!=task.stages.size || checkpoint.stageResults.last().commits.toSet()!=result.artifacts.toSet())false
        else {
            validateStageHandoff(task,checkpoint.stageResults,result.artifacts,ref,retrospective.observations.map {it.observed})
            true
        }
    }.toSet()
    workRequire(refs.isNotEmpty(),WorkProblem.INCOMPLETE_HANDOFF)
    return refs
}
