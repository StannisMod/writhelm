// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.auth.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.store.*
import dev.writhelm.core.workflow.*
import dev.writhelm.core.work.*
import dev.writhelm.service.*
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

/** Actual publisher/AUTH/core consumers; machine effects deliberately use synthetic retained facts. */
class ImportedAuthorityPublicationTest {
    private fun hash(s:String)=Digest.of(s.toByteArray())
    private class Evidence:SyntheticImportEvidence() {
        init { effectsReady=true }
    }
    private inner class Fixture(withContext:Boolean=false,writeDescriptors:Int=4096) {
        val root=directory()
        val original=JointFixture()
        val evidence=Evidence()
        val options=H1Options(H1RuntimeFacts { before,command->
            check(command.operation is CCreateTaskRevisionOperation) { "No native execution" }
            H1ObservedFacts(before.basis,original.observations.facts,emptySet())
        },
            AppOptions(admission=AdmissionPolicy(formatVersion=2,writeDescriptors=writeDescriptors)),importEvidence=evidence)
        val operation=id(1500)
        private var sequence=1600
        val document=run {
            val text=Utf8Content.fromText((if(withContext)"Scope\n" else "")+"Keep the exact contract.\n")
            DocumentRevision(RevisionKey(DocumentKey(project,id(1501)),id(1502)),text,
                StructureIndex(listOf(ClauseSpan(ClauseId("RULE"),ByteSpan(if(withContext)6 else 0,text.sizeBytes))),
                    if(withContext)listOf(ByteSpan(0,6))else emptyList()))
        }
        val reference=document.clauseReference(ClauseId("RULE"))
        val source=ImportSource(id(1503),"instructions/rule.md",ImportSourceKind.AGENT_FILE,
            document.content.bytes(),listOf(ImportRange(0,document.content.sizeBytes)))
        val scope=ImportQuestion(id(1504),ImportQuestionKind.RULE_SCOPE,importRuleSubject(reference),
            "Apply during implementation in module A",listOf("implementation/module A"))
        fun initialize()=H1Application.initialize(root,storeId,
            H1Genesis(original.base.core,original.base.authority.records(),original.base.work),options)
        fun reopen()=H1Application.open(root,storeId,options)
        fun state(app:H1Application):ImportState {
            val v=app.readImport(ownerToken,project,operation) as JObject
            return ImportCodec.decode(StrictJson.encode(v.entries.getValue("state"),16*1024*1024))
        }
        fun core(app:H1Application,payload:CommandPayload,token:String=plannerToken)=
            app.execute(token,CommandCodec().encode(CoreCommand(id(sequence++),project,payload)))
        fun send(app:H1Application,payload:ImportPayload,token:String=plannerToken):CommandResult {
            val command=ImportCommand(project,operation,id(sequence++),state(app).version,0,payload)
            return app.execute(token,StrictJson.encode(obj("formatVersion" to num(3),"projectId" to uuid(project),
                "requestKey" to uuid(command.requestKey),"operation" to str("import_"+ImportCommandCodec.tag(payload)),
                "payload" to obj("command" to StrictJson.decode(ImportCommandCodec.encode(command))))))
        }
        fun material(app:H1Application,selected:KnowledgeReference=reference):JObject {
            val result=app.read1(ownerToken,StrictJson.encode(obj("formatVersion" to num(1),"projectId" to uuid(project),
                "operation" to str("read_approval_trace"),"subject" to reference(selected)))) as JObject
            return result.entries.getValue("data") as JObject
        }
        fun prepare(app:H1Application,stopBeforeReconcile:Boolean=false,history:Boolean=false) {
            success(app.execute(ownerToken,StrictJson.encode(obj("formatVersion" to num(3),"requestKey" to uuid(id(sequence++)),
                "projectId" to uuid(project),"operation" to str("open_import"),"payload" to obj("importId" to uuid(operation),
                    "controllerId" to uuid(original.controller),"sessionId" to str("ses_import_authority"),
                    "sourceRootBinding" to digest(hash("synthetic registered source root")))))))
            success(send(app,ImportPayload.Begin(hash("owner warning consent")),ownerToken))
            success(core(app,CommandPayload.Propose(document)))
            success(send(app,ImportPayload.Source(source)))
            success(send(app,ImportPayload.Mapping(ImportMapping(source.id,source.digest,source.ranges.single(),
                listOf(reference)+if(document.structure.context.isEmpty())emptyList()else listOf(document.contextReference())))))
            success(send(app,ImportPayload.Question(scope)))
            success(send(app,ImportPayload.Answer(scope.id,scope.subject,"confirmed exact scope"),ownerToken))
            success(send(app,ImportPayload.Rule(ImportedRuleOrigin(operation,source.id,source.digest,
                source.ranges.single(),reference,scope.id))))
            if(history)success(send(app,ImportPayload.History(ImportedHistoricalTask(id(1970),"OLD-1",
                source.id,source.digest,"Original task; reportedly checked, evidence unavailable.",
                "completed according to source",listOf(reference)))))
            success(send(app,ImportPayload.Survey(ImportSurvey(listOf("instructions"),
                mapOf(source.id to source.digest),emptyMap(),emptyList()))))
            if(stopBeforeReconcile)return
            success(send(app,ImportPayload.Reconcile(hash("exact source/target self-check"))))
            success(send(app,ImportPayload.PrepareCleanup(mapOf(source.id to id(1505)))))
            success(send(app,ImportPayload.ConfirmCleanup(source.id,hash("synthetic cleanup receipt")),ownerToken))
            success(send(app,ImportPayload.FinishCleanup))
        }
        fun complete(app:H1Application):CommandResult.Settled {
            evidence.gitReady=true
            return success(send(app,ImportPayload.Complete(hash("import summary"))))
        }
        fun pin(app:H1Application):UUID {
            val assessment=id(sequence++)
            success(core(app,CommandPayload.Assess(ConsistencyAssessment(assessment,project,listOf(reference),"imported input"))))
            val manifest=id(sequence++)
            success(core(app,CommandPayload.Pin(manifest,id(sequence++),listOf(reference),emptyList(),emptyList(),assessment)))
            return manifest
        }
        fun withdraw(app:H1Application) {
            success(core(app,CommandPayload.Assess(ConsistencyAssessment(id(sequence++),project,listOf(reference),
                "withdraw inherited rule",blocked=listOf(reference)))))
        }
        fun manifest(app:H1Application,id:UUID):JObject {
            val result=app.read1(ownerToken,StrictJson.encode(obj("formatVersion" to num(1),"projectId" to uuid(project),
                "operation" to str("read_manifest"),"subject" to obj("id" to uuid(id))))) as JObject
            return ((result.entries.getValue("data") as JObject).entries.getValue("record") as JObject)
                .entries.getValue("payload") as JObject
        }
    }
    private fun success(result:CommandResult)=assertIs<CommandResult.Settled>(result).also {
        assertIs<LogicalOutcome.Success>(it.receipt.outcome)
    }
    private fun provenance(manifest:JObject):JObject =
        ((manifest.entries.getValue("provenance") as JArray).values.single() as JObject)
            .entries.getValue("trace") as JObject

