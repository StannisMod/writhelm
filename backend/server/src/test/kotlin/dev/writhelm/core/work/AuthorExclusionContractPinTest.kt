// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import dev.writhelm.core.codec.CodecFault
import dev.writhelm.core.codec.CodecProblem
import dev.writhelm.core.knowledge.Digest
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

/**
 * H1-06 contract pins over the implemented author-exclusion guarantees of the work reducer.
 * Synthetic fixtures only: no external model call, native execution or environment variable.
 * Every negative case keeps an identical-input positive control and an unchanged-state check.
 * Native bind/report/graph paths must also refuse a reviewer sharing the result producer's
 * principalId under a new executionId (H1-06 / EV-09: a renamed session is not independence).
 */
class AuthorExclusionContractPinTest {
    private class PinFixture {
        val f=ReviewProbeFixture(independent=true).also { it.active() }
        val evidence=f.evidence()
        val result=f.result(evidence=evidence)
        /** Bound execution that produced [result] through the fixture worker. */
        val producer=f.execution
        val taskKey=WorkKey.TaskRevision(f.project,uid(701),0)
        val planKey=WorkKey.Revision(f.project,uid(702),0)
        val original=f.state.reference(WorkFamily.TASK_REVISIONS,f.taskKey)
        val criterion=f.criterion.copy(id=uid(703),clauses=listOf(WSourceVariant2Value(WSourceVariant2("work",original))))
        val whole=WCriterion(uid(704),wholeCandidateStatement,emptyList())
        val gate=f.plan.gates.single().copy(id=uid(705),criterionIds=listOf(criterion.id),independent=true)
        val wholeGate=WGate(uid(706),listOf(whole.id),"native",true,"acceptance",null,false,"Whole candidate")
        val lineage=WReviewGateLineage(f.snapshot,listOf(result),listOf(WInheritedGate(original,
            f.state.reference(WorkFamily.VERIFICATION_PLANS,f.planKey),f.plan.gates.single().id,gate.id,
            listOf(WInheritedCriterion(f.criterion.id,criterion.id)))),wholeGate.id)
        val plan=WVerificationPlans(taskKey,null,listOf(criterion,whole),listOf(gate,wholeGate),"Derived",emptyList(),lineage)
        val task=f.task.copy(kind="verification",criteria=plan.criteria,verificationPlan=planKey,
            dependencies=listOf(WDependency(f.taskKey,"implemented",result,emptyList(),"Exact selected result")))
        init { f.apply(CCreateTaskRevisionOperation(CCreateTaskRevision(taskKey,task,
            CCreateTaskRevisionNewVerificationPlan(planKey,plan),emptyList()))) }
        val report get()=WVerificationReports(taskKey,WAssignmentSubject(uid(707),0),
            producer.copy(executionId=uid(708),principalId=uid(709)),listOf(result),planKey,
            plan.gates.map {it.id},f.source,listOf(f.source),emptyList(),emptyList(),f.reportRef,emptyList())
        fun covered(report:WVerificationReports=this.report)=
            f.state.inheritedGateCovered(result,f.planKey,f.plan.gates.single(),report)
        /** Exact fixture pattern of a canonical reviewer reservation's manifest admission. */
        fun pinManifest():WorkReference {
            val manifestKey=WorkKey.Id(f.project,uid(730))
            f.apply(CPinInputManifestOperation(CPinInputManifest(manifestKey,
                WInputManifests(taskKey,f.base,f.appKey,listOf(WManifestItem(f.source,true,"Review",emptyList())),f.source,emptyList()),emptyList())))
            val manifest=f.state.reference(WorkFamily.INPUT_MANIFESTS,manifestKey)
            f.facts=f.facts.copy(verifiedPackets=f.facts.verifiedPackets+manifest)
            return manifest
        }
    }

