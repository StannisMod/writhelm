// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.work.*
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

/** K5 pins for EV-03/EV-06/EV-10 candidate-review identity. The four automatic review operation
 * identity domains stay pairwise distinct, historical shared-input reviews keep their original
 * legacy v1/v2 subject bytes, conflicting producer inputs hold with REVIEW_COMPATIBILITY_ASSESSMENT_
 * REQUIRED instead of selecting a convenient producer, and the derived review manifest retains every
 * selected producer's exact obligations. Golden UUIDs and subject shapes were precomputed with
 * python3 (formula recorded in the K5 pin manifest); everything else is synthetic in-JVM data with
 * no model, native runtime, environment variable, network or filesystem effect. */
class CandidateReviewIdentityPinTest {

    @Test fun identityDomainsAndLegacySubjectBytesMatchPythonGoldens() {
        val project=id(600)
        val planRef=WorkReference(WorkRecordIdentity(WorkFamily.DISPATCH_PLANS,WorkKey.Id(project,id(601))),
            Digest.of("k5 dispatch plan".toByteArray()))
        val selected=listOf(
            WorkReference(WorkRecordIdentity(WorkFamily.RESULTS,WorkKey.Id(project,id(602))),Digest.of("k5 result one".toByteArray())),
            WorkReference(WorkRecordIdentity(WorkFamily.RESULTS,WorkKey.Id(project,id(603))),Digest.of("k5 result two".toByteArray())))
        val candidate=WSnapshot(id(604),WorkGitOid("sha1","1".repeat(40)),WorkGitOid("sha1","2".repeat(40)),null,id(605))
        val checkPlanId=id(606)
        val evidence=ObservedCandidateReviewReceipts("k5 synthetic assembly",candidate,selected,
            listOf(CandidateReviewCheckReceipt("k5-check",id(607),Digest.of("k5 check receipt".toByteArray()))),
            Digest.of("k5 observed evidence".toByteArray()))
        val legacy=candidateReviewSubject(project,planRef,evidence,checkPlanId,false)
        val composed=candidateReviewSubject(project,planRef,evidence,checkPlanId,true)
        // Historical shared-input reviews keep their original v1/v2 bytes: no "selected" field.
        val legacyJson=StrictJson.decode(legacy) as JObject
        assertEquals(setOf("candidate","checkPlan","plan","project"),legacyJson.entries.keys,
            "Legacy subject bytes must not grow a selected field")
        assertEquals(StrictJson.decode(identityCodec.encodeReference(planRef)).let { StrictJson.encode(it).toString(Charsets.UTF_8) },
            StrictJson.encode(legacyJson.entries.getValue("plan")).toString(Charsets.UTF_8))
        assertEquals(StrictJson.encode(encodeWSnapshot(candidate)).toString(Charsets.UTF_8),
            StrictJson.encode(legacyJson.entries.getValue("candidate")).toString(Charsets.UTF_8))
        assertEquals(project.toString(),legacyJson.entries.getValue("project").string())
        assertEquals(checkPlanId.toString(),legacyJson.entries.getValue("checkPlan").string())
        // The composed subject names the complete selected set, never a first-producer shortcut.
        val composedJson=StrictJson.decode(composed) as JObject
        assertEquals(setOf("candidate","checkPlan","plan","project","selected"),composedJson.entries.keys)
        assertEquals(StrictJson.encode(JArray(selected.map { StrictJson.decode(identityCodec.encodeReference(it)) })).toString(Charsets.UTF_8),
            StrictJson.encode(composedJson.entries.getValue("selected")).toString(Charsets.UTF_8),
            "The composed identity must retain every selected producer result")
        fun identify(domain: String,kind: String,subject: ByteArray)=
            UUID.nameUUIDFromBytes("$domain\u0000$kind\u0000".toByteArray()+subject)
        // Golden values: MD5 nameUUIDFromBytes over "<domain>\0<kind>\0"+subject, precomputed with python3.
        assertEquals(UUID.fromString("8545cca7-32b9-37d0-924a-9ebaaf6d2c52"),identify("writhelm.candidate-review.v1","task",legacy))
        assertEquals(UUID.fromString("72432123-7f69-33e2-88cb-77926a86f65c"),identify("writhelm.candidate-review.v1","review",legacy))
        assertEquals(UUID.fromString("75f70501-c3f4-30b3-82d7-66ab6d0e8bf4"),identify("writhelm.candidate-review.v2","task",legacy))
        assertEquals(UUID.fromString("8e01dfda-73b3-3737-8a83-4f2babbfaa7b"),identify("writhelm.candidate-review.v2","review",legacy))
        assertEquals(UUID.fromString("8769c298-5f59-3e03-afa5-89392c4c81c4"),identify("writhelm.candidate-review.v3","task",composed))
        assertEquals(UUID.fromString("67b6bf17-d4d9-3733-9b6e-54ba8f646676"),identify("writhelm.candidate-review.v3","review",composed))
        assertEquals(UUID.fromString("3e841bb6-d9ea-3f98-a520-f8b7e825bdc5"),identify("writhelm.candidate-review.v4","task",composed))
        assertEquals(UUID.fromString("5719d23a-52f9-30d3-9c4d-a5eaabf2a2a7"),identify("writhelm.candidate-review.v4","review",composed))
        assertEquals(8,setOf(
            identify("writhelm.candidate-review.v1","task",legacy),identify("writhelm.candidate-review.v1","review",legacy),
            identify("writhelm.candidate-review.v2","task",legacy),identify("writhelm.candidate-review.v2","review",legacy),
            identify("writhelm.candidate-review.v3","task",composed),identify("writhelm.candidate-review.v3","review",composed),
            identify("writhelm.candidate-review.v4","task",composed),identify("writhelm.candidate-review.v4","review",composed)).size,
            "All identity domains and kinds must stay pairwise distinct")
    }

