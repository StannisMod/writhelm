// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.store.*
import dev.writhelm.core.work.*
import org.junit.jupiter.api.Test
import kotlin.test.*

/** Actual canonical enrollment/bind; external passive observer is explicit MOCK. Node separately
 * verifies actual owned Git/worktree bytes and original SDK-shaped receiver reconciliation. */
class NativePreparationFactsTest {
    @Test fun missingPassiveProofRefusesWithoutBinding()=bindingCase("missing")
    @Test fun permissivePassiveReceiverRefusesWithoutBinding()=bindingCase("permissions")
    @Test fun wrongModelVariantRefusesWithoutBinding()=bindingCase("variant")
    @Test fun defaultNativeVariantBindsWithoutStartingWorker()=bindingCase("default")
    @Test fun ordinaryPassiveProofBindsWithoutStartingWorker()=bindingCase("ordinary")
    @Test fun retainedPassiveProofSurvivesLogicalHostRestartWithoutProcessRebinding()=bindingCase("epoch")
    @Test fun splitHostProofBindsOnlyWithExplicitOriginalControllerProvenance()=bindingCase("split")
    @Test fun splitHostProofRefusesChangedOriginalControllerSession()=bindingCase("split-wrong-origin")
    @Test fun splitHostProofRefusesChangedWorkerHost()=bindingCase("split-wrong-host")
    @Test fun splitHostCompositionCannotFallBackToLegacyProof()=bindingCase("split-missing")
    @Test fun legacyHostCannotSilentlyAdoptSplitHostProof()=bindingCase("split-legacy-host")
    private fun bindingCase(case:String) {
        val f=ReviewAppFixture();var proof:JsonValue?=null
        val source=Model2ControllerExecution(f.controller,id(59020),id(59021),"ses_original_controller")
        val split=case.startsWith("split")&&case!="split-legacy-host"
        val delegate=H1RuntimeFacts { state,_ ->H1ObservedFacts(state.basis,f.runtimeFacts,f.observations.qualifiedProfiles) }
        val observer=NativePreparationFacts(delegate,NativePreparationProofControl { assignment,generation ->
            if(assignment==f.assignment && generation==0L)proof else null
        },"a".repeat(64),if(split)source else null,if(split)"c".repeat(64)else null)
        H1Application.initialize(directory(),storeId,H1Genesis(f.base.core,f.base.authority.records(),f.base.work),H1Options(observer)).use { app ->
            assertIs<LogicalOutcome.Success>(assertIs<CommandResult.Settled>(app.execute(plannerToken,WorkCodec().encodeCommand(f.reserveCommand()))).receipt.outcome)
            assertIs<LogicalOutcome.Success>(assertIs<CommandResult.Settled>(app.execute(plannerToken,dev.writhelm.core.auth2.Auth3CommandCodec().encode(f.register()))).receipt.outcome)
            val state=app.coordinationCapture(plannerToken,project).work
            val snapshot=requireNotNull(state.task(f.task).base).code.single().copy(retainedLocatorId=id(59008))
            val taskJSON=identityCodec.encodeKey(f.task).decodeToString();val profileJSON=identityCodec.encodeKey(f.profile).decodeToString()
            val profileRecordJSON=WorkCodec().encodeRecord(state.record(WorkFamily.PROFILES,f.profile),true).decodeToString()
            // Session permission invariant: the mock receiver carries exactly the create-time set
            // derived from the canonical profile record and binding template, as the real adapter
            // creates it; no deny-all append or post-start permission write exists anymore.
            val createPermissions=requireNotNull(receiverCreatePermissions(StrictJson.decode(profileRecordJSON.toByteArray()),f.intended.template))
            val model=obj("providerID" to str("synthetic"),"id" to str("no-call"))
            val directory=str("/MOCK-owned-worker")
            val metadata=obj("writhelm" to obj("kind" to str("passive-preparation-v1"),"assignmentId" to uuid(f.assignment),"executionGeneration" to str("0"),
                "controllerId" to uuid(f.controller),"executionId" to uuid(f.intended.executionId),"workspaceId" to uuid(f.workspace),
                "taskJSON" to str(taskJSON),"profileKeyJSON" to str(profileJSON)))
            val native=obj("sessionID" to str(f.intended.nativeSessionId),"directory" to directory,"parentID" to JNull,"fork" to JNull,"revert" to JNull,
                "agent" to str("build"),"model" to model,"permissions" to createPermissions,"metadata" to metadata)
            val snapshotJSON=StrictJson.encode(encodeWSnapshot(snapshot)).decodeToString()
            val job=obj("formatVersion" to num(1),"assignmentId" to uuid(f.assignment),"generation" to str("0"),"intentId" to uuid(f.intent),
                "workspaceId" to uuid(f.workspace),"intendedExecution" to encodeWExecutionIntent(f.intended),"taskJSON" to str(taskJSON),
                "profileJSON" to str(profileRecordJSON),
                "baseJSON" to str(StrictJson.encode(encodeWSnapshot(requireNotNull(state.task(f.task).base).code.single())).decodeToString()),
                "snapshotJSON" to str(snapshotJSON),"artifactLocatorId" to uuid(snapshot.retainedLocatorId),"epoch" to str("a".repeat(64)),
                "directory" to directory,"agent" to str("build"),"model" to model)
            fun witness(j:JsonValue=job,n:JsonValue=native)=obj("formatVersion" to num(1),"preparationJSON" to str(StrictJson.encode(j).decodeToString()),
                "snapshotJSON" to str(snapshotJSON),"contextCount" to num(0),"inboxCount" to num(0),"nativeRunning" to JBoolean(false),
                "nativeJSON" to str(StrictJson.encode(n).decodeToString()))
            fun splitWitness(changes:Map<String,JsonValue> = emptyMap()):JsonValue {
                val protocol=obj("formatVersion" to num(2),"kind" to str("split-host-passive-v2"),
                    "preparationDigest" to digest(dev.writhelm.core.knowledge.Digest.of(StrictJson.encode(job))),
                    "originHostId" to uuid(source.nativeHostId),"originSessionID" to str(source.nativeSessionId),
                    "originEpoch" to str("c".repeat(64)),"workerHostId" to uuid(f.intended.nativeHostId),"workerEpoch" to str("a".repeat(64)))
                return JObject(witness().entries+("formatVersion" to num(2))+
                    ("protocolJSON" to str(StrictJson.encode(JObject(protocol.entries+changes)).decodeToString())))
            }
            var request=59010
            fun bind():CommandResult.Settled {
                val data=CBindAssignment(f.assignment,1,f.intent,0,f.intended.nativeHostId,f.intended.nativeSessionId,f.workspace,
                    listOf(WSourceVariant1Value(WSourceVariant1("artifact",snapshot))),emptyList())
                return assertIs<CommandResult.Settled>(app.execute(plannerToken,WorkCodec().encodeCommand(WorkCommand(id(request++),project,CBindAssignmentOperation(data)))))
            }
            val wrongModel=JObject(model.entries+("variant" to str("unexpected-variant")))
            // Pinned native 2.2.5 materializes the absent profile variant as literal default.
            val nativeDefault=JObject(model.entries+("variant" to str("default")))
            proof=when(case) {
                "missing" ->null
                "epoch" ->witness(j=JObject(job.entries+("epoch" to str("b".repeat(64)))))
                "permissions" ->witness(n=JObject(native.entries+("permissions" to JArray(listOf(obj("action" to str("*"),"resource" to str("*"),"effect" to str("allow")))))))
                "variant" ->witness(j=JObject(job.entries+("model" to wrongModel)),n=JObject(native.entries+("model" to wrongModel)))
                "default" ->witness(j=JObject(job.entries+("model" to nativeDefault)),n=JObject(native.entries+("model" to nativeDefault)))
                "ordinary" ->witness()
                "split","split-legacy-host" ->splitWitness()
                "split-wrong-origin" ->splitWitness(mapOf("originSessionID" to str("ses_another_controller")))
                "split-wrong-host" ->splitWitness(mapOf("workerHostId" to uuid(source.nativeHostId)))
                "split-missing" ->witness()
                else ->error("Unknown test case")
            }
            val reply=bind()
            val bound=app.coordinationCapture(plannerToken,project).work.assignment(f.assignment)
            if(case in setOf("missing","permissions","variant","split-wrong-origin","split-wrong-host","split-missing","split-legacy-host")) {
                assertEquals("NATIVE_UNKNOWN",assertIs<LogicalOutcome.Rejected>(reply.receipt.outcome).code)
                assertTrue(reply.receipt.writes.isEmpty())
                assertEquals("reserved",bound.state);assertNull(bound.execution)
                assertEquals(WorkKey.Id(project,f.intent),bound.currentIntent)
            } else {
                assertIs<LogicalOutcome.Success>(reply.receipt.outcome)
                assertEquals("bound",bound.state);assertNull(bound.currentIntent)
                assertEquals(f.intended.nativeSessionId,requireNotNull(bound.execution).nativeSessionId)
            }
        }
    }
}