    @Test fun inheritedGateCoverageExcludesResultProducerPrincipalAndExecution() {
        val x=PinFixture()
        val stateBefore=x.f.state
        assertTrue(x.covered(),"identical report with an independent fresh-context reviewer discharges the gate")
        // H1-06: the result producer's own principal under a renamed session is not independent.
        assertFalse(x.covered(x.report.copy(reviewer=x.producer.copy(executionId=uid(710)))),
            "same principalId on a new executionId cannot verify its own result")
        // H1-06: any other principal riding the producer's execution is not independent either.
        assertFalse(x.covered(x.report.copy(reviewer=x.producer.copy(principalId=uid(711)))),
            "the producer executionId itself is excluded regardless of principal")
        assertFalse(x.covered(x.report.copy(reviewer=x.producer)),"the producer verbatim is excluded")
        assertSame(stateBefore,x.f.state,"gate coverage is a pure query and changes no state")
    }

    @Test fun resultReviewCandidacyExcludesAuthorsByPrincipalExecutionAndDeclaration() {
        val project=uid(700)
        val codec=ResultDescriptorCodec()
        fun reference(family:WorkFamily,n:Int)=WorkReference(WorkRecordIdentity(family,WorkKey.Id(project,uid(n))),Digest.of("ref-$n".toByteArray()))
        val native=NativeResultDescriptor(WorkKey.Id(project,uid(720)),WResults(WorkKey.TaskRevision(project,uid(721),0),
            WAssignmentSubject(uid(722),0),WExecution(uid(723),uid(724),uid(725),uid(726),"ses_pin_native",uid(727)),
            reference(WorkFamily.INPUT_MANIFESTS,728),
            listOf(WSnapshot(uid(729),WorkGitOid("sha1","2".repeat(40)),WorkGitOid("sha1","1".repeat(40)),null,uid(730))),
            WorkBodyReference(Digest.of("change".toByteArray()),6),emptyList(),emptyList(),
            reference(WorkFamily.RETROSPECTIVES,731),emptyList()))
        val mechanical=MechanicalResultDescriptor(WorkKey.Id(project,uid(732)),MechanicalResult(native.value.task,
            WAssignmentSubject(uid(733),0),MechanicalProducerDescriptor(uid(734),uid(735),uid(726),uid(727),WorkKey.Id(project,uid(736))),
            native.value.manifest,native.value.artifacts,native.value.changes,native.value.claimedCriteria,native.value.evidence,
            native.value.retrospective,native.value.pending,WorkBodyReference(Digest.of("patch".toByteArray()),5),
            DeclaredResultAuthorship(uid(737),listOf(uid(737),native.value.producer.principalId),listOf(codec.reference(native)))))
        val known=knownResultAuthors(native)
        assertEquals(setOf(native.value.producer.principalId),known,"legacy attribution is a known minimum only")
        // native result: the producer principal under a renamed session, and any principal on the producer execution
        assertFalse(nonAuthorResultCandidate(native.value.producer.principalId,uid(740),native,known,false))
        assertFalse(nonAuthorResultCandidate(uid(741),native.value.producer.executionId,native,known,false))
        assertFalse(nonAuthorResultCandidate(uid(741),uid(742),native,setOf(uid(741)),false),
            "a predecessor-known author is excluded on the same otherwise-independent inputs")
        assertTrue(nonAuthorResultCandidate(uid(741),uid(742),native,known,false),
            "identical inputs with an independent reviewer remain a candidate")
        assertFalse(nonAuthorResultCandidate(uid(741),uid(742),native,known,true),
            "legacy producer-only attribution never proves complete author history")
        // mechanical result: declared patch author, the legacy producer principal re-declared as author, producer execution
        assertFalse(nonAuthorResultCandidate(uid(737),uid(743),mechanical,known,false))
        assertFalse(nonAuthorResultCandidate(native.value.producer.principalId,uid(744),mechanical,known,false))
        assertFalse(nonAuthorResultCandidate(uid(745),mechanical.value.producer.executionId,mechanical,known,false))
        assertTrue(nonAuthorResultCandidate(uid(745),uid(746),mechanical,known,false),
            "identical inputs with an independent reviewer remain a candidate")
    }