    @Test fun conflictingProducerInputsHoldCompatibilityAssessment() {
        val fixture=K5CandidateReviewFixture(hold=true)
        val before=fixture.state
        val hold=assertFailsWith<CandidateReviewCompositionHold> {
            automaticCandidateReviewPlan(fixture.state,fixture.projectId,fixture.planRef,fixture.evidence,fixture.checkPlanId)
        }
        assertEquals("REVIEW_COMPATIBILITY_ASSESSMENT_REQUIRED",hold.message,
            "The hold must carry the contract's exact assessment-required code")
        assertSame(before,fixture.state)
        assertSame(before.work.getValue(fixture.projectId),fixture.state.work.getValue(fixture.projectId),
            "A held preparation must not mutate the captured work state")
    }

    @Test fun equalProducersProduceLegacyV1AndLineageV4PlansOnAllProducerBasis() {
        val fixture=K5CandidateReviewFixture(hold=false)
        val work=fixture.work
        val legacy=automaticCandidateReviewPlan(work,fixture.planRef,fixture.evidence,fixture.checkPlanId,null,false)
        val lineage=automaticCandidateReviewPlan(work,fixture.planRef,fixture.evidence,fixture.checkPlanId,null,true)
        val legacyTask=legacy.taskCommand.operation as CCreateTaskRevisionOperation
        val lineageTask=lineage.taskCommand.operation as CCreateTaskRevisionOperation
        assertNotEquals(legacyTask.value.key,lineageTask.value.key,"Lineage-enabled reviews use a separate v4 identity domain")
        fun domainId(domain: String,subject: ByteArray)=
            UUID.nameUUIDFromBytes("$domain\u0000task\u0000".toByteArray()+subject)
        assertEquals(domainId("writhelm.candidate-review.v1",
            candidateReviewSubject(fixture.projectId,fixture.planRef,fixture.evidence,fixture.checkPlanId,false)),legacyTask.value.key.taskId,
            "Historical v1 reviews keep their original legacy subject bytes")
        assertEquals(domainId("writhelm.candidate-review.v4",
            candidateReviewSubject(fixture.projectId,fixture.planRef,fixture.evidence,fixture.checkPlanId,true)),lineageTask.value.key.taskId,
            "Lineage-enabled reviews bind the complete composed selected set")
        val codec=WorkCodec(modelVersion=work.modelVersion)
        val legacyBytes=codec.encodeCommand(legacy.taskCommand).toString(Charsets.UTF_8)
        val lineageBytes=codec.encodeCommand(lineage.taskCommand).toString(Charsets.UTF_8)
        assertTrue("\"lineage\"" !in legacyBytes,"Legacy v1 command bytes must keep the original lineage-free encoding")
        assertTrue("\"lineage\"" in lineageBytes,"Lineage-enabled plans must encode the optional lineage field")
        val legacyPlans=legacyTask.value.newVerificationPlan!!.data
        assertNull(legacyPlans.lineage,"Legacy plans omit the optional lineage field")
        val lineagePlans=lineageTask.value.newVerificationPlan!!.data
        val inherited=requireNotNull(lineagePlans.lineage)
        assertEquals(fixture.candidate,inherited.candidate)
        assertEquals(fixture.evidence.selected.toSet(),inherited.selected.toSet())
        assertEquals(2,inherited.gates.size,"Every producer's gate is linked, not just the first")
        assertTrue(inherited.gates.all { link -> link.derivedGateId!=link.sourceGateId },
            "Lineage is an explicit identity relation, never same-ID matching")
        assertTrue(lineagePlans.gates.any { gate -> gate.id==inherited.wholeCandidateGateId && gate.criterionIds.any { id ->
            lineagePlans.criteria.any { it.id==id && it.statement==wholeCandidateStatement } } },
            "Whole-candidate review remains a required gate")
        assertEquals(fixture.evidence.selected,lineageTask.value.data.dependencies.map { it.selectedResult })
        val manifest=(lineage.manifestCommand.operation as CPinInputManifestOperation).value.data
        assertEquals(listOf(fixture.candidate),manifest.base.code)
        val workRefs=manifest.items.mapNotNull { (it.source as? WSourceVariant2Value)?.value?.reference }
        assertTrue(listOf(work.reference(WorkFamily.TASK_REVISIONS,fixture.producerTask),
            work.reference(WorkFamily.TASK_REVISIONS,fixture.task2)).all { workRefs.contains(it) },
            "Every producer task is retained in the composed basis")
        assertTrue(listOf(work.reference(WorkFamily.VERIFICATION_PLANS,fixture.producerPlan),
            work.reference(WorkFamily.VERIFICATION_PLANS,fixture.planKey2)).all { workRefs.contains(it) },
            "Every producer verification plan is retained in the composed basis")
        assertTrue(fixture.evidence.selected.all { workRefs.contains(it) },
            "No selected result may be dropped from the review subject")
        assertTrue(manifest.items.any { (it.source as? WSourceVariant1Value)?.value?.artifact==fixture.candidate },
            "The exact immutable whole candidate stays a mandatory input")
        assertTrue(manifest.items.all { it.mandatory },"No producer obligation may be relaxed to fit a bound")
    }

