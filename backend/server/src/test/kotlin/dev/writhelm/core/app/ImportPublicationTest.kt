// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.auth.*
import dev.writhelm.core.auth2.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.importing.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.store.*
import dev.writhelm.core.work.*
import java.nio.file.Path
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

/** Real Git publisher and real AUTH. Filesystem/native facts here are explicitly synthetic. */
class ImportPublicationTest {
    private fun hash(s:String)=Digest.of(s.toByteArray())
    private val operation=id(300)
    private val rootBinding=hash("synthetic source-root registration")
    private class Evidence : SyntheticImportEvidence() {
        var historicalRoots=true
        var historyCalls=0
        override fun original(context:ImportEvidenceContext,locatorId:UUID):ByteArray? {
            historyCalls++
            return if(historicalRoots)super.original(context,locatorId)else null
        }
    }
    private fun options(evidence:H1ImportEvidence?=null,model:Int=2,publication:PublicationDriver=PublicationDriver.Native)=H1Options(
        H1RuntimeFacts { _,_ -> error("No ordinary execution in import publication tests") },
        AppOptions(admission=AdmissionPolicy(formatVersion=2),publication=publication),
        workModelVersion=model,importEvidence=evidence)
    private fun initialize(path:Path,f:JointFixture,evidence:H1ImportEvidence?=null):H1Application =
        H1Application.initialize(path,storeId,H1Genesis(f.base.core,f.base.authority.records(),f.base.work),options(evidence))
    private fun wrapper(request:Int,op:String,payload:JsonValue)=StrictJson.encode(obj(
        "formatVersion" to num(3),"requestKey" to uuid(id(request)),"projectId" to uuid(project),
        "operation" to str(op),"payload" to payload))
    private fun open(request:Int=301)=wrapper(request,ImportPublicationCatalog.OPEN,obj(
        "importId" to uuid(operation),"controllerId" to uuid(id(60)),"sessionId" to str("ses_import_fixture"),
        "sourceRootBinding" to digest(rootBinding)))
    private fun transition(request:Int,version:Long,payload:ImportPayload):ByteArray {
        val c=ImportCommand(project,operation,id(request),version,0,payload)
        return wrapper(request,"import_"+ImportCommandCodec.tag(payload),
            obj("command" to StrictJson.decode(ImportCommandCodec.encode(c),JsonLimits(bytes=2*1024*1024,stringBytes=1536*1024))))
    }
    private fun state(app:H1Application):ImportState {
        val result=app.readImport(ownerToken,project,operation) as JObject
        return ImportCodec.decode(StrictJson.encode(result.entries.getValue("state"),16*1024*1024))
    }
    private fun success(result:CommandResult):CommandResult.Settled =
        assertIs<CommandResult.Settled>(result).also { assertIs<LogicalOutcome.Success>(it.receipt.outcome) }