    @Test fun reserveAssignmentRefusesReviewerExecutionOwnedByResultProducerWithoutStateChange() {
        val x=PinFixture();val f=x.f
        val manifest=x.pinManifest()
        val assignment=uid(750);val workspace=uid(751)
        val resource=WorkKey.Resource(f.project,uid(752))
        val selfReview=f.executionIntent.copy(executionId=x.producer.executionId,template="reviewer-v1",nativeSessionId="ses_pin_self")
        val independent=f.executionIntent.copy(executionId=uid(753),template="reviewer-v1",nativeSessionId="ses_pin_independent")
        fun reserve(intent:WExecutionIntent)=CReserveAssignmentOperation(CReserveAssignment(assignment,x.taskKey,manifest,
            f.profileKey,workspace,listOf(CReserveAssignmentResourcesItem(resource,null)),listOf(x.result),uid(754),uid(755),emptyList(),intent))
        val before=f.state
        val fault=assertFailsWith<WorkFault> { f.apply(reserve(selfReview)) }
        assertEquals(WorkProblem.INVALID_REFERENCE,fault.problem,
            "producer-owned reviewer execution is refused in the frozen reserve_assignment vocabulary")
        assertSame(before,f.state,"refused reservation leaves H unchanged")
        // Identical reservation, only the intended reviewer execution identity differs, settles.
        f.apply(reserve(independent))
        val reserved=f.state.assignment(assignment)
        assertEquals("reserved",reserved.state)
        assertEquals(listOf(x.result),reserved.reviewSubjects)
        assertEquals(independent,reserved.intendedExecution)
    }

    @Test fun independentReviewerSubmitsReportThroughReviewerTemplateAssignment() {
        val x=PinFixture();val f=x.f
        val manifest=x.pinManifest()
        val assignment=uid(760);val subject=WAssignmentSubject(assignment,0);val workspace=uid(761)
        val intended=f.executionIntent.copy(executionId=uid(762),template="reviewer-v1",nativeSessionId="ses_pin_review")
        val execution=x.producer.copy(executionId=intended.executionId,principalId=uid(763),credentialId=uid(764),
            nativeSessionId=intended.nativeSessionId,workspaceId=workspace)
        val actor=WorkExecutionInput(execution.principalId,execution.credentialId,null,subject,execution)
        val prepare=uid(765);val correlation=uid(766);val delegation=uid(767)
        f.apply(CReserveAssignmentOperation(CReserveAssignment(assignment,x.taskKey,manifest,f.profileKey,workspace,
            listOf(CReserveAssignmentResourcesItem(WorkKey.Resource(f.project,uid(768)),null)),listOf(x.result),prepare,correlation,emptyList(),intended)))
        f.state=f.reducer.bindRegistration(f.state,WorkRegistrationBinding(assignment,0,0,x.taskKey,intended,listOf(x.result),delegation)).after
        f.facts=f.facts.copy(registeredExecutions=f.facts.registeredExecutions+(delegation to execution),
            native=f.facts.native+(prepare to WorkNativeObservation(subject,prepare,correlation,"prepare","confirmed",listOf(f.source),execution,true,"reserved")))
        f.apply(CBindAssignmentOperation(CBindAssignment(assignment,1,prepare,0,execution.nativeHostId,
            execution.nativeSessionId,workspace,listOf(f.source),emptyList())))
        val start=uid(769);val startCorrelation=uid(770)
        f.apply(CRequestNativeTransitionOperation(CRequestNativeTransition(assignment,2,start,startCorrelation,"start",null,emptyList())))
        f.facts=f.facts.copy(native=f.facts.native+(start to WorkNativeObservation(subject,start,startCorrelation,
            "start","confirmed",listOf(f.source),execution,false,"bound")))
        f.apply(CObserveNativeTransitionOperation(CObserveNativeTransition(assignment,3,start,0,"confirmed",listOf(f.source),emptyList())))
        val reportKey=WorkKey.Id(f.project,uid(771))
        f.apply(CSubmitVerificationReportOperation(CSubmitVerificationReport(reportKey,
            CSubmitVerificationReportData(x.taskKey,subject,listOf(x.result),x.planKey,x.plan.gates.map {it.id},
                f.source,listOf(f.source),emptyList(),emptyList(),f.reportRef,emptyList()),emptyList())),actor)
        val published=(f.state.records.values.single { it.payload is WVerificationReportsPayload }.payload as WVerificationReportsPayload).value
        assertEquals(execution,published.reviewer,"the report carries the bound reviewer execution verbatim")
        assertEquals(x.taskKey,published.task)
        assertEquals(listOf(x.result),published.subjects)
        // The whole graph, including the reviewer-template binding law, revalidates on restore.
        WorkState.restore(f.project,f.state.records.values,f.state.bodies.values)
    }

