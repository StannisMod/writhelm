// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.codec

import dev.writhelm.core.knowledge.Digest

/**
 * Interpreter for the finite retained structural JSON Schema vocabulary. No filesystem/network ref
 * resolution and no executable source. WorkCodec still owns exact numeric/token/byte limits, domain
 * construction, same-project and semantic laws. Export includes the explicit additive T4 extension.
 */
internal object WorkProtocol {
    private val contract:JObject by lazy {
        val raw=WorkProtocol::class.java.getResourceAsStream("/writhelm/model-work-v1.json")
            ?.use {it.readBytes()} ?: error("Missing packaged work protocol")
        val original=StrictJson.decode(raw,JsonLimits(bytes=2*1024*1024,collection=8192,tokens=200000)) as JObject
        val lineage=WorkProtocol::class.java.getResourceAsStream("/writhelm/review-gate-lineage-v1.json")
            ?.use {it.readBytes()} ?: error("Missing review gate lineage contract")
        val defs=(original.entries.getValue("\$defs") as JObject).entries
        val plan=defs.getValue("work-model2--verification-plans") as JObject
        val properties=(plan.entries.getValue("properties") as JObject).entries
        val lineageExtended=        JObject(original.entries+mapOf(
            "\$defs" to JObject(defs+mapOf(
                "review-gate-lineage-v1" to StrictJson.decode(lineage),
                "work-model2--verification-plans" to JObject(plan.entries+("properties" to
                    JObject(properties+("lineage" to obj("\$ref" to str("#/\$defs/review-gate-lineage-v1")))))))),
            "sourceDigests" to JObject((original.entries.getValue("sourceDigests") as JObject).entries+
                ("review-gate-lineage-v1.json" to digest(Digest.of(lineage)))),
            "amendments" to JArray(original.entries.getValue("amendments").list()+
                str("C9: optional exact review-gate-lineage-v1; absent legacy bytes unchanged"))))
        controllerContinuations(TaskStagesProtocol.extend(lineageExtended))    }
    private val definitions get()=(contract.entries.getValue("\$defs") as JObject).entries
    /** D30 additive wire version; leave legacy/task-worker schemas byte-semantically intact. */
    private fun controllerContinuations(original: JObject): JObject {
        val definitions=(original.entries.getValue("\$defs") as JObject).entries.toMutableMap()
        val name="work-model2--controller-continuations"
        val legacy=definitions.getValue(name) as JObject
        val properties=(legacy.entries.getValue("properties") as JObject).entries.toMutableMap()
        properties["frontier"]=JObject((properties.getValue("frontier") as JObject).entries+("minItems" to num(1)))
        fun array(items:JsonValue)=obj("type" to str("array"),"minItems" to num(0),"maxItems" to num(256),"items" to items)
        val nativeEntry=definitions.getValue("work-model2--memoryEntry") as JObject
        val nativeProperties=(nativeEntry.entries.getValue("properties") as JObject).entries.toMutableMap()
        nativeProperties["sources"]=obj("type" to str("array"),"maxItems" to num(0))
        nativeProperties["status"]=obj("enum" to JArray(listOf("reported","observed","inferred","hypothesis","proposed").map(::str)))
        val tasklessEntry=obj("type" to str("object"),"additionalProperties" to JBoolean(false),
            "required" to JArray(listOf(str("entry"))),
            "properties" to obj("entry" to JObject(nativeEntry.entries+("properties" to JObject(nativeProperties)))))
        val taskEntry=((properties.getValue("entries") as JObject).entries.getValue("items"))
        properties["entries"]=array(obj("oneOf" to JArray(listOf(taskEntry,tasklessEntry))))
        properties["continuationVersion"]=obj("const" to num(2))
        val indices=JObject(array(obj("type" to str("integer"),"minimum" to num(0),"maximum" to num(255))).entries+
            ("uniqueItems" to JBoolean(true)))
        properties["progress"]=obj("type" to str("object"),"additionalProperties" to JBoolean(false),
            "required" to JArray(listOf("completedWork","remainingWork","chatPending").map(::str)),
            "properties" to obj("completedWork" to indices,"remainingWork" to indices,
                "chatPending" to array(obj("type" to str("string"),"minLength" to num(1),"maxLength" to num(65536)))))
        val required=legacy.entries.getValue("required").list().filter { it.string()!="frontier" }+
            listOf(str("continuationVersion"),str("progress"))
        val version2=JObject(legacy.entries+mapOf("required" to JArray(required),"properties" to JObject(properties)))
        definitions[name]=obj("oneOf" to JArray(listOf(legacy,version2)))
        return JObject(original.entries+("\$defs" to JObject(definitions)))
    }
    private fun table(kind:String)=(contract.entries.getValue(kind) as JObject).entries
    fun exported():JsonValue=contract
    fun validate(kind:String,operation:String,value:JsonValue,modelVersion:Int=2) {
        val schema=table(kind)[operation] ?: return // Internal/non-model operations retain their separate codecs.
        validateSchema(schema,value,modelVersion)
    }
    internal fun validateSchema(schema:JsonValue,value:JsonValue,modelVersion:Int=2) {
        var nodes=0
        fun equal(a:JsonValue,b:JsonValue):Boolean=when(a) {
            is JObject -> b is JObject&&a.entries.keys==b.entries.keys&&a.entries.all {(key,x)->equal(x,b.entries.getValue(key))}
            is JArray -> b is JArray&&a.values.size==b.values.size&&a.values.indices.all {equal(a.values[it],b.values[it])}
            else -> a==b
        }
        fun check(schema:JsonValue,v:JsonValue,depth:Int=0):Boolean {
            if(++nodes>200000||depth>64)return false
            if(schema is JBoolean)return schema.value
            val s=(schema as? JObject)?.entries ?: return false
            if(s.keys.any {it !in setOf("\$ref","additionalProperties","allOf","anyOf","const","else","enum","if","items",
                "maxItems","maxLength","maximum","minItems","minLength","minimum","oneOf","pattern",
                "properties","required","then","type","uniqueItems")})return false
            s["\$ref"]?.let {
                val name=it.string().removePrefix("#/\$defs/")
                // Model4's existing dispatch records are valid typed work references. The retained
                // model2 model-facing schema stays unchanged; extend only explicit model4 decoding.
                if(modelVersion==4 && name=="work-model2--workRef" && v is JObject &&
                    (v.entries["family"] as? JString)?.value in setOf("dispatch-plans","dispatch-attempts",
                        "dispatch-materializations","dispatch-closures")){
                    if(v.entries.keys!=setOf("family","key","digest") ||
                        !check(definitions.getValue("work-model2--idKey"),v.entries.getValue("key"),depth+1) ||
                        !check(definitions.getValue("core-codec-v1--digest"),v.entries.getValue("digest"),depth+1))return false
                    return true
                }
                if(!check(definitions[name] ?: return false,v,depth+1))return false
            }
            s["const"]?.let {if(!equal(it,v))return false}
            s["enum"]?.let {if(it.list().none {x->equal(x,v)})return false}
            s["allOf"]?.let {if(!it.list().all {x->check(x,v,depth+1)})return false}
            s["anyOf"]?.let {if(!it.list().any {x->check(x,v,depth+1)})return false}
            s["oneOf"]?.let {if(it.list().count {x->check(x,v,depth+1)}!=1)return false}
            s["if"]?.let {condition->
                val selected=if(check(condition,v,depth+1))s["then"] else s["else"]
                if(selected!=null&&!check(selected,v,depth+1))return false
            }
            val type=s["type"]?.string()
            when(type) {
                "null" -> if(v!==JNull)return false
                "boolean" -> if(v !is JBoolean)return false
                "integer" -> if(v !is JNumber)return false
                "string" -> if(v !is JString)return false
                "array" -> if(v !is JArray)return false
                "object" -> if(v !is JObject)return false
                null -> Unit
                else -> return false
            }
            // Type-specific keywords apply to matching instances even without a local type.
            when(v) {
                is JNumber -> {
                    if(s["minimum"]?.let {v.value<it.long()}==true||s["maximum"]?.let {v.value>it.long()}==true)return false
                }
                is JString -> {
                    val size=v.value.codePointCount(0,v.value.length)
                    if(s["minLength"]?.let {size<it.long()}==true||s["maxLength"]?.let {size>it.long()}==true)return false
                    if(s["pattern"]?.let {!Regex(it.string()).containsMatchIn(v.value)}==true)return false
                }
                is JArray -> {
                    if(s["minItems"]?.let {v.values.size<it.long()}==true||s["maxItems"]?.let {v.values.size>it.long()}==true)return false
                    if(s["uniqueItems"]==JBoolean(true)&&v.values.map {StrictJson.encode(it).toList()}.distinct().size!=v.values.size)return false
                    if(s["items"]?.let {item->v.values.any {!check(item,it,depth+1)}}==true)return false
                }
                else -> Unit
            }
            if(v is JObject) {
                if(s["required"]?.list()?.any {it.string() !in v.entries}==true)return false
                val properties=(s["properties"] as? JObject)?.entries ?: emptyMap()
                for((key,x)in v.entries){
                    val rule=properties[key]
                    if(rule!=null){if(!check(rule,x,depth+1))return false}
                    else if(s["additionalProperties"]==JBoolean(false))return false
                }
            }
            return true
        }
        shape(check(schema,value))
    }
}
