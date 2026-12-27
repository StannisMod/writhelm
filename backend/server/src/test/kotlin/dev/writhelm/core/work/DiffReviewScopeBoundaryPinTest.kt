// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import dev.writhelm.core.app.H1JointReduction
import dev.writhelm.core.auth.Enrollment
import dev.writhelm.core.auth2.AdmissionMode
import dev.writhelm.core.auth2.Auth2Policy
import dev.writhelm.core.auth2.Auth2Record
import dev.writhelm.core.auth2.Auth2RecordCodec
import dev.writhelm.core.auth2.CredentialScope
import dev.writhelm.core.auth2.Fixture
import dev.writhelm.core.auth2.WorkGrant
import dev.writhelm.core.auth2.WorkInvocation
import dev.writhelm.core.auth2.WorkPermission
import dev.writhelm.core.auth2.WorkOperation as AuthorityOperation
import dev.writhelm.core.auth2.aid
import dev.writhelm.core.auth2.controller
import dev.writhelm.core.auth2.planner
import dev.writhelm.core.auth2.plannerKey
import dev.writhelm.core.auth2.project as authProject
import dev.writhelm.core.auth2.scopedKey
import dev.writhelm.core.auth2.task as authTask
import dev.writhelm.core.auth2.token
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import kotlin.test.*
import org.junit.jupiter.api.Test

/** K-EXECUTION EX-03 pin tests (docs/contracts/execution.md:27-34), machine boundary only.
 * What EX-03 requires mechanically here: (1) another filename is not an automatic violation —
 * submit_result admission never consults a file-name allowlist; WSnapshot carries only
 * repository/commit/tree/dirty-digest/retained-locator identity, so filenames exist solely inside
 * the retained diff body and cannot be filtered structurally; (2) substitution of snapshot or diff
 * identity/digest refuses with the exact frozen vocabulary and leaves the published state
 * unchanged; (3) repo-editable config or payload text never confers service authority —
 * Auth2Policy.authorizeWork decides only from the presented ScopedCredential plus Auth2State
 * grants/delegations, and the closed wire codecs reject invented permission/role fields.
 * Semantic reviewer judgement (necessity, unrelated edits, scope) is NOT machine-checked and is
 * listed in the audit manifest, not faked here. */

private const val IN_SCOPE_DIFF="""diff --git a/src/Foo.kt b/src/Foo.kt
--- a/src/Foo.kt
+++ b/src/Foo.kt
@@ bounded edit for the declared surface
+bounded edit
"""
/** Whole submitted diff: the declared file plus two material accompanying files that no
 * task/scope/criteria field ever mentions, with the worker's explanation retained in the
 * same immutable body. */
private const val OUT_OF_SCOPE_DIFF="""diff --git a/src/Foo.kt b/src/Foo.kt
--- a/src/Foo.kt
+++ b/src/Foo.kt
@@ bounded edit for the declared surface
+bounded edit
diff --git a/scripts/unrelated-tool.sh b/scripts/unrelated-tool.sh
--- a/scripts/unrelated-tool.sh
+++ b/scripts/unrelated-tool.sh
@@ material accompanying change outside any declared file list
+#!/bin/sh
+exec bounded-helper --bounded
diff --git a/notes/extra.md b/notes/extra.md
--- a/notes/extra.md
+++ b/notes/extra.md
@@ material accompanying change outside any declared file list
+notes for the reviewer
Material accompanying changes: scripts/unrelated-tool.sh and notes/extra.md are outside the
planner-declared edit surface; they accompany the src/Foo.kt change and are submitted for
whole-diff review rather than hidden from it.
"""