    @Test fun retainedHistoricalV1ReviewIsNotReinterpretedAsLineageV4() {
        val fixture=K5CandidateReviewFixture(hold=false)
        val work=fixture.work
        val legacy=automaticCandidateReviewPlan(work,fixture.planRef,fixture.evidence,fixture.checkPlanId,null,false)
        val retained=automaticCandidateReviewPlan(fixture.state,fixture.projectId,fixture.planRef,fixture.evidence,
            fixture.checkPlanId,(legacy.taskCommand.operation as CCreateTaskRevisionOperation).value.key)
        assertEquals(legacy.taskCommand,retained.taskCommand,
            "A retained historical v1 review must be returned unchanged, never rewritten as v3/v4")
        assertEquals(legacy.manifestCommand,retained.manifestCommand)
        assertEquals(legacy.preparationId,retained.preparationId)
        assertEquals(legacy.reviewId,retained.reviewId)
    }

    @Test fun coverageProfileUsesDistinctV2DomainAndAddsTestAdequacy() {
        val plain=K5CandidateReviewFixture(hold=false,verificationProcedure=false)
        val coverage=K5CandidateReviewFixture(hold=false,verificationProcedure=true)
        val legacy=automaticCandidateReviewPlan(plain.work,plain.planRef,plain.evidence,plain.checkPlanId,null,false)
        val profiled=automaticCandidateReviewPlan(coverage.work,coverage.planRef,coverage.evidence,coverage.checkPlanId,null,false)
        val legacyTask=legacy.taskCommand.operation as CCreateTaskRevisionOperation
        val profiledTask=profiled.taskCommand.operation as CCreateTaskRevisionOperation
        assertNotEquals(legacyTask.value.key,profiledTask.value.key,
            "New-profile automatic reviewer tasks use a distinct v2 identity domain")
        fun domainId(domain: String,subject: ByteArray)=
            UUID.nameUUIDFromBytes("$domain\u0000task\u0000".toByteArray()+subject)
        assertEquals(domainId("writhelm.candidate-review.v1",
            candidateReviewSubject(plain.projectId,plain.planRef,plain.evidence,plain.checkPlanId,false)),legacyTask.value.key.taskId)
        assertEquals(domainId("writhelm.candidate-review.v2",
            candidateReviewSubject(coverage.projectId,coverage.planRef,coverage.evidence,coverage.checkPlanId,false)),profiledTask.value.key.taskId)
        assertTrue(profiledTask.value.data.criteria.any { it.statement==ContractVerificationProcedure.testAdequacy },
            "Independent assessment must include test adequacy, not merely a green summary")
        assertTrue(profiledTask.value.newVerificationPlan!!.data.gates.any { it.independent && it.stage=="acceptance" },
            "Test adequacy must be backed by a mandatory independent gate")
        assertFalse(legacyTask.value.data.criteria.any { it.statement==ContractVerificationProcedure.testAdequacy },
            "Legacy automatic review construction must remain marker-free")
    }
}

