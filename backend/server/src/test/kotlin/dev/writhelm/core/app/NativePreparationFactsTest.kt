// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.store.*
import dev.writhelm.core.work.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.auth2.*
import dev.writhelm.core.auth.CredentialVerifier
import org.junit.jupiter.api.Test
import kotlin.test.*

/** Actual canonical enrollment/bind; external passive observer is explicit MOCK. Node separately
 * verifies actual owned Git/worktree bytes and original SDK-shaped receiver reconciliation. */
class NativePreparationFactsTest {
    @Test fun passiveStartRecapturesExactCurrentTaskDecisionsAndBaseWithoutClaimingNativeLaunch() {
        val f=JointFixture();f.activateWithAttributedFixtureObservations()
        val a=f.base.work.getValue(project).assignment(f.assignment)
        val command=WorkCommand(id(59001),project,CRequestNativeTransitionOperation(CRequestNativeTransition(
            f.assignment,a.generation,id(59002),id(59003),"start",null,emptyList())))
        var reads=0
        val decisions=CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts)
        val source=NativeReservationSourceFacts(decisions) {_,_,snapshot->
            reads++;snapshot==f.base.work.getValue(project).task(a.task).base!!.code.single()
        }
        val captured=source.capture(f.base,command)
        assertEquals(f.base.work.getValue(project).task(a.task).approvedDesign.toSet(),captured.facts.approvedDecisions)
        assertEquals(f.base.work.getValue(project).task(a.task).base!!.code.toSet(),captured.facts.retainedSnapshots)
        assertTrue(captured.qualifiedProfiles.isEmpty());assertNull(captured.executionAdmission)
        assertEquals(1,reads)
        val stale=command.copy(operation=CRequestNativeTransitionOperation((command.operation as CRequestNativeTransitionOperation).value.copy(expectedGeneration=a.generation+1)))
        assertTrue(source.capture(f.base,stale).facts.retainedSnapshots.isEmpty())
        assertEquals(1,reads,"A stale assignment must not even query native source custody")
    }
    @Test fun reservationSourceObservationAddsOnlyExactCurrentBaseAndNeverQualification() {
        val f=JointFixture()
        val command=f.reserveCommand()
        val snapshot=f.base.work.getValue(project).task(f.task).base!!.code.single()
        val empty=f.runtimeFacts.copy(retainedSnapshots=emptySet())
        val delegate=H1RuntimeFacts {state,_->H1ObservedFacts(state.basis,empty,emptySet())}
        var reads=0;var available=false
        val observed=NativeReservationSourceFacts(delegate) {state,actual,source->
            reads++;assertEquals(f.base.basis,state.basis);assertEquals(command,actual)
            assertEquals(snapshot,source);available
        }
        assertTrue(observed.capture(f.base,command).facts.retainedSnapshots.isEmpty())
        available=true
        val accepted=observed.capture(f.base,command)
        assertEquals(setOf(snapshot),accepted.facts.retainedSnapshots)
        assertTrue(accepted.qualifiedProfiles.isEmpty())
        assertTrue(accepted.facts.completedAssignments.isEmpty())
        assertEquals(2,reads)
        val stale=NativeReservationSourceFacts(H1RuntimeFacts {_,_->H1ObservedFacts(
            GitOid("sha1","b".repeat(40)),empty,emptySet())}) {_,_,_->error("Stale captures must not query native")}
        assertTrue(stale.capture(f.base,command).facts.retainedSnapshots.isEmpty())
        val unavailable=NativeReservationSourceFacts(delegate) {_,_,_->throw IllegalStateException("native unavailable")}
        assertTrue(unavailable.capture(f.base,command).facts.retainedSnapshots.isEmpty())
    }
    @Test fun canonicalRebindRequiresExactSuccessorPassiveProofAndPreservesThePredecessorCheckpoint() {
        val f=ReviewAppFixture();f.activateWithAttributedFixtureObservations()
        var proof:JsonValue?=null
        var latest:H1BoundState?=null
        val delegate=H1RuntimeFacts { state,command ->latest=state;H1ObservedFacts(state.basis,f.runtimeFacts,f.observations.qualifiedProfiles,
            NativeExecutionAdmission.expected(state,command)) }
        val observer=NativePreparationFacts(delegate,NativePreparationProofControl { _,generation ->if(generation==1L)proof else null },"a".repeat(64))
        H1Application.initialize(directory(),storeId,H1Genesis(f.base.core,f.base.authority.records(),f.base.work),
            H1Options(observer,nativeSafety=NativeRuntimeSafety { _,_->true })).use { app ->
            var sequence=59100
            fun state()=app.coordinationCapture(plannerToken,project).work
            fun publish(op:dev.writhelm.core.work.WorkOperation,who:String=plannerToken):WorkReference? {
                val result=assertIs<CommandResult.Settled>(app.execute(who,f.codec.encodeCommand(WorkCommand(id(sequence++),project,op))))
                val outcome=assertIs<LogicalOutcome.Success>(result.receipt.outcome,"${op.name}: ${result.receipt.outcome}")
                val r=H1Catalog.result(outcome.operation,outcome.result);val family=H1Catalog.family(r.family)
                return if(family.mutable)null else state().reference(family,identityCodec.decodeKey(family,StrictJson.encode(r.key)))
            }
            val old=WAssignmentSubject(f.assignment,0);val cut=id(59200);val locator=id(59201);val d=Digest.of(byteArrayOf(4))
            f.runtimeFacts=f.runtimeFacts.copy(sourceCuts=mapOf(locator to WorkRetainedCut(f.intended.nativeHostId,
                f.intended.nativeSessionId,d,d,listOf("msg_successor_fixture" to d))))
            publish(CRecordSourceCutOperation(CRecordSourceCut(WorkKey.Id(project,cut),WSourceCuts(f.task,old,
                f.intended.nativeHostId,f.intended.nativeSessionId,f.profile,1,d,d,locator,
                listOf(WSourceCutsNativeMessagesItem("msg_successor_fixture",d)),emptyList(),emptyList()),emptyList())),token(f.workerKey))
            val plan=WorkKey.Revision(project,id(59202),0);val view=WorkKey.Revision(project,id(59203),0);val memory=WorkKey.Revision(project,id(59204),0)
            publish(CUpdatePlanOperation(CUpdatePlan(plan,f.task,null,emptyList(),"Remaining work is retained",null,emptyList(),old)),token(f.workerKey))
            publish(CRecordLoadedViewOperation(CRecordLoadedView(view,CRecordLoadedViewData(f.task,f.manifest,old,null,emptyList(),emptyList()),emptyList())),token(f.workerKey))
            publish(CRecordMemoryOperation(CRecordMemory(memory,CRecordMemoryData(f.task,old,null,cut,emptyList(),emptyList(),emptyList()),emptyList())),token(f.workerKey))
            val report=Utf8Content.fromText("Exact unfinished handoff; not a completion or acceptance claim.")
            val checkpoint=requireNotNull(publish(CRecordCheckpointOperation(CRecordCheckpoint(WorkKey.Id(project,id(59205)),
                CRecordCheckpointData(f.task,old,f.manifest,view,cut,plan,0,memory,emptyList(),emptyList(),emptyList(),
                    WorkBodyReference(report.digest,report.sizeBytes),"unfinished",null,null,null),state().assignment(f.assignment).generation,
                listOf(CRecordCheckpointBodiesItem(report.digest,report.text())))),token(f.workerKey)))
            val checkpointBytes=f.codec.encodeRecord(state().resolve(checkpoint))
            val stop=id(59206);val correlation=id(59207);val execution=state().binding(old).execution
            publish(CRequestNativeTransitionOperation(CRequestNativeTransition(f.assignment,state().assignment(f.assignment).generation,stop,correlation,"stop",checkpoint,emptyList())))
            // Explicit synthetic native completion/exclusion, not an installed writer-fence claim.
            f.runtimeFacts=f.runtimeFacts.copy(native=mapOf(stop to WorkNativeObservation(old,stop,correlation,"stop","confirmed",
                listOf(f.source),execution,true,"active")),completedAssignments=setOf(old))
            publish(CObserveNativeTransitionOperation(CObserveNativeTransition(f.assignment,state().assignment(f.assignment).generation,stop,0,"confirmed",listOf(f.source),emptyList())))
            val recovery=requireNotNull(publish(CRecordRecoveryOperation(CRecordRecovery(WorkKey.Id(project,id(59208)),state().assignment(f.assignment).generation,
                WRecoveries(old,"bind-existing",listOf(f.source),emptyList(),listOf(f.resource),emptyList()),emptyList()))))
            val intended=f.intended.copy(executionId=id(59209),nativeSessionId="ses_canonical_successor")
            val prepare=id(59210)
            publish(CRebindAssignmentOperation(CRebindAssignment(f.assignment,state().assignment(f.assignment).generation,f.task,f.manifest,f.profile,
                checkpoint,recovery,prepare,id(59211),emptyList(),intended)))
            val next=WAssignmentSubject(f.assignment,1)
            assertEquals(1,state().assignment(f.assignment).executionGeneration)
            assertContentEquals(checkpointBytes,f.codec.encodeRecord(state().resolve(checkpoint)))
            val frame=app.nativePreparationContext(plannerToken,project,f.controller,f.intended.nativeHostId,next) as JObject
            assertTrue(frame.entries.getValue("assignmentJSON").string().contains("ses_canonical_successor"))
            assertFailsWith<AppAccessFault> {
                app.nativePreparationContext(token(f.workerKey),project,f.controller,f.intended.nativeHostId,next)
            }
            val principal=id(59212);val credential=id(59213);val delegation=id(59214)
            val register=Auth3Command(id(sequence++),project,Auth3Payload.RegisterDelegation(delegation,
                DelegationBinding(f.controller,project,principal,credential,f.task.taskId,f.assignment,intended.executionId,1,
                    DelegationTemplate.EXECUTOR,emptyList()),state().assignment(f.assignment).generation,
                CredentialVerifier.digest(storeId,project,principal,credential,secret(credential.leastSignificantBits.toInt()))))
            assertIs<LogicalOutcome.Success>(assertIs<CommandResult.Settled>(app.execute(plannerToken,Auth3CommandCodec().encode(register))).receipt.outcome)
            val a=state().assignment(f.assignment);val snapshot=f.snapshot.copy(retainedLocatorId=id(59215))
            val snapshotJSON=StrictJson.encode(encodeWSnapshot(snapshot)).decodeToString()
            val model=obj("providerID" to str("synthetic"),"id" to str("no-call"),"variant" to str("default"))
            val taskJSON=identityCodec.encodeKey(f.task).decodeToString()
            val job=obj("formatVersion" to num(1),"assignmentId" to uuid(f.assignment),"generation" to str("1"),"intentId" to uuid(prepare),
                "workspaceId" to uuid(f.workspace),"intendedExecution" to encodeWExecutionIntent(intended),"taskJSON" to str(taskJSON),
                "profileJSON" to str(f.codec.encodeRecord(state().record(WorkFamily.PROFILES,f.profile),true).decodeToString()),
                "baseJSON" to str(StrictJson.encode(encodeWSnapshot(f.snapshot)).decodeToString()),"snapshotJSON" to str(snapshotJSON),
                "artifactLocatorId" to uuid(snapshot.retainedLocatorId),"epoch" to str("b".repeat(64)),"directory" to str("/MOCK-owned-worker"),
                "agent" to str("build"),"model" to model)
            val native=obj("sessionID" to str(intended.nativeSessionId),"directory" to str("/MOCK-owned-worker"),
                "parentID" to JNull,"fork" to JNull,"revert" to JNull,"agent" to str("build"),"model" to model,
                "permissions" to JArray(listOf(obj("action" to str("*"),"resource" to str("*"),"effect" to str("deny")))),
                "metadata" to obj("writhelm" to obj("kind" to str("passive-preparation-v1"),"assignmentId" to uuid(f.assignment),
                    "executionGeneration" to str("1"),"controllerId" to uuid(f.controller),"executionId" to uuid(intended.executionId),
                    "workspaceId" to uuid(f.workspace),"taskJSON" to str(taskJSON),"profileKeyJSON" to str(identityCodec.encodeKey(f.profile).decodeToString()))))
            fun witness(j:JsonValue)=obj("formatVersion" to num(1),"preparationJSON" to str(StrictJson.encode(j).decodeToString()),
                "snapshotJSON" to str(snapshotJSON),"contextCount" to num(0),"inboxCount" to num(0),"nativeRunning" to JBoolean(false),
                "nativeJSON" to str(StrictJson.encode(native).decodeToString()))
            val bind=CBindAssignment(f.assignment,a.generation,prepare,0,intended.nativeHostId,intended.nativeSessionId,f.workspace,
                listOf(WSourceVariant1Value(WSourceVariant1("artifact",snapshot))),emptyList())
            proof=witness(JObject(job.entries+("generation" to str("0"))))
            assertIs<LogicalOutcome.Rejected>(assertIs<CommandResult.Settled>(app.execute(plannerToken,f.codec.encodeCommand(WorkCommand(id(sequence++),project,CBindAssignmentOperation(bind))))).receipt.outcome)
            proof=witness(job);publish(CBindAssignmentOperation(bind))
            assertEquals("bound",state().assignment(f.assignment).state)
            assertEquals(intended.nativeSessionId,state().binding(next).execution.nativeSessionId)
            assertEquals(execution,state().binding(old).execution)
            assertContentEquals(checkpointBytes,f.codec.encodeRecord(state().resolve(checkpoint)))
            val start=id(59216);val startCorrelation=id(59217)
            publish(CRequestNativeTransitionOperation(CRequestNativeTransition(f.assignment,state().assignment(f.assignment).generation,
                start,startCorrelation,"start",null,emptyList())))
            f.runtimeFacts=f.runtimeFacts.copy(native=mapOf(start to WorkNativeObservation(next,start,startCorrelation,"start","confirmed",
                listOf(f.source),state().binding(next).execution,false,"bound")))
            publish(CObserveNativeTransitionOperation(CObserveNativeTransition(f.assignment,state().assignment(f.assignment).generation,
                start,0,"confirmed",listOf(f.source),emptyList())))
            publish(CUpdatePlanOperation(CUpdatePlan(WorkKey.Revision(project,id(59218),0),f.task,null,emptyList(),
                "Current successor tracker; original checkpoint stays attributed",null,emptyList(),next)),token(credential))
            val active=requireNotNull(latest);assertEquals("active",active.work.getValue(project).assignment(f.assignment).state)
            var nativeObserved=false
            val epoch="a".repeat(64);val fingerprint=Digest.of(byteArrayOf(12))
            val environment=ControllerProfileEnvironment(project,f.controller,intended.nativeHostId,epoch,
                {ObservedNativeProcess("2.2.5",fingerprint,epoch)},{fingerprint},
                NativeExecutionProbe { _,subject,purpose ->nativeObserved&&subject==next&&purpose=="retention" })
            val qualification=ControllerPhaseAdmission(project,environment)
            fun allowed(subject:WAssignmentSubject=next,executionId:java.util.UUID=intended.executionId)=
                qualification.qualified(active,project,subject,executionId,snapshot)
            assertFalse(allowed(),"Canonical ACTIVE alone is not native retention admission")
            nativeObserved=true
            assertTrue(allowed(),"Exact current successor uses its own current phase observation, not a generation-0 exception")
            assertFalse(allowed(old));assertFalse(allowed(executionId=f.intended.executionId))
            nativeObserved=false;assertFalse(allowed())
        }
    }
    @Test fun bindingRequiresMatchingPrivatePassiveObservationAndNeverStartsOrFencesWorker() {
        val f=ReviewAppFixture();var proof:JsonValue?=null
        var captured:H1BoundState?=null
        val delegate=H1RuntimeFacts { state,_ ->captured=state;H1ObservedFacts(state.basis,f.runtimeFacts,f.observations.qualifiedProfiles) }
        val observer=NativePreparationFacts(delegate,NativePreparationProofControl { assignment,generation ->
            if(assignment==f.assignment && generation==0L)proof else null
        },"a".repeat(64))
        H1Application.initialize(directory(),storeId,H1Genesis(f.base.core,f.base.authority.records(),f.base.work),H1Options(observer)).use { app ->
            assertIs<LogicalOutcome.Success>(assertIs<CommandResult.Settled>(app.execute(plannerToken,WorkCodec().encodeCommand(f.reserveCommand()))).receipt.outcome)
            assertIs<LogicalOutcome.Success>(assertIs<CommandResult.Settled>(app.execute(plannerToken,dev.writhelm.core.auth2.Auth3CommandCodec().encode(f.register()))).receipt.outcome)
            val state=app.coordinationCapture(plannerToken,project).work
            val snapshot=requireNotNull(state.task(f.task).base).code.single().copy(retainedLocatorId=id(59008))
            val taskJSON=identityCodec.encodeKey(f.task).decodeToString();val profileJSON=identityCodec.encodeKey(f.profile).decodeToString()
            val model=obj("providerID" to str("synthetic"),"id" to str("no-call"))
            val directory=str("/MOCK-owned-worker")
            val metadata=obj("writhelm" to obj("kind" to str("passive-preparation-v1"),"assignmentId" to uuid(f.assignment),"executionGeneration" to str("0"),
                "controllerId" to uuid(f.controller),"executionId" to uuid(f.intended.executionId),"workspaceId" to uuid(f.workspace),
                "taskJSON" to str(taskJSON),"profileKeyJSON" to str(profileJSON)))
            val native=obj("sessionID" to str(f.intended.nativeSessionId),"directory" to directory,"parentID" to JNull,"fork" to JNull,"revert" to JNull,
                "agent" to str("build"),"model" to model,"permissions" to JArray(listOf(obj("action" to str("*"),"resource" to str("*"),"effect" to str("deny")))),"metadata" to metadata)
            val snapshotJSON=StrictJson.encode(encodeWSnapshot(snapshot)).decodeToString()
            val job=obj("formatVersion" to num(1),"assignmentId" to uuid(f.assignment),"generation" to str("0"),"intentId" to uuid(f.intent),
                "workspaceId" to uuid(f.workspace),"intendedExecution" to encodeWExecutionIntent(f.intended),"taskJSON" to str(taskJSON),
                "profileJSON" to str(WorkCodec().encodeRecord(state.record(WorkFamily.PROFILES,f.profile),true).decodeToString()),
                "baseJSON" to str(StrictJson.encode(encodeWSnapshot(requireNotNull(state.task(f.task).base).code.single())).decodeToString()),
                "snapshotJSON" to str(snapshotJSON),"artifactLocatorId" to uuid(snapshot.retainedLocatorId),"epoch" to str("a".repeat(64)),
                "directory" to directory,"agent" to str("build"),"model" to model)
            fun witness(j:JsonValue=job,n:JsonValue=native)=obj("formatVersion" to num(1),"preparationJSON" to str(StrictJson.encode(j).decodeToString()),
                "snapshotJSON" to str(snapshotJSON),"contextCount" to num(0),"inboxCount" to num(0),"nativeRunning" to JBoolean(false),
                "nativeJSON" to str(StrictJson.encode(n).decodeToString()))
            var request=59010
            fun bind():CommandResult.Settled {
                val data=CBindAssignment(f.assignment,1,f.intent,0,f.intended.nativeHostId,f.intended.nativeSessionId,f.workspace,
                    listOf(WSourceVariant1Value(WSourceVariant1("artifact",snapshot))),emptyList())
                return assertIs<CommandResult.Settled>(app.execute(plannerToken,WorkCodec().encodeCommand(WorkCommand(id(request++),project,CBindAssignmentOperation(data)))))
            }
            assertIs<LogicalOutcome.Rejected>(bind().receipt.outcome)
            proof=witness(j=JObject(job.entries+("epoch" to str("invalid-retained-connection-label"))))
            assertIs<LogicalOutcome.Rejected>(bind().receipt.outcome)
            proof=witness(n=JObject(native.entries+("permissions" to JArray(listOf(obj("action" to str("*"),"resource" to str("*"),"effect" to str("allow")))))))
            assertIs<LogicalOutcome.Rejected>(bind().receipt.outcome)
            proof=witness()
            assertNotNull(observer.observe(requireNotNull(captured),project,CBindAssignment(f.assignment,1,f.intent,0,f.intended.nativeHostId,
                f.intended.nativeSessionId,f.workspace,listOf(WSourceVariant1Value(WSourceVariant1("artifact",snapshot))),emptyList())))
            // RUN-07: a well-formed historical connection label is not a process
            // incarnation or a reason to rebind an otherwise exact retained receiver.
            proof=witness(j=JObject(job.entries+("epoch" to str("b".repeat(64)))))
            assertNotNull(observer.observe(requireNotNull(captured),project,CBindAssignment(f.assignment,1,f.intent,0,f.intended.nativeHostId,
                f.intended.nativeSessionId,f.workspace,listOf(WSourceVariant1Value(WSourceVariant1("artifact",snapshot))),emptyList())))
            val wrongModel=JObject(model.entries+("variant" to str("unexpected-variant")))
            proof=witness(j=JObject(job.entries+("model" to wrongModel)),n=JObject(native.entries+("model" to wrongModel)))
            assertIs<LogicalOutcome.Rejected>(bind().receipt.outcome)
            // Pinned native 2.2.5 materializes the absent profile variant as literal default.
            val nativeDefault=JObject(model.entries+("variant" to str("default")))
            proof=witness(j=JObject(job.entries+("model" to nativeDefault)),n=JObject(native.entries+("model" to nativeDefault)))
            assertIs<LogicalOutcome.Success>(bind().receipt.outcome)
            val bound=app.coordinationCapture(plannerToken,project).work.assignment(f.assignment)
            assertEquals("bound",bound.state);assertNull(bound.currentIntent)
            assertEquals(f.intended.nativeSessionId,requireNotNull(bound.execution).nativeSessionId)
        }
    }
}
