// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import java.util.UUID

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import kotlin.test.*
import org.junit.jupiter.api.Test

/** K5 pins for EV-03/EV-06 verification criteria and review-gate lineage. Grouped lineage reports
 * must cover the complete selected producer set or confer nothing, lineage admission requires exact
 * task-dependency and identity correspondence, contract-coverage reviewers cannot omit mandatory
 * gates, marker acceptance evidence must match the declared case AND test identifier at the required
 * boundary, and a producer can neither review nor accept its own result. All fixtures are synthetic
 * reducer-driven graphs; no model, native runtime, environment variable, network or filesystem
 * effect is involved. */
class VerificationCriteriaAndLineagePinTest {

    @Test fun groupedReportMustCoverTheWholeSelectedSetOrItConfersNothing() {
        val x=PairFixture()
        x.f.state.validateReviewGateLineage(x.reviewPlan)
        assertTrue(x.covered(),"One grouped independent report on the complete selected set may discharge every producer gate")
        assertFalse(x.covered(x.report.copy(subjects=listOf(x.resultA))),
            "A report covering only part of the selected set cannot discharge any gate")
        assertFalse(x.covered(x.report.copy(gateIds=listOf(x.gateA2.id,x.wholeGate.id))),
            "Omitting one producer's derived gate leaves that producer uncovered")
        assertFalse(x.covered(x.report.copy(gateIds=listOf(x.gateA2.id,x.gateB2.id))),
            "The whole-candidate gate cannot disappear from a discharging report")
        assertFalse(x.covered(x.report.copy(reviewer=x.f.execution)),
            "A reviewer sharing a producer's execution is not independent")
        assertFalse(x.covered(x.report.copy(readOnlySnapshotBasis=emptyList())),
            "A report without the exact immutable candidate basis confers nothing")
        val legacy=PairFixture(lineageEnabled=false)
        assertFalse(legacy.covered(),"Absent lineage confers no new coverage")
    }

    @Test fun lineageAdmissionRequiresExactDependenciesAndIdentityCorrespondence() {
        val x=PairFixture()
        val lineage=requireNotNull(x.reviewPlan.lineage)
        assertEquals(WorkProblem.INVALID_SUBJECT,assertFailsWith<WorkFault> {
            x.f.state.validateReviewGateLineage(
                x.reviewPlan.copy(lineage=lineage.copy(selected=lineage.selected+lineage.selected)))
        }.problem,"The lineage selected set must match the review task dependencies exactly")
        val cross=x.lineage.gates.first().copy(criteria=listOf(WInheritedCriterion(x.f.criterion.id,x.criterionB2.id)))
        assertEquals(WorkProblem.BLOCKED_INPUT,assertFailsWith<WorkFault> {
            x.f.state.validateReviewGateLineage(
                x.reviewPlan.copy(lineage=lineage.copy(gates=listOf(cross,x.lineage.gates.last()))))
        }.problem,"A cross-producer criterion mapping is not an identity relation")
        val legacy=encodeWVerificationPlans(x.f.plan) as JObject
        assertFalse(legacy.entries.containsKey("lineage"),"Legacy plan encoding must not grow a lineage field")
        assertEquals(x.f.plan,decodeWVerificationPlans(legacy))
        WorkState.restore(x.f.project,x.f.state.records.values,x.f.state.bodies.values)
    }

    @Test fun markerReviewerCannotSubmitAFinalReportOmittingMandatoryGates() {
        val x=MarkerFixture()
        val before=x.f.state
        assertEquals(WorkProblem.INCOMPLETE_HANDOFF,assertFailsWith<WorkFault> {
            x.submitReport(listOf(x.reviewGate.id),661)
        }.problem,"A contract-coverage reviewer cannot omit a mandatory non-deferred gate")
        assertSame(before,x.f.state)
        assertEquals(0,x.f.state.records.values.count { it.payload is WVerificationReportsPayload },
            "The incomplete report was never recorded")
        x.submitReport(listOf(x.caseGate.id,x.reviewGate.id),660) // positive control
        assertEquals(1,x.f.state.records.values.count { it.payload is WVerificationReportsPayload })
    }

