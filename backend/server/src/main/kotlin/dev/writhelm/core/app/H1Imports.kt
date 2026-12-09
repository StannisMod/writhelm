// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.auth.*
import dev.writhelm.core.auth2.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.store.*
import dev.writhelm.core.work.*
import dev.writhelm.core.workflow.*
import java.util.UUID

/** Required trusted native integration. Observation is read-only; effects have separate prepared
 * intents/custody. Historical verification MUST NOT observe today's source or native writer state. */
internal interface H1ImportEvidence {
    fun observe(context:ImportEvidenceContext,state:ImportState?,command:ImportCommand?):RetainedImportEvidence
    /** Read only the immutable custody original over the already trusted native observer boundary.
     * Never recapture source files or rerun an effect during historical verification. */
    fun original(context:ImportEvidenceContext,locatorId:UUID):ByteArray?
}

internal object ImportStoreWire {
    private val limits = JsonLimits(bytes=2*1024*1024,stringBytes=1536*1024,collection=16384,tokens=500000)
    fun canonicalize(bytes: ByteArray): ByteArray {
        val f=StrictJson.decode(bytes,limits).fields("formatVersion","requestKey","projectId","operation","payload")
        shape(f.getValue("formatVersion")==JNumber(3))
        val op=f.getValue("operation").string()
        shape(op in ImportPublicationCatalog.operations)
        val project=uuid(f.getValue("projectId"));val request=uuid(f.getValue("requestKey"))
        val p=f.getValue("payload")
        val normalized=when(op) {
            ImportPublicationCatalog.ACTIVATE -> { p.fields();obj() }
            ImportPublicationCatalog.OPEN -> {
                val a=p.fields("importId","controllerId","sessionId","sourceRootBinding")
                uuid(a.getValue("importId"));uuid(a.getValue("controllerId"));digest(a.getValue("sourceRootBinding"))
                val session=a.getValue("sessionId").string()
                shape(session.startsWith("ses") && session.length<=256)
                JObject(a)
            }
            else -> {
                val a=p.fields("command")
                val command=ImportCommandCodec.decode(StrictJson.encode(a.getValue("command"),limits.bytes))
                shape(command.projectId==project && command.requestKey==request &&
                    "import_"+ImportCommandCodec.tag(command.payload)==op)
                obj("command" to StrictJson.decode(ImportCommandCodec.encode(command),limits))
            }
        }
        return StrictJson.encode(obj("formatVersion" to num(3),"requestKey" to uuid(request),
            "projectId" to uuid(project),"operation" to str(op),"payload" to normalized),limits.bytes)
    }
    fun domain(c: StoreCommand): ImportCommand = ImportCommandCodec.decode(StrictJson.encode(
        c.payload.fields("command").getValue("command"),2*1024*1024))
    fun fingerprint(bytes: ByteArray): String {
        val canonical=StrictJson.decode(canonicalize(bytes),limits) as JObject
        return framedDigest("writhelm.command.v3") {
            writeFramed(StrictJson.encode(JObject(canonical.entries-"requestKey"),2*1024*1024))
        }.hex
    }
}

internal class ImportStoreRecord(val state: ImportState,val sourceRootBinding: Digest,command: ByteArray,
    val machineEvidence:RetainedImportEvidence) {
    private val original=ImportStoreWire.canonicalize(command)
    fun command()=original.copyOf()
    val key get()=RecordKey("imports","operations",obj("projectId" to uuid(state.projectId),"importId" to uuid(state.importId)))
    fun bytes(): ByteArray = StrictJson.encode(CoreRecordCodec.envelope("operations",key.key,
        obj("generation" to JNumber(state.version),"sourceRootBinding" to digest(sourceRootBinding),
            "command" to StrictJson.decode(original,limits),"state" to StrictJson.decode(ImportCodec.encode(state),limits),
            "machineEvidence" to machineEvidence.json())),8*1024*1024)
    companion object {
        private val limits=JsonLimits(bytes=8*1024*1024,stringBytes=2*1024*1024,collection=16384,tokens=500000,depth=64)
        fun decode(bytes: ByteArray,path: String): ImportStoreRecord {
            val f=StrictJson.decode(bytes,limits).fields("formatVersion","family","key","payload")
            version(f.getValue("formatVersion"));shape(f.getValue("family").string()=="operations")
            val p=f.getValue("payload").fields("generation","sourceRootBinding","command","state","machineEvidence")
            val state=ImportCodec.decode(StrictJson.encode(p.getValue("state"),limits.bytes))
            val result=ImportStoreRecord(state,digest(p.getValue("sourceRootBinding")),
                StrictJson.encode(p.getValue("command"),2*1024*1024),RetainedImportEvidence.decode(p.getValue("machineEvidence")))
            integrity(result.key.path==path && state.version==p.getValue("generation").long() &&
                StrictJson.encode(result.key.key).contentEquals(StrictJson.encode(f.getValue("key"))) &&
                bytes.contentEquals(result.bytes()))
            return result
        }
    }
}

