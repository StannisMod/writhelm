// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.work.*
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID

/** One shared service, separately bound native controller endpoints. Startup/broker code registers
 * endpoints; no request can supply a controller selector or install/replace a peer. Ambiguous proof
 * matches deny rather than picking the last registered controller. */
internal class NativeRuntimeEndpointRouter:AutoCloseable {
    private val endpoints=linkedMapOf<UUID,NativeRuntimeEndpoint>()
    private val workerEndpoints=linkedMapOf<Pair<UUID,UUID>,NativeRuntimeEndpoint>()
    private var closed=false
    @Synchronized fun register(controller:UUID,endpoint:NativeRuntimeEndpoint) {
        check(!closed)
        require(endpoint.controllerIdentity==controller) { "Native controller endpoint identity mismatch" }
        val previous=endpoints[controller]
        require(previous==null || previous===endpoint) { "Controller endpoint already registered" }
        require(previous!=null || endpoints.size+workerEndpoints.size<256) { "Native controller capacity unavailable" }
        endpoints[controller]=endpoint
    }
    /** Trusted bootstrap only. This registers transport routing, not a planner, credential, host
     * qualification or assignment grant. Requests still select solely by exact retained proof. */
    @Synchronized fun registerWorkerHost(controller:UUID,host:UUID,endpoint:NativeRuntimeEndpoint) {
        check(!closed)
        val primary=requireNotNull(endpoints[controller]) { "Originating controller endpoint required" }
        require(endpoint.controllerIdentity==controller && endpoint.hostIdentity==host &&
            endpoint.projectIdentity==primary.projectIdentity && host!=primary.hostIdentity) {
            "Worker endpoint must name its distinct host and exact originating controller/project"
        }
        val key=controller to host
        val previous=workerEndpoints[key]
        require(previous==null || previous===endpoint) { "Worker host endpoint already registered" }
        require(previous!=null || endpoints.size+workerEndpoints.size<256) { "Native endpoint capacity unavailable" }
        workerEndpoints[key]=endpoint
    }
    @Synchronized fun select(proof:String?):NativeRuntimeEndpoint? {
        if(closed)return null
        return (endpoints.values+workerEndpoints.values).filter {it.accepts(proof)}.singleOrNull()
    }
    @Synchronized override fun close() {
        closed=true
        endpoints.values.forEach {it.close()}
        workerEndpoints.values.forEach {it.close()}
        endpoints.clear()
        workerEndpoints.clear()
    }
}

/** Optional private host transport, not a model tool or canonical command/read version.
 * Both the separately retained native-host proof AND an actual scoped service credential are
 * required. No caller-selected actor or authority administration. The optional connect callback
 * starts only the existing trusted runtime composition, never a caller-specified command. */