    @Test fun `finalization atomically activates inherited authority and cold restore pins it without fake approvals`() {
        val f=Fixture()
        var manifest:UUID?=null
        f.initialize().use { app ->
            f.prepare(app)
            assertEquals("UNAPPROVED_INPUT",f.material(app).entries.getValue("observation").string())
            val held=assertIs<CommandResult.Settled>(f.send(app,ImportPayload.Complete(hash("held summary"))))
            assertEquals("INCOMPLETE",assertIs<LogicalOutcome.Rejected>(held.receipt.outcome).code)
            assertTrue(held.receipt.writes.isEmpty())
            assertEquals(ImportPhase.FINALIZING,f.state(app).phase)
            val complete=f.complete(app)
            assertEquals(setOf("operations","heads","generations"),complete.receipt.writes.map { it.record.family }.toSet())
            assertEquals(3,complete.receipt.writes.size)
            assertFalse(complete.receipt.writes.any { it.record.family in setOf("approvals","requests","resolutions") })
            val observed=f.material(app)
            assertEquals("IMPORTED",observed.entries.getValue("observation").string())
            val trace=observed.entries.getValue("trace") as JObject
            assertEquals(uuid(f.operation),trace.entries.getValue("importId"))
            assertFalse("requestId" in trace.entries);assertFalse("approvedBy" in trace.entries)
            manifest=f.pin(app)
            assertEquals("imported",provenance(f.manifest(app,manifest!!)).entries.getValue("kind").string())
        }
        val captures=f.evidence.observationCalls
        f.evidence.gitReady=false
        f.evidence.effectsReady=false
        f.reopen().use { app ->
            assertEquals("IMPORTED",f.material(app).entries.getValue("observation").string())
            assertEquals(uuid(f.source.id),provenance(f.manifest(app,manifest!!)).entries.getValue("sourceId"))
        }
        assertEquals(captures,f.evidence.observationCalls,"Cold audit must read retained originals, never recapture live machine facts")
    }

