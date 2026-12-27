// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

/** K-RETRO pin tests, canonical model2 path (CRecordRetrospectiveOperation through WorkReducer,
 * WorkCodec record admission and the finished-handoff hook). Every negative violates exactly one
 * predicate of an otherwise valid retrospective and asserts the exact refusal vocabulary plus an
 * unchanged published state. Only mechanically implemented guarantees are pinned here; semantic
 * diagnosis/SOP-content checks that the service does not implement are listed in the audit
 * manifest, not faked. */
class RetrospectiveContractPinTest {
    private fun item(f: ReviewProbeFixture,
        observed: WSource=WSourceVariant1Value(WSourceVariant1("artifact",f.snapshot)),
        expectation: WSource?=WSourceVariant2Value(WSourceVariant2("work",f.manifest)),
        newExpectation: String?="expected new boundary",
        consequence: String="consequence: exact stage result diverged from the plan",
        causeHypothesis: String="hypothesis: race condition, not a verified cause",
        uncertainty: String="unverified single incident",
        measure: String="boundary-fix",proposal: WorkBodyReference?=null,status: String="proposed",
        normativeDecision: KnowledgeReference?=null,effectEvidence: List<WorkReference> = emptyList()) =
        CRecordRetrospectiveDataObservationsItem(observed,expectation,newExpectation,consequence,
            causeHypothesis,uncertainty,measure,proposal,status,normativeDecision,effectEvidence)

    private fun retro(f: ReviewProbeFixture,n: Int,outcome: String="findings",
        observations: List<CRecordRetrospectiveDataObservationsItem> = listOf(item(f)),
        task: WorkKey.TaskRevision=f.taskKey,assignment: WAssignmentSubject=f.worker.assignment!!,
        result: WorkReference?=null,bodies: List<CRecordRetrospectiveBodiesItem> = emptyList()) =
        CRecordRetrospectiveOperation(CRecordRetrospective(WorkKey.Id(f.project,uid(n)),
            CRecordRetrospectiveData(task,assignment,result,outcome,observations),bodies))

    private fun retroIdentity(f: ReviewProbeFixture,n: Int)=WorkRecordIdentity(WorkFamily.RETROSPECTIVES,WorkKey.Id(f.project,uid(n)))
    private fun stored(f: ReviewProbeFixture,n: Int)=(f.state.records.getValue(retroIdentity(f,n)).payload as WRetrospectivesPayload).value