    @Test fun markerAcceptanceEvidenceMatchesDeclaredCaseTestAndBoundary() {
        val x=MarkerFixture()
        val report=x.submitReport(listOf(x.caseGate.id,x.reviewGate.id),660)
        for(wrong in listOf(listOf(x.eWrongCase,x.eNative),listOf(x.eWrongTest,x.eNative),listOf(x.eWrongBoundary,x.eNative))) {
            val before=x.f.state
            assertEquals(WorkProblem.BLOCKED_INPUT,assertFailsWith<WorkFault> { x.accept(wrong,report) }.problem,
                "Passed evidence for the same clause must still match the declared case, test and boundary")
            assertSame(before,x.f.state)
        }
        x.accept(listOf(x.eCase,x.eNative),report)
        assertEquals(1,x.f.state.records.values.count { it.payload is WAcceptancesPayload })
        WorkState.restore(x.f.project,x.f.state.records.values,x.f.state.bodies.values)
    }

    @Test fun producerCannotSelfReviewOrSelfAcceptItsOwnResult() {
        val x=MarkerFixture()
        val report=x.submitReport(listOf(x.caseGate.id,x.reviewGate.id),660)
        val before=x.f.state
        assertEquals(WorkProblem.BLOCKED_INPUT,assertFailsWith<WorkFault> {
            x.f.apply(CAcceptResultOperation(x.acceptance(listOf(x.eCase,x.eNative),report)),
                WorkExecutionInput(x.worker.principalId,uid(694),x.f.controller,null,null))
        }.problem,"A worker cannot accept its own result even with planner-style authority")
        assertSame(before,x.f.state)
        // reserve() raises INVALID_SUBJECT (WorkReduction.kt:295), which the frozen public refusal
        // registry for reserve_assignment (WorkRefusalRegistry.kt:17, WorkFailures.kt:26-29) publishes as INVALID_REFERENCE.
        assertEquals(WorkProblem.INVALID_REFERENCE,assertFailsWith<WorkFault> {
            x.f.apply(CReserveAssignmentOperation(CReserveAssignment(uid(695),x.reviewKey,x.reviewManifest,x.f.profileKey,
                uid(698),listOf(CReserveAssignmentResourcesItem(WorkKey.Resource(x.f.project,uid(699)),null)),listOf(x.result),
                uid(696),uid(697),emptyList(),x.reviewerIntended.copy(executionId=x.producerExecution.executionId))))
        }.problem,"A reviewer session cannot be reserved for the producer's own execution")
        assertSame(before,x.f.state)
        x.accept(listOf(x.eCase,x.eNative),report) // positive control: the planner accepts the same exact result
        assertEquals(1,x.f.state.records.values.count { it.payload is WAcceptancesPayload })
    }

