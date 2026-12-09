// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import dev.writhelm.core.app.JointFixture
import dev.writhelm.core.app.H1RuntimeFacts
import dev.writhelm.core.app.NativeResultRetentionFacts
import dev.writhelm.core.app.NativeResultRetentionRawControl
import dev.writhelm.core.app.ResultRetentionQualification
import dev.writhelm.core.app.validNativeStageBoundary
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

class TaskStagesTest {
    private fun id(n:Int)=UUID(0,n.toLong())
    private val fixture=JointFixture()
    private val legacy=fixture.base.work.getValue(fixture.task.projectId).task(fixture.task)
    private val stage=WTaskStage(id(3000),"Exact contract is reconstructed",listOf("implementation","module-A"),
        listOf("Preserve every condition and exception."),emptyList(),listOf("Compare source and target bytes."))
    private val task=legacy.copy(stages=listOf(stage))
    private fun record(value:WTaskRevisions)=WorkRecord(WorkRecordIdentity(WorkFamily.TASK_REVISIONS,fixture.task),
        WTaskRevisionsPayload(value))

    @Test fun `stages belong to immutable task revision and preserve task-wide authority and legacy bytes`() {
        val codec=WorkCodec()
        val before=codec.encodeRecord(record(legacy))
        assertFalse((encodeWTaskRevisions(legacy) as JObject).entries.containsKey("stages"))
        assertContentEquals(before,codec.encodeRecord(codec.decodeRecord(before)))
        val bytes=codec.encodeRecord(record(task))
        val restored=(codec.decodeRecord(bytes).payload as WTaskRevisionsPayload).value
        assertEquals(task,restored)
        assertEquals(legacy,restored.copy(stages=emptyList()))
        assertContentEquals(bytes,codec.encodeRecord(codec.decodeRecord(bytes)))
        val command=WorkCommand(id(3001),fixture.task.projectId,
            CCreateTaskRevisionOperation(CCreateTaskRevision(fixture.task,task,null,emptyList())))
        assertEquals(task,(codec.decodeCommand(codec.encodeCommand(command)).operation as CCreateTaskRevisionOperation).value.data)
    }

    @Test fun `empty extension duplicate stage identities and dirty stage bases are refused`() {
        val encoded=encodeWTaskRevisions(legacy) as JObject
        assertFailsWith<CodecFault> { decodeWTaskRevisions(JObject(encoded.entries+("stages" to JArray(emptyList())))) }
        assertFailsWith<CodecFault> { WorkCodec().encodeRecord(record(task.copy(stages=listOf(stage,stage)))) }
        val dirty=legacy.base!!.code.map { it.copy(dirtyContentDigest=Digest.of("dirty".toByteArray())) }
        assertFailsWith<CodecFault> { WorkCodec().encodeRecord(record(task.copy(base=legacy.base!!.copy(code=dirty)))) }
        val noCommit=legacy.base!!.code.map { it.copy(commit=null) }
        assertFailsWith<CodecFault> { WorkCodec().encodeRecord(record(task.copy(base=legacy.base!!.copy(code=noCommit)))) }
    }