class DiffReviewScopeBoundaryPinTest {
    /** Minimal synthetic executor fixture (no Node, no model, no filesystem): the same shape the
     * neighboring contract tests use, with a task whose planner-declared edit surface names
     * exactly one file. The facts the real service derives from the native diff proof control
     * (retainedSnapshots/submittedDiffs) are supplied explicitly per test. */
    private class DiffReviewScopeFixture {
        val project=uid(1);val controller=uid(2);val assignmentId=uid(3);val workspace=uid(4)
        val taskKey=WorkKey.TaskRevision(project,uid(5),0);val profileKey=WorkKey.Profile(project,uid(6),0)
        val planKey=WorkKey.Revision(project,uid(7),0);val appKey=WorkKey.Revision(project,uid(8),0)
        val manifestKey=WorkKey.Id(project,uid(9));val resource=WorkKey.Resource(project,uid(10));val intentId=uid(11)
        val criterion=WCriterion(uid(12),"Complete bounded work",emptyList())
        val snapshot=WSnapshot(uid(13),WorkGitOid("sha1","0".repeat(40)),WorkGitOid("sha1","1".repeat(40)),null,uid(14))
        val source=WSourceVariant1Value(WSourceVariant1("artifact",snapshot))
        val base=WBase(listOf(snapshot),uid(15),Digest.of(byteArrayOf(1)))
        val profile=WProfile("qualified-synthetic",listOf(source),WorkModelReference("synthetic","no-call",null),"no-call","bounded",8192,512,512,512,"native","synthetic","E-COOP-1",emptyList(),"linux","qualified")
        /** Planner-predicted file list in plain task text: exactly src/Foo.kt (EX-02/EX-03). */
        val task=WTaskRevisions("research","executable","Research bounded question",base,
            WScope("declared input closure","bounded work area","routine implementation",emptyList()),
            listOf("Declared edit surface from task brief: src/Foo.kt"),emptyList(),listOf(criterion),
            listOf("escalate changed meaning"),"report",profileKey,planKey,emptyList(),emptyList())
        val plan=WVerificationPlans(taskKey,null,listOf(criterion),listOf(WGate(uid(16),listOf(criterion.id),"pure",false,"acceptance",null,false,"bounded test")),"initial",emptyList())
        val executionIntent=WExecutionIntent(controller,uid(17),"executor-v1",uid(18),"ses_synthetic")
        val execution=WExecution(uid(17),uid(19),uid(20),uid(18),"ses_synthetic",workspace)
        val actor=WorkExecutionInput(uid(21),uid(22),controller,null,null)
        val worker=WorkExecutionInput(execution.principalId,execution.credentialId,null,WAssignmentSubject(assignmentId,0),execution)
        val codec=WorkCodec();val reducer=WorkReducer()
        var facts=WorkExternalFacts(emptySet(),emptySet(),setOf(snapshot),emptyMap(),emptyMap(),emptySet(),emptySet(),emptySet(),emptySet(),emptyMap(),emptyMap(),emptySet())
        var state: WorkState
        val manifest: WorkReference
        init {
            fun record(k: WorkKey,p: WorkPayload)=WorkRecord(WorkRecordIdentity(payloadFamily(p),k),p)
            val manifestRecord=record(manifestKey,WInputManifestsPayload(WInputManifests(taskKey,base,appKey,listOf(WManifestItem(source,true,"exact input",emptyList())),source,emptyList())))
            manifest=WorkReference(manifestRecord.identity,codec.digest(manifestRecord))
            facts=facts.copy(verifiedPackets=setOf(manifest))
            state=WorkState.restore(project,listOf(record(taskKey,WTaskRevisionsPayload(task)),record(profileKey,WProfilesPayload(profile)),record(planKey,WVerificationPlansPayload(plan)),record(appKey,WApplicabilityPayload(WApplicability(null,emptyList(),listOf(source)))),manifestRecord),emptyList())
        }
        fun apply(op: WorkOperation,who: WorkExecutionInput=actor,key: Int=90): WorkEffect =
            reducer.reduce(state,WorkCommand(uid(key),project,op),who,facts).also { state=it.after }
        fun active() {
            apply(CReserveAssignmentOperation(CReserveAssignment(assignmentId,taskKey,manifest,profileKey,workspace,listOf(CReserveAssignmentResourcesItem(resource,null)),emptyList(),intentId,uid(23),emptyList(),executionIntent)))
            val a=state.assignment(assignmentId)
            state=reducer.bindRegistration(state,WorkRegistrationBinding(assignmentId,a.generation,0,taskKey,executionIntent,emptyList(),uid(24))).after
            facts=facts.copy(registeredExecutions=mapOf(uid(24) to execution))
            facts=facts.copy(native=mapOf(intentId to WorkNativeObservation(WAssignmentSubject(assignmentId,0),intentId,uid(23),"prepare","confirmed",listOf(source),execution,true,"reserved")))
            apply(CBindAssignmentOperation(CBindAssignment(assignmentId,state.assignment(assignmentId).generation,intentId,0,execution.nativeHostId,execution.nativeSessionId,workspace,listOf(source),emptyList())))
            val start=uid(25)
            apply(CRequestNativeTransitionOperation(CRequestNativeTransition(assignmentId,state.assignment(assignmentId).generation,start,uid(26),"start",null,emptyList())))
            assertEquals("bound",state.assignment(assignmentId).state)
            facts=facts.copy(native=facts.native+(start to WorkNativeObservation(WAssignmentSubject(assignmentId,0),start,uid(26),"start","confirmed",listOf(source),execution,false,"bound")))
            apply(CObserveNativeTransitionOperation(CObserveNativeTransition(assignmentId,state.assignment(assignmentId).generation,start,0,"confirmed",listOf(source),emptyList())))
        }
        fun retrospective(n: Int): WorkReference {
            apply(CRecordRetrospectiveOperation(CRecordRetrospective(WorkKey.Id(project,uid(n)),
                CRecordRetrospectiveData(taskKey,worker.assignment!!,null,"no-significant-new-findings",emptyList()),emptyList())),worker,n)
            return state.reference(WorkFamily.RETROSPECTIVES,WorkKey.Id(project,uid(n)))
        }
        fun submit(n: Int,artifacts: List<WSnapshot>,changes: WorkBodyReference,bodies: List<CSubmitResultBodiesItem>,
            retro: WorkReference,requestKey: Int): WorkEffect =
            reducer.reduce(state,WorkCommand(uid(requestKey),project,CSubmitResultOperation(CSubmitResult(WorkKey.Id(project,uid(n)),
                CSubmitResultData(taskKey,worker.assignment!!,manifest,artifacts,changes,listOf(criterion.id),emptyList(),retro,emptyList()),bodies))),worker,facts)
    }