    @Test fun `withdrawn imported rule refuses a new pin and retains historical manifest through grant change and audit`() {
        val f=Fixture()
        var manifest:UUID?=null
        f.initialize().use { app ->
            f.prepare(app);f.complete(app);manifest=f.pin(app);f.withdraw(app)
            assertEquals("BLOCKED_INPUT",f.material(app).entries.getValue("observation").string())
            val assessment=id(1800)
            success(f.core(app,CommandPayload.Assess(ConsistencyAssessment(assessment,project,listOf(f.reference),"known withdrawn input"))))
            val denied=assertIs<CommandResult.Settled>(f.core(app,CommandPayload.Pin(id(1801),id(1802),
                listOf(f.reference),emptyList(),emptyList(),assessment)))
            assertEquals("BLOCKED_INPUT",assertIs<LogicalOutcome.Rejected>(denied.receipt.outcome).code)
            assertTrue(denied.receipt.writes.isEmpty())
            success(app.execute(ownerToken,AuthCommandCodec().encode(AuthCommand(id(1803),project,
                AuthPayload.ReplaceGrants(planner,0,grantDigest(project,planner,
                    setOf(Capability.READ,Capability.PLAN,Capability.PROPOSE)),setOf(Capability.READ,Capability.PLAN))))))
            assertEquals("imported",provenance(f.manifest(app,manifest!!)).entries.getValue("kind").string())
        }
        f.reopen().use { app ->
            assertEquals("BLOCKED_INPUT",f.material(app).entries.getValue("observation").string())
            assertEquals(uuid(f.operation),provenance(f.manifest(app,manifest!!)).entries.getValue("importId"))
        }
    }

    @Test fun `historian rejects a structurally valid imported manifest pinned after original H withdrawal`() {
        val f=Fixture()
        var oldManifest:UUID?=null
        f.initialize().use { app ->
            f.prepare(app);f.complete(app);oldManifest=f.pin(app);f.withdraw(app)
        }
        RuntimeOwner.acquire(f.root).use { runtime ->
            val git=NativeGit(runtime);git.qualify();git.verifyRepository()
            val head=git.head()
            val entries=git.call(listOf("ls-tree","-rz","--full-tree",head.hex)).checked()
                .toString(Charsets.US_ASCII).split('\u0000').filter { it.isNotEmpty() }.associate { line ->
                    val fields=line.split('\t')
                    fields[1] to GitOid("sha1",fields[0].substringAfterLast(' '))
                }
            val parent=StoreSnapshot(head,entries,git)
            val before=H1SnapshotCache(storeId).load(parent)
            val original=before.core.snapshot().manifests.getValue(oldManifest!!)
            val fakeId=id(1900);val consumer=id(1901);val request=id(1902)
            val record=CoreRecordCodec.records(before.core.snapshot()).single {
                it.family=="manifests" && uuid(it.key)==original.id
            }
            val key=RecordKey("core","manifests",uuid(fakeId))
            val payload=JObject((record.payload() as JObject).entries+("consumerId" to uuid(consumer)))
            val raw=StrictJson.encode(CoreRecordCodec.envelope("manifests",key.key,payload))
            val command=CoreCommand(request,project,CommandPayload.Pin(fakeId,consumer,original.clauses,
                original.contexts,original.dependencies,original.assessmentId))
            val receipt=Receipt(storeId,dev.writhelm.core.store.CommandIdentity(planner,project,"pin_consumer",request),
                1,CommandCodec().fingerprint(command).hex,head,plannerKey,
                LogicalOutcome.Success("pin_consumer",uuid(fakeId),false),listOf(WriteDescriptor(key,null,sha(raw))),3)
            val candidateEntries=entries+(key.path to git.blob(raw))+(receipt.path to git.blob(JournalCodec.encode(receipt)))
            class Node { val directories=sortedMapOf<String,Node>();val files=sortedMapOf<String,GitOid>() }
            val root=Node()
            candidateEntries.forEach { (path,oid) ->
                val parts=path.split('/');var node=root
                parts.dropLast(1).forEach { node=node.directories.getOrPut(it) { Node() } }
                node.files[parts.last()]=oid
            }
            fun tree(node:Node):GitOid {
                val lines=node.files.map { (name,oid)->name to "100644 blob ${oid.hex}\t$name\u0000" }+
                    node.directories.map { (name,child)->"$name/" to "040000 tree ${tree(child).hex}\t$name\u0000" }
                return git.oid(git.call(listOf("mktree","-z"),
                    lines.sortedBy { it.first }.joinToString("") { it.second }.toByteArray()).checked())
            }
            val candidate=StoreSnapshot(git.commit(tree(root),head),candidateEntries,git)
            // Frozen history is structurally valid, including exact imported provenance.
            H1SnapshotCache(storeId).load(candidate)
            // Only the original-H semantic check detects that this NEW pin was prohibited.
            assertEquals(StoreProblem.INTEGRITY,assertFailsWith<StoreFault> {
                H1BoundaryValidator(H1SnapshotCache(storeId)).validate(parent,candidate,receipt)
            }.problem)
            assertEquals(head,git.head(),"The forged candidate is never published")
        }
    }

