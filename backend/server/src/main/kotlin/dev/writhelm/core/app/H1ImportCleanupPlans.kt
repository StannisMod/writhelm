// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.Digest
import java.nio.file.*
import java.util.Base64
import java.util.UUID
import java.nio.ByteBuffer

/** Private immutable native custody, NOT another canonical task/knowledge store.
 * retain is durable create-once: different bytes for one key must refuse. */
internal interface ImportCleanupPlanCustody {
    fun cleanupPlanOriginal(key:String):ByteArray?
    fun retainCleanupPlan(key:String,bytes:ByteArray)
    fun nativeRequestOriginal(enrollment:ImportCleanupEnrollment,intent:UUID):ByteArray? =
        throw ImportFault(ImportProblem.INCOMPLETE)
}
internal fun interface ImportCleanupReceipts { fun cleanupReceiptOriginal(intent:UUID):ByteArray? }
internal fun interface H1ImportCleanupPlanProducer {
    fun prepare(context:ImportEvidenceContext,record:ImportStoreRecord,sourceId:UUID,host:UUID):JsonValue
    fun enrollment(project:UUID,controller:UUID,host:UUID):JsonValue = throw ImportFault(ImportProblem.INCOMPLETE)
    fun requireOwner(context:ImportEvidenceContext,state:ImportState,host:UUID) {
        val e=enrollment(context.projectId,context.owner.controllerId,host)
            .fields("formatVersion","rootBinding","sessionId","generation","sourceRoot")
        importRequire(digest(e.getValue("rootBinding"))==context.rootBinding &&
            e.getValue("sessionId").string()==context.owner.sessionId &&
            e.getValue("generation").string()==context.owner.generation.toString(),ImportProblem.FORBIDDEN)
    }
    fun ownershipPlan(context:ImportEvidenceContext,state:ImportState,controller:UUID,host:UUID):JsonValue =
        throw ImportFault(ImportProblem.INCOMPLETE)
}
internal fun importOwnerTokenKey(context:ImportEvidenceContext,owner:ImportActor=context.owner)="token:"+Digest.of(StrictJson.encode(obj(
    "storeId" to uuid(context.storeId),"projectId" to uuid(context.projectId),"importId" to uuid(context.importId),
    "controllerId" to uuid(owner.controllerId),"sessionId" to str(owner.sessionId),
    "generation" to str(owner.generation.toString()),"rootBinding" to digest(context.rootBinding)))).hex

/** Linux source identity enrollment is an explicit adapter. Native paths do not
 * come from the admission request. No platform fallback or permission repair. */
internal class LinuxImportCleanupSource(
    val project:UUID,val owner:ImportActor,val host:UUID,val binding:Digest,
    private val root:Path,private val recovery:Path,val previousToken:UUID?,
) {
    private val source=ImportSourceAccess(root)
    private fun identity(path:Path):ImportNativeObject {
        importRequire(System.getProperty("os.name")=="Linux",ImportProblem.INCOMPLETE)
        val a=Files.readAttributes(path,"unix:dev,ino",LinkOption.NOFOLLOW_LINKS)
        return ImportNativeObject((a.getValue("dev") as Number).toLong(),(a.getValue("ino") as Number).toLong())
    }
    private val rootObject=identity(root)
    private val recoveryObject=identity(recovery)
    val enrollment=ImportCleanupEnrollment(root,recovery,rootObject,recoveryObject)
    fun sample(s:ImportSource):ImportNativeObject {
        importRequire(root.toRealPath()==root && recovery.toRealPath()==recovery &&
            identity(root)==rootObject && identity(recovery)==recoveryObject,ImportProblem.SOURCE_CHANGED)
        val before=source.read(s.path)
        val objectIdentity=identity(root.resolve(s.path))
        val after=source.read(s.path)
        importRequire(before.digest==s.digest && before.pathIdentity==after.pathIdentity &&
            after.digest==s.digest && identity(root.resolve(s.path))==objectIdentity,ImportProblem.SOURCE_CHANGED)
        return objectIdentity
    }
}

/** Current authorization is owned by H1Application's same-H read. This producer
 * only projects an already published plan and retains physical recovery inputs.
 * A restart reuses exact native bytes; it never samples a missing source again. */