    private class ReviewerSetup(val assignment: UUID, val workspace: UUID, val delegation: UUID,
        val intentId: UUID, val correlation: UUID, val generationAfterBindReg: Long, val executionGeneration: Long)

    private fun reservedReviewer(x: PinFixture, n: Int, sessionTag: String): ReviewerSetup {
        val f=x.f
        val manifest=x.pinManifest()
        val assignment=uid(n);val workspace=uid(n+1);val intentId=uid(n+2);val correlation=uid(n+3)
        val delegation=uid(n+4);val resource=WorkKey.Resource(f.project,uid(n+5))
        val intended=f.executionIntent.copy(executionId=uid(n+6),template="reviewer-v1",nativeSessionId="ses_pin_$sessionTag")
        f.apply(CReserveAssignmentOperation(CReserveAssignment(assignment,x.taskKey,manifest,f.profileKey,workspace,
            listOf(CReserveAssignmentResourcesItem(resource,null)),listOf(x.result),intentId,correlation,emptyList(),intended)))
        val ga=f.state.assignment(assignment).generation
        f.state=f.reducer.bindRegistration(f.state,WorkRegistrationBinding(assignment,ga,0,x.taskKey,intended,listOf(x.result),delegation)).after
        val a=f.state.assignment(assignment)
        return ReviewerSetup(assignment,workspace,delegation,intentId,correlation,a.generation,a.executionGeneration)
    }

    private fun bindingFor(a: WAssignments, execution: WExecution)=WAssignmentBindings(a.task,a.manifest,a.profile,execution,
        a.workspaceId,a.requiredResources,a.intendedExecution,a.delegationId!!,a.reviewSubjects)

    private fun reviewerExecution(x: PinFixture, s: ReviewerSetup, executionId: UUID, principalId: UUID,
        credentialId: UUID, workspace: UUID)=x.producer.copy(executionId=executionId,principalId=principalId,
        credentialId=credentialId,nativeHostId=x.f.state.assignment(s.assignment).intendedExecution.nativeHostId,
        nativeSessionId=x.f.state.assignment(s.assignment).intendedExecution.nativeSessionId,workspaceId=workspace)

    private fun reviewerFacts(x: PinFixture, s: ReviewerSetup, e: WExecution): WorkExternalFacts {
        val f=x.f
        val subject=WAssignmentSubject(s.assignment,s.executionGeneration)
        return f.facts.copy(registeredExecutions=f.facts.registeredExecutions+(s.delegation to e),
            native=f.facts.native+(s.intentId to WorkNativeObservation(subject,s.intentId,s.correlation,
                "prepare","confirmed",listOf(f.source),e,true,"reserved")))
    }