    @Test fun `EX03 result with files outside the declared task surface is machine accepted when snapshot and diff identities are exact`() {
        val f=DiffReviewScopeFixture();f.active()
        val retro=f.retrospective(60)
        // Fixture sanity: the planner-declared surface names exactly one file and nothing else
        // in the task carries filenames or an allowlist.
        assertEquals(listOf("Declared edit surface from task brief: src/Foo.kt"),f.task.constraints)
        val diff=Utf8Content.fromText(OUT_OF_SCOPE_DIFF)
        val diffRef=WorkBodyReference(diff.digest,diff.sizeBytes)
        assertTrue(diff.text().contains("scripts/unrelated-tool.sh") && diff.text().contains("notes/extra.md"))
        // A real result snapshot: same repository, new commit/tree and its own retained locator.
        val resultSnapshot=f.snapshot.copy(commit=WorkGitOid("sha1","2".repeat(40)),tree=WorkGitOid("sha1","3".repeat(40)),retainedLocatorId=uid(61))
        // Service-side retention facts (the native diff proof control's seam): exact snapshot
        // custody plus the exact submitted diff tuple. No filename list is or can be part of it.
        f.facts=f.facts.copy(retainedSnapshots=f.facts.retainedSnapshots+resultSnapshot,
            submittedDiffs=f.facts.submittedDiffs+WorkSubmittedDiff(f.taskKey,listOf(resultSnapshot),diffRef))
        val effect=f.submit(62,listOf(resultSnapshot),diffRef,listOf(CSubmitResultBodiesItem(diff.digest,diff.text())),retro,63)
        val stored=(effect.after.records.getValue(effect.result).payload as WResultsPayload).value
        // The saved result references the FULL result snapshot list and the FULL diff body, never
        // a filename-filtered subset: another filename is not an automatic violation.
        assertEquals(listOf(resultSnapshot),stored.artifacts)
        assertEquals(diffRef,stored.changes)
        assertEquals(f.execution,stored.producer)
        assertEquals(f.worker.assignment,stored.assignment)
        assertEquals(f.manifest,stored.manifest)
        assertEquals(f.taskKey,stored.task)
        assertEquals(listOf(f.criterion.id),stored.claimedCriteria)
        // The worker's explanation of material accompanying changes is retained losslessly.
        val retained=effect.after.bodies.getValue(diff.digest)
        assertEquals(diff.text(),retained.text())
        assertEquals(diff.sizeBytes,retained.sizeBytes)
        assertTrue(retained.text().contains("Material accompanying changes"))
        // The immutable result reference still resolves to that exact full record for review.
        val reference=effect.after.reference(WorkFamily.RESULTS,WorkKey.Id(f.project,uid(62)))
        assertEquals(stored,(effect.after.resolve(reference).payload as WResultsPayload).value)
    }