internal class H1ImportCleanupPlans(registrations:Collection<LinuxImportCleanupSource>,
    private val custody:ImportCleanupPlanCustody):H1ImportCleanupPlanProducer {
    private val registrations=registrations.toList()
    init {
        require(this.registrations.size<=4096 &&
            this.registrations.map {listOf(it.project,it.owner,it.host,it.binding)}.distinct().size==this.registrations.size)
    }
    private val limits=JsonLimits(bytes=2*1024*1024,stringBytes=1900000,collection=128,tokens=1024)
    private fun read(key:String)=custody.cleanupPlanOriginal(key)?.let { StrictJson.decode(it,limits) }
    private fun retain(key:String,value:JsonValue) {
        val bytes=StrictJson.encode(value,limits.bytes)
        custody.retainCleanupPlan(key,bytes)
        importRequire(custody.cleanupPlanOriginal(key)?.contentEquals(bytes)==true,ImportProblem.INCOMPLETE)
    }
    private fun b64(bytes:ByteArray)=Base64.getEncoder().encodeToString(bytes)
    private fun intentFields(value:JsonValue):Map<String,JsonValue> {
        val o=value as? JObject ?: refuse(CodecProblem.INVALID_SHAPE)
        return o.fields("projectId","importId","sourceId","tokenKey","device","inode","requestBase64",
            *if("previousToken" in o.entries)arrayOf("previousToken") else emptyArray())
    }
    private fun previous(f:Map<String,JsonValue>)=f["previousToken"]?.let {if(it==JNull)null else uuid(it)}
    private fun actors(state:ImportState)=(state.ownership.map {it.from}+state.owner).distinct()
    private fun records(context:ImportEvidenceContext,state:ImportState,item:ImportCleanup):List<Map<String,JsonValue>> =
        (listOf("intent:"+item.intentId)+actors(state).map {"intent:${item.intentId}:g${it.generation}"}).distinct().mapNotNull { key->
            read(key)?.let(::intentFields)?.also { f->
                importRequire(uuid(f.getValue("projectId"))==state.projectId && uuid(f.getValue("importId"))==state.importId &&
                    uuid(f.getValue("sourceId"))==item.sourceId &&
                    actors(state).any {importOwnerTokenKey(context,it)==f.getValue("tokenKey").string()},ImportProblem.STALE)
            }
        }
    private fun tokenKey(context:ImportEvidenceContext,state:ImportState)=importOwnerTokenKey(context,state.owner)
    override fun prepare(context:ImportEvidenceContext,record:ImportStoreRecord,sourceId:UUID,host:UUID):JsonValue {
        val state=record.state
        importRequire(context.rootBinding==record.sourceRootBinding,ImportProblem.STALE)
        val r=registrations.singleOrNull {it.project==state.projectId && it.owner==state.owner && it.host==host &&
            it.binding==record.sourceRootBinding} ?: throw ImportFault(ImportProblem.FORBIDDEN)
        val source=state.sources[sourceId] ?: throw ImportFault(ImportProblem.INVALID_INPUT)
        val cleanup=state.cleanup[sourceId] ?: throw ImportFault(ImportProblem.INCOMPLETE)
        importRequire(!state.ownershipFrozen && state.phase==ImportPhase.CLEANING && state.consent!=null && state.reconciliation!=null &&
            cleanup.confirmedEvidence==null,ImportProblem.INVALID_PHASE)
        state.validateGraph()
        val tokenKey=tokenKey(context,state)
        val originKey="intent:"+cleanup.intentId
        val origin=read(originKey)
        val key=if(origin==null || intentFields(origin).getValue("tokenKey").string()==tokenKey)originKey
            else "intent:${cleanup.intentId}:g${state.owner.generation}"
        val existing=read(key)
        val tokenRecord=read(tokenKey) ?: run {
            // A retained intent with a missing token original is corruption/loss,
            // not permission to mint a replacement logical generation.
            importRequire(origin==null,ImportProblem.INCOMPLETE)
            val token=UUID.randomUUID()
            val v=obj("token" to uuid(token),"fenceBase64" to str(b64(
                ImportCleanupNativeProtocol.fence(r.enrollment,token,r.previousToken,context))))
            retain(tokenKey,v);v
        }
        val t=tokenRecord.fields("token","fenceBase64")
        val token=uuid(t.getValue("token"));val fence=t.getValue("fenceBase64").string()
        val objectIdentity=if(origin==null)r.sample(source) else {
            val f=intentFields(origin)
            importRequire(uuid(f.getValue("projectId"))==state.projectId && uuid(f.getValue("importId"))==state.importId &&
                uuid(f.getValue("sourceId"))==sourceId &&
                actors(state).any {importOwnerTokenKey(context,it)==f.getValue("tokenKey").string()},ImportProblem.STALE)
            ImportNativeObject(f.getValue("device").string().toLong(),f.getValue("inode").string().toLong())
        }
        val predecessor=if(existing!=null)previous(intentFields(existing)) else if(origin!=null && key!=originKey) {
            val physical=custody.nativeRequestOriginal(r.enrollment,cleanup.intentId)
            if(physical==null)null else {
                val matching=records(context,state,cleanup).mapNotNull { f->
                    val tokenRecord=read(f.getValue("tokenKey").string()) ?: throw ImportFault(ImportProblem.INCOMPLETE)
                    val oldToken=uuid(tokenRecord.fields("token","fenceBase64").getValue("token"))
                    val candidate=ImportCleanupNativeProtocol.effect(r.enrollment,ImportCleanupNativeOperation.APPLY,
                        oldToken,context,state,sourceId,objectIdentity,previous(f))
                    importRequire(b64(candidate)==f.getValue("requestBase64").string(),ImportProblem.STALE)
                    oldToken.takeIf {candidate.copyOfRange(12,candidate.size).contentEquals(physical)}
                }.distinct()
                importRequire(matching.size==1,ImportProblem.INCOMPLETE);matching.single().takeIf {it!=token}
            }
        }else null
        val request=ImportCleanupNativeProtocol.effect(r.enrollment,ImportCleanupNativeOperation.APPLY,
            token,context,state,sourceId,objectIdentity,predecessor)
        // Match the existing native custody profile's bounded base64 representation.
        importRequire(request.size<=1400000,ImportProblem.LIMIT)
        val legacy=obj("projectId" to uuid(state.projectId),"importId" to uuid(state.importId),
            "sourceId" to uuid(sourceId),"tokenKey" to str(tokenKey),
            "device" to str(objectIdentity.device.toString()),"inode" to str(objectIdentity.inode.toString()),
            "requestBase64" to str(b64(request)))
        val value=if(predecessor==null)legacy else JObject(legacy.entries+("previousToken" to uuid(predecessor)))
        if(existing==null)retain(key,value)
        else importRequire(StrictJson.encode(existing,limits.bytes).contentEquals(StrictJson.encode(value,limits.bytes)),ImportProblem.STALE)
        return obj("formatVersion" to num(1),"intentId" to uuid(cleanup.intentId),
            "requestBase64" to str(b64(request)),"fenceBase64" to str(fence))
    }
    /** Read-only verification of a physical effect against its exact private
     * canonical-plan original. Does not sample files, prepare plans or fence writers. */
    fun effect(context:ImportEvidenceContext,state:ImportState,item:ImportCleanup,raw:ByteArray):ImportEffectObservation {
        importRequire(state.cleanup[item.sourceId]==item,ImportProblem.STALE)
        val r=registrations.singleOrNull {it.project==state.projectId && it.owner==state.owner &&
            it.binding==context.rootBinding} ?: throw ImportFault(ImportProblem.FORBIDDEN)
        val receipt=StrictJson.decode(raw,JsonLimits(bytes=4096,stringBytes=1024,collection=16,tokens=64))
            .fields("formatVersion","profile","status","effectId","leaseToken","contextDigest","rootDevice","rootInode")
        val p=records(context,state,item).singleOrNull { f->
            val t=(read(f.getValue("tokenKey").string()) ?: throw ImportFault(ImportProblem.INCOMPLETE)).fields("token","fenceBase64")
            uuid(t.getValue("token")).toString().replace("-","")==receipt.getValue("leaseToken").string()
        } ?: throw ImportFault(ImportProblem.INCOMPLETE)
        val tokenKey=p.getValue("tokenKey").string()
        val t=(read(tokenKey) ?: throw ImportFault(ImportProblem.INCOMPLETE)).fields("token","fenceBase64")
        val request=ImportCleanupNativeProtocol.effect(r.enrollment,ImportCleanupNativeOperation.OBSERVE,
            uuid(t.getValue("token")),context,state,item.sourceId,
            ImportNativeObject(p.getValue("device").string().toLong(),p.getValue("inode").string().toLong()),previous(p))
        ByteBuffer.wrap(request).putInt(8,2)
        importRequire(b64(request)==p.getValue("requestBase64").string(),ImportProblem.STALE)
        val b=ByteBuffer.wrap(request);b.position(12)
        repeat(2){val n=b.int;b.position(b.position()+n)}
        val dev=java.lang.Long.toUnsignedString(b.long);val ino=java.lang.Long.toUnsignedString(b.long)
        b.position(b.position()+16)
        fun hex(n:Int)=ByteArray(n).also { b.get(it) }.joinToString("") { "%02x".format(it.toInt() and 255) }
        val token=hex(16);b.position(b.position()+16)
        val effect=hex(16);val nativeContext=hex(32)
        val f=StrictJson.decode(raw,JsonLimits(bytes=4096,stringBytes=1024,collection=16,tokens=64))
            .fields("formatVersion","profile","status","effectId","leaseToken","contextDigest","rootDevice","rootInode")
        importRequire(f.getValue("formatVersion")==num(1) && f.getValue("profile").string()==ImportCleanupNativeProtocol.PROFILE &&
            f.getValue("status").string()=="AFTER" && f.getValue("effectId").string()==effect &&
            f.getValue("leaseToken").string()==token && f.getValue("contextDigest").string()==nativeContext &&
            f.getValue("rootDevice").string()==dev && f.getValue("rootInode").string()==ino,ImportProblem.INCOMPLETE)
        return ImportEffectObservation(item.sourceId,item.intentId,item.before,item.after,Digest.of(raw))
    }
}