    @Test fun `RT-01 explicit no-findings and findings outcomes are coupled to observations and closed at admission`() {
        val f=ReviewProbeFixture();f.active();val subject=f.worker.assignment!!
        // Positive: an explicit no-significant-new-findings outcome with no observations is valid
        // record admission; it does not force a fabricated SOP (RT-01/RT-08).
        f.apply(retro(f,4101,"no-significant-new-findings",emptyList()),f.worker)
        assertEquals("no-significant-new-findings",stored(f,4101).outcome)
        assertTrue(stored(f,4101).observations.isEmpty())
        // Positive: findings with one fully attributed observation is valid.
        f.apply(retro(f,4102,"findings",listOf(item(f))),f.worker)
        assertEquals("findings",stored(f,4102).outcome)
        assertEquals(1,stored(f,4102).observations.size)
        // Record-level admission (independent of the reducer) refuses both couplings.
        val codec=WorkCodec()
        val validItem=WRetrospectivesObservationsItem(WSourceVariant1Value(WSourceVariant1("artifact",f.snapshot)),
            WSourceVariant2Value(WSourceVariant2("work",f.manifest)),null,"consequence","hypothesis","uncertainty",
            "retain-case",null,"open",null,emptyList())
        for(bad in listOf(WRetrospectives(f.taskKey,subject,null,"findings",emptyList()),
            WRetrospectives(f.taskKey,subject,null,"no-significant-new-findings",listOf(validItem)))) {
            val row=WorkRecord(retroIdentity(f,4107),WRetrospectivesPayload(bad))
            assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> { codec.encodeRecord(row) }.problem)
        }
        val good=WorkRecord(retroIdentity(f,4108),WRetrospectivesPayload(WRetrospectives(f.taskKey,subject,null,"no-significant-new-findings",emptyList())))
        assertEquals(good,codec.decodeRecord(codec.encodeRecord(good)))
        // Command admission refuses the same couplings before any state is touched.
        val before=f.state
        for(op in listOf(retro(f,4103,"no-significant-new-findings",listOf(item(f))),
            retro(f,4104,"findings",emptyList()))) {
            assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> { f.apply(op,f.worker) }.problem)
            assertSame(before,f.state)
        }
        assertEquals(before.records,f.state.records);assertEquals(before.bodies,f.state.bodies)
        // Unknown outcome values are refused by the closed decoder enum (single violated predicate:
        // the enum; the cross-field coupling holds because observations are non-empty).
        for(outcome in listOf("ok","","sop-created","significant-new-findings"))
            assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> {
                f.apply(retro(f,4105,outcome),f.worker) }.problem,outcome)
        assertSame(before,f.state)
    }

    @Test fun `RT-01 retrospective binding refuses foreign task assignment generation and actor atomically`() {
        val f=ReviewProbeFixture();f.active();val before=f.state
        // A retrospective bound to a task revision other than the assignment's own binding task is
        // refused by the restored graph (binding/task agreement, WorkState WRetrospectivesPayload rule).
        assertEquals(WorkProblem.INVALID_REFERENCE,assertFailsWith<WorkFault> {
            f.apply(retro(f,4110,task=f.taskKey.copy(revision=7)),f.worker) }.problem)
        // An assignment id that owns no record refuses with the narrowed not-found vocabulary.
        assertEquals(WorkProblem.INVALID_REFERENCE,assertFailsWith<WorkFault> {
            f.apply(retro(f,4111,assignment=WAssignmentSubject(uid(4199),0)),f.worker) }.problem)
        // A stale execution generation of an otherwise own assignment is a wrong assignment.
        assertEquals(WorkProblem.WRONG_ASSIGNMENT,assertFailsWith<WorkFault> {
            f.apply(retro(f,4112,assignment=WAssignmentSubject(f.assignmentId,1)),f.worker) }.problem)
        // The controller actor cannot record the worker's attributed retrospective.
        assertEquals(WorkProblem.WRONG_ASSIGNMENT,assertFailsWith<WorkFault> {
            f.apply(retro(f,4113),f.actor) }.problem)
        assertSame(before,f.state);assertEquals(before.records,f.state.records);assertEquals(before.bodies,f.state.bodies)
        // Positive control: the exact own subject and task is accepted and stored.
        f.apply(retro(f,4114),f.worker)
        assertEquals(f.taskKey,stored(f,4114).task)
        assertEquals(f.worker.assignment,stored(f,4114).assignment)
    }

    @Test fun `RT-01 existing retrospective key cannot be overwritten and history stays append-only`() {
        val f=ReviewProbeFixture();f.active()
        f.apply(retro(f,4120),f.worker)
        val identity=retroIdentity(f,4120);val first=f.state.records.getValue(identity)
        val before=f.state
        // RETROSPECTIVES is an immutable family: put without expectation requires the key to be new,
        // so re-recording the same key with different content is a duplicate-id refusal, not a rewrite.
        assertEquals(WorkProblem.DUPLICATE_ID,assertFailsWith<WorkFault> {
            f.apply(retro(f,4120,"no-significant-new-findings",emptyList()),f.worker) }.problem)
        assertEquals(WorkProblem.DUPLICATE_ID,assertFailsWith<WorkFault> {
            f.apply(retro(f,4120,observations=listOf(item(f,status="rejected"))),f.worker) }.problem)
        assertSame(before,f.state);assertSame(first,f.state.records.getValue(identity))
        // A second retrospective under a new key appends without touching the first record.
        f.apply(retro(f,4121,observations=listOf(item(f,measure="retain-case",status="rejected"))),f.worker)
        assertSame(first,f.state.records.getValue(identity))
        assertEquals(2,f.state.records.values.count { it.payload is WRetrospectivesPayload })
        assertEquals(before.bodies,f.state.bodies)
    }

    @Test fun `RT-02 eleven observation fields stay separate lossless and the item shape is closed`() {
        val f=ReviewProbeFixture()
        val observed=WSourceVariant1Value(WSourceVariant1("artifact",f.snapshot))
        val expectation=WSourceVariant2Value(WSourceVariant2("work",f.manifest))
        val proposalContent=Utf8Content.fromText("scoped SOP candidate: trigger, required behavior, exclusions\r\n")
        val proposal=WorkBodyReference(proposalContent.digest,proposalContent.sizeBytes)
        val value=WRetrospectivesObservationsItem(observed,expectation,"expected new boundary",
            "consequence: exact stage result diverged from the plan",
            "hypothesis: race condition, not a verified cause","unverified single incident",
            "propose-norm",proposal,"proposed",null,listOf(f.manifest))
        // Wire round-trip keeps every one of the eleven fields exactly: observed source A is not
        // merged with the prior-expectation reference B, the new expectation stays labelled text,
        // and the cause stays a hypothesis field rather than becoming observed fact.
        val decoded=decodeWRetrospectivesObservationsItem(encodeWRetrospectivesObservationsItem(value))
        assertEquals(value,decoded)
        assertEquals(observed,decoded.observed)
        assertEquals(expectation,decoded.expectation)
        assertEquals("expected new boundary",decoded.newExpectation)
        assertEquals("consequence: exact stage result diverged from the plan",decoded.consequence)
        assertEquals("hypothesis: race condition, not a verified cause",decoded.causeHypothesis)
        assertEquals("unverified single incident",decoded.uncertainty)
        assertEquals("propose-norm",decoded.measure)
        assertEquals(proposal,decoded.proposal)
        assertEquals("proposed",decoded.status)
        assertNull(decoded.normativeDecision)
        assertEquals(listOf(f.manifest),decoded.effectEvidence)
        assertFalse(decoded.observed==decoded.expectation)
        val w=WRetrospectives(f.taskKey,f.worker.assignment!!,null,"findings",listOf(value))
        assertEquals(w,decodeWRetrospectives(encodeWRetrospectives(w)))
        val row=WorkRecord(retroIdentity(f,4130),WRetrospectivesPayload(w))
        assertEquals(row,WorkCodec().decodeRecord(WorkCodec().encodeRecord(row)))
        // The decoder requires the exact eleven-key set, including nullable keys.
        val json=encodeWRetrospectivesObservationsItem(value) as JObject
        for(key in listOf("observed","expectation","newExpectation","consequence","causeHypothesis",
            "uncertainty","measure","proposal","status","normativeDecision","effectEvidence"))
            assertFailsWith<CodecFault>(key) { decodeWRetrospectivesObservationsItem(JObject(json.entries-key)) }
        // Invented extra fields cannot smuggle in owner approval or verification.
        for(extra in listOf("ownerApproved" to JBoolean(true),"verified" to JBoolean(true)))
            assertFailsWith<CodecFault> { decodeWRetrospectivesObservationsItem(JObject(json.entries+extra)) }
        val top=encodeWRetrospectives(w) as JObject
        for(key in listOf("task","assignment","result","outcome","observations"))
            assertFailsWith<CodecFault>(key) { decodeWRetrospectives(JObject(top.entries-key)) }
        // Mandatory analysis fields must be non-blank; empty uncertainty and null optional fields stay valid.
        for(bad in listOf("consequence" to str(""),"consequence" to str("   "),
            "causeHypothesis" to str(""),"causeHypothesis" to str(" "),  "newExpectation" to str(" ")))
            assertFailsWith<CodecFault> { decodeWRetrospectivesObservationsItem(JObject(json.entries+bad)) }
        assertEquals(value.copy(uncertainty="",proposal=null,newExpectation=null,expectation=null),
            decodeWRetrospectivesObservationsItem(JObject(json.entries+("uncertainty" to str(""))+
                ("proposal" to JNull)+("newExpectation" to JNull)+("expectation" to JNull))))
    }

    @Test fun `RT-02 worker hypothesis and invented expectation do not mutate task design or normative records`() {
        val f=ReviewProbeFixture();f.active();val before=f.state
        val claimed=item(f,newExpectation="new invented rule not previously required",
            consequence="worker asserts the design must change",
            causeHypothesis="worker claims design must change",uncertainty="unverified",
            measure="propose-norm",proposal=null,status="proposed",normativeDecision=null)
        f.apply(retro(f,4140,"findings",listOf(claimed)),f.worker)
        val identity=retroIdentity(f,4140);val added=f.state.records.getValue(identity)
        // Exactly one record is added and nothing else in the published state changes byte-for-byte:
        // no task revision, no plan, no approval, no acceptance, no disposition, no body.
        assertEquals(before.records+(identity to added),f.state.records)
        assertEquals(before.bodies,f.state.bodies)
        assertEquals(before.record(WorkFamily.TASK_REVISIONS,f.taskKey),f.state.record(WorkFamily.TASK_REVISIONS,f.taskKey))
        for(family in listOf(WorkFamily.VERIFICATION_PLANS,WorkFamily.ACCEPTANCES,WorkFamily.DISPOSITIONS))
            assertEquals(before.records.values.count { it.identity.family==family },
                f.state.records.values.count { it.identity.family==family },family.tag)
        // The stored report keeps its label: hypothesis and proposal, not owner approval.
        val storedValue=(added.payload as WRetrospectivesPayload).value
        assertEquals("proposed",storedValue.observations.single().status)
        assertNull(storedValue.observations.single().normativeDecision)
        assertNull(storedValue.observations.single().proposal)
        assertEquals("new invented rule not previously required",storedValue.observations.single().newExpectation)
    }

    @Test fun `RT-04 measures and statuses are closed sets and fixes do not widen the task contract`() {
        val f=ReviewProbeFixture();f.active()
        val measures=listOf("task-input","factual-memory","owner-question","enforce-existing","boundary-fix","propose-norm","retain-case")
        measures.forEachIndexed { index,measure ->
            f.apply(retro(f,4150+index,"findings",listOf(item(f,measure=measure))),f.worker)
            assertEquals(measure,stored(f,4150+index).observations.single().measure)
        }
        for((index,status) in listOf("proposed","rejected","open").withIndex()) {
            f.apply(retro(f,4163+index,"findings",listOf(item(f,measure="retain-case",status=status))),f.worker)
            assertEquals(status,stored(f,4163+index).observations.single().status)
        }
        // accepted-reference additionally requires an owner decision reference (record shape rule).
        val decision=ContextReference(RevisionKey(DocumentKey(f.project,uid(4170)),uid(4171)),
            Digest.of("revision".toByteArray()),Digest.of("context".toByteArray()))
        f.facts=f.facts.copy(approvedDecisions=setOf(decision))
        f.apply(retro(f,4172,"findings",listOf(item(f,measure="enforce-existing",status="accepted-reference",normativeDecision=decision))),f.worker)
        assertEquals("accepted-reference",stored(f,4172).observations.single().status)
        // Closed sets, case-sensitive; the worker cannot invent a measure or self-approve a status.
        val before=f.state
        for(bad in listOf("rewrite-task","auto-sop","","TASK-INPUT","Propose-Norm"))
            assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> {
                f.apply(retro(f,4173,"findings",listOf(item(f,measure=bad))),f.worker) }.problem,bad)
        for(bad in listOf("mandatory","approved","active-norm","","Accepted-Reference"))
            assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> {
                f.apply(retro(f,4174,"findings",listOf(item(f,status=bad))),f.worker) }.problem,bad)
        assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> {
            f.apply(retro(f,4175,"findings",listOf(item(f,status="accepted-reference"))),f.worker) }.problem)
        assertSame(before,f.state);assertEquals(before.records,f.state.records)
        // Recording propose-norm and boundary-fix measures changed no task contract field.
        assertEquals(before.record(WorkFamily.TASK_REVISIONS,f.taskKey),f.state.record(WorkFamily.TASK_REVISIONS,f.taskKey))
        assertEquals(before.records.filterValues { it.payload is WAssignmentsPayload },
            f.state.records.filterValues { it.payload is WAssignmentsPayload })
    }

    @Test fun `RT-06 CT-04 unapproved normative decision blocks and a labelled proposal never becomes mandatory`() {
        val f=ReviewProbeFixture();f.active()
        val approved=ContextReference(RevisionKey(DocumentKey(f.project,uid(4180)),uid(4181)),
            Digest.of("revision-a".toByteArray()),Digest.of("context-a".toByteArray()))
        val unapproved=ContextReference(RevisionKey(DocumentKey(f.project,uid(4182)),uid(4183)),
            Digest.of("revision-b".toByteArray()),Digest.of("context-b".toByteArray()))
        f.facts=f.facts.copy(approvedDecisions=setOf(approved))
        val before=f.state
        // A formally valid knowledge reference that was never owner-approved blocks the recording.
        // The canonical record_retrospective vocabulary narrows the internal BLOCKED_INPUT to
        // INVALID_REFERENCE (WorkRefusalRegistry has no BLOCKED_INPUT for this operation).
        assertEquals(WorkProblem.INVALID_REFERENCE,assertFailsWith<WorkFault> {
            f.apply(retro(f,4184,"findings",listOf(item(f,measure="enforce-existing",
                status="accepted-reference",normativeDecision=unapproved))),f.worker) }.problem)
        assertSame(before,f.state);assertEquals(before.records,f.state.records)
        // Positive control: an actually approved decision is stored with exact revision and digests.
        f.apply(retro(f,4185,"findings",listOf(item(f,measure="enforce-existing",
            status="accepted-reference",normativeDecision=approved))),f.worker)
        assertEquals(approved,stored(f,4185).observations.single().normativeDecision)
        // A labelled SOP proposal with its exact body stays proposed; it never enters mandatory context.
        val proposalContent=Utf8Content.fromText("proposal body: scoped SOP candidate with trigger and exclusions\r\n")
        val proposal=WorkBodyReference(proposalContent.digest,proposalContent.sizeBytes)
        f.apply(retro(f,4186,"findings",listOf(item(f,measure="propose-norm",proposal=proposal)),
            bodies=listOf(CRecordRetrospectiveBodiesItem(proposalContent.digest,proposalContent.text()))),f.worker)
        val identity=retroIdentity(f,4186)
        val labelled=(f.state.records.getValue(identity).payload as WRetrospectivesPayload).value
        assertEquals("proposed",labelled.observations.single().status)
        assertEquals(proposal,labelled.observations.single().proposal)
        assertNull(labelled.observations.single().normativeDecision)
        // The label survives a full store round-trip: no silent promotion to a norm.
        val restored=WorkState.restore(f.project,f.state.records.values,f.state.bodies.values)
        assertEquals(labelled,(restored.records.getValue(identity).payload as WRetrospectivesPayload).value)
        assertEquals(before.record(WorkFamily.TASK_REVISIONS,f.taskKey),restored.record(WorkFamily.TASK_REVISIONS,f.taskKey))
        assertEquals(before.records.values.count { it.identity.family==WorkFamily.VERIFICATION_PLANS },
            restored.records.values.count { it.identity.family==WorkFamily.VERIFICATION_PLANS })
        assertEquals(before.records.values.count { it.identity.family==WorkFamily.ACCEPTANCES },
            restored.records.values.count { it.identity.family==WorkFamily.ACCEPTANCES })
    }

    @Test fun `RT-06 open questions transfer with the assignment through serialization and exact reads`() {
        val f=ReviewProbeFixture();f.active()
        f.apply(retro(f,4190,"findings",listOf(item(f,measure="owner-question",status="open",
            consequence="open question for the owner: which boundary applies"))),f.worker)
        val identity=retroIdentity(f,4190);val ref=f.state.reference(WorkFamily.RETROSPECTIVES,identity.key)
        // Later work on the same assignment does not make the open question disappear.
        f.apply(retro(f,4191,"no-significant-new-findings",emptyList()),f.worker)
        val restored=WorkState.restore(f.project,f.state.records.values,f.state.bodies.values)
        val record=restored.readExact(WorkRead.Exact(f.project,identity,ref.digest,null))
        val open=(record.payload as WRetrospectivesPayload).value
        assertEquals("open",open.observations.single().status)
        assertEquals("owner-question",open.observations.single().measure)
        assertEquals("open question for the owner: which boundary applies",open.observations.single().consequence)
        // The retrospective remains part of the assignment's own continuation projection.
        val projection=f.state.subjectProjection(f.worker.assignment!!)
        assertEquals(setOf(identity,retroIdentity(f,4191)),
            projection.retainedOwnContinuation.map { it.identity }.filter { it.family==WorkFamily.RETROSPECTIVES }.toSet())
    }

    @Test fun `RT-07 effect evidence must resolve keeps order and leaves other assignments untouched`() {
        val f=ReviewProbeFixture();f.active()
        val applicability=f.state.reference(WorkFamily.APPLICABILITY,f.appKey)
        // Two existing immutable records as effect evidence survive losslessly in the given order.
        f.apply(retro(f,4200,"findings",listOf(item(f,effectEvidence=listOf(applicability,f.manifest)))),f.worker)
        assertEquals(listOf(applicability,f.manifest),stored(f,4200).observations.single().effectEvidence)
        f.apply(retro(f,4201,"findings",listOf(item(f,effectEvidence=listOf(f.manifest,applicability)))),f.worker)
        assertEquals(listOf(f.manifest,applicability),stored(f,4201).observations.single().effectEvidence)
        // A non-existent evidence record is refused atomically by the restored graph.
        val before=f.state
        val missing=WorkReference(WorkRecordIdentity(WorkFamily.RESULTS,WorkKey.Id(f.project,uid(4202))),Digest.of("missing".toByteArray()))
        assertEquals(WorkProblem.INVALID_REFERENCE,assertFailsWith<WorkFault> {
            f.apply(retro(f,4203,"findings",listOf(item(f,effectEvidence=listOf(missing)))),f.worker) }.problem)
        assertSame(before,f.state);assertEquals(before.records,f.state.records)
        // Append-only history: a later retrospective leaves the first record byte-identical.
        val first=f.state.records.getValue(retroIdentity(f,4200))
        f.apply(retro(f,4204,"findings",listOf(item(f,measure="retain-case",status="rejected"))),f.worker)
        assertSame(first,f.state.records.getValue(retroIdentity(f,4200)))
        // Recording a retrospective does not rebind or rewrite any assignment record.
        assertEquals(before.records.filterValues { it.payload is WAssignmentsPayload },
            f.state.records.filterValues { it.payload is WAssignmentsPayload })
        assertEquals(before.records.filterValues { it.payload is WAssignmentBindingsPayload },
            f.state.records.filterValues { it.payload is WAssignmentBindingsPayload })
    }

    /** Compact reviewer journey mirroring the proven ReviewerHandoffRemediationTest chain: the
     * smallest real path whose finished handoff consumes an attributed retrospective. */
    private class HandoffJourney(val f: ReviewProbeFixture,val producer: WorkReference,val n: Int) {
        val task=f.taskKey.copy(taskId=uid(n));val verification=f.planKey.copy(id=uid(n+1))
        val assignment=uid(n+2);val workspace=uid(n+3);val resource=WorkKey.Resource(f.project,uid(n+4))
        val subject=WAssignmentSubject(assignment,0)
        val intended=f.executionIntent.copy(executionId=uid(n+5),template="reviewer-v1",nativeSessionId="ses_review_$n")
        val execution=WExecution(intended.executionId,uid(n+6),uid(n+7),intended.nativeHostId,intended.nativeSessionId,workspace)
        val actor=WorkExecutionInput(execution.principalId,execution.credentialId,null,subject,execution)
        val manifest: WorkReference
        val outcome: WorkReference
        val cutId=uid(n+15)
        val plan=WorkKey.Revision(f.project,uid(n+16),0)
        val view=WorkKey.Revision(f.project,uid(n+17),0)
        val memory=WorkKey.Revision(f.project,uid(n+18),0)
        init {
            val terms=f.task.copy(kind="verification",verificationPlan=verification,
                dependencies=listOf(WDependency(f.taskKey,"implemented",producer,emptyList(),"review exact result")))
            f.apply(CCreateTaskRevisionOperation(CCreateTaskRevision(task,terms,
                CCreateTaskRevisionNewVerificationPlan(verification,f.plan.copy(task=task)),emptyList())))
            val manifestKey=WorkKey.Id(f.project,uid(n+8))
            f.apply(CPinInputManifestOperation(CPinInputManifest(manifestKey,WInputManifests(task,f.base,f.appKey,
                listOf(WManifestItem(f.source,true,"review input",emptyList())),f.source,emptyList()),emptyList())))
            manifest=f.state.reference(WorkFamily.INPUT_MANIFESTS,manifestKey)
            f.facts=f.facts.copy(verifiedPackets=f.facts.verifiedPackets+manifest)
            val prepare=uid(n+9)
            f.apply(CReserveAssignmentOperation(CReserveAssignment(assignment,task,manifest,f.profileKey,workspace,
                listOf(CReserveAssignmentResourcesItem(resource,null)),listOf(producer),prepare,uid(n+10),emptyList(),intended)))
            f.state=f.reducer.bindRegistration(f.state,WorkRegistrationBinding(assignment,0,0,task,intended,listOf(producer),uid(n+11))).after
            f.facts=f.facts.copy(registeredExecutions=f.facts.registeredExecutions+(uid(n+11) to execution),
                native=f.facts.native+(prepare to WorkNativeObservation(subject,prepare,uid(n+10),"prepare","confirmed",listOf(f.source),execution,true,"reserved")))
            f.apply(CBindAssignmentOperation(CBindAssignment(assignment,1,prepare,0,execution.nativeHostId,
                execution.nativeSessionId,workspace,listOf(f.source),emptyList())))
            val start=uid(n+12)
            f.apply(CRequestNativeTransitionOperation(CRequestNativeTransition(assignment,2,start,uid(n+13),"start",null,emptyList())))
            f.facts=f.facts.copy(native=f.facts.native+(start to WorkNativeObservation(subject,start,uid(n+13),"start",
                "confirmed",listOf(f.source),execution,false,"bound")))
            f.apply(CObserveNativeTransitionOperation(CObserveNativeTransition(assignment,3,start,0,"confirmed",listOf(f.source),emptyList())))
            val reportKey=WorkKey.Id(f.project,uid(n+14))
            f.apply(CSubmitVerificationReportOperation(CSubmitVerificationReport(reportKey,CSubmitVerificationReportData(task,subject,
                listOf(producer),verification,f.plan.gates.map { it.id },f.source,listOf(f.source),emptyList(),emptyList(),f.reportRef,emptyList()),emptyList())),actor)
            outcome=f.state.reference(WorkFamily.VERIFICATION_REPORTS,reportKey)
        }
        fun cut(id: UUID=cutId) {
            val locator=uid(n+19);val digest=Digest.of(byteArrayOf(1))
            f.facts=f.facts.copy(sourceCuts=f.facts.sourceCuts+(locator to
                WorkRetainedCut(execution.nativeHostId,execution.nativeSessionId,digest,digest,listOf("msg_exact_$n" to digest))))
            f.apply(CRecordSourceCutOperation(CRecordSourceCut(WorkKey.Id(f.project,id),WSourceCuts(task,subject,
                execution.nativeHostId,execution.nativeSessionId,f.profileKey,1,digest,digest,locator,
                listOf(WSourceCutsNativeMessagesItem("msg_exact_$n",digest)),emptyList(),emptyList()),emptyList())),actor)
        }
        fun continuation() {
            cut()
            f.apply(CUpdatePlanOperation(CUpdatePlan(plan,task,null,emptyList(),"own review tracker",null,emptyList(),subject)),actor)
            f.apply(CRecordLoadedViewOperation(CRecordLoadedView(view,CRecordLoadedViewData(task,manifest,subject,null,emptyList(),emptyList()),emptyList())),actor)
            f.apply(CRecordMemoryOperation(CRecordMemory(memory,CRecordMemoryData(task,subject,null,cutId,emptyList(),emptyList(),emptyList()),emptyList())),actor)
        }
        fun retrospective(key: WorkKey.Id=WorkKey.Id(f.project,uid(n+20))): WorkReference {
            f.apply(CRecordRetrospectiveOperation(CRecordRetrospective(key,
                CRecordRetrospectiveData(task,subject,outcome,"no-significant-new-findings",emptyList()),emptyList())),actor)
            return f.state.reference(WorkFamily.RETROSPECTIVES,key)
        }
        fun delivery(key: WorkKey.Id=WorkKey.Id(f.project,uid(n+21))): WorkKey.Id {
            f.apply(CRecordDeliveryOperation(CRecordDelivery(key,subject,cutId,f.taskKey,f.reportRef,null,"pending",emptyList(),emptyList())))
            return key
        }
        fun checkpoint(retro: WorkReference,notification: WorkKey.Id)=CRecordCheckpoint(WorkKey.Id(f.project,uid(n+22)),
            CRecordCheckpointData(task,subject,manifest,view,cutId,plan,0,memory,emptyList(),emptyList(),emptyList(),
                f.reportRef,"finished",retro,outcome,notification),f.state.assignment(assignment).generation,emptyList())
    }

    @Test fun `RT-08 finished handoff requires an attributed retrospective and never erases published artifacts`() {
        val f=ReviewProbeFixture();f.active();val producer=f.result()
        val journey=HandoffJourney(f,producer,6100);journey.continuation()
        val retro=journey.retrospective();val notification=journey.delivery()
        val valid=journey.checkpoint(retro,notification)
        val producerRetro=(f.state.resolve(producer).payload as WResultsPayload).value.retrospective
        // Exact lineage rule: finished handoff needs result, retrospective and notification together.
        val lineageBase=WCheckpoints(journey.task,journey.subject,journey.manifest,journey.view,journey.cutId,journey.plan,0,
            journey.memory,emptyList(),emptyList(),emptyList(),f.reportRef,"finished",null,null,null)
        assertEquals(WorkProblem.INCOMPLETE_HANDOFF,assertFailsWith<WorkFault> { f.state.checkpointLineage(lineageBase) }.problem)
        assertEquals(WorkProblem.INCOMPLETE_HANDOFF,assertFailsWith<WorkFault> { f.state.checkpointLineage(lineageBase.copy(retrospective=retro)) }.problem)
        assertEquals(WorkProblem.WRONG_ASSIGNMENT,assertFailsWith<WorkFault> {
            f.state.checkpointLineage(lineageBase.copy(retrospective=producerRetro,result=journey.outcome,notification=notification)) }.problem)
        // Full reducer path: recording a finished checkpoint without the retrospective refuses
        // atomically (the internal INCOMPLETE_HANDOFF is narrowed to INVALID_REFERENCE for
        // record_checkpoint) and every already published record survives the refusal.
        val before=f.state
        assertEquals(WorkProblem.INVALID_REFERENCE,assertFailsWith<WorkFault> {
            f.apply(CRecordCheckpointOperation(valid.copy(data=valid.data.copy(retrospective=null))),journey.actor) }.problem)
        assertSame(before,f.state);assertEquals(before.records,f.state.records);assertEquals(before.bodies,f.state.bodies)
        assertEquals(retro,f.state.reference(WorkFamily.RETROSPECTIVES,retro.identity.key))
        // Positive control: the same handoff passes with an explicit no-new-findings retrospective
        // carrying zero proposals; the hook demands the report part, not a fabricated SOP.
        f.apply(CRecordCheckpointOperation(valid),journey.actor)
        val afterCheckpoint=f.state
        val checkpointRef=f.state.reference(WorkFamily.CHECKPOINTS,valid.key)
        val noFindings=(f.state.resolve(retro).payload as WRetrospectivesPayload).value
        assertEquals("no-significant-new-findings",noFindings.outcome)
        assertTrue(noFindings.observations.isEmpty())
        val complete=CCompleteAssignment(journey.assignment,f.state.assignment(journey.assignment).generation,
            checkpointRef,listOf(f.source),listOf(journey.resource),emptyList())
        assertEquals(WorkProblem.NATIVE_UNKNOWN,assertFailsWith<WorkFault> { f.apply(CCompleteAssignmentOperation(complete)) }.problem)
        f.facts=f.facts.copy(completedAssignments=setOf(journey.subject))
        assertEquals(WorkProblem.INCOMPLETE_HANDOFF,assertFailsWith<WorkFault> { f.apply(CCompleteAssignmentOperation(complete)) }.problem)
        assertEquals(afterCheckpoint.records,f.state.records) // completion refusals erased nothing
        f.apply(CRecordDeliveryOperation(CRecordDelivery(notification,journey.subject,journey.cutId,f.taskKey,
            f.reportRef,0,"durable-delivered",listOf(f.source),emptyList())))
        f.apply(CCompleteAssignmentOperation(complete))
        assertEquals("completed",f.state.assignment(journey.assignment).state)
        assertEquals(noFindings,(f.state.resolve(retro).payload as WRetrospectivesPayload).value)
        // Staged tasks: the hook consumes the exact final checkpoint through the retrospective's
        // observed source; an empty no-findings observation list or a substituted digest refuses.
        val stage=WTaskStage(uid(6200),"Exact stage result reconstructed",listOf("implementation"),
            listOf("Preserve every condition"),emptyList(),listOf("Compare source and target"))
        val staged=f.task.copy(stages=listOf(stage))
        val completed=WStageResult(stage.id,"Exact result",listOf(WStageSelfCheck(0,"passed","Self-check, producer testimony",emptyList())),
            emptyList(),f.base.code)
        val exact=WorkReference(WorkRecordIdentity(WorkFamily.CHECKPOINTS,WorkKey.Id(f.project,uid(6201))),Digest.of("original checkpoint".toByteArray()))
        val later=WorkReference(exact.identity,Digest.of("different checkpoint bytes".toByteArray()))
        fun observed(ref: WorkReference)=listOf<WSource>(WSourceVariant2Value(WSourceVariant2("work",ref)))
        validateStageHandoff(staged,listOf(completed),completed.commits,exact,observed(exact))
        for(sources in listOf(emptyList<WSource>(),observed(later)))
            assertEquals(WorkProblem.INCOMPLETE_HANDOFF,assertFailsWith<WorkFault> {
                validateStageHandoff(staged,listOf(completed),completed.commits,exact,sources) }.problem)
        // Review selection follows the same binding: a no-findings retrospective cannot serve a
        // staged result and a foreign retrospective task/assignment is an invalid subject.
        val consumed=WResults(journey.task,journey.subject,journey.execution,journey.manifest,completed.commits,
            f.reportRef,emptyList(),emptyList(),retro,emptyList())
        assertEquals(WorkProblem.INVALID_SUBJECT,assertFailsWith<WorkFault> {
            stageReviewCheckpoints(staged,consumed,noFindings.copy(task=f.taskKey)) { ref ->
                (f.state.resolve(ref).payload as WCheckpointsPayload).value } }.problem)
        assertEquals(WorkProblem.INCOMPLETE_HANDOFF,assertFailsWith<WorkFault> {
            stageReviewCheckpoints(staged,consumed,noFindings) { ref ->
                (f.state.resolve(ref).payload as WCheckpointsPayload).value } }.problem)
    }
}
