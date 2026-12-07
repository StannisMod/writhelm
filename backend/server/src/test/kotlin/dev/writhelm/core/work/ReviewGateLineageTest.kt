// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import dev.writhelm.core.codec.*
import kotlin.test.*
import org.junit.jupiter.api.Test

class ReviewGateLineageTest {
    private class Fixture {
        val f=ReviewProbeFixture(independent=true).also {it.active()}
        val evidence=f.evidence()
        val result=f.result(evidence=evidence)
        val taskKey=WorkKey.TaskRevision(f.project,uid(901),0)
        val planKey=WorkKey.Revision(f.project,uid(902),0)
        val original=f.state.reference(WorkFamily.TASK_REVISIONS,f.taskKey)
        val criterion=f.criterion.copy(id=uid(903),clauses=listOf(WSourceVariant2Value(WSourceVariant2("work",original))))
        val whole=WCriterion(uid(904),wholeCandidateStatement,emptyList())
        val gate=f.plan.gates.single().copy(id=uid(905),criterionIds=listOf(criterion.id),independent=true)
        val wholeGate=WGate(uid(906),listOf(whole.id),"native",true,"acceptance",null,false,"Whole candidate")
        val lineage=WReviewGateLineage(f.snapshot,listOf(result),listOf(WInheritedGate(original,
            f.state.reference(WorkFamily.VERIFICATION_PLANS,f.planKey),f.plan.gates.single().id,gate.id,
            listOf(WInheritedCriterion(f.criterion.id,criterion.id)))),wholeGate.id)
        val plan=WVerificationPlans(taskKey,null,listOf(criterion,whole),listOf(gate,wholeGate),"Derived",emptyList(),lineage)
        val task=f.task.copy(kind="verification",criteria=plan.criteria,verificationPlan=planKey,
            dependencies=listOf(WDependency(f.taskKey,"implemented",result,emptyList(),"Exact selected result")))
        init { f.apply(CCreateTaskRevisionOperation(CCreateTaskRevision(taskKey,task,
            CCreateTaskRevisionNewVerificationPlan(planKey,plan),emptyList()))) }
        val report get()=WVerificationReports(taskKey,WAssignmentSubject(uid(907),0),
            f.execution.copy(executionId=uid(908),principalId=uid(909)),listOf(result),planKey,
            plan.gates.map {it.id},f.source,listOf(f.source),emptyList(),emptyList(),f.reportRef,emptyList())
        fun covered(report:WVerificationReports=this.report,key:WorkKey.Revision=f.planKey)=
            f.state.inheritedGateCovered(result,key,f.plan.gates.single(),report)
        fun restore(plan:WVerificationPlans):WorkState=WorkState.restore(f.project,
            f.state.records.values.map {if(it.identity==WorkRecordIdentity(WorkFamily.VERIFICATION_PLANS,planKey))
                it.copy(payload=WVerificationPlansPayload(plan))else it},f.state.bodies.values)
    }

    @Test fun exactLineageDischargesDifferentGateIdsWithoutEquatingThem() {
        val x=Fixture()
        assertNotEquals(x.gate.id,x.f.plan.gates.single().id)
        x.f.state.validateReviewGateLineage(x.plan)
        assertTrue(x.covered())
        assertFalse(x.covered(x.report.copy(gateIds=listOf(x.gate.id))),"Whole-candidate gate cannot disappear")
        assertFalse(x.covered(x.report.copy(gateIds=listOf(x.wholeGate.id))))
        assertFalse(x.covered(x.report.copy(subjects=emptyList())))
        assertFalse(x.covered(x.report.copy(readOnlySnapshotBasis=emptyList())))
        assertFalse(x.covered(x.report.copy(reviewer=x.f.execution)))
        assertFails {x.covered(key=WorkKey.Revision(x.f.project,x.f.planKey.id,1))}
    }

    @Test fun restoreRefusesIncompleteAmbiguousOrChangedObligationMappings() {
        val x=Fixture()
        val original=x.lineage.gates.single()
        val cases=listOf(
            x.lineage.copy(gates=emptyList()),
            x.lineage.copy(gates=listOf(original,original)),
            x.lineage.copy(gates=listOf(original.copy(sourceGateId=uid(999)))),
            x.lineage.copy(gates=listOf(original.copy(derivedGateId=x.wholeGate.id))),
            x.lineage.copy(selected=emptyList()),
            x.lineage.copy(candidate=x.f.snapshot.copy(tree=WorkGitOid("sha1","9".repeat(40)))),
            x.lineage.copy(wholeCandidateGateId=x.gate.id))
        cases.forEach {assertFails {x.restore(x.plan.copy(lineage=it))}}
        assertFails {x.restore(x.plan.copy(criteria=x.plan.criteria.map {if(it.id==x.criterion.id)it.copy(statement="Weaker")else it}))}
        assertFails {x.restore(x.plan.copy(gates=x.plan.gates.map {if(it.id==x.gate.id)it.copy(independent=false)else it}))}
    }

