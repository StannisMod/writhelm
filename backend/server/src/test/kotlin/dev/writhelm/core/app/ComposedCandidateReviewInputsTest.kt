// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.work.*
import dev.writhelm.core.workflow.*
import dev.writhelm.core.store.*
import org.junit.jupiter.api.Test
import kotlin.test.*

/** Pure independent-provenance input fixture; actual preparation is exercised by the Node journey.
 * No result production, reviewer inference or semantic compatibility is claimed by these tests. */
class ComposedCandidateReviewInputsTest {
    private class Inputs {
        val f=JointFixture(includeKnowledgeInput=true)
        val producers=mutableListOf<Pair<WorkKey.TaskRevision,WorkReference>>()
        val review=WorkKey.TaskRevision(project,id(94900),0)
        var state:H1BoundState
        init {
            var core=f.base.core
            val original=f.base.work.getValue(project)
            val rows=original.records.values.toMutableList()
            val oldTask=original.task(f.task)
            val oldPlan=(original.record(WorkFamily.VERIFICATION_PLANS,f.plan).payload as WVerificationPlansPayload).value
            val oldManifest=(original.resolve(f.manifest).payload as WInputManifestsPayload).value
            val refs=pinnedKnowledge(core.snapshot(),requireNotNull(oldTask.base)).toList()
            repeat(3){i->
                val task=WorkKey.TaskRevision(project,id(94000+i),0)
                val plan=WorkKey.Revision(project,id(94100+i),0)
                val applicability=WorkKey.Revision(project,id(94200+i),0)
                val manifest=WorkKey.Id(project,id(94300+i))
                val knowledge=id(94400+i);val assessment=id(94500+i)
                core=value(core.assess(Actor(planner),ConsistencyAssessment(assessment,project,refs,"Producer $i exact inputs"))).state
                core=value(core.pin(Actor(planner),project,knowledge,task.taskId,refs.filterIsInstance<ClauseReference>(),
                    refs.filterIsInstance<ContextReference>(),emptyList(),assessment)).state
                val record=CoreRecordCodec.records(core.snapshot()).single {it.family=="manifests" && uuid(it.key)==knowledge}
                val base=requireNotNull(oldTask.base).copy(knowledgeManifestId=knowledge,
                    knowledgeManifestDigest=Digest.of(StrictJson.encode(CoreRecordCodec.envelope(record.family,record.key,record.payload()))))
                fun add(key:WorkKey,payload:WorkPayload):WorkRecord {
                    val row=WorkRecord(WorkRecordIdentity(payloadFamily(payload),key),payload);rows+=row;return row
                }
                add(task,WTaskRevisionsPayload(oldTask.copy(base=base,verificationPlan=plan)))
                add(plan,WVerificationPlansPayload(oldPlan.copy(task=task)))
                val app=add(applicability,WApplicabilityPayload(WApplicability(null,oldManifest.items.map {
                    WApplicabilityEntry(it.source,listOf("Producer $i"),emptyList(),"applicable","Producer-specific applicability")
                },oldManifest.items.map {it.source})))
                val appRef=WorkReference(app.identity,f.codec.digest(app))
                val inputs=add(manifest,WInputManifestsPayload(oldManifest.copy(task=task,base=base,applicability=applicability,
                    declaredClosureAssessment=WSourceVariant2Value(WSourceVariant2("work",appRef)))))
                producers+=task to WorkReference(inputs.identity,f.codec.digest(inputs))
            }
            state=H1BoundState.checked(storeId,f.head,core,f.base.authority.records(),
                mapOf(project to WorkState.restore(project,rows,original.bodies.values)))
        }
        fun proposal(rationale:String="Planner: all three exact producer inputs are compatible for this grouped review")=
            composeCandidateReviewInputs(state,project,review,producers,rationale)
    }
    @Test fun threeDistinctProducerBasesProduceOneOwnBasisWithoutDiscardingAnyProvenance() {
        val f=Inputs();val before=f.state
        val proposal=f.proposal()
        assertSame(before,f.state) // proposal construction cannot publish or mint an assignment
        val refs=proposal.mandatoryInputs.map {it.source}.filterIsInstance<WSourceVariant2Value>().map {it.value.reference}
        f.producers.forEach {(task,manifest)->
            assertTrue(manifest in refs)
            assertTrue(f.state.work.getValue(project).reference(WorkFamily.TASK_REVISIONS,task) in refs)
            val original=(f.state.work.getValue(project).resolve(manifest).payload as WInputManifestsPayload).value
            assertTrue(f.state.work.getValue(project).reference(WorkFamily.APPLICABILITY,original.applicability) in refs)
            assertNotEquals(original.base.knowledgeManifestId,proposal.knowledgeManifestId)
            assertNotEquals(original.applicability,proposal.applicabilityKey)
        }
        assertTrue(proposal.mandatoryInputs.all {it.mandatory})
        assertEquals(proposal.reviewTask.taskId,(proposal.knowledgeManifest.payload as CommandPayload.Pin).consumerId)
        assertContentEquals(CommandCodec().encode(proposal.assessment),CommandCodec().encode(f.proposal().assessment))
        assertEquals(WorkProblem.NOT_READY,assertFailsWith<WorkFault> {
            publishedComposedReviewBase(f.state,project,proposal,f.f.snapshot)
        }.problem)
    }
    @Test fun emptyJudgmentDuplicateProducerAndForeignManifestRefuseWithoutChangingInputState() {
        val f=Inputs();val before=f.state
        assertEquals(WorkProblem.BLOCKED_INPUT,assertFailsWith<WorkFault> {f.proposal(" ")}.problem)
        assertEquals(WorkProblem.INVALID_SUBJECT,assertFailsWith<WorkFault> {
            composeCandidateReviewInputs(f.state,project,f.review,f.producers+f.producers.first(),"Planner judgment")
        }.problem)
        assertEquals(WorkProblem.INVALID_REFERENCE,assertFailsWith<WorkFault> {
            composeCandidateReviewInputs(f.state,project,f.review,listOf(f.producers.first().first to
                f.state.work.getValue(project).reference(WorkFamily.PROFILES,f.f.profile)),"Planner judgment")
        }.problem)
        assertSame(before,f.state)
        assertTrue(f.state.work.getValue(project).records.values.none {it.payload is WAssignmentsPayload || it.payload is WAcceptancesPayload})
    }
    @Test fun ordinaryAuthenticatedCommandsPublishOwnBasisAndExactReplaySurvivesStoreReopen() {
        val f=Inputs();val proposal=f.proposal();val directory=directory()
        val assessment=(proposal.assessment.payload as CommandPayload.Assess).assessment
        val pin=proposal.knowledgeManifest.payload as CommandPayload.Pin
        var expectedCore=value(f.state.core.assess(Actor(planner),assessment)).state
        expectedCore=value(expectedCore.pin(Actor(planner),project,pin.manifestId,pin.consumerId,
            pin.clauses,pin.contexts,pin.dependencies,pin.assessmentId)).state
        val options=H1Options(H1RuntimeFacts {state,_->H1ObservedFacts(state.basis,f.f.observations.facts,emptySet())})
        val commands=listOf(CommandCodec().encode(proposal.assessment),CommandCodec().encode(proposal.knowledgeManifest),
            WorkCodec().encodeCommand(proposal.applicability))
        fun verify(app:H1Application){
            val actual=app.coordinationCapture(plannerToken,project).work
            val state=H1BoundState.checked(storeId,app.inspectAccess(plannerToken).basis,expectedCore,
                f.state.authority.records(),mapOf(project to actual))
            val base=publishedComposedReviewBase(state,project,proposal,f.f.snapshot)
            val raw=app.read1(plannerToken,StrictJson.encode(obj("formatVersion" to num(1),"projectId" to uuid(project),
                "operation" to str("read_manifest"),"subject" to obj("id" to uuid(pin.manifestId)))))
            val data=((raw as JObject).entries.getValue("data") as JObject).entries
            assertEquals(base.knowledgeManifestDigest,Digest.of(StrictJson.encode(data.getValue("record"))),
                "Compare expected composed base to actual protected service read, not only a pure projection")
            assertEquals(1,pinnedKnowledge(expectedCore.snapshot(),base).filterIsInstance<ClauseReference>().size)
            assertTrue(actual.records.values.none {it.payload is WAssignmentsPayload || it.payload is WAcceptancesPayload})
            val before=app.inspectAccess(plannerToken).basis
            commands.forEach {command->
                val replay=assertIs<CommandResult.Settled>(app.execute(plannerToken,command))
                assertTrue(replay.commandReplayed)
            }
            assertEquals(before,app.inspectAccess(plannerToken).basis)
            assertEquals(WorkProblem.INVALID_BINDING,assertFailsWith<WorkFault> {
                publishedComposedReviewBase(state,project,f.proposal("A changed assessment is not original replay"),f.f.snapshot)
            }.problem)
        }
        H1Application.initialize(directory,storeId,H1Genesis(f.state.core,f.state.authority.records(),f.state.work),options).use {app->
            commands.forEach {command->
                val reply=assertIs<CommandResult.Settled>(app.execute(plannerToken,command))
                assertIs<LogicalOutcome.Success>(reply.receipt.outcome)
                assertFalse(reply.commandReplayed)
            }
            verify(app)
        }
        H1Application.open(directory,storeId,options).use {verify(it)}
    }
}