    @Test fun `missing normative context refuses reconciliation before any cleanup is authorized`() {
        val f=Fixture(withContext=true)
        f.initialize().use { app ->
            f.prepare(app,stopBeforeReconcile=true)
            val refused=assertIs<CommandResult.Settled>(f.send(app,ImportPayload.Reconcile(hash("incomplete self-check"))))
            assertEquals("INCOMPLETE",assertIs<LogicalOutcome.Rejected>(refused.receipt.outcome).code)
            assertTrue(refused.receipt.writes.isEmpty())
            val state=f.state(app)
            assertEquals(ImportPhase.RECONSTRUCTING,state.phase)
            assertTrue(state.cleanup.isEmpty())
            assertContentEquals(f.source.bytes(),state.sources.getValue(f.source.id).bytes())
            assertEquals("UNAPPROVED_INPUT",f.material(app).entries.getValue("observation").string())
        }
    }

    @Test fun `later owner approved revision advances imported head and preserves frozen imported provenance after audit`() {
        val f=Fixture()
        val body=Utf8Content.fromText("Keep the owner-reviewed contract.\n")
        val newer=DocumentRevision(RevisionKey(f.document.key.document,id(1950)),body,
            StructureIndex(listOf(ClauseSpan(ClauseId("RULE"),ByteSpan(0,body.sizeBytes))),emptyList()))
        val ref=newer.clauseReference(ClauseId("RULE"))
        val request=id(1951)
        var manifest:UUID?=null
        f.initialize().use { app ->
            f.prepare(app);f.complete(app);manifest=f.pin(app)
            success(f.core(app,CommandPayload.Propose(newer)))
            success(f.core(app,CommandPayload.Request(request,
                packet(listOf(ReviewItem(id(1952),ref,f.reference)),emptyList()))))
            val read=app.read1(ownerToken,StrictJson.encode(obj("formatVersion" to num(1),"projectId" to uuid(project),
                "operation" to str("read_request"),"subject" to obj("id" to uuid(request))))) as JObject
            val record=((read.entries.getValue("data") as JObject).entries.getValue("record") as JObject)
            val payload=record.entries.getValue("payload") as JObject
            success(f.core(app,CommandPayload.Resolve(request,digest(payload.entries.getValue("requestDigest")),
                digest(payload.entries.getValue("packetDigest")),StructuredAnswer.Approve),ownerToken))
            val ownerTrace=f.material(app,ref)
            assertEquals("APPROVED",ownerTrace.entries.getValue("observation").string())
            val trace=ownerTrace.entries.getValue("trace") as JObject
            assertEquals(uuid(request),trace.entries.getValue("requestId"))
            assertEquals(uuid(owner),trace.entries.getValue("approvedBy"))
            assertFalse("kind" in trace.entries,"Legacy owner trace bytes keep their original shape")
            assertEquals("imported",provenance(f.manifest(app,manifest!!)).entries.getValue("kind").string())
        }
        f.reopen().use { app ->
            assertEquals("APPROVED",f.material(app,ref).entries.getValue("observation").string())
            assertEquals("IMPORTED",f.material(app).entries.getValue("observation").string())
            assertEquals(uuid(f.operation),provenance(f.manifest(app,manifest!!)).entries.getValue("importId"))
        }
    }

