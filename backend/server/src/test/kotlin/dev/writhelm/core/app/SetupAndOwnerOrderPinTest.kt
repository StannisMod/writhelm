// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.auth2.CredentialScope
import dev.writhelm.core.auth.Enrollment
import dev.writhelm.core.auth2.AdmissionMode
import dev.writhelm.core.auth2.AssignmentPhase
import dev.writhelm.core.auth2.AssignmentSubject
import dev.writhelm.core.auth2.Auth2Policy
import dev.writhelm.core.auth2.Auth2Record
import dev.writhelm.core.auth2.Auth2SnapshotCodec
import dev.writhelm.core.auth2.Auth2State
import dev.writhelm.core.auth2.DelegationTemplate
import dev.writhelm.core.auth2.Fixture as AuthFixture
import dev.writhelm.core.auth2.WorkGrant
import dev.writhelm.core.auth2.WorkInvocation
import dev.writhelm.core.auth2.WorkOperation
import dev.writhelm.core.auth2.WorkPermission
import dev.writhelm.core.auth2.assignment as authAssignment
import dev.writhelm.core.auth2.ownerKey as authOwnerKey
import dev.writhelm.core.auth2.planner as authPlanner
import dev.writhelm.core.auth2.plannerKey as authPlannerKey
import dev.writhelm.core.auth2.project as authProject
import dev.writhelm.core.auth2.token as authToken
import dev.writhelm.core.auth2.workerKey as authWorkerKey
import dev.writhelm.core.codec.*
import dev.writhelm.core.store.RuntimeOwner
import dev.writhelm.core.store.StoreFault
import dev.writhelm.core.store.StoreProblem
import dev.writhelm.core.workflow.Capability
import dev.writhelm.service.LocalSetup
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import java.util.UUID
import java.util.concurrent.TimeUnit
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import kotlin.test.*

/** SETUP-01 pins: the local bootstrap helper initializes exactly once into a fresh owner-only
 * directory, verifies the same identity byte-neutrally, refuses every reset/rebind of an existing
 * or incomplete instance, and H1 open refuses incomplete/conflicting stores typed without any
 * auto-initialization. WA-04 pins: integration authority may sit with the planner, acceptance
 * never admits integration, and delegated reviewers/executors stay non-author. TASK-02 pins:
 * knowledge PLAN is not silently expanded into work authority and workers cannot widen scope. */
class SetupAndOwnerOrderPinTest {

    // --------------------------------------------------------------- SETUP-01

