// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import dev.writhelm.core.codec.*
import dev.writhelm.core.store.ImportPublicationCatalog

/** Structural tool projection only. Domain decoding, current authority and retained machine facts
 * remain mandatory; a schema-valid statement never constitutes source/cleanup/Git evidence. */
internal object ImportProtocol {
    private fun text(max:Int=8192,pattern:String?=null)=ProtocolShape.Text(max,pattern)
    private fun record(vararg fields:Pair<String,ProtocolShape>)=ProtocolShape.Record(linkedMapOf(*fields))
    private fun list(shape:ProtocolShape,min:Int=0,max:Int=4096)=ProtocolShape.ListOf(shape,min,max)
    private fun literal(s:String)=ProtocolShape.Constant(str(s))
    private fun choices(values:Collection<String>)=ProtocolShape.Choice(*values.map(::literal).toTypedArray())
    private fun nullable(shape:ProtocolShape)=ProtocolShape.Choice(shape,ProtocolShape.Constant(JNull))
    private val uuid=KnowledgeProtocol.definitions.getValue("uuid")
    private val digest=KnowledgeProtocol.definitions.getValue("digest")
    private val reference=ProtocolShape.Ref("reference")
    private val counter=text(19,"^(0|[1-9][0-9]*)$")
    private val range=record("start" to ProtocolShape.Integer(0,1048576),"end" to ProtocolShape.Integer(1,1048576))
    private val source=record("id" to uuid,"path" to text(4096),"kind" to choices(ImportSourceKind.entries.map { it.name }),
        "content" to text(1398104),"digest" to digest,"ranges" to list(range,1),"boundaryDecision" to nullable(uuid))
    val payloads:Map<String,ProtocolShape> = linkedMapOf(
        "record_source" to source,
        "replace_source" to source,
        "reopen_import" to record(),
        "record_mapping" to record("sourceId" to uuid,"sourceDigest" to digest,"range" to range,
            "targets" to list(reference,1,256)),
        "ask_import_question" to record("id" to uuid,"kind" to choices(ImportQuestionKind.entries.map { it.name }),
            "subject" to digest,"evidence" to text(65536),"alternatives" to list(text(),0,256),
            "answer" to ProtocolShape.Constant(JNull)),
        "inherit_rule" to record("importId" to uuid,"sourceId" to uuid,"sourceDigest" to digest,"range" to range,
            "target" to reference,"scopeDecisionId" to uuid),
        "import_historical_task" to record("taskId" to uuid,"externalId" to text(1024),"sourceId" to uuid,
            "sourceDigest" to digest,"originalText" to text(1048576),"reportedStatus" to text(1024),
            "links" to list(reference,0,256)),
        "record_survey" to record("visitedAreas" to list(text(4096),1),
            "candidates" to list(record("sourceId" to uuid,"digest" to digest)),
            "excluded" to list(record("path" to text(4096),"reason" to text())),
            "unresolved" to list(text(4096))),
        "record_import_continuation" to record("basisVersion" to counter,"nextStep" to text(),
            "remaining" to list(text()),"pendingRequests" to list(uuid),"pendingEffects" to list(uuid),
            "questions" to list(uuid)),
        "record_reconciliation" to record("selfCheck" to digest),
        "prepare_cleanup" to record("intents" to list(record("sourceId" to uuid,"intentId" to uuid))),
        "finish_cleanup" to record(),
        "finalize_import" to record("summary" to digest),
    )
    val importerOperations=ImportPublicationCatalog.transitions-ImportPublicationCatalog.ownerOperations
    init { check(payloads.keys.map { "import_$it" }.toSet()==importerOperations) }
    private val command=ProtocolShape.Choice(*payloads.map { (operation,payload) ->
        record("formatVersion" to ProtocolShape.Constant(num(3)),"requestKey" to uuid,"projectId" to uuid,
            "operation" to literal("import_$operation"),"payload" to record("command" to record(
                "formatVersion" to ProtocolShape.Constant(num(1)),"projectId" to uuid,"importId" to uuid,
                "requestKey" to uuid,"expectedVersion" to counter,"expectedOwnershipGeneration" to counter,
                "operation" to literal(operation),"payload" to payload)))
    }.toTypedArray())
    private val read=ProtocolShape.Choice(
        record("formatVersion" to ProtocolShape.Constant(num(1)),"projectId" to uuid,
            "operation" to literal("read_import"),"subject" to record("importId" to uuid)),
        record("formatVersion" to ProtocolShape.Constant(num(1)),"projectId" to uuid,
            "operation" to literal("list_imported_tasks"),"subject" to record()),
    )
    private fun schema(field:String,shape:ProtocolShape):JsonValue {
        val base=record(field to shape).schema() as JObject
        return JObject(base.entries+("\$defs" to JObject(KnowledgeProtocol.definitions.mapValues { it.value.schema() })))
    }
    fun commandToolSchema()=schema("command",command)
    fun readToolSchema()=schema("read",read)
    fun acceptsCommand(value:JsonValue)=command.accepts(value)
    fun acceptsRead(value:JsonValue)=read.accepts(value)
}
