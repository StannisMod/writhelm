// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.work.*

internal fun interface NativePreparedSourceControl { fun preparedSourceProof(requestJSON:String):JsonValue? }

/** Current authenticated host observation of an ORIGINAL prepared input. No assignment/result,
 * packet completeness, semantic closure, qualification, owner choice or writer fact is fabricated.
 * The native adapter supplies only read-only evidence under its trusted deployment source root. */
internal class NativePreparedSourceFacts(private val delegate:H1RuntimeFacts,
    private val native:NativePreparedSourceControl,private val controller:Model2ControllerExecution,
    private val epoch:String,
    /** Trusted composition may select a DISTINCT exact execution host. Source evidence still comes
     * from the original controller host/session/epoch; it grants no execution-host qualification. */
    private val executionHost:java.util.UUID=controller.nativeHostId):H1RuntimeFacts {
    init { require(epoch.matches(Regex("[0-9a-f]{64}"))) }
    override fun capture(state:H1BoundState,command:WorkCommand):H1ObservedFacts {
        val original=delegate.capture(state,command)
        if(original.basis!=state.basis)return original
        return try {
            val work=state.work.getValue(command.projectId)
            val reserve=(command.operation as? CReserveAssignmentOperation)?.value
            val start=(command.operation as? CRequestNativeTransitionOperation)?.value?.takeIf {it.transition=="start"}
            val assignment=start?.let {work.assignment(it.assignmentId)}
            val intended=reserve?.intendedExecution ?: assignment?.intendedExecution ?: return original
            val task=reserve?.task ?: requireNotNull(assignment).task
            if(intended.controllerId!=controller.controllerId || intended.nativeHostId!=executionHost)return original
            val base=work.task(task).base ?: return original
            if(base.code.size!=1)return original
            val snapshot=base.code.single()
            if(snapshot.commit==null||snapshot.dirtyContentDigest!=null)return original
            val snapshotJSON=StrictJson.encode(encodeWSnapshot(snapshot)).decodeToString()
            val request=StrictJson.encode(obj("formatVersion" to num(1),"storeId" to uuid(state.storeId),
                "projectId" to uuid(command.projectId),"controllerId" to uuid(controller.controllerId),
                "hostId" to uuid(controller.nativeHostId),"sessionID" to str(controller.nativeSessionId),"epoch" to str(epoch),
                "basis" to obj("algorithm" to str(state.basis.algorithm),"hex" to str(state.basis.hex)),
                "commandDigest" to digest(Digest.of(WorkCodec(modelVersion=work.modelVersion).encodeCommand(command))),
                "taskJSON" to str(identityCodec.encodeKey(task).decodeToString()),
                "snapshotJSON" to str(snapshotJSON))).decodeToString()
            val proof=native.preparedSourceProof(request) ?: return original
            val fields=proof.fields("formatVersion","requestJSON","snapshotJSON")
            if(fields.getValue("formatVersion").long()!=1L || fields.getValue("requestJSON").string()!=request ||
                fields.getValue("snapshotJSON").string()!=snapshotJSON)return original
            H1ObservedFacts(original.basis,original.facts.copy(retainedSnapshots=original.facts.retainedSnapshots+snapshot),
                original.qualifiedProfiles,original.executionAdmission)
        }catch(_:Exception){original}
    }
}
