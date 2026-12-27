// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import kotlin.test.*
import org.junit.jupiter.api.Test

/** K-RETRO pin tests, candidate model3 mechanical path (record_mechanical_retrospective through
 * MechanicalReservationReducer and MechanicalCommandCodec). The graph below reproduces the proven
 * ExecutionDescriptorsTest construction: a remediation task with a selected predecessor result, a
 * mechanical binding/assignment driven to the completed original state through legal derive edges,
 * so every retrospective check runs against real restored state rather than invented shortcuts. */
class RetrospectiveMechanicalPinTest {
    /** Completed mechanical graph plus the pre-completion snapshot for transition negatives. */
    private class MechanicalRetroGraph {
        val f=ReviewProbeFixture()
        val project=uid(1)
        val profileKey=WorkKey.Profile(project,uid(2),0)
        val reducer=MechanicalReservationReducer()
        val approvedDecision=ContextReference(RevisionKey(DocumentKey(project,uid(5110)),uid(5111)),
            Digest.of("revision".toByteArray()),Digest.of("context".toByteArray()))
        val patch=Utf8Content.fromText("synthetic exact mechanical patch\n")
        val witnesses=Utf8Content.fromText("synthetic retained original witnesses\n")
        val predecessor: WorkReference
        val task: WorkKey.TaskRevision
        val data: MechanicalBinding
        val binding: WorkReference
        val subject: WAssignmentSubject
        val actor: WorkExecutionInput
        val state: WorkState
        val unknownState: WorkState
        val base: WorkExternalFacts
        val predecessorResult: WResults
        init {
            f.active();predecessor=f.result()
            val selected=WorkCodec(modelVersion=3)
            fun record(k: WorkKey,p: WorkPayload)=WorkRecord(WorkRecordIdentity(payloadFamily(p),k),p)
            task=WorkKey.TaskRevision(project,uid(5100),0);val planKey=WorkKey.Revision(project,uid(5101),0)
            val manifest=record(WorkKey.Id(project,uid(5102)),WInputManifestsPayload(
                (f.state.record(WorkFamily.INPUT_MANIFESTS,f.manifestKey).payload as WInputManifestsPayload).value.copy(task=task)))
            val resource=WorkKey.Resource(project,uid(5103));val assignmentId=uid(5104)
            val producer=MechanicalProducerDescriptor(uid(5105),f.controller,uid(5106),uid(5107),WorkKey.Id(project,uid(5108)))
            data=MechanicalBinding(task,WorkReference(manifest.identity,selected.digest(manifest)),profileKey,producer,listOf(resource),
                DeclaredResultAuthorship(f.actor.principalId,listOf(f.actor.principalId,f.execution.principalId),listOf(predecessor)))
            val assignmentKey=WorkKey.Id(project,assignmentId)
            val assignmentRow=record(assignmentKey,WMechanicalAssignmentsPayload(MechanicalAssignment(0,data,null,"reserved")))
            val claimRow=record(resource,WClaimsPayload(WClaims(0,WClaimsHolderVariant0Value(
                WClaimsHolderVariant0("assignment",WAssignmentSubject(assignmentId,0))),producer.workspaceId,"held",emptyList(),f.source)))
            val rows=f.state.records.values+listOf(manifest,assignmentRow,claimRow,
                record(profileKey,WMechanicalProfilesPayload(MechanicalProfile("mechanical-text-v1",emptyList(),"checks-v1",
                    1024*1024,8*1024*1024,65536,60000,"E-COOP-1",emptyList(),"linux","unqualified"))),
                record(task,WTaskRevisionsPayload(f.task.copy(kind="remediation",executionProfile=profileKey,verificationPlan=planKey,
                    dependencies=listOf(WDependency(f.taskKey,"implemented",predecessor,emptyList(),"exact correction predecessor"))))),
                record(planKey,WVerificationPlansPayload(f.plan.copy(task=task))))
            var built=WorkState.restore(project,rows,f.state.bodies.values,modelVersion=3)
            val bindingRow=WorkRecord(WorkRecordIdentity(WorkFamily.ASSIGNMENT_BINDINGS,WorkKey.AssignmentBinding(project,assignmentId,0)),
                WMechanicalBindingsPayload(data))
            binding=WorkReference(bindingRow.identity,selected.digest(bindingRow))
            fun assignmentRowOf(value: MechanicalAssignment)=WorkRecord(assignmentRow.identity,WMechanicalAssignmentsPayload(value))
            var assignment=(built.records.getValue(assignmentRow.identity).payload as WMechanicalAssignmentsPayload).value
                .copy(generation=1,binding=binding,state="bound")
            built=built.derive(listOf(assignmentRowOf(assignment),bindingRow),emptyList())
            val opId=WorkRecordIdentity(WorkFamily.NATIVE_INTENTS,producer.operation)
            var operation=MechanicalOperation(0,WAssignmentSubject(assignmentId,0),binding,
                WorkBodyReference(patch.digest,patch.sizeBytes),WorkBodyReference(witnesses.digest,witnesses.sizeBytes),
                Digest.of(byteArrayOf(1)),Digest.of(byteArrayOf(2)),"pending",null,false,emptyList(),emptyList())
            fun operationRowOf(value: MechanicalOperation)=WorkRecord(opId,WMechanicalOperationsPayload(value))
            assignment=assignment.copy(generation=2,state="active")
            built=built.derive(listOf(assignmentRowOf(assignment),operationRowOf(operation)),listOf(patch,witnesses))
            operation=operation.copy(generation=1,outcome="unknown",observedDigest=operation.afterDigest)
            assignment=assignment.copy(generation=3,state="unknown")
            built=built.derive(listOf(assignmentRowOf(assignment),operationRowOf(operation)),emptyList())
            unknownState=built
            operation=operation.copy(generation=2,outcome="applied",writerCompleted=true,observations=listOf(f.source))
            assignment=assignment.copy(generation=4,state="completed")
            val claim=(built.records.getValue(claimRow.identity).payload as WClaimsPayload).value
            val free=claimRow.copy(payload=WClaimsPayload(claim.copy(generation=1,state="free",holder=null,workspaceId=null)))
            state=built.derive(listOf(assignmentRowOf(assignment),operationRowOf(operation),free),emptyList())
            subject=WAssignmentSubject(assignmentId,0)
            actor=WorkExecutionInput(data.authorship.declaredBy,uid(5109),data.producer.controllerId,null,null)
            base=WorkExternalFacts(emptySet(),setOf(approvedDecision),setOf((f.source as WSourceVariant1Value).value.artifact),
                emptyMap(),emptyMap(),emptySet(),emptySet(),emptySet(),setOf(data.manifest),emptyMap(),emptyMap(),emptySet())
            predecessorResult=(state.resolve(predecessor).payload as WResultsPayload).value
        }
    }