    @Test fun optionalVersionedEncodingPreservesLegacyAndRejectsUnknownVersion() {
        val x=Fixture()
        val legacy=encodeWVerificationPlans(x.f.plan)
        assertFalse((legacy as JObject).entries.containsKey("lineage"))
        assertEquals(x.f.plan,decodeWVerificationPlans(legacy))
        val encoded=encodeWVerificationPlans(x.plan)
        assertEquals(x.plan,decodeWVerificationPlans(encoded))
        WorkProtocol.validateSchema(obj("\$ref" to str("#/\$defs/work-model2--verification-plans")),encoded)
        val lineage=encodeReviewGateLineage(x.lineage) as JObject
        assertFails {decodeReviewGateLineage(JObject(lineage.entries+("formatVersion" to num(2))))}
    }

    @Test fun ordinaryAcceptanceUsesCanonicalReportAndExactLineageThenRestores() {
        val x=Fixture();val f=x.f
        val assignment=uid(940);val subject=WAssignmentSubject(assignment,0);val workspace=uid(941)
        val resource=WorkKey.Resource(f.project,uid(942))
        val intended=f.executionIntent.copy(executionId=uid(943),template="reviewer-v1",nativeSessionId="ses_lineage")
        val execution=f.execution.copy(executionId=intended.executionId,principalId=uid(944),credentialId=uid(945),
            nativeSessionId=intended.nativeSessionId,workspaceId=workspace)
        val actor=WorkExecutionInput(execution.principalId,execution.credentialId,null,subject,execution)
        val manifestKey=WorkKey.Id(f.project,uid(946))
        f.apply(CPinInputManifestOperation(CPinInputManifest(manifestKey,
            WInputManifests(x.taskKey,f.base,f.appKey,listOf(WManifestItem(f.source,true,"Review",emptyList())),f.source,emptyList()),emptyList())))
        val manifest=f.state.reference(WorkFamily.INPUT_MANIFESTS,manifestKey)
        f.facts=f.facts.copy(verifiedPackets=f.facts.verifiedPackets+manifest)
        val prepare=uid(947);val correlation=uid(948);val delegation=uid(949)
        f.apply(CReserveAssignmentOperation(CReserveAssignment(assignment,x.taskKey,manifest,f.profileKey,workspace,
            listOf(CReserveAssignmentResourcesItem(resource,null)),listOf(x.result),prepare,correlation,emptyList(),intended)))
        f.state=f.reducer.bindRegistration(f.state,WorkRegistrationBinding(assignment,0,0,x.taskKey,intended,listOf(x.result),delegation)).after
        f.facts=f.facts.copy(registeredExecutions=f.facts.registeredExecutions+(delegation to execution),
            native=f.facts.native+(prepare to WorkNativeObservation(subject,prepare,correlation,"prepare","confirmed",listOf(f.source),execution,true,"reserved")))
        f.apply(CBindAssignmentOperation(CBindAssignment(assignment,1,prepare,0,execution.nativeHostId,
            execution.nativeSessionId,workspace,listOf(f.source),emptyList())))
        val start=uid(950);val startCorrelation=uid(951)
        f.apply(CRequestNativeTransitionOperation(CRequestNativeTransition(assignment,2,start,startCorrelation,"start",null,emptyList())))
        f.facts=f.facts.copy(native=f.facts.native+(start to WorkNativeObservation(subject,start,startCorrelation,
            "start","confirmed",listOf(f.source),execution,false,"bound")))
        f.apply(CObserveNativeTransitionOperation(CObserveNativeTransition(assignment,3,start,0,"confirmed",listOf(f.source),emptyList())))
        val reportKey=WorkKey.Id(f.project,uid(952))
        f.apply(CSubmitVerificationReportOperation(CSubmitVerificationReport(reportKey,
            CSubmitVerificationReportData(x.taskKey,subject,listOf(x.result),x.planKey,x.plan.gates.map {it.id},
                f.source,listOf(f.source),emptyList(),emptyList(),f.reportRef,emptyList()),emptyList())),actor)
        val report=f.state.reference(WorkFamily.VERIFICATION_REPORTS,reportKey)
        val appKey=WorkKey.Id(f.project,uid(953))
        f.apply(CRecordEvidenceApplicabilityOperation(CRecordEvidenceApplicability(appKey,
            CRecordEvidenceApplicabilityData(x.result,listOf(CRecordEvidenceApplicabilityDataEvidenceItem(x.evidence,
                "retained",emptyList(),"Exact unchanged fixture snapshot")),emptyList(),listOf(f.source)),emptyList())))
        val acceptance=CAcceptResult(WorkKey.Id(f.project,uid(954)),
            CAcceptResultData(x.result,f.taskKey,f.planKey,listOf(x.evidence),listOf(report),emptyList(),
                f.state.reference(WorkFamily.EVIDENCE_APPLICABILITY,appKey),listOf(f.criterion.id),emptyList(),f.reportRef),emptyList())
        val before=f.state
        assertFailsWith<WorkFault> {f.apply(CAcceptResultOperation(acceptance.copy(data=acceptance.data.copy(reports=emptyList()))))}
        assertSame(before,f.state)
        f.apply(CAcceptResultOperation(acceptance))
        assertEquals(1,f.state.records.values.count {it.payload is WAcceptancesPayload})
        WorkState.restore(f.project,f.state.records.values,f.state.bodies.values)
    }
}