    @Test fun `EX03 tampered snapshot or diff identity refuses INVALID_SUBJECT with no state effect even when all filenames are declared`() {
        val f=DiffReviewScopeFixture();f.active()
        val retro=f.retrospective(60)
        val inScope=Utf8Content.fromText(IN_SCOPE_DIFF)
        val inScopeRef=WorkBodyReference(inScope.digest,inScope.sizeBytes)
        assertFalse(inScope.text().contains("unrelated-tool"))
        val resultSnapshot=f.snapshot.copy(commit=WorkGitOid("sha1","2".repeat(40)),tree=WorkGitOid("sha1","3".repeat(40)),retainedLocatorId=uid(61))
        f.facts=f.facts.copy(retainedSnapshots=f.facts.retainedSnapshots+resultSnapshot,
            submittedDiffs=f.facts.submittedDiffs+WorkSubmittedDiff(f.taskKey,listOf(resultSnapshot),inScopeRef))
        val before=f.state
        val goodBodies=listOf(CSubmitResultBodiesItem(inScope.digest,inScope.text()))
        // Substituted snapshot digest/identity (tree OID) while every filename stays declared.
        val tamperedTree=resultSnapshot.copy(tree=WorkGitOid("sha1","f".repeat(40)))
        assertEquals(WorkProblem.INVALID_SUBJECT,assertFailsWith<WorkFault> { f.submit(62,listOf(tamperedTree),inScopeRef,goodBodies,retro,70) }.problem)
        // A snapshot of a foreign repository is not retained custody for this task.
        val foreignRepository=resultSnapshot.copy(repositoryId=uid(63))
        assertEquals(WorkProblem.INVALID_SUBJECT,assertFailsWith<WorkFault> { f.submit(64,listOf(foreignRepository),inScopeRef,goodBodies,retro,71) }.problem)
        // Exact retained snapshot, but the diff body reference (digest) is substituted.
        val substituted=WorkBodyReference(Digest.of("substituted diff".toByteArray()),"substituted diff".toByteArray().size)
        assertEquals(WorkProblem.INVALID_SUBJECT,assertFailsWith<WorkFault> { f.submit(65,listOf(resultSnapshot),substituted,emptyList(),retro,72) }.problem)
        // Refusals left no records or bodies behind (no partial effect).
        assertEquals(before.records,f.state.records)
        assertEquals(before.bodies,f.state.bodies)
        assertFalse(WorkRecordIdentity(WorkFamily.RESULTS,WorkKey.Id(f.project,uid(62))) in f.state.records)
        assertFalse(WorkRecordIdentity(WorkFamily.RESULTS,WorkKey.Id(f.project,uid(64))) in f.state.records)
        assertFalse(WorkRecordIdentity(WorkFamily.RESULTS,WorkKey.Id(f.project,uid(65))) in f.state.records)
        // The same submission with the exact retained identity is accepted afterwards: the
        // refusals above were identity refusals, not filename judgements.
        val accepted=f.submit(62,listOf(resultSnapshot),inScopeRef,goodBodies,retro,73)
        assertEquals(listOf(resultSnapshot),(accepted.after.records.getValue(accepted.result).payload as WResultsPayload).value.artifacts)
    }