    @Test fun `known activation capacity is checked before authorizing destructive cleanup`() {
        val f=Fixture(withContext=true,writeDescriptors=4)
        f.initialize().use { app ->
            f.prepare(app,stopBeforeReconcile=true)
            val context=f.document.contextReference()
            val question=ImportQuestion(id(1960),ImportQuestionKind.RULE_SCOPE,importRuleSubject(context),
                "The exact normative context applies with this rule",listOf("implementation/module A"))
            success(f.send(app,ImportPayload.Question(question)))
            success(f.send(app,ImportPayload.Answer(question.id,question.subject,"confirmed"),ownerToken))
            success(f.send(app,ImportPayload.Rule(ImportedRuleOrigin(f.operation,f.source.id,f.source.digest,
                f.source.ranges.single(),context,question.id))))
            val refused=assertIs<CommandResult.Settled>(f.send(app,ImportPayload.Reconcile(hash("complete but too large activation"))))
            assertEquals("LIMIT",assertIs<LogicalOutcome.Rejected>(refused.receipt.outcome).code)
            assertTrue(refused.receipt.writes.isEmpty())
            assertEquals(ImportPhase.RECONSTRUCTING,f.state(app).phase)
            assertTrue(f.state(app).cleanup.isEmpty())
        }
    }

    @Test fun `historical tasks are exact attributed planning data not executable contracts or invented results`() {
        val f=Fixture()
        fun history(app:H1Application):JObject {
            val read=app.readImportedTasks(plannerToken,project) as JObject
            return (read.entries.getValue("tasks") as JArray).values.single() as JObject
        }
        f.initialize().use { app ->
            f.prepare(app,history=true)
            assertTrue(((app.readImportedTasks(plannerToken,project) as JObject).entries.getValue("tasks") as JArray).values.isEmpty())
            f.complete(app)
            val row=history(app)
            assertEquals("Original task; reportedly checked, evidence unavailable.",row.entries.getValue("originalText").string())
            assertEquals("completed according to source",row.entries.getValue("reportedStatus").string())
            assertEquals(JBoolean(false),row.entries.getValue("executable"))
            assertEquals(JBoolean(false),row.entries.getValue("verifiedByImport"))
            assertEquals(uuid(f.operation),(row.entries.getValue("origin") as JObject).entries.getValue("importId"))
            assertFalse("assignment" in row.entries);assertFalse("result" in row.entries)
            assertFalse("verification" in row.entries)
            val draft=WTaskRevisions("research","draft","Continue the imported task",null,
                WScope("project","bounded workspace","routine",emptyList()),emptyList(),emptyList(),
                listOf(WCriterion(id(1971),"Prepare exact executable inputs",emptyList())),
                listOf("missing task input"),"prepared task",null,null,emptyList(),listOf("prepare inputs"))
            fun create(revision:Long)=app.execute(plannerToken,WorkCodec().encodeCommand(WorkCommand(id(1980+revision.toInt()),project,
                CCreateTaskRevisionOperation(CCreateTaskRevision(WorkKey.TaskRevision(project,id(1970),revision),
                    draft,null,emptyList())))))
            val reserved=assertIs<CommandResult.Settled>(create(0))
            assertEquals("DUPLICATE_ID",assertIs<LogicalOutcome.Rejected>(reserved.receipt.outcome).code)
            assertTrue(reserved.receipt.writes.isEmpty())
            success(create(1))
            val revisions=(history(app).entries.getValue("continuations") as JArray).values
            assertEquals(listOf(WorkKey.TaskRevision(project,id(1970),1)),revisions.map {
                identityCodec.decodeKey(WorkFamily.TASK_REVISIONS,StrictJson.encode(it))
            })
        }
        f.reopen().use { app ->
            val row=history(app)
            val key=identityCodec.decodeKey(WorkFamily.TASK_REVISIONS,StrictJson.encode(row.entries.getValue("key")))
            assertEquals(WorkKey.TaskRevision(project,id(1970),0),key)
            assertEquals(1,(row.entries.getValue("continuations") as JArray).values.size)
        }
    }