    @Test fun bindAssignmentRefusesSamePrincipalRenamedReviewerSessionWithoutStateChange() {
        val x=PinFixture();val f=x.f
        val s=reservedReviewer(x,810,"bind_same_principal")
        // Reviewer executionId equals its intended reviewer executionId (distinct from producer), same producer principalId.
        val eDistinct=reviewerExecution(x,s,f.state.assignment(s.assignment).intendedExecution.executionId,
            x.producer.principalId,uid(811),s.workspace)
        f.facts=reviewerFacts(x,s,eDistinct)
        val bindOp=CBindAssignmentOperation(CBindAssignment(s.assignment,s.generationAfterBindReg,s.intentId,0,
            eDistinct.nativeHostId,eDistinct.nativeSessionId,eDistinct.workspaceId,listOf(f.source),emptyList()))
        val actor=WorkExecutionInput(eDistinct.principalId,eDistinct.credentialId,
            f.state.assignment(s.assignment).intendedExecution.controllerId,WAssignmentSubject(s.assignment,s.executionGeneration),eDistinct)
        val before=f.state
        val fault=assertFailsWith<WorkFault> { f.apply(bindOp,actor) }
        assertEquals(WorkProblem.INVALID_BINDING,fault.problem)
        assertSame(before,f.state,"a refused bind leaves published H unchanged")

        val y=PinFixture();val yf=y.f
        val ys=reservedReviewer(y,820,"bind_independent")
        val yExec=reviewerExecution(y,ys,yf.state.assignment(ys.assignment).intendedExecution.executionId,uid(813),uid(814),ys.workspace)
        yf.facts=reviewerFacts(y,ys,yExec)
        val yActor=WorkExecutionInput(yExec.principalId,yExec.credentialId,
            yf.state.assignment(ys.assignment).intendedExecution.controllerId,WAssignmentSubject(ys.assignment,ys.executionGeneration),yExec)
        yf.apply(CBindAssignmentOperation(CBindAssignment(ys.assignment,ys.generationAfterBindReg,ys.intentId,0,
            yExec.nativeHostId,yExec.nativeSessionId,yExec.workspaceId,listOf(yf.source),emptyList())),yActor)
        assertEquals("bound",y.f.state.assignment(ys.assignment).state)
        assertEquals(yExec,y.f.state.assignment(ys.assignment).execution)
    }

    @Test fun submitReportRefusesSamePrincipalReviewerExecutionIndependentlyOfBind() {
        val x=PinFixture();val f=x.f
        val s=reservedReviewer(x,830,"report_same_principal")
        val reservedA=f.state.assignment(s.assignment)
        val reviewerExec=reviewerExecution(x,s,reservedA.intendedExecution.executionId,x.producer.principalId,uid(832),s.workspace)
        val bVal=bindingFor(reservedA,reviewerExec)
        val bRec=WorkRecord(WorkRecordIdentity(WorkFamily.ASSIGNMENT_BINDINGS,
            WorkKey.AssignmentBinding(f.project,s.assignment,reservedA.executionGeneration)),WAssignmentBindingsPayload(bVal))
        val bRef=WorkReference(bRec.identity,WorkCodec(modelVersion=f.state.modelVersion).digest(bRec))
        val activeA=reservedA.copy(generation=reservedA.generation+1,execution=reviewerExec,binding=bRef,state="active")
        val activeRec=WorkRecord(WorkRecordIdentity(WorkFamily.ASSIGNMENTS,WorkKey.Id(f.project,s.assignment)),WAssignmentsPayload(activeA))
        f.state=f.state.derive(listOf(bRec,activeRec),emptyList())
        val subject=WAssignmentSubject(s.assignment,s.executionGeneration)
        val actor=WorkExecutionInput(reviewerExec.principalId,reviewerExec.credentialId,
            reservedA.intendedExecution.controllerId,subject,reviewerExec)
        val reportKey=WorkKey.Id(f.project,uid(833))
        val reportOp=CSubmitVerificationReportOperation(CSubmitVerificationReport(reportKey,
            CSubmitVerificationReportData(x.taskKey,subject,listOf(x.result),x.planKey,x.plan.gates.map {it.id},
                f.source,listOf(f.source),emptyList(),emptyList(),f.reportRef,emptyList()),emptyList()))
        val before=f.state
        val fault=assertFailsWith<WorkFault> { f.apply(reportOp,actor) }
        assertEquals(WorkProblem.INVALID_SUBJECT,fault.problem,
            "H1-06 / EV-09: a reviewer sharing the result producer principalId on a renamed session cannot verify")
        assertSame(before,f.state,"a refused report changes no records or bodies")
        assertFalse(WorkRecordIdentity(WorkFamily.VERIFICATION_REPORTS,reportKey) in f.state.records)
    }