    @Test
    @EnabledOnOs(OS.LINUX)
    @Timeout(120)
    fun localSetupInitializesVerifiesExactlyOnceAndNeverResetsExistingState() {
        val root=Files.createTempDirectory("setup01-")
        try {
            val store=root.resolve("new-store")
            val request=setupInput("initialize-h1",store)
            val (initCode,initReply)=runSetup(root,request)
            assertEquals(0,initCode)
            assertEquals("initialized",initReply.entries.getValue("kind").string())
            assertEquals(storeId,uuid(initReply.entries.getValue("storeId")))
            assertEquals(PosixFilePermissions.fromString("rwx------"),
                Files.getPosixFilePermissions(store,LinkOption.NOFOLLOW_LINKS),"the helper creates the store directory owner-only")
            assertTrue(Files.isDirectory(store.resolve("data.git"),LinkOption.NOFOLLOW_LINKS))
            val afterInit=fileState(store)
            // The exact initialized identity opens cleanly in-process with the fixture's own tokens.
            H1Application.open(store,storeId,H1Options(UnavailableH1RuntimeFacts)).use { app ->
                assertEquals(CredentialScope.Controller(id(60)),app.inspectAccess(plannerToken).scope)
                assertEquals(CredentialScope.Project,app.inspectAccess(ownerToken).scope)
                assertEquals(owner,app.inspectAccess(ownerToken).principalId)
            }
            assertUnchanged(store,afterInit)
            val (verifyCode,verifyReply)=runSetup(root,setupInput("verify-h1",store))
            assertEquals(0,verifyCode)
            assertEquals("verified",verifyReply.entries.getValue("kind").string())
            assertUnchanged(store,afterInit)
            // A repeated initialize on the existing store is refused without any reset.
            val (reinitCode,reinitReply)=runSetup(root,request)
            assertEquals(2,reinitCode)
            assertEquals("refused",reinitReply.entries.getValue("kind").string())
            assertTrue("storeId" !in reinitReply.entries,"a refusal must not echo state")
            assertUnchanged(store,afterInit)
            // A verify naming a foreign store identity is refused, never silently rebound.
            val (wrongCode,wrongReply)=runSetup(root,setupInput("verify-h1",store,id(99)))
            assertEquals(2,wrongCode)
            assertEquals("refused",wrongReply.entries.getValue("kind").string())
            assertUnchanged(store,afterInit)
            // An existing target directory is never adopted, even when it is empty.
            val emptyTarget=Files.createDirectory(root.resolve("empty-target"),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
            val (adoptCode,adoptReply)=runSetup(root,setupInput("initialize-h1",emptyTarget))
            assertEquals(2,adoptCode)
            assertEquals("refused",adoptReply.entries.getValue("kind").string())
            assertTrue(Files.walk(emptyTarget).use { paths -> paths.noneMatch { it!=emptyTarget } },
                "the refused initialize must not create anything inside the existing target")
            // The non-h1 modes use the same shell and the same one-shot refusal discipline.
            val plain=root.resolve("plain-store")
            assertEquals(0,runSetup(root,setupInput("initialize",plain,h1=false)).first)
            assertEquals(0,runSetup(root,setupInput("verify",plain,h1=false)).first)
            assertEquals(2,runSetup(root,setupInput("initialize",plain,h1=false)).first)
        } finally { deleteRecursively(root) }
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    @Timeout(90)
    fun openingIncompleteOrConflictingH1StoresRefusesTypedWithoutAutoInitialization() {
        val root=Files.createTempDirectory("setup01-open-")
        try {
            // A directory without any repository refuses typed and is never auto-initialized.
            val missing=Files.createDirectory(root.resolve("missing-store"),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
            assertEquals(StoreProblem.RECOVERY_REQUIRED,
                assertFailsWith<StoreFault> { H1Application.open(missing,storeId,H1Options(UnavailableH1RuntimeFacts)) }.problem)
            assertFalse(Files.exists(missing.resolve("data.git"),LinkOption.NOFOLLOW_LINKS),"open must never initialize a missing repository")
            val missingAfter=fileState(missing)
            assertEquals(StoreProblem.RECOVERY_REQUIRED,
                assertFailsWith<StoreFault> { H1Application.open(missing,storeId,H1Options(UnavailableH1RuntimeFacts)) }.problem)
            assertUnchanged(missing,missingAfter,"repeated refusal")
            // An interrupted publication — markers retained through the real owner API — also blocks open.
            val crashed=Files.createDirectory(root.resolve("crashed-store"),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
            RuntimeOwner.acquire(crashed).use { it.beginPublication() }
            assertTrue(Files.exists(crashed.resolve("runtime-active"),LinkOption.NOFOLLOW_LINKS))
            assertTrue(Files.exists(crashed.resolve("publication-in-flight"),LinkOption.NOFOLLOW_LINKS))
            val crashedBefore=fileState(crashed)
            assertEquals(StoreProblem.RECOVERY_REQUIRED,
                assertFailsWith<StoreFault> { H1Application.open(crashed,storeId,H1Options(UnavailableH1RuntimeFacts)) }.problem)
            assertUnchanged(crashed,crashedBefore,"the failed open must not clear the crash witnesses")
            // Positive control: the helper's own output opens cleanly; a foreign identity is an
            // integrity refusal, never a silent rebind.
            val good=root.resolve("good-store")
            assertEquals(0,runSetup(root,setupInput("initialize-h1",good)).first)
            val goodAfterInit=fileState(good)
            H1Application.open(good,storeId,H1Options(UnavailableH1RuntimeFacts)).use { }
            assertUnchanged(good,goodAfterInit)
            assertEquals(StoreProblem.INTEGRITY,
                assertFailsWith<StoreFault> { H1Application.open(good,id(99),H1Options(UnavailableH1RuntimeFacts)) }.problem)
            assertUnchanged(good,goodAfterInit,"a refused identity match must not modify the store")
        } finally { deleteRecursively(root) }
    }

    // ---------------------------------------------------------------- WA-04

    @Test fun plannerMayHoldIntegrationAndPlanningAuthorityTogether() {
        val f=AuthFixture()
        val records=f.baseRecords.filterNot { it is Auth2Record.WorkGrants && it.value.enrollment.principalId==authPlanner }+
            Auth2Record.WorkGrants(WorkGrant(Enrollment(authPlanner,authProject),0,
                setOf(WorkPermission.TASK_PLAN,WorkPermission.TARGET_INTEGRATE)))
        val state=f.state(records)
        val before=Auth2SnapshotCodec().export(state).toList()
        val policy=Auth2Policy(state,f.work())
        authToken(authPlannerKey) { key ->
            val integrate=policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.PREPARE_INTEGRATION,kid(70),null,null,null))
            assertNotNull(integrate,"WA-04: integration authority may belong to the planner; no separate integrator is forced")
            assertEquals(AdmissionMode.EVALUATE,integrate.mode)
            assertNotNull(policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.OBSERVE_INTEGRATION,kid(71),null,null,null)))
            assertNotNull(policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.CREATE_TASK_REVISION,kid(72),null,null,null)))
            assertNotNull(policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.UPDATE_PLAN,kid(73),null,null,null)),
                "a planner's own plan has a null owner and stays plannable")
        }
        assertAuthUnchanged(before,state)
    }

    @Test fun resultAcceptanceNeverAdmitsIntegration() {
        val f=AuthFixture()
        val records=f.baseRecords.filterNot { it is Auth2Record.WorkGrants && it.value.enrollment.principalId==authPlanner }+
            Auth2Record.WorkGrants(WorkGrant(Enrollment(authPlanner,authProject),0,setOf(WorkPermission.RESULT_ACCEPT)))
        val state=f.state(records)
        val before=Auth2SnapshotCodec().export(state).toList()
        val policy=Auth2Policy(state,f.work())
        authToken(authPlannerKey) { key ->
            assertNotNull(policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.ACCEPT_RESULT,kid(74),null,null,null)),
                "positive control: RESULT_ACCEPT admits acceptance")
            assertNull(policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.PREPARE_INTEGRATION,kid(75),null,null,null)),
                "acceptance never authorizes integration")
            assertNull(policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.OBSERVE_INTEGRATION,kid(76),null,null,null)))
        }
        assertAuthUnchanged(before,state)
    }

    @Test fun delegatedReviewersAndExecutorsCannotIntegrateAcceptOrConfirm() {
        val reviewer=AuthFixture(DelegationTemplate.REVIEWER)
        val reviewerState=reviewer.registered()
        val reviewerPolicy=Auth2Policy(reviewerState,reviewer.work(AssignmentPhase.ACTIVE,1,true))
        val beforeReviewer=Auth2SnapshotCodec().export(reviewerState).toList()
        authToken(authWorkerKey) { key ->
            assertNotNull(reviewerPolicy.authorizeWork(key,reviewer.call(WorkOperation.SUBMIT_VERIFICATION_REPORT)),
                "positive control: the reviewer may submit its report")
            assertNull(reviewerPolicy.authorizeWork(key,reviewer.call(WorkOperation.PREPARE_INTEGRATION)),
                "independent implementation review remains non-author")
            assertNull(reviewerPolicy.authorizeWork(key,reviewer.call(WorkOperation.ACCEPT_RESULT)))
        }
        assertAuthUnchanged(beforeReviewer,reviewerState)
        val executor=AuthFixture()
        val executorState=executor.registered()
        val executorPolicy=Auth2Policy(executorState,executor.work(AssignmentPhase.ACTIVE,1,true))
        val beforeExecutor=Auth2SnapshotCodec().export(executorState).toList()
        authToken(authWorkerKey) { key ->
            assertNotNull(executorPolicy.authorizeWork(key,executor.call(WorkOperation.SUBMIT_RESULT)),
                "positive control: the executor may submit its result")
            assertNull(executorPolicy.authorizeWork(key,executor.call(WorkOperation.PREPARE_INTEGRATION)),"workers cannot integrate")
            assertNull(executorPolicy.authorizeWork(key,executor.call(WorkOperation.ACCEPT_RESULT)),"workers cannot self-accept")
            assertNull(executorPolicy.authorizeWork(key,executor.call(WorkOperation.CONFIRM_CONDITION)),"workers cannot grant review exceptions")
            assertNull(executorPolicy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.UPDATE_PLAN,kid(77),
                AssignmentSubject(authProject,authAssignment,0),null,null)),"a worker cannot adopt the planner's plan")
            assertNotNull(executorPolicy.authorizeWork(key,executor.call(WorkOperation.UPDATE_PLAN)),
                "positive control: refining its own bound plan stays admitted")
        }
        assertAuthUnchanged(beforeExecutor,executorState)
    }

    // --------------------------------------------------------------- TASK-02

    @Test fun knowledgePlanCapabilityIsNotSilentlyExpandedIntoWorkAuthority() {
        val f=AuthFixture()
        val records=f.baseRecords.filterNot { it is Auth2Record.WorkGrants && it.value.enrollment.principalId==authPlanner }+
            Auth2Record.WorkGrants(WorkGrant(Enrollment(authPlanner,authProject),0,emptySet()))
        val state=f.state(records)
        val before=Auth2SnapshotCodec().export(state).toList()
        val policy=Auth2Policy(state,f.work())
        authToken(authPlannerKey) { key ->
            val scoped=requireNotNull(state.authenticate(key,authProject))
            assertTrue(state.allows(scoped,authProject,Capability.PLAN),"premise: the planner still holds knowledge PLAN")
            assertNull(policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.CREATE_TASK_REVISION,kid(78),null,null,null)),
                "knowledge PLAN alone is not task-planning work authority")
            assertNull(policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.RECORD_DELIVERY,kid(79),null,null,null)),
                "and not dispatch authority")
            assertNull(policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.PREPARE_INTEGRATION,kid(80),null,null,null)),
                "and not integration authority")
        }
        authToken(authOwnerKey) { key ->
            assertNotNull(policy.authorizeWork(key,WorkInvocation(authProject,WorkOperation.CREATE_TASK_REVISION,kid(81),null,null,null)),
                "positive control: the same state admits a principal actually holding the work grant")
        }
        assertAuthUnchanged(before,state)
    }

    // --------------------------------------------------------------- helpers

    /** Request for the real helper, built from the shared package fixture identities; the
     * controller binding and the explicit work permissions are the h1-only additions. */
    private fun setupInput(mode: String,directory: Path,identity: UUID=storeId,h1: Boolean=true): JObject {
        val base=obj("formatVersion" to num(1),"mode" to str(mode),"storeDirectory" to str(directory.toString()),
            "storeId" to uuid(identity),"projectId" to uuid(project),
            "ownerPrincipalId" to uuid(owner),"ownerCredentialId" to uuid(ownerKey),
            "ownerVerifierDigest" to digest(credential(ownerKey,owner).verifierDigest),
            "agentPrincipalId" to uuid(planner),"agentCredentialId" to uuid(plannerKey),
            "agentVerifierDigest" to digest(credential(plannerKey,planner).verifierDigest))
        if(!h1)return base
        return JObject(base.entries+mapOf("controllerId" to uuid(id(60)),
            "workPermissions" to JArray(listOf("TASK_PLAN","RESULT_ACCEPT","TARGET_INTEGRATE").map(::str))))
    }

    /** The real helper as a child JVM: stdin JSON in, one reply and an exact exit code out. */
    private fun runSetup(root: Path,request: JsonValue): Pair<Int,JObject> {
        val log=root.resolve("setup-${System.nanoTime()}.stderr")
        val child=ProcessBuilder(Path.of(System.getProperty("java.home"),"bin","java").toString(),"-Xmx128m","-XX:ActiveProcessorCount=2","-cp",
            requireNotNull(System.getProperty("writhelm.test.childClasspath")),LocalSetup::class.java.name)
            .redirectError(log.toFile()).start()
        try {
            child.outputStream.use { it.write(StrictJson.encode(request,16384)) }
            val reply=child.inputStream.readNBytes(4097)
            assertTrue(child.waitFor(60,TimeUnit.SECONDS), "LocalSetup child did not exit; stderr: ${runCatching { Files.readString(log) }.getOrDefault("")}")
            return child.exitValue() to (StrictJson.decode(reply) as JObject)
        } finally { if(child.isAlive){child.destroyForcibly();child.waitFor(10,TimeUnit.SECONDS)} }
    }

    private fun kid(n: Int)=UUID(0,n.toLong())

    private fun fileState(directory: Path): Map<String,ByteArray> {
        if(!Files.exists(directory,LinkOption.NOFOLLOW_LINKS))return emptyMap()
        val result=LinkedHashMap<String,ByteArray>()
        Files.walk(directory).use { paths -> paths.filter { Files.isRegularFile(it,LinkOption.NOFOLLOW_LINKS) }.sorted()
            .forEach { path -> result[directory.relativize(path).toString()]=Files.readAllBytes(path) } }
        return result
    }

    private fun assertUnchanged(directory: Path,before: Map<String,ByteArray>,label: String="store") {
        val current=fileState(directory)
        assertEquals(before.keys,current.keys)
        before.forEach { (path,bytes) -> assertContentEquals(bytes,current.getValue(path),"$label file $path changed") }
    }

    private fun assertAuthUnchanged(before: List<Pair<String,ByteArray>>,state: Auth2State) {
        val after=Auth2SnapshotCodec().export(state).toList()
        assertEquals(before.map { it.first },after.map { it.first })
        before.zip(after).forEach { (a,b) -> assertContentEquals(a.second,b.second) }
    }

    private fun deleteRecursively(root: Path) {
        if(!Files.exists(root))return
        Files.walk(root).use { paths -> paths.sorted(Comparator.reverseOrder()).forEach { path ->
            try{Files.deleteIfExists(path)}catch(_:Exception){}
        } }
    }
}
