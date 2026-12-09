// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.store.*
import java.util.UUID

/** Logical resource/command identity, never an OS process identity or a model-authored assertion. */
internal data class ImportEvidenceContext(
    val storeId:UUID,val head:GitOid,val projectId:UUID,val importId:UUID,
    val owner:ImportActor,val rootBinding:Digest,val basisVersion:Long?,
    val requestKey:UUID,val operation:String,val fingerprint:Digest,
) {
    fun json():JsonValue = obj("storeId" to uuid(storeId),"head" to head.json(),"projectId" to uuid(projectId),
        "importId" to uuid(importId),"owner" to obj("controllerId" to uuid(owner.controllerId),
            "sessionId" to str(owner.sessionId),"generation" to str(owner.generation.toString())),
        "rootBinding" to digest(rootBinding),"basisVersion" to (basisVersion?.let { str(it.toString()) } ?: JNull),
        "requestKey" to uuid(requestKey),"operation" to str(operation),"fingerprint" to digest(fingerprint))
    companion object {
        fun decode(value:JsonValue):ImportEvidenceContext {
            val f=value.fields("storeId","head","projectId","importId","owner","rootBinding","basisVersion",
                "requestKey","operation","fingerprint")
            val h=f.getValue("head").fields("algorithm","hex")
            val version=f.getValue("basisVersion").let {if(it==JNull)null else {
                val s=it.string();shape(s.matches(Regex("0|[1-9][0-9]*")));s.toLongOrNull() ?: refuse(CodecProblem.INVALID_SHAPE)
            }}
            return ImportEvidenceContext(uuid(f.getValue("storeId")),GitOid(h.getValue("algorithm").string(),h.getValue("hex").string()),
                uuid(f.getValue("projectId")),uuid(f.getValue("importId")),ImportCodec.actor(f.getValue("owner")),
                digest(f.getValue("rootBinding")),version,uuid(f.getValue("requestKey")),f.getValue("operation").string(),
                digest(f.getValue("fingerprint")))
        }
    }
}
internal fun ownershipSubject(t:ImportOwnershipTransfer)=Digest.of(StrictJson.encode(obj("id" to uuid(t.id),
    "from" to ImportCodec.actor(t.from),"target" to ImportCodec.actor(t.target),"host" to uuid(t.host))))
internal data class ImportSourceObservation(val sourceId:UUID,val path:String,val digest:Digest,val objectIdentity:Digest)
internal data class ImportEffectObservation(val sourceId:UUID,val intentId:UUID,val before:Digest,val after:Digest?,
    val receipt:Digest)
internal data class ImportFenceObservation(val generation:Long,val receipt:Digest)
internal data class ImportGitObservation(val kind:String,val cleanupPlan:Digest,val repositoryId:UUID?,
    val base:GitOid?,val commit:GitOid?,val tree:GitOid?)

/** A native observer supplies actual resource observations. A source digest is not writer fencing;
 * an effect receipt is not inferred from absence; a Git observation is not a model's "clean" flag. */