    /** Two producers with published results and one lineage-enabled review task derived over the
     * complete selected set. Built only through ordinary reducer commands. */
    private class PairFixture(lineageEnabled: Boolean=true) {
        val f=ReviewProbeFixture(independent=true).also { it.active() }
        val resultA=f.result(110)
        val taskKey2=WorkKey.TaskRevision(f.project,uid(910),0)
        val planKey2=WorkKey.Revision(f.project,uid(911),0)
        private val manifestKey2=WorkKey.Id(f.project,uid(912))
        val criterion2=WCriterion(uid(913),"Complete bounded work",emptyList())
        private val plan2=WVerificationPlans(taskKey2,null,listOf(criterion2),
            listOf(WGate(uid(914),listOf(criterion2.id),"pure",true,"acceptance",null,false,"bounded test two")),"initial",emptyList())
        private val reviewerExecution=f.execution.copy(executionId=uid(938),principalId=uid(939),credentialId=uid(940),
            nativeSessionId="ses_k5_pair_reviewer",workspaceId=uid(941))
        val reviewKey=WorkKey.TaskRevision(f.project,uid(930),0)
        val reviewPlanKey=WorkKey.Revision(f.project,uid(931),0)
        private val originalA=f.state.reference(WorkFamily.TASK_REVISIONS,f.taskKey)
        val criterionA2=WCriterion(uid(932),"Complete bounded work",
            listOf(WSourceVariant2Value(WSourceVariant2("work",originalA))))
        val gateA2=WGate(uid(934),listOf(criterionA2.id),"pure",true,"acceptance",null,false,"derived bounded test")
        val gateB2: WGate
        val criterionB2: WCriterion
        val wholeGate=WGate(uid(937),listOf(uid(936)),"native",true,"acceptance",null,false,"Whole candidate")
        val resultB: WorkReference
        val reviewPlan: WVerificationPlans
        val report: WVerificationReports
        val lineage: WReviewGateLineage
        init {
            f.apply(CCreateTaskRevisionOperation(CCreateTaskRevision(taskKey2,
                f.task.copy(criteria=listOf(criterion2),verificationPlan=planKey2),
                CCreateTaskRevisionNewVerificationPlan(planKey2,plan2),emptyList())))
            f.apply(CPinInputManifestOperation(CPinInputManifest(manifestKey2,
                WInputManifests(taskKey2,f.base,f.appKey,listOf(WManifestItem(f.source,true,"exact input",emptyList())),f.source,emptyList()),emptyList())))
            val manifest2=f.state.reference(WorkFamily.INPUT_MANIFESTS,manifestKey2)
            f.facts=f.facts.copy(verifiedPackets=f.facts.verifiedPackets+manifest2)
            val assignment2=uid(915);val workspace2=uid(916);val resource2=WorkKey.Resource(f.project,uid(917))
            val intended2=f.executionIntent.copy(executionId=uid(918),nativeSessionId="ses_k5_producer_two")
            val execution2=f.execution.copy(executionId=intended2.executionId,principalId=uid(919),credentialId=uid(920),
                nativeSessionId=intended2.nativeSessionId,workspaceId=workspace2)
            val worker2=WorkExecutionInput(execution2.principalId,execution2.credentialId,null,WAssignmentSubject(assignment2,0),execution2)
            f.apply(CReserveAssignmentOperation(CReserveAssignment(assignment2,taskKey2,manifest2,f.profileKey,workspace2,
                listOf(CReserveAssignmentResourcesItem(resource2,null)),emptyList(),uid(921),uid(922),emptyList(),intended2)))
            f.state=f.reducer.bindRegistration(f.state,WorkRegistrationBinding(assignment2,0,0,taskKey2,intended2,emptyList(),uid(923))).after
            f.facts=f.facts.copy(registeredExecutions=f.facts.registeredExecutions+(uid(923) to execution2),
                native=f.facts.native+(uid(921) to WorkNativeObservation(WAssignmentSubject(assignment2,0),uid(921),uid(922),
                    "prepare","confirmed",listOf(f.source),execution2,true,"reserved")))
            f.apply(CBindAssignmentOperation(CBindAssignment(assignment2,1,uid(921),0,execution2.nativeHostId,
                execution2.nativeSessionId,workspace2,listOf(f.source),emptyList())))
            f.apply(CRequestNativeTransitionOperation(CRequestNativeTransition(assignment2,2,uid(924),uid(925),"start",null,emptyList())))
            f.facts=f.facts.copy(native=f.facts.native+(uid(924) to WorkNativeObservation(WAssignmentSubject(assignment2,0),
                uid(924),uid(925),"start","confirmed",listOf(f.source),execution2,false,"bound")))
            f.apply(CObserveNativeTransitionOperation(CObserveNativeTransition(assignment2,3,uid(924),0,"confirmed",listOf(f.source),emptyList())))
            val retrospective2=WorkKey.Id(f.project,uid(926))
            f.apply(CRecordRetrospectiveOperation(CRecordRetrospective(retrospective2,
                CRecordRetrospectiveData(taskKey2,worker2.assignment!!,null,"no-significant-new-findings",emptyList()),emptyList())),worker2)
            f.facts=f.facts.copy(submittedDiffs=f.facts.submittedDiffs+WorkSubmittedDiff(taskKey2,listOf(f.snapshot),f.reportRef))
            f.apply(CSubmitResultOperation(CSubmitResult(WorkKey.Id(f.project,uid(927)),
                CSubmitResultData(taskKey2,worker2.assignment!!,manifest2,listOf(f.snapshot),f.reportRef,
                    listOf(criterion2.id),emptyList(),f.state.reference(WorkFamily.RETROSPECTIVES,retrospective2),emptyList()),emptyList())),worker2)
            resultB=f.state.reference(WorkFamily.RESULTS,WorkKey.Id(f.project,uid(927)))
            val originalB=f.state.reference(WorkFamily.TASK_REVISIONS,taskKey2)
            criterionB2=WCriterion(uid(933),"Complete bounded work",
                listOf(WSourceVariant2Value(WSourceVariant2("work",originalB))))
            gateB2=WGate(uid(935),listOf(criterionB2.id),"pure",true,"acceptance",null,false,"derived bounded test")
            val links=listOf(
                WInheritedGate(originalA,f.state.reference(WorkFamily.VERIFICATION_PLANS,f.planKey),
                    f.plan.gates.single().id,gateA2.id,listOf(WInheritedCriterion(f.criterion.id,criterionA2.id))),
                WInheritedGate(originalB,f.state.reference(WorkFamily.VERIFICATION_PLANS,planKey2),
                    plan2.gates.single().id,gateB2.id,listOf(WInheritedCriterion(criterion2.id,criterionB2.id))))
            lineage=WReviewGateLineage(f.snapshot,listOf(resultA,resultB),links,wholeGate.id)
            reviewPlan=WVerificationPlans(reviewKey,null,
                listOf(criterionA2,criterionB2,WCriterion(uid(936),wholeCandidateStatement,emptyList())),
                listOf(gateA2,gateB2,wholeGate),"Derived",emptyList(),if(lineageEnabled)lineage else null)
            f.apply(CCreateTaskRevisionOperation(CCreateTaskRevision(reviewKey,
                f.task.copy(kind="verification",criteria=reviewPlan.criteria,verificationPlan=reviewPlanKey,
                    dependencies=listOf(WDependency(f.taskKey,"implemented",resultA,emptyList(),"Exact selected result"),
                        WDependency(taskKey2,"implemented",resultB,emptyList(),"Exact selected result"))),
                CCreateTaskRevisionNewVerificationPlan(reviewPlanKey,reviewPlan),emptyList())))
            report=WVerificationReports(reviewKey,WAssignmentSubject(uid(942),0),reviewerExecution,
                listOf(resultA,resultB),reviewPlanKey,listOf(gateA2.id,gateB2.id,wholeGate.id),
                f.source,listOf(f.source),emptyList(),emptyList(),f.reportRef,emptyList())
        }
        fun covered(report: WVerificationReports=this.report):Boolean=
            f.state.inheritedGateCovered(resultA,f.planKey,f.plan.gates.single(),report)
    }

