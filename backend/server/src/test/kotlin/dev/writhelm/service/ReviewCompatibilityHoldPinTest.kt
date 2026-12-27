// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.work.*
import java.nio.file.Files
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

/** K5 pin for EV-10: a candidate-review preparation over producers with conflicting declared input
 * applicability is held as REVIEW_COMPATIBILITY_ASSESSMENT_REQUIRED (HTTP 409) by the native
 * endpoint instead of silently selecting a convenient producer, dispatching a reviewer or issuing
 * a review ticket. The service path runs the real assembly-permit and preparation code on a
 * synthetic model-4 graph with a synthetic runtime-facts probe; no model, LLM, Node process,
 * environment variable, network socket or live native runtime is involved. */
class ReviewCompatibilityHoldPinTest {

    @Test fun conflictingProducerInputsHoldAs409WithoutDispatchOrIssuance() {
        Fixture(hold=true).use { x ->
            val before=x.work().records
            val fault=assertFailsWith<ServiceFault> { x.endpoint.readCandidate(plannerToken,x.request) }
            assertEquals("REVIEW_COMPATIBILITY_ASSESSMENT_REQUIRED",fault.code,
                "The hold must surface the contract's exact assessment-required code")
            assertEquals(409,fault.status,"The hold is a compatibility assessment requirement, not a client error")
            val after=x.work()
            assertEquals(before,after.records,"A held preparation must not publish commands or mutate work state")
            assertTrue(after.records.values.none {
                (it.payload as? WAssignmentsPayload)?.value?.intendedExecution?.template=="reviewer-v1" },
                "No reviewer assignment may be created while the review composition is held")
            assertTrue(after.records.values.none { it.payload is WVerificationReportsPayload },
                "No review report may be recorded while the review composition is held")
            assertEquals(0,x.issueCalls,"A held preparation must not issue a review ticket")
        }
    }

    @Test fun agreeingProducersReturnTheDerivedPreparationWithoutIssuance() {
        Fixture(hold=false).use { x ->
            val before=x.work().records
            val reply=x.endpoint.readCandidate(plannerToken,x.request)
            assertEquals(200,reply.status)
            val frame=reply.value as JObject
            assertEquals("candidate-review-preparation",frame.entries.getValue("kind").string(),
                "The positive control must reach the real derived preparation, not an earlier refusal")
            assertTrue(frame.entries.containsKey("taskCommandJSON") && frame.entries.containsKey("manifestCommandJSON"))
            assertEquals(before,x.work().records,"The read-only preparation must not mutate work state")
            assertEquals(0,x.issueCalls,"Preparation reads never issue review tickets")
        }
    }

    /** Real H1Application plus native endpoint over the K5 model-4 two-producer graph. The issuer
     * supplies synthetic observed receipts whose assemblyJSON satisfies the actual assembly-permit
     * checks; `hold=true` gives the second producer a conflicting declared applicability. */
    private class Fixture(private val hold: Boolean): AutoCloseable {
        private val root=Files.createTempDirectory("k5-review-hold-pin-")
        val graph=K5CandidateReviewFixture(hold=hold)
        val project=graph.projectId
        private val base=graph.work.task(graph.producerTask).base!!.code.single()
        private val changes=WorkBodyReference(graph.diff.digest,graph.diff.sizeBytes)
        private val facts=WorkExternalFacts(emptySet(),emptySet(),setOf(graph.resultSnapshot1,graph.resultSnapshot2),
            emptyMap(),emptyMap(),emptySet(),emptySet(),emptySet(),emptySet(),emptyMap(),emptyMap(),
            setOf(WorkSubmittedDiff(graph.producerTask,listOf(graph.resultSnapshot1),changes),
                WorkSubmittedDiff(graph.task2,listOf(graph.resultSnapshot2),changes)))
        var issueCalls=0
        private val evidence=graph.evidence.copy(assemblyJSON=StrictJson.encode(obj(
            "operationId" to uuid(id(701)),"candidateId" to uuid(id(702)),
            "head" to encodeWSnapshot(graph.candidate),
            "inputs" to JArray(graph.evidence.selected.map { ref ->
                val result=(graph.work.resolve(ref).payload as WResultsPayload).value
                obj("base" to encodeWSnapshot(base),"result" to encodeWSnapshot(result.artifacts.single())) }),
            "time" to str("1234567890 +0000"),
            "selectedJSON" to str(StrictJson.encode(JArray(graph.evidence.selected.map {
                StrictJson.decode(identityCodec.encodeReference(it)) })).toString(Charsets.UTF_8)))).toString(Charsets.UTF_8))
        private val issuer=object: CandidateReviewTicketIssuer {
            override fun issue(state: H1BoundState,ticket: CandidateReviewTicket,authorizeAssembly: (String)->Unit): ByteArray {
                issueCalls++;error("A held or read-only preparation must not issue a review ticket")
            }
            override fun preparationReceipts(project: UUID,assemblyId: UUID,checkPlanId: UUID,plan: DispatchPlanCandidate)=evidence
            override fun originalPreparationTask(project: UUID,assemblyId: UUID,checkPlanId: UUID,plan: WorkReference): WorkKey.TaskRevision?=null
        }
        private val app=H1Application.initialize(root,storeId,H1Genesis(graph.state.core,graph.state.authority.records(),
            mapOf(project to graph.work)),H1Options(H1RuntimeFacts { state,command ->
            H1ObservedFacts(state.basis,facts,emptySet()) },workModelVersion=4,candidateReviewTickets={issuer}))
        val endpoint=NativeRuntimeEndpoint(app,project,graph.controller,graph.host,ByteArray(32))
        val request=StrictJson.encode(obj("formatVersion" to num(1),"operation" to str("candidate-review-preparation"),
            "projectId" to uuid(project),"planRefJSON" to str(identityCodec.encodeReference(graph.planRef).toString(Charsets.UTF_8)),
            "assemblyId" to uuid(id(703)),"checkPlanId" to uuid(graph.checkPlanId)))
        fun work()=app.coordinationCapture(plannerToken,project).work
        override fun close() {
            endpoint.close();app.close();root.toRealPath().toFile().deleteRecursively()
        }
    }
}
