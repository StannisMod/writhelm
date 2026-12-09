// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.StrictJson
import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.Digest
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.nio.file.Path
import java.util.UUID

/** Enrolled adapter identities, never values taken from an agent cleanup command.
 * Device/inode are opaque native bits, not portable ownership identifiers. */
internal data class ImportNativeObject(val device:Long,val inode:Long) {
    init { require(inode!=0L) }
}
internal data class ImportCleanupEnrollment(
    val root:Path,val custody:Path,val rootObject:ImportNativeObject,val custodyObject:ImportNativeObject,
) {
    init {
        require(root.isAbsolute && root.normalize()==root && custody.isAbsolute && custody.normalize()==custody)
        require(root!=custody && !root.startsWith(custody) && !custody.startsWith(root))
    }
}
internal enum class ImportCleanupNativeOperation(val wire:Int) { FENCE(1), APPLY(2), OBSERVE(3), CONTINUE(4) }

/** Bounded native requests derive edits only from a reconciled, consented, prepared
 * canonical plan. This is NOT admission, proof of effect or a model-facing tool.
 * Caller must hold the authenticated import resource/owner binding before invoking it. */
internal object ImportCleanupNativeProtocol {
    const val PROFILE="linux-cooperative-v1"
    private val zero=UUID(0,0)
    private fun DataOutputStream.id(value:UUID) {
        writeLong(value.mostSignificantBits);writeLong(value.leastSignificantBits)
    }
    private fun DataOutputStream.text(value:String) {
        val bytes=value.toByteArray(Charsets.UTF_8)
        importRequire(bytes.size<=4096 && !value.contains('\u0000'))
        writeInt(bytes.size);write(bytes)
    }
    private fun DataOutputStream.bytes(value:ByteArray) { writeInt(value.size);write(value) }
    private fun encode(
        enrollment:ImportCleanupEnrollment,operation:ImportCleanupNativeOperation,token:UUID,previous:UUID,
        effect:UUID,context:Digest,source:ImportSource?,sourceObject:ImportNativeObject?,
    ):ByteArray {
        importRequire(token!=zero && (operation==ImportCleanupNativeOperation.FENCE)==(source==null))
        val out=ByteArrayOutputStream()
        DataOutputStream(out).use { d ->
            d.write(byteArrayOf(87,73,67,76,0,0,0,1));d.writeInt(operation.wire)
            d.text(enrollment.root.toString());d.text(enrollment.custody.toString())
            d.writeLong(enrollment.rootObject.device);d.writeLong(enrollment.rootObject.inode)
            d.writeLong(enrollment.custodyObject.device);d.writeLong(enrollment.custodyObject.inode)
            d.id(token);d.id(previous);d.id(effect)
            d.write(context.hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray())
            d.text(source?.path ?: "")
            d.writeLong(sourceObject?.device ?: 0);d.writeLong(sourceObject?.inode ?: 0)
            val remainder=source?.cleaned()
            d.writeInt(if(remainder==null)0 else 1)
            d.bytes(source?.bytes() ?: byteArrayOf());d.bytes(remainder ?: byteArrayOf())
        }
        return out.toByteArray().also { importRequire(it.size<=2*1024*1024+16384,ImportProblem.LIMIT) }
    }
    fun fence(enrollment:ImportCleanupEnrollment,token:UUID,previous:UUID?,context:ImportEvidenceContext):ByteArray =
        encode(enrollment,ImportCleanupNativeOperation.FENCE,token,previous ?: zero,zero,
            Digest.of(StrictJson.encode(context.json())),null,null)

    fun effect(enrollment:ImportCleanupEnrollment,operation:ImportCleanupNativeOperation,token:UUID,
        context:ImportEvidenceContext,state:ImportState,sourceId:UUID,sourceObject:ImportNativeObject,
        previous:UUID?=null):ByteArray {
        importRequire(operation!=ImportCleanupNativeOperation.FENCE)
        importRequire(context.projectId==state.projectId && context.importId==state.importId &&
            context.owner==state.owner && context.basisVersion==state.version,ImportProblem.STALE)
        importRequire(state.phase==ImportPhase.CLEANING || state.phase==ImportPhase.FINALIZING,ImportProblem.INVALID_PHASE)
        state.validateGraph()
        val source=state.sources[sourceId] ?: throw ImportFault(ImportProblem.INVALID_INPUT)
        val cleanup=state.cleanup[sourceId] ?: throw ImportFault(ImportProblem.INCOMPLETE)
        importRequire(state.consent!=null && state.reconciliation!=null &&
            cleanup.before==source.digest && cleanup.after==source.cleaned()?.let(Digest::of),ImportProblem.INCOMPLETE)
        if(operation!=ImportCleanupNativeOperation.OBSERVE)
            importRequire(cleanup.confirmedEvidence==null,ImportProblem.INVALID_PHASE)
        return encode(enrollment,operation,token,previous ?: zero,cleanup.intentId,
            // Immutable intent binding must survive H/command changes on recovery.
            // Every observation is separately bound to its current H/command by
            // RetainedImportEvidence; physical intent is bound to this original plan.
            Digest.of(StrictJson.encode(dev.writhelm.core.codec.obj(
                "projectId" to dev.writhelm.core.codec.uuid(state.projectId),
                "importId" to dev.writhelm.core.codec.uuid(state.importId),
                "rootBinding" to dev.writhelm.core.codec.digest(context.rootBinding),
                "cleanupPlan" to dev.writhelm.core.codec.digest(cleanupPlanDigest(state)),
            ))),source,sourceObject)
    }
}