    /** One contract-coverage-v1 producer task with a declared case, its executor result, and an
     * independent reviewer on a marker review task, all through ordinary reducer commands. The
     * fixture records retained evidence applicability; each test submits the reports it needs. */
    private class MarkerFixture {
        val f=ReviewProbeFixture()
        val clause=ClauseReference(RevisionKey(DocumentKey(f.project,uid(601)),uid(602)),ClauseId("K5"),
            Digest.of("k5 clause revision".toByteArray()),Digest.of("k5 clause content".toByteArray()))
        private val clauseSource=WSourceVariant0Value(WSourceVariant0("knowledge",clause))
        private val plannedCase=obj("id" to str("k5-case"),"scenario" to str("Bounded input"),
            "expected" to str("Contract-defined bounded output"),"testId" to str("synthetic:test:k5"),
            "method" to str("automated"),"boundary" to str("pure"),"stage" to str("acceptance"),"laterStageReason" to JNull)
        val criterion=WCriterion(uid(603),"bounded output"+contractCriteriaPrefix+
            StrictJson.encode(obj("verificationProfile" to str("contract-coverage-v1"),"cases" to JArray(listOf(plannedCase)))).toString(Charsets.UTF_8),
            listOf(clauseSource))
        val caseGate=WGate(uid(604),listOf(criterion.id),"pure",false,"acceptance",null,false,
            contractCasePrefix+StrictJson.encode(obj("verificationProfile" to str("contract-coverage-v1"),
                "criterionId" to uuid(criterion.id),"case" to plannedCase)).toString(Charsets.UTF_8))
        val reviewGate=WGate(uid(605),listOf(criterion.id),"native",true,"acceptance",null,false,ContractVerificationProcedure.testAdequacy)
        val taskKey=WorkKey.TaskRevision(f.project,uid(606),0)
        val planKey=WorkKey.Revision(f.project,uid(607),0)
        val reviewKey=WorkKey.TaskRevision(f.project,uid(651),0)
        val reviewPlanKey=WorkKey.Revision(f.project,uid(652),0)
        private val manifestKey=WorkKey.Id(f.project,uid(608))
        private val reviewManifestKey=WorkKey.Id(f.project,uid(653))
        val reviewManifest: WorkReference
        val worker: WorkExecutionInput
        val producerExecution: WExecution
        val result: WorkReference
        val eCase: WorkReference
        val eNative: WorkReference
        val eWrongCase: WorkReference
        val eWrongTest: WorkReference
        val eWrongBoundary: WorkReference
        private val applicabilityKey=WorkKey.Id(f.project,uid(650))
        val reviewerSubject=WAssignmentSubject(uid(670),0)
        val reviewerIntended=f.executionIntent.copy(executionId=uid(673),template="reviewer-v1",nativeSessionId="ses_k5_marker_reviewer")
        val reviewerActor: WorkExecutionInput
        init {
            f.facts=f.facts.copy(knowledgeSources=f.facts.knowledgeSources+clause)
            f.apply(CCreateTaskRevisionOperation(CCreateTaskRevision(taskKey,
                f.task.copy(constraints=listOf(ContractVerificationProcedure.marker),criteria=listOf(criterion),verificationPlan=planKey),
                CCreateTaskRevisionNewVerificationPlan(planKey,
                    WVerificationPlans(taskKey,null,listOf(criterion),listOf(caseGate,reviewGate),"initial",emptyList())),emptyList())))
            f.apply(CPinInputManifestOperation(CPinInputManifest(manifestKey,
                WInputManifests(taskKey,f.base,f.appKey,listOf(WManifestItem(f.source,true,"exact input",emptyList())),f.source,emptyList()),emptyList())))
            val manifest=f.state.reference(WorkFamily.INPUT_MANIFESTS,manifestKey)
            f.facts=f.facts.copy(verifiedPackets=f.facts.verifiedPackets+manifest)
            val assignment=uid(610);val workspace=uid(611);val resource=WorkKey.Resource(f.project,uid(612))
            val intended=f.executionIntent.copy(executionId=uid(613),nativeSessionId="ses_k5_marker_worker")
            val execution=f.execution.copy(executionId=intended.executionId,principalId=uid(614),credentialId=uid(615),
                nativeSessionId=intended.nativeSessionId,workspaceId=workspace)
            producerExecution=execution
            worker=WorkExecutionInput(execution.principalId,execution.credentialId,null,WAssignmentSubject(assignment,0),execution)
            f.apply(CReserveAssignmentOperation(CReserveAssignment(assignment,taskKey,manifest,f.profileKey,workspace,
                listOf(CReserveAssignmentResourcesItem(resource,null)),emptyList(),uid(617),uid(618),emptyList(),intended)))
            f.state=f.reducer.bindRegistration(f.state,WorkRegistrationBinding(assignment,0,0,taskKey,intended,emptyList(),uid(616))).after
            f.facts=f.facts.copy(registeredExecutions=f.facts.registeredExecutions+(uid(616) to execution),
                native=f.facts.native+(uid(617) to WorkNativeObservation(WAssignmentSubject(assignment,0),uid(617),uid(618),
                    "prepare","confirmed",listOf(f.source),execution,true,"reserved")))
            f.apply(CBindAssignmentOperation(CBindAssignment(assignment,1,uid(617),0,execution.nativeHostId,
                execution.nativeSessionId,workspace,listOf(f.source),emptyList())))
            f.apply(CRequestNativeTransitionOperation(CRequestNativeTransition(assignment,2,uid(619),uid(620),"start",null,emptyList())))
            f.facts=f.facts.copy(native=f.facts.native+(uid(619) to WorkNativeObservation(WAssignmentSubject(assignment,0),
                uid(619),uid(620),"start","confirmed",listOf(f.source),execution,false,"bound")))
            f.apply(CObserveNativeTransitionOperation(CObserveNativeTransition(assignment,3,uid(619),0,"confirmed",listOf(f.source),emptyList())))
            eCase=evidence(630,"k5-case","synthetic:test:k5","pure")
            eNative=evidence(632,"native-run","native-test","native")
            eWrongCase=evidence(634,"other-case","synthetic:test:k5","pure")
            eWrongTest=evidence(636,"k5-case","other-test","pure")
            eWrongBoundary=evidence(638,"k5-case","synthetic:test:k5","native")
            val retrospective=WorkKey.Id(f.project,uid(640))
            f.apply(CRecordRetrospectiveOperation(CRecordRetrospective(retrospective,
                CRecordRetrospectiveData(taskKey,worker.assignment!!,null,"no-significant-new-findings",emptyList()),emptyList())),worker)
            f.facts=f.facts.copy(submittedDiffs=f.facts.submittedDiffs+WorkSubmittedDiff(taskKey,listOf(f.snapshot),f.reportRef))
            f.apply(CSubmitResultOperation(CSubmitResult(WorkKey.Id(f.project,uid(641)),
                CSubmitResultData(taskKey,worker.assignment!!,manifest,listOf(f.snapshot),f.reportRef,
                    listOf(criterion.id),emptyList(),f.state.reference(WorkFamily.RETROSPECTIVES,retrospective),emptyList()),emptyList())),worker)
            result=f.state.reference(WorkFamily.RESULTS,WorkKey.Id(f.project,uid(641)))
            f.apply(CRecordEvidenceApplicabilityOperation(CRecordEvidenceApplicability(applicabilityKey,
                CRecordEvidenceApplicabilityData(result,listOf(eCase,eNative,eWrongCase,eWrongTest,eWrongBoundary).map {
                    CRecordEvidenceApplicabilityDataEvidenceItem(it,"retained",emptyList(),"Exact unchanged fixture snapshot") },
                    emptyList(),listOf(f.source)),emptyList())))
            f.apply(CCreateTaskRevisionOperation(CCreateTaskRevision(reviewKey,
                f.task.copy(kind="verification",constraints=listOf(ContractVerificationProcedure.marker),
                    criteria=listOf(criterion),verificationPlan=reviewPlanKey,
                    dependencies=listOf(WDependency(taskKey,"implemented",result,emptyList(),"Exact reviewed result"))),
                CCreateTaskRevisionNewVerificationPlan(reviewPlanKey,
                    WVerificationPlans(reviewKey,null,listOf(criterion),listOf(caseGate,reviewGate),"review",emptyList())),emptyList())))
            f.apply(CPinInputManifestOperation(CPinInputManifest(reviewManifestKey,
                WInputManifests(reviewKey,f.base,f.appKey,listOf(WManifestItem(f.source,true,"exact input",emptyList())),f.source,emptyList()),emptyList())))
            reviewManifest=f.state.reference(WorkFamily.INPUT_MANIFESTS,reviewManifestKey)
            f.facts=f.facts.copy(verifiedPackets=f.facts.verifiedPackets+reviewManifest)
            val reviewerExecution=f.execution.copy(executionId=reviewerIntended.executionId,principalId=uid(674),credentialId=uid(675),
                nativeSessionId=reviewerIntended.nativeSessionId,workspaceId=uid(671))
            reviewerActor=WorkExecutionInput(reviewerExecution.principalId,reviewerExecution.credentialId,null,reviewerSubject,reviewerExecution)
            f.apply(CReserveAssignmentOperation(CReserveAssignment(reviewerSubject.assignmentId,reviewKey,reviewManifest,f.profileKey,
                uid(671),listOf(CReserveAssignmentResourcesItem(WorkKey.Resource(f.project,uid(672)),null)),listOf(result),
                uid(677),uid(678),emptyList(),reviewerIntended)))
            f.state=f.reducer.bindRegistration(f.state,WorkRegistrationBinding(reviewerSubject.assignmentId,0,0,reviewKey,
                reviewerIntended,listOf(result),uid(676))).after
            f.facts=f.facts.copy(registeredExecutions=f.facts.registeredExecutions+(uid(676) to reviewerExecution),
                native=f.facts.native+(uid(677) to WorkNativeObservation(reviewerSubject,uid(677),uid(678),
                    "prepare","confirmed",listOf(f.source),reviewerExecution,true,"reserved")))
            f.apply(CBindAssignmentOperation(CBindAssignment(reviewerSubject.assignmentId,1,uid(677),0,reviewerExecution.nativeHostId,
                reviewerExecution.nativeSessionId,uid(671),listOf(f.source),emptyList())))
            f.apply(CRequestNativeTransitionOperation(CRequestNativeTransition(reviewerSubject.assignmentId,2,uid(679),uid(681),"start",null,emptyList())))
            f.facts=f.facts.copy(native=f.facts.native+(uid(679) to WorkNativeObservation(reviewerSubject,uid(679),uid(681),
                "start","confirmed",listOf(f.source),reviewerExecution,false,"bound")))
            f.apply(CObserveNativeTransitionOperation(CObserveNativeTransition(reviewerSubject.assignmentId,3,uid(679),0,"confirmed",listOf(f.source),emptyList())))
        }
        private fun evidence(n: Int,caseId: String,testId: String,boundary: String): WorkReference {
            val data=CRecordEvidenceData(listOf(f.source),emptyList(),"actual synthetic probe",boundary,f.reportRef,uid(n+1),
                "passed",emptyList(),listOf(CRecordEvidenceDataClauseCasesItem(clauseSource,caseId,testId)),emptyList(),f.reportRef)
            val bodies=if(f.report.digest in f.state.bodies)emptyList()else listOf(CRecordEvidenceBodiesItem(f.report.digest,f.report.text()))
            f.apply(CRecordEvidenceOperation(CRecordEvidence(WorkKey.Id(f.project,uid(n)),data,bodies)),worker)
            return f.state.reference(WorkFamily.EVIDENCE,WorkKey.Id(f.project,uid(n)))
        }
        fun submitReport(gateIds: List<UUID>,n: Int): WorkReference {
            f.apply(CSubmitVerificationReportOperation(CSubmitVerificationReport(WorkKey.Id(f.project,uid(n)),
                CSubmitVerificationReportData(reviewKey,reviewerSubject,listOf(result),reviewPlanKey,gateIds,
                    f.source,listOf(f.source),emptyList(),emptyList(),f.reportRef,emptyList()),emptyList())),reviewerActor)
            return f.state.reference(WorkFamily.VERIFICATION_REPORTS,WorkKey.Id(f.project,uid(n)))
        }
        fun acceptance(evidence: List<WorkReference>,report: WorkReference): CAcceptResult=CAcceptResult(WorkKey.Id(f.project,uid(690)),
            CAcceptResultData(result,taskKey,planKey,evidence,listOf(report),emptyList(),
                f.state.reference(WorkFamily.EVIDENCE_APPLICABILITY,applicabilityKey),listOf(criterion.id),emptyList(),f.reportRef),emptyList())
        fun accept(evidence: List<WorkReference>,report: WorkReference) { f.apply(CAcceptResultOperation(acceptance(evidence,report))) }
    }
}
