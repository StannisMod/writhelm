// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.store.*
import dev.writhelm.core.work.*
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import java.util.Base64

/** Real private loopback client, not a planner relay or native qualification. The peer is selected
 * only by trusted startup and its separate retained proof, never a command/tool argument. Effects
 * are never retried here. Immutable reconcile deliberately does NOT first retain/re-authorize the
 * envelope: application runtime-facts capture can own the monitor during that call. */
internal class HttpConnectedNativeControl(origin: String,proof: ByteArray): ConnectedNativeControl,NativeSourceProofControl,NativePreparationProofControl,NativeInitialProofControl,NativeResultDiffRawControl,NativeResultRetentionRawControl,NativePreparedSourceControl,AutoCloseable,ImportObservationCustody,ImportCleanupPlanCustody,ImportCleanupReceipts {
    private val origin=HttpProfile(origin).origin
    private val proof=proof.copyOf().also { require(it.size==32) }
    private val client=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).followRedirects(HttpClient.Redirect.NEVER).build()
    @Volatile private var closed=false
    private fun call(operation: String,vararg fields: Pair<String,JsonValue>,maximum: Int=16384,stringMaximum:Int=8192): JsonValue {
        check(!closed) { "native transport closed" }
        val bytes=StrictJson.encode(obj("formatVersion" to num(1),"operation" to str(operation),*fields),4*1024*1024)
        val request=HttpRequest.newBuilder(URI(origin+"/native/v1")).timeout(Duration.ofSeconds(10))
            .header("Content-Type","application/json").header("X-Writhelm-Native-Proof",Base64.getUrlEncoder().withoutPadding().encodeToString(proof))
            .POST(HttpRequest.BodyPublishers.ofByteArray(bytes)).build()
        val response=client.send(request,HttpResponse.BodyHandlers.ofInputStream())
        val body=response.body().use { it.readNBytes(maximum+1) }
        workRequire(response.statusCode()==200 && body.size<=maximum,WorkProblem.NATIVE_UNKNOWN)
        val f=StrictJson.decode(body,JsonLimits(bytes=maximum,stringBytes=stringMaximum,collection=4096,tokens=65536,depth=32)).fields("formatVersion","kind","result")
        workRequire(f.getValue("formatVersion").long()==1L && f.getValue("kind").string()=="native-result",WorkProblem.NATIVE_UNKNOWN)
        return f.getValue("result")
    }
    private fun key(e: ConnectedEnvelope)=e.continuation.id.toString()
    fun identity(): Map<String,JsonValue> = call("identity").fields("hostId","controllerId","principalId","credentialId","sessionID","epoch","workRoots")
    fun startupIdentity(): Map<String,JsonValue> = call("identity-immutable").fields("hostId","controllerId","principalId","credentialId","sessionID","epoch","workRoots")
    /** Different protocol from controller identity. An unassigned host cannot provide a local
     * controller session, assignment admission, packet proof, or execution qualification. */
    fun unassignedWorkerStartup():Map<String,JsonValue> {
        val p=call("worker-startup-identity").fields("formatVersion","kind","storeId","projectId","controllerId",
            "hostId","epoch","originHostId","originSessionID","originEpoch","workRoot","assignmentReady")
        workRequire(p.getValue("formatVersion").long()==1L && p.getValue("kind").string()=="unassigned-worker-native-host-v1" &&
            p.getValue("assignmentReady")==JBoolean(false),WorkProblem.NATIVE_UNKNOWN)
        val capability=call("host-capabilities").fields("version","protocol")
        workRequire(capability.getValue("version").string()=="2.2.5" &&
            capability.getValue("protocol").string()=="native-logical-host-v2",WorkProblem.NATIVE_UNKNOWN)
        return p
    }
    fun workerNativeApi():Map<String,JsonValue> {
        val p=call("worker-native-api").fields("formatVersion","hostId","epoch","nativeOrigin")
        workRequire(p.getValue("formatVersion").long()==1L,WorkProblem.NATIVE_UNKNOWN)
        HttpProfile(p.getValue("nativeOrigin").string())
        return p
    }
    fun workerRuntimeIdentity():Map<String,JsonValue> {
        val p=call("worker-runtime-identity").fields("formatVersion","kind","hostId","epoch","controllerId",
            "originHostId","originSessionID","planner","sessions")
        workRequire(p.getValue("formatVersion").long()==1L && p.getValue("kind").string()=="assignment-worker-runtime-v1" &&
            p.getValue("planner")==JBoolean(false),WorkProblem.NATIVE_UNKNOWN)
        val sessions=(p.getValue("sessions") as JArray).values.map {it.string()}
        workRequire(sessions.isNotEmpty() && sessions.size<=256 && sessions.distinct()==sessions &&
            sessions.all {it.matches(Regex("ses_[A-Za-z0-9_-]{1,128}"))},WorkProblem.NATIVE_UNKNOWN)
        return p
    }
    /** Authenticated logical-host observation; legacy type/name retained temporarily for callers.
     * Digest describes the selected protocol, never executable bytes or process attestation. */
    fun observeHostCapability(epoch: String,version: String?=null): ObservedNativeProcess?=try {
        val current=startupIdentity()
        workRequire(current.getValue("epoch").string()==epoch,WorkProblem.NATIVE_UNKNOWN)
        val capability=call("host-capabilities").fields("version","protocol")
        val actualVersion=capability.getValue("version").string()
        workRequire(actualVersion in setOf("2.2.5","2.4.2") && (version==null || actualVersion==version) &&
            capability.getValue("protocol").string()=="native-logical-host-v2",WorkProblem.NATIVE_UNKNOWN)
        ObservedNativeProcess(actualVersion,Digest.of("native-logical-host-v2:$actualVersion".toByteArray()),epoch)
    } catch(_: Exception) { null }
    /** Narrow immutable source witness, not a raw artifact disclosure. May be called by runtime
     * capture under the service monitor: receiving peer must not query current service policy. */
    override fun sourceProof(locator: java.util.UUID): JsonValue?=try { call("source-proof","locatorId" to uuid(locator),maximum=1024*1024) }
        catch(_: Exception) { null }
    override fun preparationProof(assignment:java.util.UUID,generation:Long):JsonValue?=try {
        call("worker-proof","assignmentId" to uuid(assignment),"executionGeneration" to str(generation.toString()),maximum=2*1024*1024,stringMaximum=1024*1024)
    }catch(_:Exception){null}
    override fun initialProof(intent:java.util.UUID):JsonValue?=try {
        call("initial-proof","intentId" to uuid(intent),maximum=1024*1024,stringMaximum=512*1024)
    }catch(_:Exception){null}
    /** Reuses the existing protected native peer. Retaining metadata neither observes files nor
     * performs cleanup; no model command can select the peer, custody kind or native path. */
    override fun retain(locatorId:java.util.UUID,bytes:ByteArray) {
        try {
            val retained=RetainedImportEvidence.decode(StrictJson.decode(bytes,JsonLimits(bytes=2*1024*1024,
                stringBytes=65536,collection=8192,tokens=200000)))
            if(retained.locatorId!=locatorId || !retained.bytes().contentEquals(bytes))
                fail(StoreProblem.INTEGRITY)
            val result=call("import-observation-retain","locatorId" to uuid(locatorId),"rawJSON" to str(bytes.toString(Charsets.UTF_8)))
            if(result!=JBoolean(true))fail(StoreProblem.UNAVAILABLE)
        }catch(e:StoreFault) { throw e }
        catch(_:Exception) { fail(StoreProblem.UNAVAILABLE) }
    }
    override fun original(locatorId:java.util.UUID):ByteArray? {
        return try {
            val result=call("import-observation-proof","locatorId" to uuid(locatorId),
                maximum=4*1024*1024,stringMaximum=2*1024*1024)
            if(result==JNull)null else result.string().toByteArray(Charsets.UTF_8)
        }catch(_:Exception) { fail(StoreProblem.UNAVAILABLE) }
    }
    /** Private prepared-intent dispatch, never a model edit/path command. The native
     * peer must independently resolve current admission and its retained plan.
     * Transport loss means unknown; callers must use explicit recovery, not retry APPLY. */
    fun cleanupImport(intentId:java.util.UUID,recover:Boolean=false):JsonValue =
        call("import-cleanup","intentId" to uuid(intentId),"mode" to str(if(recover)"recover" else "apply"))
    /** Retained original only, safe for historical audit without current source reads. */
    fun cleanupImportOriginal(intentId:java.util.UUID):ByteArray? {
        val result=call("import-cleanup-proof","intentId" to uuid(intentId))
        return if(result==JNull)null else result.string().toByteArray(Charsets.UTF_8)
    }
    override fun cleanupReceiptOriginal(intent:java.util.UUID)=cleanupImportOriginal(intent)
    fun checkpointImport(importId:java.util.UUID):ByteArray =
        call("import-git-checkpoint","importId" to uuid(importId)).string().toByteArray(Charsets.UTF_8)
    fun importGitProof(importId:java.util.UUID,plan:Digest):JsonValue =
        call("import-git-proof","importId" to uuid(importId),"cleanupPlan" to digest(plan))
    fun fenceImportOwnership(importId:java.util.UUID,transferId:java.util.UUID):JsonValue =
        call("import-ownership-fence","importId" to uuid(importId),"transferId" to uuid(transferId))
    override fun stageBoundaryProof(assignment:java.util.UUID,generation:Long,execution:java.util.UUID,result:WSnapshot):JsonValue?=
        call("stage-boundary-proof","assignmentId" to uuid(assignment),"generation" to str(generation.toString()),
            "executionId" to uuid(execution),"snapshot" to encodeWSnapshot(result))
    override fun retainStageBoundary(assignment:java.util.UUID,generation:Long,execution:java.util.UUID,
        stage:java.util.UUID,request:java.util.UUID,fingerprint:Digest,result:WSnapshot):JsonValue?=
        call("stage-boundary-retain","request" to obj("assignmentId" to uuid(assignment),
            "generation" to str(generation.toString()),"executionId" to uuid(execution),"stageId" to uuid(stage),
            "requestKey" to uuid(request),"commandFingerprint" to digest(fingerprint),"snapshot" to encodeWSnapshot(result)))
    override fun stageBoundaryOriginal(request:java.util.UUID,fingerprint:Digest):JsonValue?=
        call("stage-boundary-original","requestKey" to uuid(request),"commandFingerprint" to digest(fingerprint))
    override fun cleanupPlanOriginal(key:String):ByteArray? {
        val result=call("import-cleanup-plan-proof","key" to str(key),maximum=3*1024*1024,stringMaximum=2*1024*1024)
        return if(result==JNull)null else result.string().toByteArray(Charsets.UTF_8)
    }
    override fun retainCleanupPlan(key:String,bytes:ByteArray) {
        if(call("import-cleanup-plan-retain","key" to str(key),"rawJSON" to str(bytes.toString(Charsets.UTF_8)))!=JBoolean(true))
            fail(StoreProblem.UNAVAILABLE)
    }
    fun controllerAdmission(state:H1BoundState,project:java.util.UUID,sessionID:String,profile:WorkKey.Profile,epoch:String):Boolean=try {
        val work=state.work.getValue(project)
        val request=StrictJson.encode(obj("sessionID" to str(sessionID),
            "profileJSON" to str(WorkCodec(modelVersion=work.modelVersion).encodeRecord(work.record(WorkFamily.PROFILES,profile),true).decodeToString()),
            "epoch" to str(epoch))).decodeToString()
        val proof=call("controller-admission","requestJSON" to str(request)).fields("requestDigest","epoch")
        digest(proof.getValue("requestDigest"))==Digest.of(request.toByteArray()) && proof.getValue("epoch").string()==epoch
    }catch(_:Exception){false}
    fun executionAdmission(state:H1BoundState,project:java.util.UUID,subject:WAssignmentSubject,purpose:String,epoch:String):Boolean=try {
        val work=state.work.getValue(project)
        val a=work.assignment(subject.assignmentId)
        val binding=requireNotNull(a.binding);val execution=work.binding(subject).execution
        val request=StrictJson.encode(obj("subject" to obj("assignmentId" to uuid(subject.assignmentId),
            "executionGeneration" to str(subject.generation.toString()),"bindingJSON" to str(identityCodec.encodeReference(binding).decodeToString())),
            "sessionID" to str(execution.nativeSessionId),"profileJSON" to str(WorkCodec().encodeRecord(work.record(WorkFamily.PROFILES,a.profile),true).decodeToString()),
            "purpose" to str(purpose),"epoch" to str(epoch))).decodeToString()
        val proof=call("execution-admission","requestJSON" to str(request)).fields("requestDigest","epoch")
        digest(proof.getValue("requestDigest"))==Digest.of(request.toByteArray()) && proof.getValue("epoch").string()==epoch
    }catch(_:Exception){false}
    override fun resultDiffProof(assignment:java.util.UUID,generation:Long,result:WSnapshot):JsonValue?=try {
        call("result-diff-proof","assignmentId" to uuid(assignment),"executionGeneration" to str(generation.toString()),
            "resultJSON" to str(StrictJson.encode(encodeWSnapshot(result)).decodeToString()),maximum=2*1024*1024,stringMaximum=1024*1024)
    }catch(_:Exception){null}
    override fun retentionProof(assignment:java.util.UUID,generation:Long,execution:java.util.UUID,result:WSnapshot):JsonValue?=try {
        call("result-retention-proof","assignmentId" to uuid(assignment),"executionGeneration" to str(generation.toString()),
            "executionId" to uuid(execution),"snapshotJSON" to str(StrictJson.encode(encodeWSnapshot(result)).decodeToString()),maximum=65536,stringMaximum=32768)
    }catch(_:Exception){null}
    fun candidateAssemblyProof(operationId:java.util.UUID):JsonValue?=try {
        call("candidate-assembly-proof","operationId" to uuid(operationId),maximum=2*1024*1024,stringMaximum=1024*1024)
    }catch(_:Exception){null}
    fun candidateInputsProof(operationId:java.util.UUID,requestJSON:String):JsonValue?=try {
        call("candidate-inputs-proof","operationId" to uuid(operationId),"requestJSON" to str(requestJSON),maximum=1024*1024,stringMaximum=262144)
    }catch(_:Exception){null}
    override fun preparedSourceProof(requestJSON:String):JsonValue?=try {
        call("prepared-source-proof","requestJSON" to str(requestJSON),maximum=65536,stringMaximum=32768)
    }catch(_:Exception){null}
    private fun envelopeCall(operation: String,e: ConnectedEnvelope)=call(operation,"key" to str(key(e)),"digest" to digest(Digest.of(e.bytes())))
    /** Trusted packet provisioner seam for the dependent context stage. Current service digest and
     * binding are verified by the receiving concrete bridge before any original is retained. This
     * does not assert semantic packet/source completeness or physical work-area qualification. */
    private fun lowering(e: ConnectedEnvelope): Pair<JObject,JObject> {
        val subject=obj("assignmentId" to uuid(e.assignment.assignmentId),"executionGeneration" to str(e.assignment.generation.toString()),
            "bindingJSON" to str(identityCodec.encodeReference(e.binding).decodeToString()))
        val target=obj("key" to str(key(e)),"rawJSON" to str(e.bytes().decodeToString()),"digest" to digest(Digest.of(e.bytes())),
            "bindingJSON" to subject.entries.getValue("bindingJSON"),"hostID" to uuid(e.nativeHostId),"sessionID" to str(e.nativeSessionId),
            "messageID" to str(e.messageId),"text" to str(e.text),"metadata" to obj("continuationId" to uuid(e.continuation.id),
                "assignmentId" to uuid(e.assignment.assignmentId),"executionGeneration" to str(e.assignment.generation.toString())))
        return subject to target
    }
    fun retainEnvelope(e: ConnectedEnvelope,instructions: List<Pair<String,String>>) {
        val (subject,target)=lowering(e)
        call("retain","kind" to str("envelope"),"subject" to subject,"target" to JObject(target.entries+
            ("instructions" to JArray(instructions.map { obj("key" to str(it.first),"value" to str(it.second)) }))))
    }
    private fun binding(t: ConnectedBindingTarget): Pair<String,JObject> {
        val raw=StrictJson.encode(obj("assignment" to encodeWAssignmentSubject(t.assignment),
            "binding" to StrictJson.decode(identityCodec.encodeReference(t.binding)),"nativeHostId" to uuid(t.nativeHostId),"nativeSessionId" to str(t.nativeSessionId)))
        val digest=Digest.of(raw)
        val key="binding:${digest.hex}"
        return key to obj("key" to str(key),"rawJSON" to str(raw.decodeToString()),"digest" to digest(digest),
            "bindingJSON" to str(identityCodec.encodeReference(t.binding).decodeToString()),"hostID" to uuid(t.nativeHostId),"sessionID" to str(t.nativeSessionId))
    }
    override fun hold(envelope: ConnectedEnvelope): Boolean {
        val (subject,target)=lowering(envelope)
        call("prepare","subject" to subject,"target" to target)
        return (envelopeCall("hold",envelope) as? JBoolean)?.value==true
    }
    override fun rehold(target: ConnectedBindingTarget) {
        val (key,value)=binding(target)
        call("retain","kind" to str("binding"),"subject" to obj("assignmentId" to uuid(target.assignment.assignmentId),
            "executionGeneration" to str(target.assignment.generation.toString()),"bindingJSON" to value.entries.getValue("bindingJSON")),"target" to value)
        call("rehold","key" to str(key),"digest" to value.entries.getValue("digest"))
    }
    override fun pause(target: ConnectedBindingTarget,intent: WorkKey.Id) {
        val (key,value)=binding(target)
        call("pause","key" to str(key),"digest" to value.entries.getValue("digest"),"intent" to uuid(intent.id))
    }
    override fun reconcilePause(target: ConnectedBindingTarget,intent: WorkKey.Id): WorkNativeObservation?=null
    fun reservationSource(snapshot:WSnapshot):Boolean=try {
        val raw=StrictJson.encode(encodeWSnapshot(snapshot)).decodeToString()
        val proof=call("reservation-source-proof","snapshotJSON" to str(raw)).fields("requestDigest")
        digest(proof.getValue("requestDigest"))==Digest.of(raw.toByteArray())
    }catch(_:Exception){false}
    override fun cooperativePauseHeld(target:ConnectedBindingTarget,intent:WorkKey.Id):Boolean=try {
        val (key,value)=binding(target)
        (call("cooperative-pause","key" to str(key),"digest" to value.entries.getValue("digest"),"intent" to uuid(intent.id)) as? JBoolean)?.value==true
    }catch(_:Exception){false}
    // The selected physical-effect observer is not qualified. An interrupt reply/transport receipt
    // MUST NOT manufacture a WorkNativeObservation(writersFenced=true) or release claims.
    private fun outcome(value: JsonValue): NativeConnectedOutcome=when(value.string()) {
        "matched-wake" -> NativeConnectedOutcome.MatchedWake
        "unknown" -> NativeConnectedOutcome.Unknown
        "conflict" -> NativeConnectedOutcome.Conflict
        "not-performed" -> NativeConnectedOutcome.NotPerformed
        else -> throw WorkFault(WorkProblem.NATIVE_UNKNOWN)
    }
    override fun deliver(envelope: ConnectedEnvelope): NativeConnectedOutcome=try { outcome(envelopeCall("deliver",envelope)) }
        catch(_: Exception) {
            // Lost delivery or an already retained claim only permits immutable original-effect
            // reconciliation. Never retry the external action or invent not-performed from absence.
            try { outcome(envelopeCall("reconcile",envelope)) } catch(_: Exception) { NativeConnectedOutcome.Unknown }
        }
    override fun reconcile(envelope: ConnectedEnvelope): NativeConnectedOutcome=try { outcome(envelopeCall("reconcile",envelope)) }
        catch(_: Exception) { NativeConnectedOutcome.Unknown }
    override fun release(envelope: ConnectedEnvelope) { envelopeCall("release",envelope) }
    override fun close() { closed=true;client.close();proof.fill(0) }
}
