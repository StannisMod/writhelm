// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.work.*
import org.junit.jupiter.api.Test
import kotlin.test.*

/** Pure graph/evidence checks. Synthetic fixtures are not executed tests or independent review. */
class ContractVerificationCoverageTest {
    private fun fixture()=JointFixture(includeKnowledgeInput=true,verificationProcedure=true)
    private fun plan(f:JointFixture)=(f.base.work.getValue(project).record(WorkFamily.VERIFICATION_PLANS,f.plan).payload as WVerificationPlansPayload).value
    @Test fun declaredCasesMustHaveExactlyMatchingBoundaryStageAndCaseGates(){
        val f=fixture();val task=f.base.work.getValue(project).task(f.task);val p=plan(f)
        validateContractVerificationPlan(task,p)
        assertFails {validateContractVerificationPlan(task,p.copy(gates=p.gates.drop(1)))}
        assertFails {validateContractVerificationPlan(task,p.copy(gates=p.gates+p.gates.first()))}
        assertFails {validateContractVerificationPlan(task,p.copy(gates=p.gates.mapIndexed {i,g->if(i==0)g.copy(boundary="native") else g}))}
        assertFails {validateContractVerificationPlan(task,p.copy(gates=p.gates.mapIndexed {i,g->if(i==0)g.copy(deferred=true) else g}))}
    }
    @Test fun restoringMarkedGraphCannotDropItsCasesOrReviewGate(){
        val f=fixture();val original=f.base.work.getValue(project)
        for(removed in listOf(0,1)){
            val changed=original.records.values.map {r->when(val payload=r.payload){
                is WVerificationPlansPayload->r.copy(payload=WVerificationPlansPayload(payload.value.copy(gates=payload.value.gates.filterIndexed {i,_->i!=removed})))
                else->r
            }}
            assertFails {WorkState.restore(project,changed,original.bodies.values)}
        }
    }
    @Test fun acceptanceCoverageRequiresThePlannedCaseAndTestNotMerelyAnyPassedClause(){
        val f=fixture();val p=plan(f);val criterion=p.criteria.single();val gate=p.gates.first()
        val text=Utf8Content.fromText("Synthetic probe receipt");val body=WorkBodyReference(text.digest,text.sizeBytes)
        fun evidence(caseId:String,testId:String,boundary:String="pure")=WEvidence(listOf(f.source),emptyList(),
            "Synthetic unit observation",boundary,body,id(93000),"passed",emptyList(),
            criterion.clauses.map {WEvidenceClauseCasesItem(it,caseId,testId)},emptyList(),body)
        assertTrue(evidenceCoversContractGate(evidence("bounded-case","synthetic:test:bounded"),criterion.clauses,gate,true))
        assertFalse(evidenceCoversContractGate(evidence("other-case","synthetic:test:bounded"),criterion.clauses,gate,true))
        assertFalse(evidenceCoversContractGate(evidence("bounded-case","other-test"),criterion.clauses,gate,true))
        assertFalse(evidenceCoversContractGate(evidence("bounded-case","synthetic:test:bounded","native"),criterion.clauses,gate,true))
        assertTrue(evidenceCoversContractGate(evidence("historical-case","historical-test"),criterion.clauses,gate,false),
            "Unmarked historical evidence retains its original semantics")
    }
    @Test fun changingPlanMetadataCannotEraseImmutableTaskCases(){
        val f=fixture();val task=f.base.work.getValue(project).task(f.task);val p=plan(f)
        val raw=StrictJson.decode(p.gates.first().reason.removePrefix(contractCasePrefix).toByteArray()) as JObject
        val case=(raw.entries.getValue("case") as JObject).let {JObject(it.entries+("expected" to str("Changed expectation")))}
        val changedGate=p.gates.first().copy(reason=contractCasePrefix+
            StrictJson.encode(JObject(raw.entries+("case" to case))).toString(Charsets.UTF_8))
        val changedCriterion=p.criteria.single().copy(statement="Revised"+contractCriteriaPrefix+
            StrictJson.encode(obj("verificationProfile" to str("contract-coverage-v1"),"cases" to JArray(listOf(case)))).toString(Charsets.UTF_8))
        assertFails {validateContractVerificationPlan(task,p.copy(criteria=listOf(changedCriterion),gates=listOf(changedGate,p.gates.last())))}
    }
    @Test fun markedImplementationCannotSubstituteArtifactOrEmptySourcesForExactContractClauses(){
        val f=fixture();val task=f.base.work.getValue(project).task(f.task);val p=plan(f)
        for(clauses in listOf(emptyList(),listOf(f.source))){
            val changed=p.criteria.single().copy(clauses=clauses)
            assertFails {validateContractVerificationPlan(task.copy(criteria=listOf(changed)),p.copy(criteria=listOf(changed)))}
        }
    }
    @Test fun legacyPlansAreNotParsedAsNewProcedureAndReviewerRemappingPreservesCaseIdentity(){
        val f=fixture();val task=f.base.work.getValue(project).task(f.task);val p=plan(f)
        validateContractVerificationPlan(task.copy(constraints=emptyList()),p.copy(gates=emptyList()))
        val changed=id(93001);val gate=remapContractCaseGate(p.gates.first(),mapOf(p.criteria.single().id to changed))
        assertEquals(changed,contractGateCase(gate)!!.first)
        assertEquals(contractGateCase(p.gates.first())!!.second,contractGateCase(gate)!!.second)
    }
}
