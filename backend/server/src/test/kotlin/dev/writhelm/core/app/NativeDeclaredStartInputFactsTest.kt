// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.work.*
import org.junit.jupiter.api.Test
import kotlin.test.*

/** Explicit synthetic binding/source observations. No actual native packet delivery, accounting,
 * inference qualification or semantic applicability discovery is claimed by these pure checks. */
class NativeDeclaredStartInputFactsTest {
    private fun bound(contextTokens:Long=1_000_000):JointFixture {
        val f=JointFixture(includeKnowledgeInput=true,explicitApplicability=true,contextTokens=contextTokens)
        f.reserve();f.install(f.key(plannerKey){f.bridge.auth3(f.base,f.register(),it)})
        val subject=WAssignmentSubject(f.assignment,0)
        val execution=WExecution(f.intended.executionId,f.worker,f.workerKey,f.intended.nativeHostId,f.intended.nativeSessionId,f.workspace)
        val observation=WorkNativeObservation(subject,f.intent,f.correlation,"prepare","confirmed",listOf(f.source),execution,true,"reserved")
        val bind=WorkCommand(id(99100),project,CBindAssignmentOperation(CBindAssignment(f.assignment,1,f.intent,0,
            f.intended.nativeHostId,f.intended.nativeSessionId,f.workspace,listOf(f.source),emptyList())))
        f.install(f.key(plannerKey){f.bridge.work(f.base,bind,it,
            H1ObservedFacts(f.base.basis,f.observations.facts.copy(native=mapOf(f.intent to observation)),f.observations.qualifiedProfiles))})
        return f
    }
    private fun start(f:JointFixture)=WorkCommand(id(99101),project,CRequestNativeTransitionOperation(
        CRequestNativeTransition(f.assignment,2,id(99102),id(99103),"start",null,emptyList())))
    @Test fun exactDeclaredMaterializationAddsPacketButNoNativeOrQualificationFacts() {
        val f=bound();val command=start(f)
        val original=H1ObservedFacts(f.base.basis,f.runtimeFacts.copy(verifiedPackets=emptySet(),
            knowledgeSources=emptySet(),approvedDecisions=emptySet()),emptySet())
        val adapter=NativeDeclaredStartInputFacts(H1RuntimeFacts {_,_->original},f.controller)
        val observed=adapter.capture(f.base,command)
        assertEquals(setOf(f.manifest),observed.facts.verifiedPackets)
        assertEquals(pinnedKnowledge(f.base.core.snapshot(),requireNotNull(f.base.work.getValue(project).task(f.task).base)).toSet(),
            observed.facts.knowledgeSources)
        assertEquals(original.facts.copy(verifiedPackets=observed.facts.verifiedPackets,
            knowledgeSources=observed.facts.knowledgeSources,approvedDecisions=observed.facts.approvedDecisions),observed.facts)
        assertEquals(original.executionAdmission,observed.executionAdmission)
        assertEquals(original.qualifiedProfiles,observed.qualifiedProfiles)
        assertEquals("bound",f.base.work.getValue(project).assignment(f.assignment).state)
        assertTrue(f.base.work.getValue(project).records.values.none {it.payload is WAcceptancesPayload})
    }
    @Test fun sourceGapForeignControllerAndOversizedDeclaredPacketContributeNothing() {
        val f=bound();val command=start(f)
        val missing=H1ObservedFacts(f.base.basis,f.runtimeFacts.copy(retainedSnapshots=emptySet(),verifiedPackets=emptySet()),emptySet())
        assertSame(missing,NativeDeclaredStartInputFacts(H1RuntimeFacts {_,_->missing},f.controller).capture(f.base,command))
        val original=H1ObservedFacts(f.base.basis,f.runtimeFacts.copy(verifiedPackets=emptySet()),emptySet())
        assertSame(original,NativeDeclaredStartInputFacts(H1RuntimeFacts {_,_->original},id(99104)).capture(f.base,command))
        val small=bound(2048)
        val budgeted=H1ObservedFacts(small.base.basis,small.runtimeFacts.copy(verifiedPackets=emptySet()),emptySet())
        assertSame(budgeted,NativeDeclaredStartInputFacts(H1RuntimeFacts {_,_->budgeted},small.controller).capture(small.base,start(small)))
        assertEquals("bound",small.base.work.getValue(project).assignment(small.assignment).state)
    }
}