    private fun retrospectiveOperation(g: MechanicalRetroGraph,n: Int,value: WRetrospectives)=
        MechanicalCommandOperation.Retrospective(g.subject.assignmentId,4,WorkKey.Id(g.project,uid(n)),value)

    @Test fun `RT-01 mechanical retrospective binds the completed original assignment task and immutable key`() {
        val g=MechanicalRetroGraph();val wire=MechanicalCommandCodec()
        val noFindings=WRetrospectives(g.task,g.subject,null,"no-significant-new-findings",emptyList())
        val command=MechanicalCommand(uid(5150),g.project,retrospectiveOperation(g,5151,noFindings))
        assertEquals(command,wire.decode(wire.encode(command)))
        val effect=g.reducer.retrospective(g.state,command,g.actor,g.base)
        val identity=WorkRecordIdentity(WorkFamily.RETROSPECTIVES,WorkKey.Id(g.project,uid(5151)))
        assertEquals(setOf(identity),effect.after.records.keys-g.state.records.keys)
        assertEquals(noFindings,(effect.after.records.getValue(identity).payload as WRetrospectivesPayload).value)
        assertEquals(effect.after.records,WorkState.restore(g.project,effect.after.records.values,effect.after.bodies.values,modelVersion=3).records)
        // The mechanical path only exists under candidate model3 admission.
        assertEquals(WorkProblem.NOT_READY,assertFailsWith<WorkFault> { g.reducer.retrospective(g.f.state,command,g.actor,g.base) }.problem)
        // Stale assignment generation refuses before anything is written.
        assertEquals(WorkProblem.STALE_GENERATION,assertFailsWith<WorkFault> { g.reducer.retrospective(g.state,command.copy(
            operation=retrospectiveOperation(g,5151,noFindings).copy(generation=3)),g.actor,g.base) }.problem)
        // A not-yet-completed original assignment cannot hand off a retrospective.
        assertEquals(WorkProblem.INVALID_TRANSITION,assertFailsWith<WorkFault> { g.reducer.retrospective(g.unknownState,command.copy(
            operation=retrospectiveOperation(g,5151,noFindings).copy(generation=3)),g.actor,g.base) }.problem)
        // A retrospective naming another task refuses as an invalid subject.
        assertEquals(WorkProblem.INVALID_SUBJECT,assertFailsWith<WorkFault> { g.reducer.retrospective(g.state,command.copy(
            operation=retrospectiveOperation(g,5152,noFindings.copy(task=g.f.taskKey))),g.actor,g.base) }.problem)
        // Only the declared author of the original binding may record it.
        assertEquals(WorkProblem.INVALID_BINDING,assertFailsWith<WorkFault> {
            g.reducer.retrospective(g.state,command,g.actor.copy(principalId=uid(5153)),g.base) }.problem)
        // result must stay null: the command codec refuses a result-bound retrospective.
        assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> { wire.encode(command.copy(
            operation=retrospectiveOperation(g,5154,noFindings.copy(result=g.predecessor)))) }.problem)
        // The key is append-only: re-recording it refuses with a duplicate id and leaves the row intact.
        assertEquals(WorkProblem.DUPLICATE_ID,assertFailsWith<WorkFault> {
            g.reducer.retrospective(effect.after,command.copy(requestKey=uid(5155)),g.actor,g.base) }.problem)
        val findings=WRetrospectives(g.task,g.subject,null,"findings",listOf(WRetrospectivesObservationsItem(g.f.source,
            null,null,"consequence","cause hypothesis","uncertainty","retain-case",null,"rejected",null,emptyList())))
        val after2=g.reducer.retrospective(effect.after,command.copy(requestKey=uid(5156),
            operation=retrospectiveOperation(g,5157,findings)),g.actor,g.base).after
        assertSame(effect.after.records.getValue(identity),after2.records.getValue(identity))
    }

    @Test fun `RT-06 mechanical normative decision requires an owner approved knowledge reference`() {
        val g=MechanicalRetroGraph()
        val unapproved=ContextReference(RevisionKey(DocumentKey(g.project,uid(5160)),uid(5161)),
            Digest.of("other-revision".toByteArray()),Digest.of("other-context".toByteArray()))
        val item=WRetrospectivesObservationsItem(g.f.source,null,null,"consequence","cause hypothesis","uncertainty",
            "enforce-existing",null,"accepted-reference",unapproved,emptyList())
        val value=WRetrospectives(g.task,g.subject,null,"findings",listOf(item))
        val command=MechanicalCommand(uid(5162),g.project,retrospectiveOperation(g,5163,value))
        // The mechanical reducer surfaces the exact internal problem: an unapproved decision is a blocked input.
        assertEquals(WorkProblem.BLOCKED_INPUT,assertFailsWith<WorkFault> { g.reducer.retrospective(g.state,command,g.actor,g.base) }.problem)
        // The refused attempt left no partial row: the same head still accepts exactly one new record.
        val ok=command.copy(operation=retrospectiveOperation(g,5163,
            value.copy(observations=listOf(item.copy(normativeDecision=g.approvedDecision)))))
        val effect=g.reducer.retrospective(g.state,ok,g.actor,g.base)
        val identity=WorkRecordIdentity(WorkFamily.RETROSPECTIVES,WorkKey.Id(g.project,uid(5163)))
        assertEquals(setOf(identity),effect.after.records.keys-g.state.records.keys)
        assertEquals(g.approvedDecision,(effect.after.records.getValue(identity).payload as WRetrospectivesPayload).value.observations.single().normativeDecision)
    }

    @Test fun `RT-07 mechanical effect evidence and observed sources must resolve and keep order`() {
        val g=MechanicalRetroGraph()
        val item=WRetrospectivesObservationsItem(g.f.source,null,null,"consequence","cause hypothesis","uncertainty",
            "retain-case",null,"open",null,listOf(g.data.manifest,g.binding))
        val value=WRetrospectives(g.task,g.subject,null,"findings",listOf(item))
        val command=MechanicalCommand(uid(5164),g.project,retrospectiveOperation(g,5165,value))
        val effect=g.reducer.retrospective(g.state,command,g.actor,g.base)
        val identity=WorkRecordIdentity(WorkFamily.RETROSPECTIVES,WorkKey.Id(g.project,uid(5165)))
        // Existing evidence references survive losslessly in the supplied order.
        assertEquals(listOf(g.data.manifest,g.binding),
            (effect.after.records.getValue(identity).payload as WRetrospectivesPayload).value.observations.single().effectEvidence)
        // A non-existent evidence record refuses before any write.
        val missing=WorkReference(WorkRecordIdentity(WorkFamily.RESULTS,WorkKey.Id(g.project,uid(5166))),Digest.of("missing".toByteArray()))
        assertEquals(WorkProblem.INVALID_REFERENCE,assertFailsWith<WorkFault> { g.reducer.retrospective(g.state,command.copy(
            operation=retrospectiveOperation(g,5167,value.copy(observations=listOf(item.copy(effectEvidence=listOf(missing))))),
            requestKey=uid(5168)),g.actor,g.base) }.problem)
        // An observed artifact that was not retained as a fact is an invalid subject, not evidence.
        val foreign=g.f.snapshot.copy(retainedLocatorId=uid(5169))
        assertEquals(WorkProblem.INVALID_SUBJECT,assertFailsWith<WorkFault> { g.reducer.retrospective(g.state,command.copy(
            operation=retrospectiveOperation(g,5170,value.copy(observations=listOf(item.copy(
                observed=WSourceVariant1Value(WSourceVariant1("artifact",foreign)))))),requestKey=uid(5171)),g.actor,g.base) }.problem)
        // The retrospective for the completed mechanical assignment rebinds nothing: every native
        // assignment and binding record stays byte-identical.
        assertEquals(g.state.records.filterValues { it.payload is WAssignmentsPayload },
            effect.after.records.filterValues { it.payload is WAssignmentsPayload })
        assertEquals(g.state.records.filterValues { it.payload is WAssignmentBindingsPayload },
            effect.after.records.filterValues { it.payload is WAssignmentBindingsPayload })
        assertEquals(g.state.records.filterValues { it.payload is WMechanicalAssignmentsPayload },
            effect.after.records.filterValues { it.payload is WMechanicalAssignmentsPayload })
    }

    @Test fun `RT-01 RT-04 mechanical command codec enforces outcome coupling subject binding and closed enums`() {
        val g=MechanicalRetroGraph();val wire=MechanicalCommandCodec()
        val item=WRetrospectivesObservationsItem(g.f.source,null,null,"consequence","cause hypothesis","uncertainty",
            "boundary-fix",null,"proposed",null,emptyList())
        fun command(value: WRetrospectives)=MechanicalCommand(uid(5172),g.project,retrospectiveOperation(g,5173,value))
        val base=command(WRetrospectives(g.task,g.subject,null,"findings",listOf(item)))
        assertEquals(base,wire.decode(wire.encode(base)))
        // Outcome/observations coupling and closed enums refuse at command admission.
        assertFailsWith<CodecFault> { wire.encode(command(WRetrospectives(g.task,g.subject,null,"no-significant-new-findings",listOf(item)))) }
        assertFailsWith<CodecFault> { wire.encode(command(WRetrospectives(g.task,g.subject,null,"findings",emptyList()))) }
        for(outcome in listOf("ok","","sop-created"))
            assertFailsWith<CodecFault>(outcome) { wire.encode(command(WRetrospectives(g.task,g.subject,null,outcome,listOf(item)))) }
        for(measure in listOf("rewrite-task","auto-sop","","TASK-INPUT"))
            assertFailsWith<CodecFault>(measure) { wire.encode(command(WRetrospectives(g.task,g.subject,null,"findings",
                listOf(item.copy(measure=measure))))) }
        for(status in listOf("mandatory","approved","active-norm",""))
            assertFailsWith<CodecFault>(status) { wire.encode(command(WRetrospectives(g.task,g.subject,null,"findings",
                listOf(item.copy(status=status))))) }
        // accepted-reference without a decision reference violates the record shape.
        assertFailsWith<CodecFault> { wire.encode(command(WRetrospectives(g.task,g.subject,null,"findings",
            listOf(item.copy(status="accepted-reference"))))) }
        // The subject must be the original generation-0 assignment of this command's assignment id.
        assertFailsWith<CodecFault> { wire.encode(command(WRetrospectives(g.task,g.subject.copy(generation=1),null,"findings",listOf(item)))) }
        assertFailsWith<CodecFault> { wire.encode(MechanicalCommand(uid(5174),uid(5175),
            retrospectiveOperation(g,5176,WRetrospectives(g.task,g.subject,null,"findings",listOf(item))))) }
    }

    @Test fun `RT-08 mechanical result handoff requires the exactly bound retrospective record`() {
        val g=MechanicalRetroGraph();val codec=WorkCodec(modelVersion=3)
        val retroRow=WorkRecord(WorkRecordIdentity(WorkFamily.RETROSPECTIVES,WorkKey.Id(g.project,uid(5180))),
            WRetrospectivesPayload(WRetrospectives(g.task,g.subject,null,"no-significant-new-findings",emptyList())))
        val retroRef=WorkReference(retroRow.identity,codec.digest(retroRow))
        val result=MechanicalResultDescriptor(WorkKey.Id(g.project,uid(5181)),MechanicalResult(g.task,g.subject,g.data.producer,
            g.data.manifest,g.predecessorResult.artifacts,g.predecessorResult.changes,emptyList(),emptyList(),retroRef,emptyList(),
            WorkBodyReference(g.patch.digest,g.patch.sizeBytes),g.data.authorship))
        val resultRow=WorkRecord(WorkRecordIdentity(WorkFamily.RESULTS,result.key),WMechanicalResultsPayload(result.value))
        // Without the retrospective record in the graph the mechanical result cannot even be derived.
        assertFailsWith<CodecFault> { g.state.derive(listOf(resultRow),emptyList()) }
        // A retrospective bound to another task/assignment cannot serve this result.
        val foreign=WorkRecord(WorkRecordIdentity(WorkFamily.RETROSPECTIVES,WorkKey.Id(g.project,uid(5182))),
            WRetrospectivesPayload(WRetrospectives(g.f.taskKey,g.f.worker.assignment!!,null,"no-significant-new-findings",emptyList())))
        val withForeign=g.state.derive(listOf(foreign),emptyList())
        assertFailsWith<CodecFault> { withForeign.derive(listOf(WorkRecord(resultRow.identity,
            WMechanicalResultsPayload(result.value.copy(retrospective=WorkReference(foreign.identity,codec.digest(foreign)))))),emptyList()) }
        // With the exactly bound no-new-findings retrospective the result derives: no SOP was forced.
        val withRetro=g.state.derive(listOf(retroRow),emptyList())
        val submitted=withRetro.derive(listOf(resultRow),emptyList())
        assertEquals(retroRef,(submitted.records.getValue(resultRow.identity).payload as WMechanicalResultsPayload).value.retrospective)
        assertEquals(submitted.records,WorkState.restore(g.project,submitted.records.values,submitted.bodies.values,modelVersion=3).records)
    }
}