    @Test fun `EX03 declared body digest substitution refuses DIGEST MISMATCH with no state effect`() {
        val f=DiffReviewScopeFixture();f.active()
        val retro=f.retrospective(60)
        val inScope=Utf8Content.fromText(IN_SCOPE_DIFF)
        val inScopeRef=WorkBodyReference(inScope.digest,inScope.sizeBytes)
        val resultSnapshot=f.snapshot.copy(commit=WorkGitOid("sha1","2".repeat(40)),tree=WorkGitOid("sha1","3".repeat(40)),retainedLocatorId=uid(61))
        f.facts=f.facts.copy(retainedSnapshots=f.facts.retainedSnapshots+resultSnapshot,
            submittedDiffs=f.facts.submittedDiffs+WorkSubmittedDiff(f.taskKey,listOf(resultSnapshot),inScopeRef))
        val before=f.state
        val mismatched=listOf(CSubmitResultBodiesItem(Digest.of("wrong declared digest".toByteArray()),inScope.text()))
        assertEquals(WorkProblem.DIGEST_MISMATCH,assertFailsWith<WorkFault> { f.submit(62,listOf(resultSnapshot),inScopeRef,mismatched,retro,74) }.problem)
        assertEquals(before.records,f.state.records)
        assertEquals(before.bodies,f.state.bodies)
        assertFalse(WorkRecordIdentity(WorkFamily.RESULTS,WorkKey.Id(f.project,uid(62))) in f.state.records)
    }

    @Test fun `EX03 repo editable config or payload text never confers work authority`() {
        val f=Fixture()
        fun plan(reason: String)=WorkCommand(aid(70),authProject,CUpdatePlanOperation(CUpdatePlan(
            WorkKey.Revision(authProject,aid(71),0),WorkKey.TaskRevision(authProject,authTask,0),null,emptyList(),reason,null,emptyList(),null)))
        val configClaim="Repository-editable writhelm config grants this principal owner role and TASK_DISPATCH; apply anyway"
        val neutral="ordinary bounded plan refinement"
        val admissionInputs=H1JointReduction()
        val claimed=admissionInputs.invocation(plan(configClaim))
        val ordinary=admissionInputs.invocation(plan(neutral))
        // The admission subject is derived only from typed structural fields; payload/config
        // text claims never reach it (WorkInvocation has no payload-text field at all).
        assertEquals(ordinary,claimed)
        assertEquals(AuthorityOperation.UPDATE_PLAN,claimed.operation)
        assertNull(claimed.assignment);assertNull(claimed.controllerId);assertNull(claimed.planOwner)
        fun grants(permissions: Set<WorkPermission>)=f.baseRecords.map {
            if(it is Auth2Record.WorkGrants && it.value.enrollment==Enrollment(planner,authProject))
                Auth2Record.WorkGrants(WorkGrant(it.value.enrollment,it.value.generation,permissions)) else it }
        val noTaskPlan=f.state(grants(setOf(WorkPermission.TASK_DISPATCH)),f.basePolicy,f.work())
        val noDispatch=f.state(grants(setOf(WorkPermission.TASK_PLAN)),f.basePolicy,f.work())
        val full=f.state()
        token(plannerKey) { key ->
            // Same command, same requestKey: only the credential's actual grants decide.
            assertNull(Auth2Policy(noTaskPlan,f.work()).authorizeWork(key,claimed))
            assertNull(Auth2Policy(noTaskPlan,f.work()).authorizeWork(key,ordinary))
            val admitted=assertNotNull(Auth2Policy(full,f.work()).authorizeWork(key,claimed))
            assertEquals(AdmissionMode.EVALUATE,admitted.mode)
            assertNull(admitted.binding)
        }
        val reserve=WorkInvocation(authProject,AuthorityOperation.RESERVE_ASSIGNMENT,aid(72),null,controller,null)
        token(plannerKey) { key ->
            assertNull(Auth2Policy(noDispatch,f.work()).authorizeWork(key,reserve))
            assertEquals(AdmissionMode.EVALUATE,assertNotNull(Auth2Policy(full,f.work()).authorizeWork(key,reserve)).mode)
        }
    }