    @Test fun `MCP import tool uses real publication and cannot supply owner consent or effect confirmation`() = runBlocking {
        val f=Fixture()
        f.initialize().use { app ->
            f.prepare(app,stopBeforeReconcile=true)
            val service=WrithelmService(app);val mcp=McpAdapter(service)
            try {
                fun message(id:Int?,method:String,params:JsonValue):ByteArray=StrictJson.encode(
                    JObject(linkedMapOf<String,JsonValue>("jsonrpc" to str("2.0"),"method" to str(method),
                        "params" to params).also { if(id!=null)it["id"]=num(id) }),2*1024*1024)
                val initialized=mcp.post(plannerToken,null,null,message(1,"initialize",
                    obj("protocolVersion" to str("2025-11-25"),"capabilities" to obj(),
                        "clientInfo" to obj("name" to str("synthetic-import-test"),"version" to str("1")))))
                assertEquals(200,initialized.status)
                val session=assertNotNull(initialized.sessionId)
                mcp.post(plannerToken,session,"2025-11-25",message(null,"notifications/initialized",obj()))
                val listed=mcp.post(plannerToken,session,"2025-11-25",message(2,"tools/list",obj()))
                val result=WireJson.json.parseToJsonElement(listed.body.decodeToString()).jsonObject.getValue("result").jsonObject
                val tools=result.getValue("tools").jsonArray.map { it.jsonObject }
                assertTrue(tools.any { it.getValue("name").jsonPrimitive.content=="writhelm_import_command" })
                val importer=tools.single { it.getValue("name").jsonPrimitive.content=="writhelm_import_command" }
                val schema=importer.getValue("inputSchema").toString()
                assertFalse(schema.contains("\"import_begin_import\""))
                assertFalse(schema.contains("\"import_observe_cleanup_effect\""))
                fun wire(p:ImportPayload):JsonValue {
                    val state=f.state(app)
                    val command=ImportCommand(project,f.operation,id(1990),state.version,0,p)
                    return obj("formatVersion" to num(3),"requestKey" to uuid(command.requestKey),"projectId" to uuid(project),
                        "operation" to str("import_"+ImportCommandCodec.tag(p)),
                        "payload" to obj("command" to StrictJson.decode(ImportCommandCodec.encode(command))))
                }
                val checkpoint=wire(ImportPayload.Checkpoint(ImportProgress(f.state(app).version,
                    "Continue exact reconciliation",emptyList(),emptyList(),emptyList(),emptyList())))
                val reply=mcp.post(plannerToken,session,"2025-11-25",message(3,"tools/call",
                    obj("name" to str("writhelm_import_command"),"arguments" to obj("command" to checkpoint))))
                val output=((StrictJson.decode(reply.body) as JObject).entries.getValue("result") as JObject)
                    .entries.getValue("structuredContent") as JObject
                assertEquals("settled",output.entries.getValue("kind").string())
                assertEquals("Continue exact reconciliation",f.state(app).progress?.nextStep)
                assertEquals(400,service.importCommand(plannerToken,StrictJson.encode(wire(ImportPayload.Begin(hash("fake consent"))))).status)
                assertEquals(403,service.importCommand(ownerToken,StrictJson.encode(checkpoint)).status)
                val read=StrictJson.encode(obj("formatVersion" to num(1),"projectId" to uuid(project),
                    "operation" to str("read_import"),"subject" to obj("importId" to uuid(f.operation))))
                assertEquals(200,service.importRead(plannerToken,read).status)
            } finally { mcp.close() }
        }
    }
}