    @Test fun `D30 importer records shared no-task continuation without opening ordinary work and cold audit retains progress`() {
        val path=directory();val f=JointFixture();val evidence=Evidence()
        val locator=id(350);val digest=hash("synthetic original source cut")
        val source=WNativeSourceBasis(f.intended.nativeHostId,"ses_import_fixture",1,digest,digest,locator,emptyList(),emptyList())
        val content=Utf8Content.fromText("Inspected source; result reported, not verified")
        val ref=WorkBodyReference(content.digest,content.sizeBytes)
        val entry=WMemoryEntry(id(351),"reported",ref,emptyList(),emptyList(),"No physical check claimed",emptyList())
        val data=WControllerContinuations(f.profile,null,source,emptyList(),
            listOf(WControllerContinuationsEntriesItem(emptyList(),entry)),emptyList(),emptyList(),ref,
            2,WControllerProgress(listOf(0),listOf(0),listOf("Resolve remaining scope question")))
        val key=WorkKey.ControllerContinuation(project,f.controller,id(352))
        val input=WorkCodec().encodeCommand(WorkCommand(id(353),project,CRecordControllerContinuationOperation(
            CRecordControllerContinuation(key,data,listOf(CRecordControllerContinuationBodiesItem(content.digest,content.text()))))))
        var captures=0
        val runtime=H1RuntimeFacts { state,_ ->
            captures++
            H1ObservedFacts(state.basis,f.runtimeFacts.copy(sourceCuts=mapOf(locator to
                WorkRetainedCut(source.nativeHostId,source.nativeSessionId,digest,digest,emptyList()))),
                setOf(state.work.getValue(project).reference(WorkFamily.PROFILES,f.profile)))
        }
        val settings=H1Options(runtime,AppOptions(admission=AdmissionPolicy(formatVersion=2)),importEvidence=evidence)
        val profileOnly=WorkState.restore(project,listOf(f.base.work.getValue(project).record(WorkFamily.PROFILES,f.profile)),emptyList())
        val noTaskBase=H1BoundState.checked(storeId,f.base.basis,f.base.core,f.base.authority.records(),mapOf(project to profileOnly))
        val basis=NativeControllerContext.basis(noTaskBase,project,f.controller,f.profile)
        assertTrue(basis.frontier.isEmpty());assertTrue(basis.obligations.isEmpty())
        assertFalse(basis.packet.contains("exactTaskContracts"))
        H1Application.initialize(path,storeId,H1Genesis(f.base.core,f.base.authority.records(),mapOf(project to profileOnly)),settings).use { app ->
            success(app.execute(ownerToken,open()))
            assertSame(CommandResult.Denied,app.execute(plannerToken,input),"Consent is not bypassed by continuation")
            assertEquals(0,captures)
            success(app.execute(ownerToken,transition(302,0,ImportPayload.Begin(hash("consent")))))
            success(app.execute(plannerToken,input))
            assertTrue(success(app.execute(plannerToken,input)).commandReplayed)
            assertSame(CommandResult.Denied,app.execute(ownerToken,input),"A project owner is not the bound chat controller")
            assertSame(CommandResult.Denied,app.execute(plannerToken,f.codec.encodeCommand(f.reserveCommand())))
            assertEquals(ImportPhase.RECONSTRUCTING,state(app).phase)
        }
        H1Application.open(path,storeId,settings).use { app ->
            assertTrue(success(app.execute(plannerToken,input)).commandReplayed)
            assertEquals(ImportPhase.RECONSTRUCTING,state(app).phase)
            success(app.execute(ownerToken,transition(354,state(app).version,
                ImportPayload.FreezeOwnership(id(355),ImportActor(f.controller,"ses_new_import_owner",1),f.intended.nativeHostId))))
            assertSame(CommandResult.Denied,app.execute(plannerToken,input),
                "Frozen original owner cannot use continuation or disclose an old reply")
        }
    }

    @Test fun `legacy store migrates by one exact receipt and preserves old state through cold audit`() {
        val path=directory();val f=JointFixture();val evidence=Evidence()
        var original:GitOid?=null
        initialize(path,f).use { app -> original=app.inspectAccess(ownerToken).basis }
        H1Application.open(path,storeId,options(evidence)).use { app ->
            assertEquals(original,app.inspectAccess(ownerToken).basis)
            val activate=wrapper(310,ImportPublicationCatalog.ACTIVATE,obj())
            assertSame(CommandResult.Denied,app.execute(plannerToken,activate))
            val migrated=success(app.execute(ownerToken,activate))
            assertEquals(setOf("store.json","imports/format.json"),migrated.receipt.writes.map { it.path }.toSet())
            assertTrue(success(app.execute(ownerToken,activate)).commandReplayed)
            success(app.execute(ownerToken,open()))
            assertEquals(ImportPhase.AWAITING_CONSENT,state(app).phase)
            val begin=transition(302,0,ImportPayload.Begin(hash("exact owner consent receipt")))
            assertSame(CommandResult.Denied,app.execute(plannerToken,begin))
            success(app.execute(ownerToken,begin))
            assertEquals(ImportPhase.RECONSTRUCTING,state(app).phase)
        }
        evidence.historyCalls=0
        H1Application.open(path,storeId,options(evidence)).use { app ->
            assertEquals(ImportPhase.RECONSTRUCTING,state(app).phase)
            assertEquals("X0\n",app.readClause(ownerToken,revision(90).x()).located.content.text())
        }
        assertTrue(evidence.historyCalls>0,"Cold audit must reconstruct original import authorization/facts")
        assertEquals(StoreProblem.UNSUPPORTED,assertFailsWith<StoreFault> {
            H1Application.open(path,storeId,options()).close()
        }.problem,"An old profile must not silently consume the new namespace")
    }