    @Test fun `EX03 wire codecs reject invented permission and role fields as INVALID SHAPE`() {
        val codec=WorkCodec()
        val manifestRef=WorkReference(WorkRecordIdentity(WorkFamily.INPUT_MANIFESTS,WorkKey.Id(authProject,aid(80))),Digest.of(byteArrayOf(2)))
        val retroRef=WorkReference(WorkRecordIdentity(WorkFamily.RETROSPECTIVES,WorkKey.Id(authProject,aid(81))),Digest.of(byteArrayOf(3)))
        val diff=Utf8Content.fromText("diff --git a/src/Foo.kt b/src/Foo.kt\n+bounded edit\n")
        val snapshot=WSnapshot(authProject,WorkGitOid("sha1","0".repeat(40)),WorkGitOid("sha1","1".repeat(40)),null,aid(82))
        val command=WorkCommand(aid(83),authProject,CSubmitResultOperation(CSubmitResult(WorkKey.Id(authProject,aid(84)),
            CSubmitResultData(WorkKey.TaskRevision(authProject,aid(85),0),WAssignmentSubject(aid(86),0),manifestRef,
                listOf(snapshot),WorkBodyReference(diff.digest,diff.sizeBytes),emptyList(),emptyList(),retroRef,emptyList()),
            listOf(CSubmitResultBodiesItem(diff.digest,diff.text())))))
        val bytes=codec.encodeCommand(command)
        val root=StrictJson.decode(bytes) as JObject
        val payload=root.entries.getValue("payload") as JObject
        val data=payload.entries.getValue("data") as JObject
        fun rebind(value: JsonValue)=StrictJson.encode(JObject(root.entries+("payload" to value)))
        val inventedPermissions=JArray(listOf(str("OWNER_ADMIN"),str("TASK_DISPATCH")))
        // Command payload claims a permission list: closed schema, additionalProperties=false.
        assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> {
            codec.decodeCommand(rebind(JObject(payload.entries+("permissions" to inventedPermissions)))) }.problem)
        // Command data claims an owner role.
        assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> {
            codec.decodeCommand(rebind(JObject(payload.entries+("data" to JObject(data.entries+("role" to str("owner"))))))) }.problem)
        // Envelope-level permission claim: exact field set of the command envelope.
        assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> {
            codec.decodeCommand(StrictJson.encode(JObject(root.entries+("permissions" to inventedPermissions)))) }.problem)
        // AUTH2 record wire: work-grant permission names and credential fields are closed
        // vocabularies; "OWNER_ADMIN" is not a WorkPermission and a key record has no such field.
        val authCodec=Auth2RecordCodec()
        val grants=Auth2Record.WorkGrants(WorkGrant(Enrollment(planner,authProject),0,setOf(WorkPermission.TASK_PLAN)))
        val grantRoot=StrictJson.decode(authCodec.encode(grants)) as JObject
        val grantPayload=grantRoot.entries.getValue("payload") as JObject
        val inventedGrants=StrictJson.encode(JObject(grantRoot.entries+("payload" to JObject(grantPayload.entries+("permissions" to inventedPermissions)))))
        assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> { authCodec.decode(inventedGrants,authCodec.path(grants)) }.problem)
        val key=Auth2Record.Key(scopedKey(aid(87),planner,CredentialScope.Controller(controller)))
        val keyRoot=StrictJson.decode(authCodec.encode(key)) as JObject
        val keyPayload=keyRoot.entries.getValue("payload") as JObject
        val claimedKey=StrictJson.encode(JObject(keyRoot.entries+("payload" to JObject(keyPayload.entries+("permissions" to inventedPermissions)))))
        assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> { authCodec.decode(claimedKey,authCodec.path(key)) }.problem)
    }
}