    @Test fun `completed stages require exact criterion coverage passing reports and clean repository commits`() {
        val result=WStageResult(stage.id,"Exact content reconstructed",
            listOf(WStageSelfCheck(0,"passed","Exact comparison reported by producer",emptyList())),
            emptyList(),legacy.base!!.code)
        validateStageResults(task,listOf(result))
        assertEquals(result,decodeWStageResult(encodeWStageResult(result)))
        listOf(result.copy(stageId=id(3999)),result.copy(commits=emptyList()),
            result.copy(selfCheck=listOf(result.selfCheck.single().copy(criterion=1))),
            result.copy(selfCheck=listOf(result.selfCheck.single().copy(outcome="failed")))).forEach {
            assertFailsWith<CodecFault> { validateStageResults(task,listOf(it)) }
        }
        assertFailsWith<CodecFault> { validateStageResults(legacy,listOf(result)) }
        assertFailsWith<CodecFault> { encodeWStageResult(result.copy(commits=result.commits.map {
            it.copy(dirtyContentDigest=Digest.of("dirty".toByteArray()))
        })) }
    }
    @Test fun `result handoff retains the exact final stage checkpoint for later review consumers`() {
        val completed=WStageResult(stage.id,"Exact result",
            listOf(WStageSelfCheck(0,"passed","Producer self-check, not acceptance",emptyList())),
            emptyList(),legacy.base!!.code)
        val checkpoint=WorkReference(WorkRecordIdentity(WorkFamily.CHECKPOINTS,
            WorkKey.Id(fixture.task.projectId,id(3900))),Digest.of("original checkpoint".toByteArray()))
        val later=WorkReference(checkpoint.identity,Digest.of("different checkpoint bytes".toByteArray()))
        fun observed(reference:WorkReference)=listOf<WSource>(WSourceVariant2Value(WSourceVariant2("work",reference)))
        validateStageHandoff(task,listOf(completed),completed.commits,checkpoint,observed(checkpoint))
        // A later assignment pointer/different digest cannot substitute for the
        // immutable source consumed by a result's retrospective and reviewer.
        listOf(emptyList(),observed(later)).forEach { sources ->
            assertEquals(WorkProblem.INCOMPLETE_HANDOFF,assertFailsWith<WorkFault> {
                validateStageHandoff(task,listOf(completed),completed.commits,checkpoint,sources)
            }.problem)
        }
        assertFailsWith<WorkFault> {
            validateStageHandoff(task,emptyList(),completed.commits,checkpoint,observed(checkpoint))
        }
        assertFailsWith<WorkFault> {
            validateStageHandoff(task,listOf(completed),completed.commits.map {it.copy(retainedLocatorId=id(3901))},
                checkpoint,observed(checkpoint))
        }
        assertFailsWith<WorkFault> {
            validateStageHandoff(task,listOf(completed),completed.commits+completed.commits,checkpoint,observed(checkpoint))
        }
    }
    @Test fun `retention facts require a separate current stage boundary and bind its exact execution`() {
        // Synthetic service state/control; actual filesystem/HTTP observation is
        // exercised separately by native-passive-worker.test.ts.
        val f=JointFixture();f.activateWithAttributedFixtureObservations()
        val subject=WAssignmentSubject(f.assignment,0)
        val result=f.snapshot.copy(retainedLocatorId=id(3910))
        val completed=WStageResult(stage.id,"Exact result",
            listOf(WStageSelfCheck(0,"passed","Self-check",emptyList())),emptyList(),listOf(result))
        val data=CRecordCheckpointData(f.task,subject,f.manifest,f.plan,id(3911),f.plan,0,f.plan,
            emptyList(),listOf(result),emptyList(),WorkBodyReference(Digest.of(byteArrayOf()),0),
            "unfinished",null,null,null,listOf(completed))
        val command=WorkCommand(id(3912),f.task.projectId,CRecordCheckpointOperation(
            CRecordCheckpoint(WorkKey.Id(f.task.projectId,id(3913)),data,4,emptyList())))
        var boundary:JsonValue?=null
        var matching=true
        var original:JsonValue?=null
        var originalAvailable=true
        val control=object:NativeResultRetentionRawControl {
            override fun stageBoundaryProof(assignment:UUID,generation:Long,execution:UUID,result:WSnapshot)=boundary
            override fun retainStageBoundary(assignment:UUID,generation:Long,execution:UUID,stage:UUID,
                request:UUID,fingerprint:Digest,result:WSnapshot):JsonValue? {
                if(boundary!=JBoolean(true))return null
                return str(StrictJson.encode(obj("formatVersion" to num(1),"controllerId" to uuid(f.controller),
                    "hostId" to uuid(f.intended.nativeHostId),"task" to StrictJson.decode(identityCodec.encodeKey(f.task)),
                    "preparationDigest" to digest(Digest.of("preparation".toByteArray())),
                    "diffSha256" to digest(Digest.of("diff".toByteArray())),"diffByteLength" to num(4),
                    "request" to obj("assignmentId" to uuid(assignment),"generation" to str(generation.toString()),
                        "executionId" to uuid(execution),"stageId" to uuid(stage),"requestKey" to uuid(request),
                        "commandFingerprint" to digest(fingerprint),"snapshot" to encodeWSnapshot(result))))
                    .decodeToString()).also {original=it}
            }
            override fun stageBoundaryOriginal(request:UUID,fingerprint:Digest)=if(originalAvailable)original else null
            override fun retentionProof(assignment:UUID,generation:Long,execution:UUID,result:WSnapshot)=str(
                StrictJson.encode(obj("formatVersion" to num(1),"assignmentId" to uuid(assignment),
                    "generation" to str(generation.toString()),"executionId" to uuid(if(matching)execution else id(3999)),
                    "snapshot" to encodeWSnapshot(result))).decodeToString())
        }
        val facts=NativeResultRetentionFacts(H1RuntimeFacts {_,_->f.observations},control,
            ResultRetentionQualification {_,_->true})
        assertTrue(facts.capture(f.base,command).facts.stageBoundaries.isEmpty())
        boundary=JBoolean(false)
        assertTrue(facts.capture(f.base,command).facts.stageBoundaries.isEmpty())
        boundary=JBoolean(true);matching=false
        assertTrue(facts.capture(f.base,command).facts.stageBoundaries.isEmpty())
        matching=true;originalAvailable=false
        assertTrue(facts.capture(f.base,command).facts.stageBoundaries.isEmpty())
        originalAvailable=true
        assertEquals(setOf(WorkStageBoundary(subject,f.intended.executionId,stage.id,setOf(result))),
            facts.capture(f.base,command).facts.stageBoundaries)
        val expected=WorkStageBoundary(subject,f.intended.executionId,stage.id,setOf(result))
        val fingerprint=WorkCodec().fingerprint(command)
        assertTrue(validNativeStageBoundary(original!!,f.controller,f.intended.nativeHostId,f.task,expected,command.requestKey,fingerprint))
        assertFalse(validNativeStageBoundary(original!!,f.controller,id(3998),f.task,expected,command.requestKey,fingerprint))
        assertFalse(validNativeStageBoundary(original!!,f.controller,f.intended.nativeHostId,f.task,
            expected.copy(stageId=id(3997)),command.requestKey,fingerprint))
        assertFalse(validNativeStageBoundary(original!!,f.controller,f.intended.nativeHostId,f.task,expected,id(3996),fingerprint))
        assertFalse(validNativeStageBoundary(original!!,f.controller,f.intended.nativeHostId,f.task,expected,
            command.requestKey,Digest.of("different command".toByteArray())))
    }
    @Test fun `stage advance preserves the immutable prefix and cannot skip or finish early`() {
        val second=stage.copy(id=id(3920),result="Second result")
        val staged=task.copy(stages=listOf(stage,second))
        val first=WStageResult(stage.id,"First result",
            listOf(WStageSelfCheck(0,"passed","Self-check",emptyList())),emptyList(),legacy.base!!.code)
        val last=first.copy(stageId=second.id,result="Second result")
        validateStageAdvance(staged,emptyList(),listOf(first),"unfinished")
        validateStageAdvance(staged,listOf(first),listOf(first),"unfinished")
        validateStageAdvance(staged,listOf(first),listOf(first,last),"finished")
        assertFailsWith<WorkFault> {validateStageAdvance(staged,emptyList(),listOf(first,last),"finished")}
        assertFailsWith<WorkFault> {validateStageAdvance(staged,listOf(first),emptyList(),"unfinished")}
        assertFailsWith<WorkFault> {
            validateStageAdvance(staged,listOf(first),listOf(first.copy(result="rewritten history")),"unfinished")
        }
        assertFailsWith<WorkFault> {validateStageAdvance(staged,emptyList(),listOf(first),"finished")}
    }
    @Test
    @org.junit.jupiter.api.condition.EnabledOnOs(org.junit.jupiter.api.condition.OS.LINUX)
    fun `cold stage boundary original uses protected controller custody without a connected native peer`() {
        val root=java.nio.file.Files.createTempDirectory("writhelm-stage-original-")
        val native=java.nio.file.Files.createDirectories(root.resolve("controller-${fixture.controller}/native"),
            java.nio.file.attribute.PosixFilePermissions.asFileAttribute(
                java.nio.file.attribute.PosixFilePermissions.fromString("rwx------")))
        val request=id(3930);val fingerprint=Digest.of("checkpoint command".toByteArray())
        val key=StrictJson.encode(JArray(listOf(uuid(request),digest(fingerprint))))
        val file=native.resolve("stage-boundary-${Digest.of(key).hex}.json")
        // Measured independently with the adapter's contextJSON + Node SHA-256.
        assertEquals("stage-boundary-7ac38c432ad384c738eeda95fef96d60e0e717310c3971fb2efd00b5ba9caea0.json",
            file.fileName.toString())
        val original="{\"synthetic\":\"exact protected original\"}"
        java.nio.file.Files.createFile(file,java.nio.file.attribute.PosixFilePermissions.asFileAttribute(
            java.nio.file.attribute.PosixFilePermissions.fromString("rw-------")))
        java.nio.file.Files.writeString(file,original)
        val options=dev.writhelm.service.SharedH1ControllerFacts(controllerRoot=root).options()
        assertEquals(str(original),options.stageBoundaryOriginal?.invoke(fixture.controller,request,fingerprint))
        assertNull(options.stageBoundaryOriginal?.invoke(fixture.controller,id(3931),fingerprint))
        java.nio.file.Files.setPosixFilePermissions(file,java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--"))
        assertFails {options.stageBoundaryOriginal?.invoke(fixture.controller,request,fingerprint)}
    }
    @Test fun `staged checkpoint publishes and cold audits only with its exact retained native original`() {
        // Seed an already-active candidate to isolate the publisher/auditor.
        // Actual installed staged launch is a separate canonical service journey.
        val f=JointFixture();f.activateWithAttributedFixtureObservations()
        val before=f.base.work.getValue(f.task.projectId)
        val records=before.records.values.map { row ->
            if(row.identity==WorkRecordIdentity(WorkFamily.TASK_REVISIONS,f.task))
                row.copy(payload=WTaskRevisionsPayload(before.task(f.task).copy(stages=listOf(stage))))
            else row
        }
        val work=WorkState.restore(before.projectId,records,before.bodies.values)
        val project=f.task.projectId;val root=dev.writhelm.core.app.directory()
        val hash=Digest.of("synthetic retained source cut".toByteArray())
        val locator=id(3940);val cut=id(3941);val subject=WAssignmentSubject(f.assignment,0)
        val originals=linkedMapOf<UUID,JsonValue>()
        var observeBoundary=false;var readOriginal=true
        var currentBoundaryCalls=0
        val control=object:NativeResultRetentionRawControl {
            override fun retentionProof(assignment:UUID,generation:Long,execution:UUID,result:WSnapshot)=str(
                StrictJson.encode(obj("formatVersion" to num(1),"assignmentId" to uuid(assignment),
                    "generation" to str(generation.toString()),"executionId" to uuid(execution),
                    "snapshot" to encodeWSnapshot(result))).decodeToString())
            override fun retainStageBoundary(assignment:UUID,generation:Long,execution:UUID,stage:UUID,
                request:UUID,fingerprint:Digest,result:WSnapshot):JsonValue? {
                currentBoundaryCalls++
                if(!observeBoundary)return null
                val raw=str(StrictJson.encode(obj("formatVersion" to num(1),"controllerId" to uuid(f.controller),
                    "hostId" to uuid(f.intended.nativeHostId),"task" to StrictJson.decode(identityCodec.encodeKey(f.task)),
                    "preparationDigest" to digest(hash),"diffSha256" to digest(hash),"diffByteLength" to num(0),
                    "request" to obj("assignmentId" to uuid(assignment),"generation" to str(generation.toString()),
                        "executionId" to uuid(execution),"stageId" to uuid(stage),"requestKey" to uuid(request),
                        "commandFingerprint" to digest(fingerprint),"snapshot" to encodeWSnapshot(result)))).decodeToString())
                val old=originals.putIfAbsent(request,raw);check(old==null||old==raw)
                return raw
            }
            override fun stageBoundaryOriginal(request:UUID,fingerprint:Digest)=if(readOriginal)originals[request] else null
        }
        var facts=f.observations.facts.copy(sourceCuts=mapOf(locator to WorkRetainedCut(f.intended.nativeHostId,
            f.intended.nativeSessionId,hash,hash,emptyList())))
        val runtime=NativeResultRetentionFacts(H1RuntimeFacts {state,command->
            dev.writhelm.core.app.H1ObservedFacts(state.basis,facts,f.observations.qualifiedProfiles,
                dev.writhelm.core.app.NativeExecutionAdmission.expected(state,command))
        },control,ResultRetentionQualification {_,_->true})
        fun options()=dev.writhelm.core.app.H1Options(runtime,stageBoundaryOriginal={controller,request,_->
            if(readOriginal&&controller==f.controller)originals[request] else null})
        val storeId=f.base.storeId;var sequence=3942
        var checkpoint:WorkReference?=null
        var resultReference:WorkReference?=null
        var retainedReviewerToken:String?=null
        dev.writhelm.core.app.H1Application.initialize(root,storeId,
            dev.writhelm.core.app.H1Genesis(f.base.core,f.base.authority.records(),mapOf(project to work)),options()).use { app ->
            fun execute(op:WorkOperation,who:String=dev.writhelm.core.app.token(f.workerKey))=app.execute(who,
                WorkCodec().encodeCommand(WorkCommand(id(sequence++),project,op)))
            fun publish(op:WorkOperation,who:String=dev.writhelm.core.app.token(f.workerKey)):dev.writhelm.core.store.CommandResult.Settled {
                val result=assertIs<dev.writhelm.core.store.CommandResult.Settled>(execute(op,who))
                assertIs<dev.writhelm.core.store.LogicalOutcome.Success>(result.receipt.outcome,
                    op.name+": "+StrictJson.encode(result.receipt.outcome.json()).decodeToString());return result
            }
            fun reference(settled:dev.writhelm.core.store.CommandResult.Settled):WorkReference {
                val result=assertIs<dev.writhelm.core.store.LogicalOutcome.Success>(settled.receipt.outcome)
                val selected=dev.writhelm.core.store.H1Catalog.result(result.operation,result.result)
                val family=dev.writhelm.core.store.H1Catalog.family(selected.family)
                return WorkReference(WorkRecordIdentity(family,identityCodec.decodeKey(family,StrictJson.encode(selected.key))),
                    digest(result.result.fields("key","generation","digest").getValue("digest")))
            }
            val sourceCutReference=reference(publish(CRecordSourceCutOperation(CRecordSourceCut(WorkKey.Id(project,cut),WSourceCuts(f.task,subject,
                f.intended.nativeHostId,f.intended.nativeSessionId,f.profile,1,hash,hash,locator,
                emptyList(),emptyList(),emptyList()),emptyList()))))
            val plan=WorkKey.Revision(project,id(3950),0);val view=WorkKey.Revision(project,id(3951),0)
            val memory=WorkKey.Revision(project,id(3952),0)
            publish(CUpdatePlanOperation(CUpdatePlan(plan,f.task,null,emptyList(),"stage continuation",null,emptyList(),subject)))
            publish(CRecordLoadedViewOperation(CRecordLoadedView(view,CRecordLoadedViewData(f.task,f.manifest,subject,null,
                emptyList(),emptyList()),emptyList())))
            val memoryReference=reference(publish(CRecordMemoryOperation(CRecordMemory(memory,CRecordMemoryData(f.task,subject,null,cut,
                emptyList(),emptyList(),emptyList()),emptyList()))))
            val report=dev.writhelm.core.knowledge.Utf8Content.fromText("Stage self-check, not acceptance")
            val stageResult=WStageResult(stage.id,"Exact stage result",listOf(WStageSelfCheck(0,"passed","Compared",emptyList())),
                emptyList(),listOf(f.snapshot))
            val data=CRecordCheckpointData(f.task,subject,f.manifest,view,cut,plan,0,memory,emptyList(),listOf(f.snapshot),
                emptyList(),WorkBodyReference(report.digest,report.sizeBytes),"unfinished",null,null,null,listOf(stageResult))
            fun operation(key:UUID)=CRecordCheckpointOperation(CRecordCheckpoint(WorkKey.Id(project,key),data,4,
                listOf(CRecordCheckpointBodiesItem(report.digest,report.text()))))
            val refused=assertIs<dev.writhelm.core.store.CommandResult.Settled>(execute(operation(id(3953))))
            assertIs<dev.writhelm.core.store.LogicalOutcome.Rejected>(refused.receipt.outcome)
            observeBoundary=true
            val settled=publish(operation(id(3954)))
            val exactCheckpoint=reference(settled);checkpoint=exactCheckpoint
            val missing=reference(publish(CRecordRetrospectiveOperation(CRecordRetrospective(WorkKey.Id(project,id(3955)),
                CRecordRetrospectiveData(f.task,subject,null,"no-significant-new-findings",emptyList()),emptyList()))))
            facts=facts.copy(submittedDiffs=setOf(WorkSubmittedDiff(f.task,listOf(f.snapshot),data.report)))
            fun submit(key:UUID,retro:WorkReference)=CSubmitResultOperation(CSubmitResult(WorkKey.Id(project,key),
                CSubmitResultData(f.task,subject,f.manifest,listOf(f.snapshot),data.report,work.task(f.task).criteria.map {it.id},
                    emptyList(),retro,emptyList()),emptyList()))
            val incomplete=assertIs<dev.writhelm.core.store.CommandResult.Settled>(execute(submit(id(3956),missing)))
            assertEquals("INCOMPLETE_HANDOFF",
                assertIs<dev.writhelm.core.store.LogicalOutcome.Rejected>(incomplete.receipt.outcome).code)
            val observation=CRecordRetrospectiveDataObservationsItem(WSourceVariant2Value(WSourceVariant2("work",exactCheckpoint)),
                null,null,"Retain exact completed stage checkpoint","Producer self-check retained",
                "Independent verification remains outstanding","factual-memory",null,"open",null,emptyList())
            val retrospective=reference(publish(CRecordRetrospectiveOperation(CRecordRetrospective(WorkKey.Id(project,id(3957)),
                CRecordRetrospectiveData(f.task,subject,null,"findings",listOf(observation)),emptyList()))))
            resultReference=reference(publish(submit(id(3958),retrospective)))
            // Context checkpoint changes the mutable pointer but cannot change
            // the result's immutable retrospective/checkpoint provenance.
            observeBoundary=false
            val laterCheckpoint=reference(publish(CRecordCheckpointOperation(CRecordCheckpoint(WorkKey.Id(project,id(3959)),data,5,emptyList()))))
            fun read(ref:WorkReference):WorkRecord {
                val response=app.read2(dev.writhelm.core.app.plannerToken,
                    WorkCodec().encodeRead(WorkRead.Exact(project,ref.identity,ref.digest,null))) as JObject
                return WorkCodec().decodeRecord(StrictJson.encode(response.entries.getValue("data")),true)
            }
            val consumed=(read(resultReference!!).payload as WResultsPayload).value
            assertEquals(retrospective,consumed.retrospective)
            val retained=(read(consumed.retrospective).payload as WRetrospectivesPayload).value
            assertEquals(exactCheckpoint,(retained.observations.single().observed as WSourceVariant2Value).value.reference)
            assertEquals(setOf(exactCheckpoint),stageReviewCheckpoints(work.task(f.task),consumed,retained) {
                (read(it).payload as WCheckpointsPayload).value
            },"Reviewer selection must follow the immutable result, not the later assignment checkpoint")
            val planner=dev.writhelm.core.app.plannerToken
            val reviewTask=WorkKey.TaskRevision(project,id(3960),0)
            val reviewPlan=WorkKey.Revision(project,id(3961),0)
            val verification=(before.record(WorkFamily.VERIFICATION_PLANS,f.plan).payload as WVerificationPlansPayload).value.copy(task=reviewTask)
            publish(CCreateTaskRevisionOperation(CCreateTaskRevision(reviewTask,before.task(f.task).copy(
                kind="verification",verificationPlan=reviewPlan,
                dependencies=listOf(WDependency(f.task,"implemented",resultReference,emptyList(),"Review exact staged result"))),
                CCreateTaskRevisionNewVerificationPlan(reviewPlan,verification),
                emptyList())),planner)
            val reviewManifestKey=WorkKey.Id(project,id(3962))
            val manifestData=(before.resolve(f.manifest).payload as WInputManifestsPayload).value.copy(task=reviewTask)
            val reviewManifest=reference(publish(CPinInputManifestOperation(CPinInputManifest(reviewManifestKey,manifestData,emptyList())),planner))
            facts=facts.copy(verifiedPackets=facts.verifiedPackets+reviewManifest)
            val reviewer=id(3963);val reviewerKey=id(3964);val reviewAssignment=id(3965)
            val reviewIntent=id(3966);val reviewCorrelation=id(3967);val reviewDelegation=id(3968)
            val intended=f.intended.copy(executionId=id(3969),template="reviewer-v1",nativeSessionId="ses_stage_review")
            publish(CReserveAssignmentOperation(CReserveAssignment(reviewAssignment,reviewTask,reviewManifest,f.profile,id(3970),
                listOf(CReserveAssignmentResourcesItem(WorkKey.Resource(project,id(3971)),null)),
                listOf(resultReference!!),reviewIntent,reviewCorrelation,emptyList(),intended)),planner)
            val registration=dev.writhelm.core.auth2.Auth3Command(id(sequence++),project,
                dev.writhelm.core.auth2.Auth3Payload.RegisterDelegation(reviewDelegation,
                    dev.writhelm.core.auth2.DelegationBinding(f.controller,project,reviewer,reviewerKey,reviewTask.taskId,
                        reviewAssignment,intended.executionId,0,dev.writhelm.core.auth2.DelegationTemplate.REVIEWER,
                        listOf(resultReference!!)),0,
                    dev.writhelm.core.auth.CredentialVerifier.digest(storeId,project,reviewer,reviewerKey,
                        dev.writhelm.core.app.secret(3964))))
            val registered=assertIs<dev.writhelm.core.store.CommandResult.Settled>(
                app.execute(planner,dev.writhelm.core.auth2.Auth3CommandCodec().encode(registration)))
            assertIs<dev.writhelm.core.store.LogicalOutcome.Success>(registered.receipt.outcome)
            val reviewSubject=WAssignmentSubject(reviewAssignment,0)
            val execution=WExecution(intended.executionId,reviewer,reviewerKey,intended.nativeHostId,intended.nativeSessionId,id(3970))
            facts=facts.copy(native=mapOf(reviewIntent to WorkNativeObservation(reviewSubject,reviewIntent,reviewCorrelation,
                "prepare","confirmed",listOf(f.source),execution,true,"reserved")))
            publish(CBindAssignmentOperation(CBindAssignment(reviewAssignment,1,reviewIntent,0,intended.nativeHostId,
                intended.nativeSessionId,id(3970),listOf(f.source),emptyList())),planner)
            val reviewStart=id(3972);val startCorrelation=id(3973)
            publish(CRequestNativeTransitionOperation(CRequestNativeTransition(reviewAssignment,2,reviewStart,startCorrelation,
                "start",null,emptyList())),planner)
            facts=facts.copy(native=mapOf(reviewStart to WorkNativeObservation(reviewSubject,reviewStart,startCorrelation,
                "start","confirmed",listOf(f.source),execution,false,"bound")))
            publish(CObserveNativeTransitionOperation(CObserveNativeTransition(reviewAssignment,3,reviewStart,0,"confirmed",
                listOf(f.source),emptyList())),planner)
            val reviewerToken=dev.writhelm.core.app.token(reviewerKey);retainedReviewerToken=reviewerToken
            fun reviewerRead(ref:WorkReference)=app.read2(reviewerToken,
                WorkCodec().encodeRead(WorkRead.Exact(project,ref.identity,ref.digest,null)))
            assertEquals("read",(reviewerRead(exactCheckpoint) as JObject).entries.getValue("kind").string())
            assertFailsWith<dev.writhelm.core.app.AppAccessFault> {
                reviewerRead(memoryReference)
            }
            assertFailsWith<dev.writhelm.core.app.AppAccessFault> {reviewerRead(sourceCutReference)}
            assertFailsWith<dev.writhelm.core.app.AppAccessFault> {reviewerRead(laterCheckpoint)}
            assertEquals(1,originals.size,"A context-only checkpoint must not mint another stage boundary")
        }
        observeBoundary=false // Cold audit must not collect new current observations.
        val beforeCold=currentBoundaryCalls
        dev.writhelm.core.app.H1Application.open(root,storeId,options()).use {app->
            assertNotNull(checkpoint)
            val ref=assertNotNull(resultReference)
            val response=app.read2(dev.writhelm.core.app.plannerToken,
                WorkCodec().encodeRead(WorkRead.Exact(project,ref.identity,ref.digest,null))) as JObject
            assertEquals("results",(response.entries.getValue("data") as JObject).entries.getValue("family").string())
            val checkpointRef=assertNotNull(checkpoint)
            app.read2(assertNotNull(retainedReviewerToken),
                WorkCodec().encodeRead(WorkRead.Exact(project,checkpointRef.identity,checkpointRef.digest,null)))
        }
        assertEquals(beforeCold,currentBoundaryCalls,"Cold audit must only read original boundary evidence")
        val entry=originals.entries.single();val original=entry.value
        originals[entry.key]=str(original.string().replace(stage.id.toString(),id(3995).toString()))
        assertFailsWith<dev.writhelm.core.store.StoreFault> {
            dev.writhelm.core.app.H1Application.open(root,storeId,options()).close()
        }
        originals[entry.key]=original
        readOriginal=false
        assertFailsWith<dev.writhelm.core.store.StoreFault> {
            dev.writhelm.core.app.H1Application.open(root,storeId,options()).close()
        }
    }
}