    @Test fun restoreGraphAuditRefusesForgedSamePrincipalReviewerReport() {
        val x=PinFixture();val f=x.f
        val s=reservedReviewer(x,840,"graph_independent")
        val subject=WAssignmentSubject(s.assignment,s.executionGeneration)
        val indepExec=reviewerExecution(x,s,f.state.assignment(s.assignment).intendedExecution.executionId,uid(842),uid(843),s.workspace)
        val reservedA=f.state.assignment(s.assignment)
        val bindingVal=WAssignmentBindings(reservedA.task,reservedA.manifest,reservedA.profile,indepExec,reservedA.workspaceId,
            reservedA.requiredResources,reservedA.intendedExecution,reservedA.delegationId!!,reservedA.reviewSubjects)
        val bKey=WorkKey.AssignmentBinding(f.project,s.assignment,reservedA.executionGeneration)
        val bRec=WorkRecord(WorkRecordIdentity(WorkFamily.ASSIGNMENT_BINDINGS,bKey),WAssignmentBindingsPayload(bindingVal))
        val bRef=WorkReference(bRec.identity,WorkCodec(modelVersion=f.state.modelVersion).digest(bRec))
        val activeA=reservedA.copy(generation=reservedA.generation+1,execution=indepExec,binding=bRef,state="active")
        val aRec=WorkRecord(WorkRecordIdentity(WorkFamily.ASSIGNMENTS,WorkKey.Id(f.project,s.assignment)),WAssignmentsPayload(activeA))
        val boundState=f.state.derive(listOf(bRec,aRec),emptyList())
        val reportVal=WVerificationReports(x.taskKey,subject,indepExec,listOf(x.result),x.planKey,
            x.plan.gates.map {it.id},f.source,listOf(f.source),emptyList(),emptyList(),f.reportRef,emptyList())
        val reportKey=WorkKey.Id(f.project,uid(844))
        val reportRec=WorkRecord(WorkRecordIdentity(WorkFamily.VERIFICATION_REPORTS,reportKey),WVerificationReportsPayload(reportVal))
        val honestRecords=boundState.records.values+reportRec
        val restored=WorkState.restore(f.project,honestRecords,boundState.bodies.values)
        assertTrue(reportRec.identity in restored.records)

        val forgedExec=indepExec.copy(principalId=x.producer.principalId)
        val forgedBVal=WAssignmentBindings(reservedA.task,reservedA.manifest,reservedA.profile,forgedExec,reservedA.workspaceId,
            reservedA.requiredResources,reservedA.intendedExecution,reservedA.delegationId!!,reservedA.reviewSubjects)
        val forgedBRec=WorkRecord(bRec.identity,WAssignmentBindingsPayload(forgedBVal))
        val forgedBRef=WorkReference(bRec.identity,WorkCodec(modelVersion=f.state.modelVersion).digest(forgedBRec))
        val forgedARec=WorkRecord(aRec.identity,WAssignmentsPayload(activeA.copy(execution=forgedExec,binding=forgedBRef)))
        val forgedReportRec=WorkRecord(reportRec.identity,WVerificationReportsPayload(reportVal.copy(reviewer=forgedExec)))
        val replaced=honestRecords.filter { it.identity !in setOf(bRec.identity,aRec.identity,reportRec.identity) }+
            listOf(forgedBRec,forgedARec,forgedReportRec)
        val fault=assertFailsWith<CodecFault> {
            WorkState.restore(f.project,replaced,boundState.bodies.values)
        }
        assertEquals(CodecProblem.INVALID_GRAPH,fault.problem)
        assertTrue(reportRec.identity in restored.records,"the rejected candidate leaves the valid restored H untouched")
    }
}