internal class NativeRuntimeEndpoint(private val app: H1Application,private val project: UUID,
    private val controller: UUID,private val host: UUID,proof: ByteArray,
    private val onConnect: (()->Unit)?=null,
    private val workerHostProfile:((String)->JsonValue)?=null,
    private val onWorkerPreparationConnect:((String)->Unit)?=null,
    private val onWorkerExecutionConnect:((String)->Unit)?=null): AutoCloseable {
    private val proof=proof.copyOf().also { require(it.size==32) }
    internal val projectIdentity:UUID get()=project
    internal val controllerIdentity:UUID get()=controller
    internal val hostIdentity:UUID get()=host
    companion object {
        const val RESULT_COMMAND_BYTES=2*1024*1024
        // JSON string escaping may double the original bytes; reserve bounded envelope overhead.
        const val RESULT_REQUEST_BYTES=2*RESULT_COMMAND_BYTES+16384
    }
    @Volatile private var closed=false
    fun accepts(value: String?): Boolean {
        if(closed || value==null || !value.matches(Regex("[A-Za-z0-9_-]{43}")))return false
        val supplied=try { Base64.getUrlDecoder().decode(value) } catch(_: IllegalArgumentException) { return false }
        return try { supplied.size==32 && Base64.getUrlEncoder().withoutPadding().encodeToString(supplied)==value &&
            MessageDigest.isEqual(proof,supplied) } finally { supplied.fill(0) }
    }
    fun read(token: String,bytes: ByteArray): ServiceReply=readBounded(token,bytes,false)
    fun readCandidate(token:String,bytes:ByteArray):ServiceReply=readBounded(token,bytes,true)
    private fun readBounded(token:String,bytes:ByteArray,candidate:Boolean):ServiceReply=try {
        if(closed)throw ServiceFault("UNAVAILABLE",503)
        decode(token,bytes,candidate)
    }
        catch(_: CandidateReviewCompositionHold) { throw ServiceFault("REVIEW_COMPATIBILITY_ASSESSMENT_REQUIRED",409) }
        catch(_: AppAccessFault) { throw ServiceFault("WORK_UNAVAILABLE_OR_FORBIDDEN",403) }
        catch(_: CodecFault) { throw ServiceFault("INVALID_INPUT",400) }
        catch(_: IllegalArgumentException) { throw ServiceFault("INVALID_INPUT",400) }
        catch(_: WorkFault) { throw ServiceFault("WORK_UNAVAILABLE_OR_FORBIDDEN",403) }
        catch(_: dev.writhelm.core.importing.ImportFault) { throw ServiceFault("WORK_UNAVAILABLE_OR_FORBIDDEN",403) }
    /** Dedicated large read route. Other native operations retain their original 16 KiB limit. */
    fun readResultReceipt(token:String,bytes:ByteArray):ServiceReply=try {
        if(closed)throw ServiceFault("UNAVAILABLE",503)
        val fields=StrictJson.decode(bytes,JsonLimits(bytes=RESULT_REQUEST_BYTES,stringBytes=RESULT_COMMAND_BYTES,collection=32,tokens=256))
            .fields("formatVersion","operation","projectId","commandJSON")
        if(fields.getValue("formatVersion").long()!=1L || fields.getValue("operation").string()!="original-result-receipt")throw ServiceFault("INVALID_INPUT",400)
        if(uuid(fields.getValue("projectId"))!=project)throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val original=fields.getValue("commandJSON").string().toByteArray(Charsets.UTF_8)
        if(original.size>RESULT_COMMAND_BYTES)throw ServiceFault("INVALID_INPUT",400)
        val result=app.originalResultReceipt(token,project,controller,host,original)
        ServiceReply(200,obj("formatVersion" to num(1),"kind" to str(when(result) {
            OriginalResultReceipt.MATCH->"match";OriginalResultReceipt.MISSING->"missing";OriginalResultReceipt.HOLD->"hold"
        })))
    } catch(_:AppAccessFault) { throw ServiceFault("WORK_UNAVAILABLE_OR_FORBIDDEN",403) }
      catch(_:CodecFault) { throw ServiceFault("INVALID_INPUT",400) }
      catch(_:IllegalArgumentException) { throw ServiceFault("INVALID_INPUT",400) }
      catch(_:WorkFault) { throw ServiceFault("WORK_UNAVAILABLE_OR_FORBIDDEN",403) }
    private fun decode(token: String,bytes: ByteArray,candidate:Boolean=false): ServiceReply {
        val decoded=StrictJson.decode(bytes,if(candidate)JsonLimits(bytes=4*1024*1024,stringBytes=2*1024*1024,collection=4096,tokens=100000)
            else JsonLimits(bytes=16384,stringBytes=8192,collection=32,tokens=256)) as? JObject
            ?: throw ServiceFault("INVALID_INPUT",400)
        val operation=decoded.entries["operation"]?.string() ?: throw ServiceFault("INVALID_INPUT",400)
        if(candidate && operation !in setOf("candidate-assembly-permit","candidate-test-plan","candidate-test-permit","candidate-delivery","candidate-review-ticket","candidate-review-report","candidate-review-status","candidate-review-preparation","candidate-review-inputs"))throw ServiceFault("INVALID_INPUT",400)
        val fields=when(operation) {
            "identity","source-identity","worker-context","assignment-context","connect","controller-planning-admission","worker-host-profile","connect-worker-preparation","connect-worker-execution","stage-context","import-enrollment" -> decoded.fields("formatVersion","operation","projectId")            "controller-context" -> decoded.fields("formatVersion","operation","projectId","profileJSON")
             "planner-task-progress" -> decoded.fields("formatVersion","operation","projectId","taskReferenceJSON")
             "import-cleanup-plan" -> decoded.fields("formatVersion","operation","projectId","intentId")
             "import-git-plan" -> decoded.fields("formatVersion","operation","projectId","importId")
             "import-ownership-plan" -> decoded.fields("formatVersion","operation","projectId","importId","transferId")
             "import-mode" -> decoded.fields("formatVersion","operation","projectId")
            "dispatch-context" -> decoded.fields("formatVersion","operation","projectId","planId")
            "candidate-assembly-permit" -> decoded.fields("formatVersion","operation","projectId","requestJSON")
            "candidate-test-plan" -> decoded.fields("formatVersion","operation","projectId","planRefJSON")
            "candidate-delivery" -> decoded.fields("formatVersion","operation","projectId","planRefJSON")
            "candidate-review-ticket" -> decoded.fields("formatVersion","operation","projectId","ticketJSON")
            "candidate-review-report" -> decoded.fields("formatVersion","operation","projectId","reviewId","reportRefJSON")
            "candidate-review-status" -> decoded.fields("formatVersion","operation","projectId","reviewId")
            "candidate-review-preparation" -> decoded.fields("formatVersion","operation","projectId","planRefJSON","assemblyId","checkPlanId")
            "candidate-review-inputs" -> decoded.fields("formatVersion","operation","projectId","planRefJSON","assemblyId","checkPlanId","rationale")
            "candidate-test-permit" -> decoded.fields("formatVersion","operation","projectId","planRefJSON","assemblyJSON","jobJSON")
            "dispatch-materialization" -> decoded.fields("formatVersion","operation","projectId","planId","taskJSON","newTaskJSON","verificationPlanJSON","manifestJSON","taskRequestId","manifestRequestId")
            "reservation-retry" -> decoded.fields("formatVersion","operation","projectId","reservationJSON")
            "original-result-receipt" -> decoded.fields("formatVersion","operation","projectId","commandJSON")
            "preparation-context" -> decoded.fields("formatVersion","operation","projectId","assignmentId","executionGeneration")
            "retention-permit" -> decoded.fields("formatVersion","operation","projectId","assignmentId","executionGeneration","executionId","snapshotJSON")
            "initial-context" -> decoded.fields("formatVersion","operation","projectId","assignmentId","executionGeneration","bindingJSON","intentId")
            "status","packet","hint" -> decoded.fields("formatVersion","operation","projectId","assignmentId","executionGeneration","bindingJSON","continuationId")
            else -> throw ServiceFault("INVALID_INPUT",400)
        }
        if(fields.getValue("formatVersion").long()!=1L)throw ServiceFault("INVALID_INPUT",400)
        if(uuid(fields.getValue("projectId"))!=project)throw AppAccessFault(AppAccessProblem.FORBIDDEN)
        val data=if(operation=="candidate-delivery"||operation=="candidate-test-plan"||operation=="candidate-test-permit") {
            val plan=WorkIdentityCodec().decodeReference(fields.getValue("planRefJSON").string().toByteArray())
            if(operation=="candidate-delivery")app.nativeCandidateDelivery(token,project,controller,host,plan)
            else if(operation=="candidate-test-plan")app.nativeCandidateTestPlan(token,project,controller,host,plan)
            else app.nativeCandidateTestPermit(token,project,controller,host,fields.getValue("assemblyJSON").string(),plan,fields.getValue("jobJSON").string())
        } else if(operation=="candidate-review-inputs") {
            app.nativeCandidateReviewInputPreparation(token,project,controller,host,WorkIdentityCodec().decodeReference(fields.getValue("planRefJSON").string().toByteArray()),
                uuid(fields.getValue("assemblyId")),uuid(fields.getValue("checkPlanId")),fields.getValue("rationale").string())
        } else if(operation=="candidate-review-preparation") {
            app.nativeCandidateReviewPreparation(token,project,controller,host,WorkIdentityCodec().decodeReference(fields.getValue("planRefJSON").string().toByteArray()),
                uuid(fields.getValue("assemblyId")),uuid(fields.getValue("checkPlanId")))
        } else if(operation=="candidate-review-status") {
            app.nativeCandidateReviewStatus(token,project,controller,host,uuid(fields.getValue("reviewId")))
        } else if(operation=="candidate-review-report") {
            app.nativeCandidateReviewReport(token,project,controller,host,uuid(fields.getValue("reviewId")),
                WorkIdentityCodec().decodeReference(fields.getValue("reportRefJSON").string().toByteArray()))
        } else if(operation=="candidate-review-ticket") {
            app.nativeIssueCandidateReviewTicket(token,project,controller,host,fields.getValue("ticketJSON").string())
        } else if(operation=="candidate-assembly-permit") {
            app.nativeCandidateAssemblyPermit(token,project,controller,host,fields.getValue("requestJSON").string())
        } else if(operation=="worker-host-profile") {
            val identity=app.nativeRuntimeRead(token,project,controller,host,null,null,null,sourceIdentity=true) as JObject
            if(identity.entries.getValue("scope").string()!="controller")throw AppAccessFault(AppAccessProblem.FORBIDDEN)
            val prepare=workerHostProfile ?: throw ServiceFault("UNAVAILABLE",503)
            // Forward the ACTUAL caller credential, never substitute the bootstrap's stronger key.
            prepare(token)
        } else if(operation=="connect-worker-execution") {
            val identity=app.nativeRuntimeRead(token,project,controller,host,null,null,null,sourceIdentity=true) as JObject
            if(identity.entries.getValue("scope").string()!="controller")throw AppAccessFault(AppAccessProblem.FORBIDDEN)
            val connect=onWorkerExecutionConnect ?: throw ServiceFault("UNAVAILABLE",503)
            connect(token)
            obj("formatVersion" to num(1),"kind" to str("assignment-execution-connected"))
        } else if(operation=="connect-worker-preparation") {
            val identity=app.nativeRuntimeRead(token,project,controller,host,null,null,null,sourceIdentity=true) as JObject
            if(identity.entries.getValue("scope").string()!="controller")throw AppAccessFault(AppAccessProblem.FORBIDDEN)
            val connect=onWorkerPreparationConnect ?: throw ServiceFault("UNAVAILABLE",503)
            connect(token)
            obj("formatVersion" to num(1),"kind" to str("passive-preparation-connected"))
        } else if(operation=="connect") {
            val identity=app.nativeRuntimeRead(token,project,controller,host,null,null,null,sourceIdentity=true) as JObject
            if(identity.entries.getValue("scope").string()!="controller")throw AppAccessFault(AppAccessProblem.FORBIDDEN)
            val connect=onConnect ?: throw ServiceFault("UNAVAILABLE",503)
            // TASK_DISPATCH is independent of TASK_PLAN. A matching current READ controller may
            // still clarify/design/create drafts when dispatch startup is withheld. Never turn
            // that refusal into a ready runtime or into loss of its separate planning channel.
            // A held transfer target still needs its native transport for fencing.
            // Do not start the ordinary work engine (or poison native initialization with its
            // IMPORT_IN_PROGRESS refusal) for a held chat. Current importer/planner
            // connection behavior is unchanged; command admission remains independent.
            val importRole=(app.nativeImportMode(token,project,controller) as JObject).entries.getValue("role").string()
            val connected=if(importRole=="held")false else try { connect();true }catch(_: AppAccessFault) { false }
            obj("formatVersion" to num(1),"kind" to str(if(connected)"runtime-connected" else "runtime-held"))
        } else if(operation=="assignment-context") {
            app.nativeAssignmentContext(token,project,controller,host)
        } else if(operation=="initial-context") {
            val decimal=fields.getValue("executionGeneration").string()
            if(!decimal.matches(Regex("0|[1-9][0-9]{0,18}")))throw ServiceFault("INVALID_INPUT",400)
            val generation=decimal.toLongOrNull() ?: throw ServiceFault("INVALID_INPUT",400)
            val binding=WorkIdentityCodec().decodeReference(fields.getValue("bindingJSON").string().toByteArray(Charsets.UTF_8))
            app.nativeInitialContext(token,project,controller,host,WAssignmentSubject(uuid(fields.getValue("assignmentId")),generation),binding,uuid(fields.getValue("intentId")))
        } else if(operation=="retention-permit") {
            val decimal=fields.getValue("executionGeneration").string()
            if(!decimal.matches(Regex("0|[1-9][0-9]{0,18}")))throw ServiceFault("INVALID_INPUT",400)
            val generation=decimal.toLongOrNull() ?: throw ServiceFault("INVALID_INPUT",400)
            val snapshot=decodeWSnapshot(StrictJson.decode(fields.getValue("snapshotJSON").string().toByteArray(Charsets.UTF_8)))
            app.nativeRetentionPermit(token,project,controller,host,WAssignmentSubject(uuid(fields.getValue("assignmentId")),generation),uuid(fields.getValue("executionId")),snapshot)
        } else if(operation=="preparation-context") {
            val decimal=fields.getValue("executionGeneration").string()
            if(!decimal.matches(Regex("0|[1-9][0-9]{0,18}")))throw ServiceFault("INVALID_INPUT",400)
            val generation=decimal.toLongOrNull() ?: throw ServiceFault("INVALID_INPUT",400)
            app.nativePreparationContext(token,project,controller,host,WAssignmentSubject(uuid(fields.getValue("assignmentId")),generation))
        } else if(operation=="original-result-receipt") {
            val original=fields.getValue("commandJSON").string().toByteArray(Charsets.UTF_8)
            val result=app.originalResultReceipt(token,project,controller,host,original)
            obj("formatVersion" to num(1),"kind" to str(when(result) {
                OriginalResultReceipt.MATCH->"match";OriginalResultReceipt.MISSING->"missing";OriginalResultReceipt.HOLD->"hold"
            }))
        } else if(operation=="reservation-retry") {
            val original=fields.getValue("reservationJSON").string().toByteArray(Charsets.UTF_8)
            val result=app.reservationRetryEligibility(token,project,controller,original)
            obj("formatVersion" to num(1),"kind" to str(if(result==ReservationRetryEligibility.DEFINITIVE_REFUSAL)"definitive-refusal" else "hold"))
        } else if(operation=="dispatch-materialization") {
            val codec=WorkIdentityCodec()
            fun key(family:WorkFamily,name:String)=codec.decodeKey(family,fields.getValue(name).string().toByteArray(Charsets.UTF_8))
            app.nativeDispatchMaterialization(token,project,controller,host,uuid(fields.getValue("planId")),
                key(WorkFamily.TASK_REVISIONS,"taskJSON") as WorkKey.TaskRevision,key(WorkFamily.TASK_REVISIONS,"newTaskJSON") as WorkKey.TaskRevision,
                key(WorkFamily.VERIFICATION_PLANS,"verificationPlanJSON") as WorkKey.Revision,key(WorkFamily.INPUT_MANIFESTS,"manifestJSON") as WorkKey.Id,
                uuid(fields.getValue("taskRequestId")),uuid(fields.getValue("manifestRequestId")))
        } else if(operation=="dispatch-context") {
            app.nativeDispatchContext(token,project,controller,host,uuid(fields.getValue("planId")))
        } else if(operation=="controller-context") {
            val profile=WorkIdentityCodec().decodeKey(WorkFamily.PROFILES,fields.getValue("profileJSON").string().toByteArray(Charsets.UTF_8)) as WorkKey.Profile
            app.nativeControllerContext(token,project,controller,profile)
        } else if(operation=="planner-task-progress"){
            val ref=WorkIdentityCodec().decodeReference(fields.getValue("taskReferenceJSON").string().toByteArray(Charsets.UTF_8))
            app.nativePlannerTaskProgress(token,project,controller,host,ref)
        } else if(operation=="import-mode")app.nativeImportMode(token,project,controller)
        else if(operation=="import-ownership-plan")app.nativeImportOwnershipPlan(token,project,controller,host,
            uuid(fields.getValue("importId")),uuid(fields.getValue("transferId")))
        else if(operation=="import-git-plan")app.nativeImportGitPlan(token,project,controller,host,uuid(fields.getValue("importId")))
        else if(operation=="import-enrollment")app.nativeImportEnrollment(token,project,controller,host)
        else if(operation=="import-cleanup-plan")app.nativeImportCleanupPlan(token,project,controller,host,uuid(fields.getValue("intentId")))
        else if(operation=="controller-planning-admission")app.nativeControllerPlanningAdmission(token,project,controller,host)
        else if(operation=="worker-context")app.nativeWorkerContext(token,project,controller,host)
        else if(operation=="stage-context")app.nativeStageContext(token,project,controller,host)
        else if(operation in setOf("identity","source-identity"))app.nativeRuntimeRead(token,project,controller,host,null,null,null,sourceIdentity=operation=="source-identity")
        else {
            val decimal=fields.getValue("executionGeneration").string()
            if(!decimal.matches(Regex("0|[1-9][0-9]{0,18}")))throw ServiceFault("INVALID_INPUT",400)
            val generation=decimal.toLongOrNull() ?: throw ServiceFault("INVALID_INPUT",400)
            val binding=WorkIdentityCodec().decodeReference(fields.getValue("bindingJSON").string().toByteArray(Charsets.UTF_8))
            if(binding.identity.family!=WorkFamily.ASSIGNMENT_BINDINGS)throw ServiceFault("INVALID_INPUT",400)
            val continuation=fields.getValue("continuationId").let { if(it===JNull)null else uuid(it) }
            val subject=WAssignmentSubject(uuid(fields.getValue("assignmentId")),generation)
            if(operation=="hint") { require(continuation==null);app.nativeObserved(token,project,controller,host,subject,binding) }
            else app.nativeRuntimeRead(token,project,controller,host,subject,binding,continuation,operation=="packet")
        }
        return ServiceReply(200,data).also { it.bytes(if(candidate || operation in setOf("packet","worker-context","assignment-context","controller-context","dispatch-context","dispatch-materialization","preparation-context","initial-context","stage-context","import-ownership-plan","import-git-plan","import-cleanup-plan"))4*1024*1024 else 16384) }
    }
    override fun close() { closed=true;proof.fill(0) }
}