/** Only completed canonical operations supply authority. Descriptors in partial imports never do. */
internal fun importedAuthorities(records: Collection<ImportStoreRecord>): Map<KnowledgeReference,ApprovalTrace> {
    val roots=LinkedHashMap<KnowledgeReference,ApprovalTrace>()
    records.filter { it.state.phase==ImportPhase.COMPLETED }.forEach { record ->
        record.state.rules.forEach { rule ->
            val origin=ImportedAuthorityOrigin(rule.importId,rule.sourceId,rule.sourceDigest,
                rule.range.start,rule.range.end,rule.scopeDecisionId)
            integrity(roots.put(rule.target,ApprovalTrace.inherited(rule.target,origin))==null)
        }
    }
    return frozenMap(roots)
}

/** Existing H1 Git publication composition. Does not keep a second canonical state or use file facts in history. */
internal class H1Imports(private val storeId: UUID,private val evidence: H1ImportEvidence,
    private val limits: AppLimits) {
    fun restore(snapshot: StoreSnapshot): List<ImportStoreRecord> {
        if(snapshot.file("imports/format.json")==null) {
            integrity(snapshot.entries.keys.none { it.startsWith("imports/") });return emptyList()
        }
        integrity(snapshot.file("imports/format.json")!!.contentEquals(StrictJson.encode(obj("formatVersion" to num(1)))))
        val paths=snapshot.entries.keys.filter { it.startsWith("imports/records/") }.sorted()
        if(paths.isNotEmpty())integrity(snapshot.entries.keys.any { it.startsWith("commands/receipts/") })
        if(paths.size>4096)fail(StoreProblem.UNAVAILABLE)
        var bytes=0L
        val records=paths.map { path ->
            val raw=snapshot.file(path) ?: fail(StoreProblem.INTEGRITY)
            bytes+=raw.size;if(bytes>limits.entryBytes)fail(StoreProblem.UNAVAILABLE)
            ImportStoreRecord.decode(raw,path)
        }
        integrity(records.map { it.state.projectId }.distinct().size==records.size)
        return records
    }
    fun record(snapshot: StoreSnapshot,project: UUID,operation: UUID): ImportStoreRecord? {
        val key=RecordKey("imports","operations",obj("projectId" to uuid(project),"importId" to uuid(operation)))
        return snapshot.file(key.path)?.let { ImportStoreRecord.decode(it,key.path) }
    }
    fun historicalRevisionReserved(snapshot:StoreSnapshot,key:WorkKey.TaskRevision):Boolean =
        key.revision==0L && ImportedTaskHistory.derive(restore(snapshot),key.projectId).any { it.key==key }
    fun permitsHistoricalRevision(snapshot:StoreSnapshot,key:WorkKey.TaskRevision,data:WTaskRevisions):Boolean =
        ImportedTaskHistory.permitsRevision(ImportedTaskHistory.derive(restore(snapshot),key.projectId),key,data)
    fun validateHistoricalWrites(snapshot:StoreSnapshot,candidate:StoreSnapshot,receipt:Receipt) {
        val rows=ImportedTaskHistory.derive(restore(snapshot),receipt.identity.projectId)
        val reserved=rows.map { it.key }.toSet()
        receipt.writes.filter { it.record.namespace=="work" && it.record.family==WorkFamily.TASK_REVISIONS.tag }.forEach {
            val key=identityCodec.decodeKey(WorkFamily.TASK_REVISIONS,StrictJson.encode(it.record.key))
            integrity(key !in reserved)
            val record=WorkCodec(modelVersion=4).decodeRecord(candidate.file(it.path) ?: fail(StoreProblem.INTEGRITY),true)
            integrity(ImportedTaskHistory.permitsRevision(rows,key as WorkKey.TaskRevision,
                (record.payload as WTaskRevisionsPayload).value))
        }
    }
    /** Project-specific service gate, rechecked at H, not a GUI/tool-list restriction. */
    fun allowsOrdinary(base:H1BoundState,snapshot:StoreSnapshot,project:UUID,operation:String,credential:ScopedCredential):Boolean {
        val active=restore(snapshot).singleOrNull { it.state.projectId==project && !it.state.ordinaryWorkAllowed }
            ?: return true
        if(operation in setOf("register_project","register_controller","revoke_credential","rotate_credential","revoke_access","replace_grants",
                "revoke_delegation","revoke_delegated_credential","rotate_delegated_credential"))
            return credential.scope==CredentialScope.Project && base.authority.owner(credential,project)
        // Shared chat continuation is not ordinary task planning or an import
        // effect. Existing native cut/current-rights admission still applies.
        if(operation=="record_controller_continuation")
            return !active.state.ownershipFrozen && active.state.phase!=ImportPhase.AWAITING_CONSENT &&
                base.authority.controller(credential,project)==active.state.owner.controllerId &&
                base.authority.workAllows(credential,project,WorkPermission.TASK_PLAN)
        // Writing recovered documents is an import operation, not ordinary planning/dispatch.
        return operation=="propose_revision" && !active.state.ownershipFrozen && active.state.phase==ImportPhase.RECONSTRUCTING &&
            base.authority.controller(credential,project)==active.state.owner.controllerId &&
            base.authority.allows(credential,project,Capability.PROPOSE)
    }
    fun allowsRead(base:H1BoundState,snapshot:StoreSnapshot,project:UUID,credential:ScopedCredential):Boolean {
        val active=restore(snapshot).singleOrNull { it.state.projectId==project && !it.state.ordinaryWorkAllowed }
            ?: return true
        return credential.scope==CredentialScope.Project && base.authority.owner(credential,project) ||
            base.authority.controller(credential,project)==active.state.owner.controllerId
    }
    fun mode(snapshot:StoreSnapshot,project:UUID,controller:UUID):JsonValue {
        val current=restore(snapshot).singleOrNull {it.state.projectId==project}
        val s=current?.state
        return obj("formatVersion" to num(1),"importId" to (s?.importId?.let(::uuid) ?: JNull),
            "phase" to (s?.phase?.name?.let(::str) ?: JNull),
            "version" to (s?.version?.toString()?.let(::str) ?: JNull),
            "generation" to (s?.owner?.generation?.toString()?.let(::str) ?: JNull),
            "role" to str(when {
                s==null || s.ordinaryWorkAllowed -> "planner"
                s.ownershipFrozen || s.owner.controllerId!=controller -> "held"
                s.phase==ImportPhase.AWAITING_CONSENT -> "awaiting-consent"
                else -> "importer"
            }))
    }
    private fun role(base: H1BoundState,credential: ScopedCredential,op: String,owner: ImportActor?): ImportCallerRole? {
        val project=credential.credential.projectId
        if(op in ImportPublicationCatalog.ownerOperations) {
            if(credential.scope!=CredentialScope.Project || !base.authority.owner(credential,project))return null
            return if(op=="import_observe_cleanup_effect")ImportCallerRole.EFFECT_ADAPTER else ImportCallerRole.OWNER_CHANNEL
        }
        val controller=base.authority.controller(credential,project) ?: return null
        if(owner?.controllerId!=controller || !base.authority.workAllows(credential,project,WorkPermission.TASK_PLAN) ||
            !base.authority.allows(credential,project,Capability.PROPOSE))return null
        return ImportCallerRole.IMPORTER
    }
    private fun selectedOwner(snapshot: StoreSnapshot,c: StoreCommand): ImportActor? {
        if(c.operation in setOf(ImportPublicationCatalog.ACTIVATE,ImportPublicationCatalog.OPEN))return null
        val command=ImportStoreWire.domain(c)
        return record(snapshot,c.projectId,command.importId)?.state?.owner
    }
    fun authorize(base: H1BoundState,snapshot: StoreSnapshot,c: StoreCommand,key: PresentedCredential): CurrentCommandScope {
        val credential=base.authority.authenticate(key,c.projectId) ?: return CurrentCommandScope.Denied
        if(c.operation!=ImportPublicationCatalog.ACTIVATE && snapshot.file("imports/format.json")==null)
            return CurrentCommandScope.Denied
        if(role(base,credential,c.operation,selectedOwner(snapshot,c))==null)return CurrentCommandScope.Denied
        val actor=AuthenticatedActor(credential.credential.principalId,credential.credential.id)
        if(c.operation in ImportPublicationCatalog.transitions) {
            val command=ImportStoreWire.domain(c)
            val state=record(snapshot,c.projectId,command.importId)?.state ?: return CurrentCommandScope.Denied
            if(state.ordinaryWorkAllowed && command.payload !is ImportPayload.ReopenDeclined ||
                command.expectedOwnershipGeneration!=state.owner.generation)
                return CurrentCommandScope.ReplayOnly(actor)
        }
        return CurrentCommandScope.NewEffect(actor)
    }
    fun historicalMetadata(base: H1BoundState,snapshot: StoreSnapshot,r: Receipt) {
        val credential=base.authority.retainedCredential(r.authenticatedByCredentialId,r.identity.projectId)
            ?: fail(StoreProblem.INTEGRITY)
        integrity(credential.credential.principalId==r.identity.principalId)
        val owner=restore(snapshot).singleOrNull { it.state.projectId==r.identity.projectId }?.state?.owner
        integrity(role(base,credential,r.identity.operation,owner)!=null)
    }
    fun evaluate(base: H1BoundState,snapshot: StoreSnapshot,c: StoreCommand,credentialId: UUID,historical: Boolean=false,
        retainedEvidence:RetainedImportEvidence?=null,
        observations:MutableMap<ImportEvidenceContext,RetainedImportEvidence>?=null): H1JointCandidate {
        fun candidate(evaluation:Evaluation,core:ApprovalWorkflow=base.core)=
            H1JointCandidate(base,core,base.authority,base.work,evaluation)
        val credential=base.authority.retainedCredential(credentialId,c.projectId) ?: fail(StoreProblem.DENIED)
        val caller=role(base,credential,c.operation,selectedOwner(snapshot,c)) ?: fail(StoreProblem.DENIED)
        if(c.operation==ImportPublicationCatalog.ACTIVATE) {
            if(snapshot.file("imports/format.json")!=null)
                return candidate(Evaluation(LogicalOutcome.Rejected("import",ImportProblem.CONFLICT.name),emptyList()))
            val original=StrictJson.decode(snapshot.file("store.json")!!).fields("formatVersion","storeId","gitObjectFormat","namespaces")
            val namespaces=(original.getValue("namespaces") as JObject).entries
            integrity("imports" !in namespaces)
            val registry=StrictJson.encode(JObject(original+("namespaces" to
                JObject(namespaces+("imports" to obj("formatVersion" to num(1)))))))
            return candidate(Evaluation(LogicalOutcome.Success(c.operation,uuid(c.projectId),false),listOf(
                RecordChange(RecordKey("imports","registry",uuid(storeId)),registry),
                RecordChange(RecordKey("imports","format",uuid(storeId)),StrictJson.encode(obj("formatVersion" to num(1)))))))
        }
        if(snapshot.file("imports/format.json")==null)fail(StoreProblem.INTEGRITY)
        fun machine(context:ImportEvidenceContext,state:ImportState?,command:ImportCommand?):Pair<RetainedImportEvidence,ImportMachineObservation> {
            val retained=if(historical)retainedEvidence ?: fail(StoreProblem.INTEGRITY)
                else observations?.getOrPut(context) { evidence.observe(context,state,command) } ?: evidence.observe(context,state,command)
            return retained to retained.verify(context,evidence.original(context,retained.locatorId))
        }
        fun context(importId:UUID,owner:ImportActor,root:Digest,version:Long?)=ImportEvidenceContext(
            storeId,snapshot.oid,c.projectId,importId,owner,root,version,c.requestKey,c.operation,digest(str(c.fingerprint)))
        val next=try {
            if(c.operation==ImportPublicationCatalog.OPEN) {
                importRequire(restore(snapshot).none { it.state.projectId==c.projectId },ImportProblem.CONFLICT)
                val p=c.payload.fields("importId","controllerId","sessionId","sourceRootBinding")
                val owner=ImportActor(uuid(p.getValue("controllerId")),p.getValue("sessionId").string(),0)
                val binding=base.authority.controllers[owner.controllerId]
                importRequire(binding?.projectId==c.projectId,ImportProblem.FORBIDDEN)
                val writers=base.work[c.projectId]?.records?.values.orEmpty().any {
                    when(val p=it.payload) {
                        is WAssignmentsPayload -> p.value.state !in setOf("completed","replaced")
                        is WClaimsPayload -> p.value.holder!=null
                        else -> false
                    }
                }
                importRequire(!writers,ImportProblem.INCOMPLETE)
                val root=digest(p.getValue("sourceRootBinding"))
                val importId=uuid(p.getValue("importId"))
                val (retained,_)=machine(context(importId,owner,root,null),null,null)
                ImportStoreRecord(ImportState.open(c.projectId,importId,owner),root,c.bytes(),retained)
            } else {
                val command=ImportStoreWire.domain(c)
                val before=record(snapshot,c.projectId,command.importId) ?: throw ImportFault(ImportProblem.INVALID_INPUT)
                if(command.payload is ImportPayload.FreezeOwnership)
                    importRequire(base.authority.controllers[command.payload.target.controllerId]?.projectId==c.projectId,
                        ImportProblem.FORBIDDEN)
                if(command.payload is ImportPayload.ReopenDeclined){
                    val writers=base.work[c.projectId]?.records?.values.orEmpty().any {
                        when(val p=it.payload){
                            is WAssignmentsPayload -> p.value.state !in setOf("completed","replaced")
                            is WClaimsPayload -> p.value.holder!=null
                            else -> false
                        }
                    }
                    importRequire(!writers,ImportProblem.INCOMPLETE)
                }
                val ctx=context(command.importId,before.state.owner,before.sourceRootBinding,before.state.version)
                val (retained,observed)=machine(ctx,before.state,command)
                val facts=observed.facts(ctx,before.state,base)
                val source=when(val p=command.payload) {
                    is ImportPayload.Source -> p.source
                    is ImportPayload.ReplaceSource -> p.source
                    else -> null
                }
                if(source!=null)importRequire(facts.sourceUnchanged(source),ImportProblem.SOURCE_CHANGED)
                val state=ImportReduction.evaluate(before.state,command,
                    ImportAdmission(c.projectId,command.importId,before.state.owner,caller),facts)
                ImportStoreRecord(state,before.sourceRootBinding,c.bytes(),retained)
            }
        } catch(f: ImportFault) {
            return candidate(Evaluation(LogicalOutcome.Rejected("import",f.problem.name),emptyList()))
        }
        val bytes=next.bytes()
        if(base.entryBytes+bytes.size>limits.entryBytes)fail(StoreProblem.UNAVAILABLE)
        val result=obj("key" to next.key.key,"generation" to JNumber(next.state.version),"digest" to digest(Digest.of(bytes)))
        var core=base.core
        val changes=arrayListOf(RecordChange(next.key,bytes))
        if(next.state.phase>=ImportPhase.RECONCILING) {
            // A historical identity must never silently become the history of an unrelated task.
            // Continuation is a later revision of this identity, not an imported executable record.
            val existing=base.work[next.state.projectId]
            if(next.state.historicalTasks.keys.any { task ->
                    existing?.records?.keys?.any { identity -> when(val key=identity.key) {
                        is WorkKey.Task -> key.taskId==task
                        is WorkKey.TaskRevision -> key.taskId==task
                        else -> false
                    } }==true
                })
                return candidate(Evaluation(LogicalOutcome.Rejected("import",ImportProblem.CONFLICT.name),emptyList()))
            // Check mandatory context/subject closure BEFORE authorizing destructive cleanup.
            // This pure preview grants no authority; only COMPLETED installs the resulting roots.
            val origins=next.state.rules.associate { rule -> rule.target to ImportedAuthorityOrigin(
                rule.importId,rule.sourceId,rule.sourceDigest,rule.range.start,rule.range.end,rule.scopeDecisionId) }
            val policy=AdmissionPolicy.decode(snapshot.file("policy/admission.json") ?: fail(StoreProblem.INTEGRITY))
            if(origins.size.toLong()*2+1>policy.writeDescriptors)
                return candidate(Evaluation(LogicalOutcome.Rejected("import",ImportProblem.LIMIT.name),emptyList()))
            when(val installed=core.inherit(origins)) {
                is WorkflowResult.Failure -> return candidate(Evaluation(
                    LogicalOutcome.Rejected("import",if(installed.problem==WorkflowProblem.CONFLICTING_SELECTION)
                        ImportProblem.CONFLICT.name else ImportProblem.INCOMPLETE.name),emptyList()))
                is WorkflowResult.Success -> {
                    installed.value.snapshot(limits.coreRecords) // Known aggregate capacity must hold BEFORE cleanup.
                    if(next.state.phase==ImportPhase.COMPLETED)core=installed.value
                }
            }
            if(next.state.phase==ImportPhase.COMPLETED)origins.keys.forEach { ref ->
                val key=subject(ref.subject())
                changes.add(RecordChange(RecordKey("core","heads",key),StrictJson.encode(
                    CoreRecordCodec.envelope("heads",key,obj("reference" to reference(ref))))))
                changes.add(RecordChange(RecordKey("core","generations",key),StrictJson.encode(
                    CoreRecordCodec.envelope("generations",key,obj("generation" to num(1))))))
            }
        }
        return candidate(Evaluation(LogicalOutcome.Success(c.operation,result,false),changes),core)
    }
    fun validateBoundary(base: H1BoundState,h: StoreSnapshot,c: StoreSnapshot,r: Receipt,bindings: H1PublicationBindings) {
        historicalMetadata(base,h,r)
        val success=r.outcome as? LogicalOutcome.Success ?: return
        var retained:RetainedImportEvidence?=null
        val original=if(r.identity.operation==ImportPublicationCatalog.ACTIVATE) {
            StrictJson.encode(obj("formatVersion" to num(3),"projectId" to uuid(r.identity.projectId),
                "requestKey" to uuid(r.identity.requestKey),"operation" to str(r.identity.operation),"payload" to obj()))
        } else {
            val key=ImportPublicationCatalog.key(success.result)
            val after=ImportStoreRecord.decode(c.file(key.path) ?: fail(StoreProblem.INTEGRITY),key.path)
            retained=after.machineEvidence
            after.command()
        }
        val command=StoreCommand.decodeH1(original,bindings)
        integrity(command.projectId==r.identity.projectId && command.requestKey==r.identity.requestKey &&
            command.operation==r.identity.operation && command.fingerprint==r.fingerprint)
        val expected=evaluate(base,h,command,r.authenticatedByCredentialId,true,retained).evaluation
        integrity(StrictJson.encode(expected.outcome.json()).contentEquals(StrictJson.encode(r.outcome.json())))
        integrity(expected.changes.map { it.key.path }.toSet()==r.writes.map { it.path }.toSet())
        expected.changes.forEach { change -> integrity(change.bytes()!!.contentEquals(c.file(change.key.path))) }
        restore(c)
    }
}