/** Two selected producers with published results and one dispatch plan with candidate checks,
 * extended from the synthetic joint fixture at work model 4. `hold=true` gives the second producer
 * a distinct applicability revision so no shared-input basis exists; `verificationProcedure=true`
 * marks both producer tasks with the contract-coverage profile. Pure in-memory construction:
 * nothing here publishes, dispatches, calls a model or touches the filesystem. */
internal class K5CandidateReviewFixture(hold: Boolean,verificationProcedure: Boolean=false) {
    private val f=JointFixture(includeKnowledgeInput=verificationProcedure,verificationProcedure=verificationProcedure)
    val projectId=project
    val controller=f.controller
    val host=f.intended.nativeHostId
    val producerTask=f.task
    val producerPlan=f.plan
    val task2=WorkKey.TaskRevision(projectId,id(610),0)
    val planKey2=WorkKey.Revision(projectId,id(611),0)
    private val appKey2=WorkKey.Revision(projectId,id(612),0)
    private val manifestKey2=WorkKey.Id(projectId,id(613))
    private val assignment1=id(614)
    private val assignment2=id(615)
    private val workspace1=id(616)
    private val workspace2=id(617)
    private val exec1=WExecution(id(618),id(620),id(622),id(624),"ses_k5_producer_one",workspace1)
    private val exec2=WExecution(id(619),id(621),id(623),id(625),"ses_k5_producer_two",workspace2)
    private val intent1=WExecutionIntent(f.controller,exec1.executionId,"executor-v1",exec1.nativeHostId,exec1.nativeSessionId)
    private val intent2=WExecutionIntent(f.controller,exec2.executionId,"executor-v1",exec2.nativeHostId,exec2.nativeSessionId)
    private val result1Key=WorkKey.Id(projectId,id(628))
    private val result2Key=WorkKey.Id(projectId,id(629))
    private val retro1Key=WorkKey.Id(projectId,id(630))
    private val retro2Key=WorkKey.Id(projectId,id(631))
    private val planId=id(632)
    val checkPlanId=id(639)
    val diff=Utf8Content.fromText("k5 synthetic producer diff\n")
    private val changes=WorkBodyReference(diff.digest,diff.sizeBytes)
    val resultSnapshot1=f.snapshot.copy(retainedLocatorId=id(637))
    val resultSnapshot2=f.snapshot.copy(retainedLocatorId=id(643))
    val candidate=f.snapshot.copy(retainedLocatorId=id(638))
    val work: WorkState
    val state: H1BoundState
    val planRef: WorkReference
    val evidence: ObservedCandidateReviewReceipts

