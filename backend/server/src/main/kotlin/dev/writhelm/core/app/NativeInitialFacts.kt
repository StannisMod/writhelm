// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.work.*
import java.util.UUID

internal fun interface NativeInitialProofControl { fun initialProof(intent:UUID):JsonValue? }

/** Version 2 confirms passive launch preparation BEFORE any native prompt/request.
 * Version 1 remains readable for historical held-context audit only. An SDK reply,
 * inbox presence, model output or idle is insufficient; no completion/fencing fact is produced. */
internal class NativeInitialFacts(private val delegate:H1RuntimeFacts,private val native:NativeInitialProofControl,
    private val epoch:String,private val reviewTickets:CandidateReviewTicketIssuer?=null):H1RuntimeFacts {
    init { require(epoch.matches(Regex("[0-9a-f]{64}"))) }
    override fun capture(state:H1BoundState,command:WorkCommand):H1ObservedFacts {
        val original=delegate.capture(state,command)
        val operation=(command.operation as? CObserveNativeTransitionOperation)?.value ?: return original
        if(operation.outcome!="confirmed")return original
        val observed=try { observe(state,command.projectId,operation) }catch(_:Exception){null} ?: return original
        return H1ObservedFacts(original.basis,original.facts.copy(native=original.facts.native+(operation.intentId to observed)),original.qualifiedProfiles,original.executionAdmission)
    }
    internal fun observe(state:H1BoundState,project:UUID,operation:CObserveNativeTransition):WorkNativeObservation? {
        val work=state.work.getValue(project);val a=work.assignment(operation.assignmentId)
        val subject=WAssignmentSubject(operation.assignmentId,a.executionGeneration)
        val intent=(work.record(WorkFamily.NATIVE_INTENTS,WorkKey.Id(project,operation.intentId)).payload as WNativeIntentsPayload).value
        if(intent.operation!="start"||a.binding==null||a.currentIntent!=WorkKey.Id(project,operation.intentId))return null
        val raw=native.initialProof(operation.intentId) ?: return null
        val version=(raw as? JObject)?.entries?.get("formatVersion")?.long()
        val p=raw.fields("formatVersion","envelopeJSON","envelopeDigest","packetDigest","epoch","heldJSON",
            *(if(version==2L)arrayOf("protocolJSON","armingJSON","armingConfirmedJSON","preparedJSON")else emptyArray()))
        workRequire(version in setOf(1L,2L) &&
            p.getValue("epoch").string().matches(Regex("[0-9a-f]{64}")) &&
            (if(version==1L)p.getValue("heldJSON")!==JNull
             else p.getValue("protocolJSON")!==JNull||p.getValue("preparedJSON")!==JNull),WorkProblem.INVALID_BINDING)
        val envelope=NativeInitialContext.envelope(state,project,subject,a.binding,operation.intentId)
        val bytes=StrictJson.encode(envelope)
        workRequire(p.getValue("envelopeJSON").string()==bytes.decodeToString() && digest(p.getValue("envelopeDigest"))==Digest.of(bytes),WorkProblem.DIGEST_MISMATCH)
        val instructions=JArray(NativeAssignmentPacket.render(state,project,subject,reviewTickets).map { obj("key" to str(it.first),"value" to str(it.second)) })
        workRequire(digest(p.getValue("packetDigest"))==Digest.of(StrictJson.encode(instructions,2*1024*1024)),WorkProblem.DIGEST_MISMATCH)
        // Merge seam (import-docs x P45 composed inputs): v2 admission accepts EITHER the
        // arm-before-dispatch protocol witness (protocolJSON, main's arming lineage) OR the
        // launch-preparation witness (preparedJSON, feature's prepareLaunch lineage). The arming
        // validation below applies only when that protocol is actually reported; the prepared-only
        // form is validated by its own packetDigest/epoch/profileDigest checks.
        if(version==2L&&p.getValue("protocolJSON")!==JNull){
            val protocol=StrictJson.decode(p.getValue("protocolJSON").string().toByteArray())
                .fields("formatVersion","digest","packetDigest","epoch")
            workRequire(protocol.getValue("formatVersion").long()==2L&&
                protocol.getValue("digest")==p.getValue("envelopeDigest")&&protocol.getValue("packetDigest")==p.getValue("packetDigest")&&
                protocol.getValue("epoch")==p.getValue("epoch"),WorkProblem.INVALID_BINDING)
            val arming=p.getValue("armingJSON").string()
            workRequire(p.getValue("armingConfirmedJSON").string()==arming,WorkProblem.INVALID_BINDING)
            val target=StrictJson.decode(arming.toByteArray()).fields("formatVersion","digest","packetDigest","sessionID","permissionsJSON")
            val binding=work.binding(subject)
            val profile=(work.record(WorkFamily.PROFILES,binding.profile).payload as WProfilesPayload).value
            val actions=mapOf("read" to "read","glob" to "glob","grep" to "grep","shell" to "shell","edit" to "edit",
                "write" to "edit","patch" to "edit","execute" to "execute","question" to "question","subagent" to "subagent",
                "external_directory" to "external_directory")
            fun rule(action:String,effect:String)=obj("action" to str(action),"resource" to str("*"),"effect" to str(effect))
            val permissions=listOf(rule("*","deny"))+profile.permissions.map {
                workRequire(it.scope in setOf("workspace","*"),WorkProblem.INVALID_BINDING)
                rule(actions[it.tool] ?: throw WorkFault(WorkProblem.INVALID_BINDING),it.action)
            }+listOf("writhelm_work_contract","writhelm_work_read","writhelm_work_command","writhelm_schema").map {rule(it,"allow")}+
                listOf(rule("external_directory","deny"),rule("subagent","deny"))+
                if(a.intendedExecution.template=="reviewer-v1")listOf("edit","shell","execute").map {rule(it,"deny")}else emptyList()
            workRequire(target.getValue("formatVersion").long()==2L&&target.getValue("digest")==p.getValue("envelopeDigest")&&
                target.getValue("packetDigest")==p.getValue("packetDigest")&&target.getValue("sessionID").string()==binding.execution.nativeSessionId&&
                target.getValue("permissionsJSON").string()==StrictJson.encode(JArray(permissions)).decodeToString(),WorkProblem.INVALID_BINDING)
        }
        val held=if(version==2L&&p.getValue("preparedJSON")!==JNull)
            StrictJson.decode(p.getValue("preparedJSON").string().toByteArray())
                .fields("digest","messageId","sessionID","packetDigest","profileDigest","epoch")
        else StrictJson.decode(p.getValue("heldJSON").string().toByteArray()).fields("digest","messageId","sessionID")
        if(version==2L&&p.getValue("preparedJSON")!==JNull){
            val profile=work.record(WorkFamily.PROFILES,a.profile)
            workRequire(held.getValue("packetDigest")==p.getValue("packetDigest") &&
                held.getValue("epoch")==p.getValue("epoch") &&
                digest(held.getValue("profileDigest"))==Digest.of(WorkCodec().encodeRecord(profile,true)),WorkProblem.DIGEST_MISMATCH)
        }
        val e=(envelope as JObject).entries
        workRequire(held.getValue("digest")==p.getValue("envelopeDigest") && held.getValue("messageId")==e.getValue("messageId") &&
            held.getValue("sessionID")==e.getValue("nativeSessionId"),WorkProblem.INVALID_BINDING)
        val execution=work.binding(subject).execution
        return WorkNativeObservation(subject,operation.intentId,intent.correlationId,"start","confirmed",
            listOf(WSourceVariant2Value(WSourceVariant2("work",a.binding))),execution,false,"bound")
    }
}