    @Test fun `source command has durable receipt replay conflict detection and protected restored inputs`() {
        val path=directory();val f=JointFixture();val evidence=Evidence()
        val source=ImportSource(id(320),"custom/rule.md",ImportSourceKind.AGENT_FILE,
            "X0\n".toByteArray(),listOf(ImportRange(0,3)))
        val input=transition(303,1,ImportPayload.Source(source))
        initialize(path,f,evidence).use { app ->
            success(app.execute(ownerToken,open()))
            success(app.execute(ownerToken,transition(302,0,ImportPayload.Begin(hash("consent")))))
            val produced=success(app.execute(plannerToken,input))
            assertEquals(1,produced.receipt.writes.size)
            assertEquals("imports",produced.receipt.writes.single().record.namespace)
            assertTrue(success(app.execute(plannerToken,input)).commandReplayed)
            val changed=ImportSource(source.id,source.path,source.kind,"Y0\n".toByteArray(),source.ranges)
            assertSame(CommandResult.IdentityConflict,app.execute(plannerToken,transition(303,1,ImportPayload.Source(changed))))
            assertSame(CommandResult.Denied,app.execute(readerToken,transition(304,2,ImportPayload.Survey(
                ImportSurvey(listOf(""),mapOf(source.id to source.digest),emptyMap(),emptyList())))))
            assertContentEquals(source.bytes(),state(app).sources.getValue(source.id).bytes())
            val revoke=AuthCommandCodec().encode(AuthCommand(id(330),project,AuthPayload.RevokeCredential(plannerKey,0)))
            success(app.execute(ownerToken,revoke))
            assertSame(CommandResult.Denied,app.execute(plannerToken,input),"Revoked credential cannot disclose an old receipt")
        }
        H1Application.open(path,storeId,options(evidence)).use { app ->
            assertContentEquals(source.bytes(),state(app).sources.getValue(source.id).bytes())
            assertSame(CommandResult.Denied,app.execute(plannerToken,input))
        }
    }

    @Test fun `durable domain refusal neither advances state nor becomes an executable input`() {
        val path=directory();val f=JointFixture();val evidence=Evidence()
        initialize(path,f,evidence).use { app ->
            success(app.execute(ownerToken,open()))
            val source=ImportSource(id(320),"AGENTS.md",ImportSourceKind.AGENT_FILE,
                "X0\n".toByteArray(),listOf(ImportRange(0,3)))
            val premature=transition(303,0,ImportPayload.Source(source))
            val rejected=assertIs<CommandResult.Settled>(app.execute(plannerToken,premature))
            assertEquals("INVALID_PHASE",assertIs<LogicalOutcome.Rejected>(rejected.receipt.outcome).code)
            assertTrue(rejected.receipt.writes.isEmpty())
            assertEquals(0,state(app).version)
            assertTrue(assertIs<CommandResult.Settled>(app.execute(plannerToken,premature)).commandReplayed)
        }
        H1Application.open(path,storeId,options(evidence)).use { app ->
            assertTrue(state(app).sources.isEmpty())
            assertEquals(ImportPhase.AWAITING_CONSENT,state(app).phase)
        }
    }

    @Test fun `cold audit refuses when retained original root provenance cannot be verified`() {
        val path=directory();val f=JointFixture();val evidence=Evidence()
        initialize(path,f,evidence).use { app -> success(app.execute(ownerToken,open())) }
        evidence.historicalRoots=false
        assertEquals(StoreProblem.INTEGRITY,assertFailsWith<StoreFault> {
            H1Application.open(path,storeId,options(evidence)).close()
        }.problem)
    }

