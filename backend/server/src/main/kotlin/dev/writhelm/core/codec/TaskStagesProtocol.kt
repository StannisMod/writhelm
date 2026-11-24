// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.codec

/** Additive T4 projection. Retained legacy declarations/bytes remain untouched; the optional field
 * explicitly selects the stage-bearing task form. Empty stages is not an alternate legacy encoding. */
internal object TaskStagesProtocol {
    fun extend(contract:JObject):JObject {
        val definitions=(contract.entries.getValue("\$defs") as JObject).entries
        fun ref(name:String)=obj("\$ref" to str("#/\$defs/$name"))
        fun list(item:JsonValue,min:Int)=obj("type" to str("array"),"minItems" to num(min),
            "maxItems" to num(256),"items" to item)
        val text=obj("type" to str("string"),"minLength" to num(1),"maxLength" to num(65536),"pattern" to str("\\S"))
        val stage=obj("type" to str("object"),"additionalProperties" to JBoolean(false),
            "required" to JArray(listOf("id","result","classification","instructions","inputs","selfCheckCriteria").map(::str)),
            "properties" to obj("id" to ref("core-codec-v1--uuid"),"result" to text,
                "classification" to list(text,1),"instructions" to list(text,1),
                "inputs" to list(ref("work-model2--source"),0),"selfCheckCriteria" to list(text,1)))
        val task=definitions.getValue("work-model2--task-revisions") as JObject
        val properties=task.entries.getValue("properties") as JObject
        val extended=JObject(task.entries+("properties" to JObject(properties.entries+("stages" to list(stage,1)))))
        val check=obj("type" to str("object"),"additionalProperties" to JBoolean(false),
            "required" to JArray(listOf("criterion","outcome","report","evidence").map(::str)),
            "properties" to obj("criterion" to obj("type" to str("integer"),"minimum" to num(0),"maximum" to num(255)),
                "outcome" to obj("enum" to JArray(listOf(str("passed"),str("failed")))),"report" to text,
                "evidence" to list(ref("work-model2--source"),0)))
        val result=obj("type" to str("object"),"additionalProperties" to JBoolean(false),
            "required" to JArray(listOf("stageId","result","selfCheck","remainingProblems","commits").map(::str)),
            "properties" to obj("stageId" to ref("core-codec-v1--uuid"),"result" to text,
                "selfCheck" to list(check,1),"remainingProblems" to list(text,0),
                "commits" to list(ref("work-model2--snapshot"),0)))
        val checkpoint=definitions.getValue("work-commands-v3--record_checkpoint") as JObject
        val checkpointProperties=checkpoint.entries.getValue("properties") as JObject
        val data=checkpointProperties.entries.getValue("data") as JObject
        val dataProperties=data.entries.getValue("properties") as JObject
        val changedData=JObject(data.entries+("properties" to JObject(dataProperties.entries+("stageResults" to list(result,1)))))
        val changedCheckpoint=JObject(checkpoint.entries+("properties" to JObject(checkpointProperties.entries+("data" to changedData))))
        return JObject(contract.entries+("\$defs" to JObject(definitions+
            ("work-model2--task-revisions" to extended)+("work-commands-v3--record_checkpoint" to changedCheckpoint))))
    }
}