    init {
        val base=WorkState.restore(projectId,f.base.work.getValue(projectId).records.values,
            f.base.work.getValue(projectId).bodies.values,modelVersion=4)
        val manifestRef=base.reference(WorkFamily.INPUT_MANIFESTS,f.manifestKey)
        val taskValue=base.task(producerTask)
        val planValue=(base.record(WorkFamily.VERIFICATION_PLANS,producerPlan).payload as WVerificationPlansPayload).value
        val manifestValue=(base.resolve(manifestRef).payload as WInputManifestsPayload).value
        fun row(k: WorkKey,p: WorkPayload)=WorkRecord(WorkRecordIdentity(payloadFamily(p),k),p)
        val task2Record=row(task2,WTaskRevisionsPayload(taskValue.copy(verificationPlan=planKey2)))
        val plan2Record=row(planKey2,WVerificationPlansPayload(planValue.copy(task=task2)))
        val manifest2Record=row(manifestKey2,WInputManifestsPayload(manifestValue.copy(task=task2,
            applicability=if(hold)appKey2 else manifestValue.applicability)))
        val manifest2Ref=WorkReference(manifest2Record.identity,WorkCodec(modelVersion=4).digest(manifest2Record))
        val binding1=row(WorkKey.AssignmentBinding(projectId,assignment1,0),WAssignmentBindingsPayload(
            WAssignmentBindings(producerTask,manifestRef,f.profile,exec1,workspace1,listOf(f.resource),intent1,id(626),emptyList())))
        val binding2=row(WorkKey.AssignmentBinding(projectId,assignment2,0),WAssignmentBindingsPayload(
            WAssignmentBindings(task2,manifest2Ref,f.profile,exec2,workspace2,listOf(f.resource),intent2,id(627),emptyList())))
        val retro1=row(retro1Key,WRetrospectivesPayload(WRetrospectives(producerTask,
            WAssignmentSubject(assignment1,0),null,"no-significant-new-findings",emptyList())))
        val retro2=row(retro2Key,WRetrospectivesPayload(WRetrospectives(task2,
            WAssignmentSubject(assignment2,0),null,"no-significant-new-findings",emptyList())))
        val retro1Ref=WorkReference(retro1.identity,WorkCodec(modelVersion=4).digest(retro1))
        val retro2Ref=WorkReference(retro2.identity,WorkCodec(modelVersion=4).digest(retro2))
        val result1=row(result1Key,WResultsPayload(WResults(producerTask,WAssignmentSubject(assignment1,0),
            exec1,manifestRef,listOf(resultSnapshot1),changes,taskValue.criteria.map { it.id },emptyList(),retro1Ref,emptyList())))
        val result2=row(result2Key,WResultsPayload(WResults(task2,WAssignmentSubject(assignment2,0),
            exec2,manifest2Ref,listOf(resultSnapshot2),changes,taskValue.criteria.map { it.id },emptyList(),retro2Ref,emptyList())))
        val planRecord=row(WorkKey.Id(projectId,planId),WDispatchPlanPayload(DispatchPlanCandidate(projectId,planId,f.controller,
            listOf(DispatchPlanEntry(producerTask,manifestRef,f.profile,listOf(f.resource),id(633),id(635)),
                DispatchPlanEntry(task2,manifest2Ref,f.profile,listOf(f.resource),id(634),id(636))),
            listOf(DispatchCandidateCheck("k5-check",listOf("immutable-git-file-sha256-v1"),false,emptyList())))))
        val records=if(hold)listOf(task2Record,plan2Record,manifest2Record,binding1,binding2,retro1,retro2,result1,result2,
            planRecord,row(appKey2,WApplicabilityPayload(WApplicability(null,emptyList(),listOf(f.source)))))
        else listOf(task2Record,plan2Record,manifest2Record,binding1,binding2,retro1,retro2,result1,result2,planRecord)
        work=base.derive(records,listOf(diff))
        planRef=work.reference(WorkFamily.DISPATCH_PLANS,WorkKey.Id(projectId,planId))
        val plan=(work.resolve(planRef).payload as WDispatchPlanPayload).value
        val selected=plan.entries.map {
            (chooseDispatchResult(work,DispatchFutureDependency(it.task,"implemented")) as DispatchResultChoice.Selected).result }
        evidence=ObservedCandidateReviewReceipts("k5 synthetic assembly",candidate,selected,
            listOf(CandidateReviewCheckReceipt("k5-check",id(641),Digest.of("k5 check receipt".toByteArray()))),
            Digest.of("k5 observed evidence".toByteArray()))
        state=H1BoundState.checked(storeId,f.head,f.base.core,f.base.authority.records(),
            mapOf(projectId to work),expectedWorkModel=4)
    }
}