    @Test fun `original H boundary rejects forged credential attribution and a different successor owner`() {
        val fixture=JointFixture()
        RuntimeOwner.acquire(directory()).use { runtime ->
            val git=NativeGit(runtime);git.qualify();git.initialize()
            fun stored(files:Map<String,ByteArray>,parent:GitOid?):StoreSnapshot {
                class Node { val directories=sortedMapOf<String,Node>();val files=sortedMapOf<String,GitOid>() }
                val root=Node()
                val entries=files.mapValues { git.blob(it.value) }
                entries.forEach { (path,oid) ->
                    val parts=path.split('/');var node=root
                    parts.dropLast(1).forEach { node=node.directories.getOrPut(it) { Node() } }
                    node.files[parts.last()]=oid
                }
                fun tree(node:Node):GitOid {
                    val lines=node.files.map { (name,oid)-> name to "100644 blob ${oid.hex}\t$name\u0000" }+
                        node.directories.map { (name,child)-> "$name/" to "040000 tree ${tree(child).hex}\t$name\u0000" }
                    return git.oid(git.call(listOf("mktree","-z"),
                        lines.sortedBy { it.first }.joinToString("") { it.second }.toByteArray()).checked())
                }
                return StoreSnapshot(git.commit(tree(root),parent),entries,git)
            }
            val files=linkedMapOf<String,ByteArray>()
            CoreSnapshotCodec().export(fixture.base.core) { files[it.path]=it.bytes() }
            dev.writhelm.core.auth2.Auth2SnapshotCodec().export(fixture.base.authority).forEach { files[it.first]=it.second }
            files["work/format.json"]=StrictJson.encode(obj("formatVersion" to num(1),"modelVersion" to num(2)))
            files["imports/format.json"]=StrictJson.encode(obj("formatVersion" to num(1)))
            fixture.base.work.values.forEach { work ->
                work.records.values.forEach { files[dev.writhelm.core.work.identityCodec.recordPath(it.identity)]=
                    dev.writhelm.core.work.WorkCodec().encodeRecord(it,true) }
                work.bodies.values.forEach { files["work/bodies/${it.digest.hex.take(2)}/${it.digest.hex}.txt"]=it.bytes() }
            }
            val parent=stored(files,null)
            val base=H1SnapshotCache(storeId).load(parent)
            val engine=H1Imports(storeId,Evidence(),AppLimits())
            val bindings=H1PublicationBindings(ImportStoreWire::canonicalize,
                { _,_->error("not a current admission test") },{ _,_->error("not a write-footprint callback test") },
                { _,_,_->error("not a record callback test") },{ _,_,_->error("not a preflight test") },
                { _,_,_->error("direct boundary under test") })
            val command=StoreCommand.decodeH1(open(),bindings)
            val evaluation=engine.evaluate(base,parent,command,ownerKey).evaluation
            val change=evaluation.changes.single()
            val descriptor=WriteDescriptor(change.key,null,sha(change.bytes()!!))
            fun receipt(principal:UUID,key:UUID,outcome:LogicalOutcome=evaluation.outcome,write:WriteDescriptor=descriptor)=
                Receipt(storeId,dev.writhelm.core.store.CommandIdentity(principal,project,command.operation,command.requestKey),3,
                    command.fingerprint,parent.oid,key,outcome,listOf(write),3)
            val original=receipt(owner,ownerKey)
            val afterFiles=files+(change.key.path to change.bytes()!!)+(original.path to JournalCodec.encode(original))
            val candidate=stored(afterFiles,parent.oid)
            engine.validateBoundary(base,parent,candidate,original,bindings)
            val forged=receipt(planner,plannerKey)
            val foreign=stored(afterFiles-original.path+(forged.path to JournalCodec.encode(forged)),parent.oid)
            assertEquals(StoreProblem.INTEGRITY,assertFailsWith<StoreFault> {
                engine.validateBoundary(base,parent,foreign,forged,bindings)
            }.problem)
            val tampered=ImportStoreRecord(ImportState.open(project,operation,ImportActor(id(999),"ses_import_fixture",0)),
                rootBinding,command.bytes(),ImportStoreRecord.decode(change.bytes()!!,change.key.path).machineEvidence)
            val raw=tampered.bytes()
            val result=obj("key" to tampered.key.key,"generation" to num(0),"digest" to digest(Digest.of(raw)))
            val dishonest=receipt(owner,ownerKey,LogicalOutcome.Success(command.operation,result,false),
                WriteDescriptor(tampered.key,null,sha(raw)))
            val tamperedFiles=files+(tampered.key.path to raw)+(dishonest.path to JournalCodec.encode(dishonest))
            assertEquals(StoreProblem.INTEGRITY,assertFailsWith<StoreFault> {
                engine.validateBoundary(base,parent,stored(tamperedFiles,parent.oid),dishonest,bindings)
            }.problem)
        }
    }