internal class ImportMachineObservation(val profile:String,val rootIdentity:Digest,val rootReceipt:Digest,
    sources:List<ImportSourceObservation>,effects:List<ImportEffectObservation>,
    val fence:ImportFenceObservation?,val git:ImportGitObservation?) {
    val sources=java.util.List.copyOf(sources)
    val effects=java.util.List.copyOf(effects)
    init {
        shape(profile.isNotBlank() && profile.length<=128 && sources.size<=4096 && effects.size<=4096)
        shape(sources.map { it.sourceId }.distinct().size==sources.size &&
            effects.map { it.intentId }.distinct().size==effects.size)
        sources.forEach { shape(it.path.isNotEmpty() && it.path.length<=4096) }
        fence?.let { shape(it.generation>=0) }
        git?.let {
            shape(when(it.kind) {
                "not-a-git-project" -> it.repositoryId==null && it.base==null && it.commit==null && it.tree==null
                "clean-owned-cleanup-commit" -> it.repositoryId!=null && it.base!=null && it.commit!=null && it.tree!=null
                else -> false
            })
        }
    }
    fun json():JsonValue = obj("profile" to str(profile),"rootIdentity" to digest(rootIdentity),"rootReceipt" to digest(rootReceipt),
        "sources" to JArray(sources.sortedBy { it.sourceId.toString() }.map {
            obj("sourceId" to uuid(it.sourceId),"path" to str(it.path),"digest" to digest(it.digest),
                "objectIdentity" to digest(it.objectIdentity))
        }),"effects" to JArray(effects.sortedBy { it.intentId.toString() }.map {
            obj("sourceId" to uuid(it.sourceId),"intentId" to uuid(it.intentId),"before" to digest(it.before),
                "after" to (it.after?.let(::digest) ?: JNull),"receipt" to digest(it.receipt))
        }),"fence" to (fence?.let { obj("generation" to str(it.generation.toString()),"receipt" to digest(it.receipt)) } ?: JNull),
        "git" to (git?.let { obj("kind" to str(it.kind),"cleanupPlan" to digest(it.cleanupPlan),
            "repositoryId" to (it.repositoryId?.let(::uuid) ?: JNull),"base" to (it.base?.json() ?: JNull),
            "commit" to (it.commit?.json() ?: JNull),"tree" to (it.tree?.json() ?: JNull)) } ?: JNull))

    fun facts(context:ImportEvidenceContext,state:ImportState,before:H1BoundState):ImportFacts = object:ImportFacts {
        override fun knowledgeAvailable(reference:KnowledgeReference)=before.core.validationSourceAvailable(reference)
        override fun sourceUnchanged(source:ImportSource)=sources.any {
            it.sourceId==source.id && it.path==source.path && it.digest==source.digest
        }
        override fun cleanupConfirmed(item:ImportCleanup,evidence:Digest)=effects.any {
            it.sourceId==item.sourceId && it.intentId==item.intentId && it.before==item.before &&
                it.after==item.after && it.receipt==evidence
        }
        override fun gitCheckpointReady(importId:UUID)=importId==state.importId && git?.cleanupPlan==cleanupPlanDigest(state)
        override fun cleanupQuiescent(importId:UUID)=importId==state.importId && fence?.generation==context.owner.generation
        override fun ownershipFenced(transfer:ImportOwnershipTransfer,evidence:Digest)=
            state.ownership.lastOrNull()==transfer && fence?.generation==transfer.target.generation && fence.receipt==evidence
    }
    companion object {
        fun decode(value:JsonValue):ImportMachineObservation {
            val f=value.fields("profile","rootIdentity","rootReceipt","sources","effects","fence","git")
            val sources=f.getValue("sources").list().map {
                val s=it.fields("sourceId","path","digest","objectIdentity")
                ImportSourceObservation(uuid(s.getValue("sourceId")),s.getValue("path").string(),
                    digest(s.getValue("digest")),digest(s.getValue("objectIdentity")))
            }
            val effects=f.getValue("effects").list().map {
                val e=it.fields("sourceId","intentId","before","after","receipt")
                ImportEffectObservation(uuid(e.getValue("sourceId")),uuid(e.getValue("intentId")),digest(e.getValue("before")),
                    e.getValue("after").let { a->if(a==JNull)null else digest(a) },digest(e.getValue("receipt")))
            }
            val fence=f.getValue("fence").let {
                if(it==JNull)null else {
                    val e=it.fields("generation","receipt");val raw=e.getValue("generation").string()
                    shape(raw.matches(Regex("0|[1-9][0-9]*")))
                    ImportFenceObservation(raw.toLongOrNull() ?: refuse(CodecProblem.INVALID_SHAPE),digest(e.getValue("receipt")))
                }
            }
            val git=f.getValue("git").let {
                if(it==JNull)null else {
                    val g=it.fields("kind","cleanupPlan","repositoryId","base","commit","tree")
                    fun oid(name:String):GitOid?=g.getValue(name).let { v ->
                        if(v==JNull)null else {
                            val o=v.fields("algorithm","hex");GitOid(o.getValue("algorithm").string(),o.getValue("hex").string())
                        }
                    }
                    ImportGitObservation(g.getValue("kind").string(),digest(g.getValue("cleanupPlan")),
                        g.getValue("repositoryId").let { v->if(v==JNull)null else uuid(v) },oid("base"),oid("commit"),oid("tree"))
                }
            }
            return ImportMachineObservation(f.getValue("profile").string(),digest(f.getValue("rootIdentity")),
                digest(f.getValue("rootReceipt")),sources,effects,fence,git)
        }
    }
}
internal fun cleanupPlanDigest(state:ImportState):Digest = Digest.of(StrictJson.encode(JArray(
    state.cleanup.values.sortedBy { it.sourceId.toString() }.map {
        obj("sourceId" to uuid(it.sourceId),"path" to str(state.sources.getValue(it.sourceId).path),
            "intentId" to uuid(it.intentId),"before" to digest(it.before),"after" to (it.after?.let(::digest) ?: JNull))
    })))

/** Same trust boundary as existing native-source/preparation proofs: the selected private native
 * peer reads an immutable custody original by locator, never a model-supplied path or today's files.
 * The digest detects substitution; it is NOT authentication or a writer-fencing guarantee. */
internal class RetainedImportEvidence private constructor(val locatorId:UUID,payload:ByteArray) {
    private val payload=payload.copyOf()
    val digest:Digest=Digest.of(this.payload)
    fun json():JsonValue=obj("formatVersion" to num(1),"locatorId" to uuid(locatorId),
        "digest" to digest(digest),"payload" to StrictJson.decode(payload,limits))
    fun bytes():ByteArray=StrictJson.encode(json(),limits.bytes)
    fun verify(context:ImportEvidenceContext,original:ByteArray?):ImportMachineObservation {
        importRequire(original!=null && bytes().contentEquals(original),ImportProblem.INCOMPLETE)
        val p=StrictJson.decode(payload,limits).fields("context","observation")
        importRequire(StrictJson.encode(p.getValue("context")).contentEquals(StrictJson.encode(context.json())),ImportProblem.STALE)
        return ImportMachineObservation.decode(p.getValue("observation"))
    }
    companion object {
        private val limits=JsonLimits(bytes=2*1024*1024,stringBytes=65536,collection=8192,tokens=200000)
        /** Construction is not evidence of retention. Admission still requires the private
         * observer's exact immutable original, including on the first live publication. */
        fun create(locatorId:UUID,context:ImportEvidenceContext,observation:ImportMachineObservation):RetainedImportEvidence {
            val payload=StrictJson.encode(obj("context" to context.json(),"observation" to observation.json()),limits.bytes)
            return RetainedImportEvidence(locatorId,payload)
        }
        fun decode(value:JsonValue):RetainedImportEvidence {
            val f=value.fields("formatVersion","locatorId","digest","payload");version(f.getValue("formatVersion"))
            val payload=StrictJson.encode(f.getValue("payload"),limits.bytes)
            val p=StrictJson.decode(payload,limits).fields("context","observation")
            ImportMachineObservation.decode(p.getValue("observation"))
            val result=RetainedImportEvidence(uuid(f.getValue("locatorId")),payload)
            shape(result.digest==digest(f.getValue("digest")))
            return result
        }
    }
}
