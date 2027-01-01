// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.store.*
import java.nio.file.*
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.nio.channels.FileChannel
import java.nio.ByteBuffer
import java.nio.file.attribute.PosixFilePermissions
import java.util.Base64

/** Linux same-machine installation adapter. Enrollment comes only from the
 * observed top-level chat binding, never an import command's path/session claims.
 * Cold audit reads protected originals locally before native HTTP is listening. */
internal class InstalledImportRuntime(private val root:Path):H1ImportEvidence,H1ImportCleanupPlanProducer {
    private val enrollment=LinuxConnectedCustody(root)
    private val peers=ConcurrentHashMap<UUID,HttpConnectedNativeControl>()
    private val limits=JsonLimits(bytes=16384,stringBytes=8192,collection=32,tokens=256)
    fun resources(project:UUID)=root.parent.resolve("import-resources").resolve(project.toString())
    private fun privateDirectory(directory:Path) {
        val uid=Files.getAttribute(Path.of("/proc/self"),"unix:uid")
        require((Files.getAttribute(directory,"unix:mode",LinkOption.NOFOLLOW_LINKS) as Number).toInt() and 0x3f==0 &&
            Files.getAttribute(directory,"unix:uid",LinkOption.NOFOLLOW_LINKS)==uid)
        var parent:Path?=directory
        while(parent!=null) {
            val a=Files.readAttributes(parent,"unix:uid,mode",LinkOption.NOFOLLOW_LINKS)
            val mode=(a.getValue("mode") as Number).toInt();val owner=a.getValue("uid")
            require(Files.isDirectory(parent,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(parent) &&
                (owner==uid || owner==0) && (mode and 0x12==0 || owner==0 && mode and 0x200!=0))
            parent=parent.parent
        }
    }
    private fun readProtected(file:Path,maximum:Int):ByteArray? {
        if(!Files.exists(file,LinkOption.NOFOLLOW_LINKS))return null
        privateDirectory(file.parent)
        val uid=Files.getAttribute(Path.of("/proc/self"),"unix:uid")
        val a=Files.readAttributes(file,"unix:uid,mode,nlink,size,ino",LinkOption.NOFOLLOW_LINKS)
        require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(file) &&
            a.getValue("uid")==uid && (a.getValue("mode") as Number).toInt() and 0x3f==0 &&
            (a.getValue("nlink") as Number).toInt()==1 && (a.getValue("size") as Number).toLong()<=maximum)
        val bytes=Files.newInputStream(file,LinkOption.NOFOLLOW_LINKS).use { it.readNBytes(maximum+1) }
        val after=Files.readAttributes(file,"unix:uid,mode,nlink,size,ino",LinkOption.NOFOLLOW_LINKS)
        require(a==after && bytes.size<=maximum && file.toRealPath()==file)
        return bytes
    }
    /** Same immutable native custody layout/OS mutex as the TS adapter. Metadata
     * retention is available before a replacement native host starts; it neither
     * observes a physical effect nor grants writer authority. Unknown leftovers hold. */
    private fun retainNative(directory:Path,kind:String,key:String,bytes:ByteArray) {
        require(bytes.size<=2*1024*1024 && kind.matches(Regex("[a-z][a-z-]{0,31}")))
        LinuxConnectedCustody(directory);privateDirectory(directory)
        val lock=directory.resolve(".native-write-lock")
        try{Files.createDirectory(lock,PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))}
        catch(_:FileAlreadyExistsException){
            // OS-mutex parity with the TS adapter (native-runtime-custody.ts write): the TS side turns the
            // same .native-write-lock mkdir conflict into its clean unavailable() hold, while an unhandled
            // FileAlreadyExistsException would crash the import lane with an untyped error — including the
            // permanent wedge a crashed holder's leftover lock causes (power-cut precedent 2026-12-24).
            // Unknown leftovers hold: no adoption (a mutex, not a level), no stale-lock repair, no retry.
            fail(StoreProblem.UNAVAILABLE)
        }
        try {
            val target=directory.resolve("$kind-${Digest.of(key.toByteArray()).hex}.json")
            val old=readProtected(target,2*1024*1024)
            if(old!=null){require(old.contentEquals(bytes));return}
            var total=0L;var count=0
            Files.list(directory).use { list->list.forEach { p->
                if(p!=lock){
                    require(p.fileName.toString().matches(Regex("[a-z][a-z-]{0,31}-[0-9a-f]{64}\\.json")))
                    total+=checkNotNull(readProtected(p,2*1024*1024)).size;count++
                }
            }}
            require(count<1024 && total+bytes.size<=64L*1024*1024)
            val staged=directory.resolve(".${target.fileName}.staged")
            FileChannel.open(staged,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use { c->
                val buffer=ByteBuffer.wrap(bytes);while(buffer.hasRemaining())c.write(buffer);c.force(true)
            }
            Files.createLink(target,staged);Files.delete(staged)
            FileChannel.open(directory,StandardOpenOption.READ).use {it.force(true)}
            require(readProtected(target,2*1024*1024)?.contentEquals(bytes)==true)
        }finally{Files.delete(lock)}
    }
    private fun record(controller:UUID):Pair<Map<String,JsonValue>,ByteArray> {
        val raw=readProtected(root.resolve("$controller.dispatch"),16384) ?: throw ImportFault(ImportProblem.INCOMPLETE)
        val p=StrictJson.decode(raw,limits).fields("projectId","controllerId","sessionId","hostId","generation",
            "sourceRoot","rootIdentity","rootBinding","recoveryRoot","nativeRoot")
        importRequire(uuid(p.getValue("controllerId"))==controller,ImportProblem.FORBIDDEN)
        return p to raw
    }
    fun enroll(binding:LinuxTestClientEnrollment.Controller,host:UUID,operational:Path,native:HttpConnectedNativeControl,
        shared:Path?=null) {
        val session=binding.nativeSessionId ?: return // legacy/test binding cannot invent a chat
        val source=ImportSourceAccess(binding.workRoot)
        val recovery=shared?.resolve("recovery") ?: operational.resolve("import-recovery")
        LinuxConnectedCustody(recovery)
        val rootIdentity=source.rootIdentity()
        val subject=obj("projectId" to uuid(binding.projectId),"controllerId" to uuid(binding.controllerId),
            "sessionId" to str(session),"hostId" to uuid(host),"generation" to str("0"),
            "sourceRoot" to str(binding.workRoot.toString()),"rootIdentity" to digest(rootIdentity))
        val rootBinding=Digest.of(StrictJson.encode(subject))
        val bytes=StrictJson.encode(JObject(subject.entries+mapOf(
            "rootBinding" to digest(rootBinding),"recoveryRoot" to str(recovery.toString()),
            "nativeRoot" to str((shared?.resolve("originals") ?: operational.resolve("native")).toString()))))
        enrollment.retain(binding.controllerId,"dispatch",bytes)
        peers[binding.controllerId]=native
    }
    fun remove(controller:UUID){peers.remove(controller)}
    override fun enrollment(project:UUID,controller:UUID,host:UUID):JsonValue {
        val (p,_)=record(controller)
        importRequire(uuid(p.getValue("projectId"))==project && uuid(p.getValue("hostId"))==host,ImportProblem.FORBIDDEN)
        val source=ImportSourceAccess(Path.of(p.getValue("sourceRoot").string()))
        importRequire(source.rootIdentity()==digest(p.getValue("rootIdentity")),ImportProblem.SOURCE_CHANGED)
        return obj("formatVersion" to num(1),"rootBinding" to p.getValue("rootBinding"),
            "sessionId" to p.getValue("sessionId"),"generation" to p.getValue("generation"),
            "sourceRoot" to p.getValue("sourceRoot"))
    }
    private inner class Custody(private val controller:UUID,private val nativeRoot:Path):
        ImportObservationCustody,ImportCleanupPlanCustody,ImportCleanupReceipts,ImportGitCheckpoints,ImportOwnershipFences {
        private fun read(kind:String,key:String)=readProtected(nativeRoot.resolve(
            "$kind-${Digest.of(key.toByteArray()).hex}.json"),2*1024*1024)
        private fun peer()=peers[controller] ?: fail(StoreProblem.UNAVAILABLE)
        override fun retain(locatorId:UUID,bytes:ByteArray)=retainNative(nativeRoot,"import-observation",locatorId.toString(),bytes)
        override fun original(locatorId:UUID)=read("import-observation",locatorId.toString())
        override fun cleanupPlanOriginal(key:String)=read("import-cleanup-plan",key)
        override fun retainCleanupPlan(key:String,bytes:ByteArray)=retainNative(nativeRoot,"import-cleanup-plan",key,bytes)
        override fun nativeRequestOriginal(enrollment:ImportCleanupEnrollment,intent:UUID):ByteArray? {
            val scope=enrollment.custody.resolve(java.lang.Long.toUnsignedString(enrollment.rootObject.device,16)+"-"+
                java.lang.Long.toUnsignedString(enrollment.rootObject.inode,16)).resolve(intent.toString().replace("-",""))
            importRequire(!Files.exists(scope.resolve("request.pending"),LinkOption.NOFOLLOW_LINKS),ImportProblem.INCOMPLETE)
            return readProtected(scope.resolve("request"),2*1024*1024)
        }
        override fun cleanupReceiptOriginal(intent:UUID)=read("import-cleanup-receipt",intent.toString())
        override fun current(importId:UUID,cleanupPlan:Digest):ImportGitObservation? {
            val proof=peer().importGitProof(importId,cleanupPlan)
            if(proof==JNull)return null
            val raw=proof.string().toByteArray(Charsets.UTF_8)
            val f=StrictJson.decode(raw).fields("kind","cleanupPlan","repositoryId","base","commit","tree")
            importRequire(digest(f.getValue("cleanupPlan"))==cleanupPlan,ImportProblem.STALE)
            fun oid(name:String):GitOid?=f.getValue(name).let { v ->
                if(v==JNull)null else {val o=v.fields("algorithm","hex");GitOid(o.getValue("algorithm").string(),o.getValue("hex").string())}
            }
            return ImportGitObservation(f.getValue("kind").string(),cleanupPlan,
                f.getValue("repositoryId").let {if(it==JNull)null else uuid(it)},oid("base"),oid("commit"),oid("tree"))
        }
        override fun currentFence(context:ImportEvidenceContext,state:ImportState):ImportFenceObservation? {
            val transfer=state.ownership.lastOrNull() ?: return null
            if(!state.ownershipFrozen)return null
            // A terminal native Git record is a writer-closure proof, not a
            // successful checkpoint. Crashed/unknown writers keep handoff held.
            Files.list(nativeRoot).use { files->files.filter {it.fileName.toString().startsWith("import-git-attempt-")}.forEach { file->
                val p=StrictJson.decode(checkNotNull(readProtected(file,2*1024*1024)),
                    JsonLimits(bytes=2*1024*1024,stringBytes=8192,collection=32768,tokens=100000)) as JObject
                if(p.entries["importId"]==uuid(state.importId)) {
                    val key=state.importId.toString()+":"+p.entries.getValue("cleanupPlan").string()
                    require(file.fileName.toString()=="import-git-attempt-${Digest.of(key.toByteArray()).hex}.json")
                    if(read("import-git-receipt",key)==null){
                        val closed=read("import-git-closed",key) ?: throw ImportFault(ImportProblem.INCOMPLETE)
                        val c=StrictJson.decode(closed).fields("key","writerClosed")
                        importRequire(c.getValue("key").string()==key && c.getValue("writerClosed")==JBoolean(true),ImportProblem.INCOMPLETE)
                    }
                }
            }}
            val recipe=ownershipRecipe(context,state,this)
            val row=record(context.owner.controllerId).first
            val enrollment=sourceRegistration(context,state).enrollment
            val scope=Path.of(row.getValue("recoveryRoot").string()).resolve(
                java.lang.Long.toUnsignedString(enrollment.rootObject.device,16)+"-"+
                    java.lang.Long.toUnsignedString(enrollment.rootObject.inode,16))
            val token=uuid(recipe.getValue("token"))
            val rawToken=java.nio.ByteBuffer.allocate(16).putLong(token.mostSignificantBits).putLong(token.leastSignificantBits).array()
            val actual=readProtected(scope.resolve("fence"),16) ?: return null
            if(!actual.contentEquals(rawToken) || Files.exists(scope.resolve("fence.pending"),LinkOption.NOFOLLOW_LINKS))return null
            val hex=rawToken.joinToString("") {"%02x".format(it.toInt() and 255)}
            val original=readProtected(scope.resolve("token-$hex"),32768) ?: return null
            val request=ownershipRequests(context,state,recipe).singleOrNull { it.copyOfRange(12,it.size).contentEquals(original) } ?: return null
            retainCleanupPlan(importOwnerTokenKey(context,transfer.target),StrictJson.encode(obj("token" to uuid(token),
                "fenceBase64" to str(Base64.getEncoder().encodeToString(request)))))
            return ImportFenceObservation(transfer.target.generation,Digest.of(request))
        }
    }
    private fun sourceRegistration(context:ImportEvidenceContext,state:ImportState?):LinuxImportCleanupSource {
        val (p,raw)=record(context.owner.controllerId)
        importRequire(uuid(p.getValue("projectId"))==context.projectId && p.getValue("sessionId").string()==context.owner.sessionId,ImportProblem.FORBIDDEN)
        if(p.getValue("generation").string()!=context.owner.generation.toString() || digest(p.getValue("rootBinding"))!=context.rootBinding){
            val history=state?.ownership?.takeWhile {it.fence!=null}.orEmpty()
            importRequire(state?.owner==context.owner && history.lastOrNull()?.target==context.owner &&
                history.last().host==uuid(p.getValue("hostId")),ImportProblem.FORBIDDEN)
            val origin=record(history.first().from.controllerId).first
            importRequire(origin.getValue("rootBinding")==digest(context.rootBinding) &&
                origin.getValue("sessionId").string()==history.first().from.sessionId &&
                listOf("sourceRoot","rootIdentity","nativeRoot","recoveryRoot").all {origin[it]==p[it]},ImportProblem.FORBIDDEN)
        }
        val source=ImportSourceAccess(Path.of(p.getValue("sourceRoot").string()))
        importRequire(source.rootIdentity()==digest(p.getValue("rootIdentity")),ImportProblem.SOURCE_CHANGED)
        return LinuxImportCleanupSource(context.projectId,context.owner,uuid(p.getValue("hostId")),context.rootBinding,
            Path.of(p.getValue("sourceRoot").string()),Path.of(p.getValue("recoveryRoot").string()),null)
    }
    private fun selected(context:ImportEvidenceContext,state:ImportState?):Triple<ReadOnlyImportEvidence,H1ImportCleanupPlans,Custody> {
        val (p,raw)=record(context.owner.controllerId)
        val registration=sourceRegistration(context,state)
        val source=ImportSourceAccess(Path.of(p.getValue("sourceRoot").string()))
        val custody=Custody(context.owner.controllerId,Path.of(p.getValue("nativeRoot").string()))
        val plans=H1ImportCleanupPlans(listOf(registration),custody)
        return Triple(ReadOnlyImportEvidence(listOf(RegisteredImportSource(context.projectId,context.owner,
            context.rootBinding,Digest.of(raw),source)),custody),plans,custody)
    }
    override fun observe(context:ImportEvidenceContext,state:ImportState?,command:ImportCommand?):RetainedImportEvidence {
        val (source,plans,custody)=selected(context,state)
        return CooperativeImportEvidence(source,plans,custody,custody,custody,custody).observe(context,state,command)
    }
    override fun original(context:ImportEvidenceContext,locatorId:UUID):ByteArray? {
        val (p,_)=record(context.owner.controllerId)
        // No live source/native access during historical audit, including after
        // session/OS restart. Original itself verifies exact logical context.
        return Custody(context.owner.controllerId,Path.of(p.getValue("nativeRoot").string())).original(locatorId)
    }
    override fun prepare(context:ImportEvidenceContext,record:ImportStoreRecord,sourceId:UUID,host:UUID):JsonValue =
        selected(context,record.state).second.prepare(context,record,sourceId,host)
    override fun requireOwner(context:ImportEvidenceContext,state:ImportState,host:UUID) {
        sourceRegistration(context,state)
        importRequire(uuid(record(context.owner.controllerId).first.getValue("hostId"))==host,ImportProblem.FORBIDDEN)
    }
    private val ownershipLimits=JsonLimits(bytes=65536,stringBytes=32768,collection=128,tokens=1024)
    private fun ownershipRecipe(context:ImportEvidenceContext,state:ImportState,custody:Custody):Map<String,JsonValue> {
        val transfer=state.ownership.lastOrNull() ?: throw ImportFault(ImportProblem.INVALID_PHASE)
        val raw=custody.cleanupPlanOriginal("ownership:"+transfer.id) ?: throw ImportFault(ImportProblem.INCOMPLETE)
        val recipe=StrictJson.decode(raw,ownershipLimits).fields("context","token","previous")
        val c=ImportEvidenceContext.decode(recipe.getValue("context"))
        importRequire(c.storeId==context.storeId && c.projectId==state.projectId && c.importId==state.importId &&
            c.owner==transfer.target && c.rootBinding==context.rootBinding && c.basisVersion==state.version &&
            c.requestKey==transfer.id && c.operation=="native-ownership-fence" && c.fingerprint==ownershipSubject(transfer),ImportProblem.STALE)
        return recipe
    }
    private fun ownershipRequests(context:ImportEvidenceContext,state:ImportState,recipe:Map<String,JsonValue>):List<ByteArray> {
        val enrollment=sourceRegistration(context,state).enrollment
        val c=ImportEvidenceContext.decode(recipe.getValue("context"))
        val token=uuid(recipe.getValue("token"))
        val previous=recipe.getValue("previous").let {if(it==JNull)null else uuid(it)}
        return (listOf<UUID?>(null)+listOfNotNull(previous)).distinct().map {
            ImportCleanupNativeProtocol.fence(enrollment,token,it,c)
        }
    }
    override fun ownershipPlan(context:ImportEvidenceContext,state:ImportState,controller:UUID,host:UUID):JsonValue {
        val transfer=state.ownership.lastOrNull() ?: throw ImportFault(ImportProblem.INVALID_PHASE)
        importRequire(state.ownershipFrozen && transfer.target.controllerId==controller && transfer.host==host,ImportProblem.FORBIDDEN)
        sourceRegistration(context,state)
        val from=record(state.owner.controllerId).first;val target=record(controller).first
        importRequire(uuid(target.getValue("projectId"))==context.projectId && uuid(target.getValue("hostId"))==host &&
            target.getValue("sessionId").string()==transfer.target.sessionId &&
            listOf("sourceRoot","rootIdentity","nativeRoot","recoveryRoot").all {from[it]==target[it]},ImportProblem.FORBIDDEN)
        val custody=Custody(controller,Path.of(target.getValue("nativeRoot").string()))
        if(custody.cleanupPlanOriginal("ownership:"+transfer.id)==null){
            val previous=custody.cleanupPlanOriginal(importOwnerTokenKey(context))?.let {
                uuid(StrictJson.decode(it).fields("token","fenceBase64").getValue("token"))
            }
            custody.retainCleanupPlan("ownership:"+transfer.id,StrictJson.encode(obj(
                "context" to context.copy(owner=transfer.target).json(),"token" to uuid(UUID.randomUUID()),
                "previous" to (previous?.let(::uuid) ?: JNull))))
        }
        val recipe=ownershipRecipe(context,state,custody)
        return obj("formatVersion" to num(1),"importId" to uuid(state.importId),"transferId" to uuid(transfer.id),
            "requests" to JArray(ownershipRequests(context,state,recipe).map {str(Base64.getEncoder().encodeToString(it))}))
    }
}