    @Test fun `service gate blocks ordinary launch but not another project or scoped status in another chat`() {
        val f=JointFixture();val evidence=Evidence()
        initialize(directory(),f,evidence).use { app ->
            val second=id(400);val secondOwnerKey=id(401)
            success(app.execute(ownerToken,Auth3CommandCodec().encode(Auth3Command(id(402),project,
                Auth3Payload.RegisterProject(second,secondOwnerKey,
                    CredentialVerifier.digest(storeId,second,owner,secondOwnerKey,secret(401)))))))
            val secondController=id(403);val secondPrincipal=id(404);val secondKey=id(405)
            success(app.execute(token(secondOwnerKey),Auth3CommandCodec().encode(Auth3Command(id(406),second,
                Auth3Payload.RegisterController(secondController,secondPrincipal,secondKey,
                    CredentialVerifier.digest(storeId,second,secondPrincipal,secondKey,secret(405)))))))
            val otherController=id(410);val otherPrincipal=id(411);val otherKey=id(412)
            success(app.execute(ownerToken,Auth3CommandCodec().encode(Auth3Command(id(413),project,
                Auth3Payload.RegisterController(otherController,otherPrincipal,otherKey,
                    CredentialVerifier.digest(storeId,project,otherPrincipal,otherKey,secret(412)))))))
            success(app.execute(ownerToken,open()))
            success(app.execute(ownerToken,transition(302,0,ImportPayload.Begin(hash("consent")))))
            assertSame(CommandResult.Denied,app.execute(plannerToken,dev.writhelm.core.work.WorkCodec().encodeCommand(f.reserveCommand())))
            val status=app.readImport(token(otherKey),project,operation) as JObject
            assertEquals(JNull,status.entries.getValue("state"),"Other chat must not inherit private continuation/source packets")
            assertEquals("RECONSTRUCTING",status.entries.getValue("phase").string())
            assertEquals("IMPORT_IN_PROGRESS",assertFailsWith<H1ReadFault> {
                app.readClause(token(otherKey),revision(90).x())
            }.code)
            val input=ImportSource(id(320),"AGENTS.md",ImportSourceKind.AGENT_FILE,
                "X0\n".toByteArray(),listOf(ImportRange(0,3)))
            assertSame(CommandResult.Denied,app.execute(token(otherKey),transition(303,1,ImportPayload.Source(input))))
            val text=Utf8Content.fromText("Independent project")
            val document=DocumentRevision(RevisionKey(DocumentKey(second,id(500)),id(501)),text,
                StructureIndex(listOf(ClauseSpan(ClauseId("SECOND"),ByteSpan(0,text.sizeBytes))),emptyList()))
            success(app.execute(token(secondKey),CommandCodec().encode(CoreCommand(id(502),second,CommandPayload.Propose(document)))))
            // The importer can write recovered documents, but cannot ask for ordinary approval/dispatch.
            success(app.execute(plannerToken,CommandCodec().encode(CoreCommand(id(503),project,
                CommandPayload.Propose(revision(504))))))
        }
    }

    @Test fun `model4 store uses the same explicit import migration without rewriting work records`() {
        val path=directory();val f=JointFixture();val evidence=Evidence()
        val work=f.base.work.mapValues { (_,s)->dev.writhelm.core.work.WorkState.restore(s.projectId,
            s.records.values,s.bodies.values,modelVersion=4) }
        H1Application.initialize(path,storeId,H1Genesis(f.base.core,f.base.authority.records(),work),options(model=4)).close()
        H1Application.open(path,storeId,options(evidence,4)).use { app ->
            assertSame(CommandResult.Denied,app.execute(ownerToken,open()),"No implicit migration")
            success(app.execute(ownerToken,wrapper(310,ImportPublicationCatalog.ACTIVATE,obj())))
            success(app.execute(ownerToken,open()))
            success(app.execute(ownerToken,transition(302,0,ImportPayload.Begin(hash("consent")))))
        }
        H1Application.open(path,storeId,options(evidence,4)).use { app ->
            assertEquals(ImportPhase.RECONSTRUCTING,state(app).phase)
            assertEquals("X0\n",app.readClause(ownerToken,revision(90).x()).located.content.text())
        }
    }

    @Test fun `lost migration publication reply reconciles original receipt without another migration`() {
        val path=directory();val f=JointFixture();val evidence=Evidence()
        initialize(path,f).close()
        var publications=0
        val driver=PublicationDriver { git,h,c ->
            publications++;git.update(h,c).checked()
            GitReply(1,byteArrayOf(),"synthetic completed reply failure".toByteArray())
        }
        val command=wrapper(310,ImportPublicationCatalog.ACTIVATE,obj())
        H1Application.open(path,storeId,options(evidence,publication=driver)).use { app ->
            assertTrue(success(app.execute(ownerToken,command)).commandReplayed)
            assertEquals(1,publications)
            assertTrue(success(app.execute(ownerToken,command)).commandReplayed)
            assertEquals(1,publications)
        }
        H1Application.open(path,storeId,options(evidence)).use { app ->
            assertTrue(success(app.execute(ownerToken,command)).commandReplayed)
        }
    }

    @Test fun `migration with confirmed nonpublication leaves a legacy readable store and no partial namespace`() {
        val path=directory();val f=JointFixture();val evidence=Evidence()
        var original:GitOid?=null
        initialize(path,f).use { original=it.inspectAccess(ownerToken).basis }
        val driver=PublicationDriver { _,_,_->GitReply(1,byteArrayOf(),"synthetic no effect".toByteArray()) }
        H1Application.open(path,storeId,options(evidence,publication=driver)).use { app ->
            val result=assertIs<CommandResult.Refused>(app.execute(ownerToken,wrapper(310,ImportPublicationCatalog.ACTIVATE,obj())))
            assertEquals(StoreProblem.UNAVAILABLE,result.problem)
            assertEquals(original,app.inspectAccess(ownerToken).basis)
        }
        H1Application.open(path,storeId,options()).use { app ->
            assertEquals(original,app.inspectAccess(ownerToken).basis)
        }
    }

    @Test fun `retained import input has a bounded separate lane without relaxing ordinary work limits`() {
        val path=directory();val f=JointFixture();val evidence=Evidence()
        val text="x".repeat(200*1024)
        val input=ImportSource(id(320),"custom/large.md",ImportSourceKind.AGENT_FILE,text.toByteArray(),
            listOf(ImportRange(0,text.length)))
        initialize(path,f,evidence).use { app ->
            success(app.execute(ownerToken,open()))
            success(app.execute(ownerToken,transition(302,0,ImportPayload.Begin(hash("consent")))))
            success(app.execute(plannerToken,transition(303,1,ImportPayload.Source(input))))
            assertEquals(input.digest,state(app).sources.getValue(input.id).digest)
        }
        H1Application.open(path,storeId,options(evidence)).use { app ->
            assertContentEquals(input.bytes(),state(app).sources.getValue(input.id).bytes())
        }
    }
}
