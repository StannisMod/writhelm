// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.*
import java.security.SecureRandom
import kotlin.test.*

/** Configure-at-registration contract (H1-PLANNER-REGISTRATION-001 B1, design decision D3): the
 * register endpoint triggers the same controller-runtime activation the paired activate-session
 * used to trigger, so a registered planner immediately owns its retained controller dispatch,
 * passive deployment and router-registered /internal/native/v1 endpoint. Re-registration
 * re-triggers the activation without duplicating any retained record (identical dispatch bytes,
 * unchanged area listings and file times). An activation failure fails the registration honestly
 * while the enrolled custody stays retained and recovers by re-registration. In a control-plane-
 * only installation the registered path is exactly the one that works while the paired path
 * still refuses. No network is involved: the serve observation is the endpoint fixture, exactly
 * like the enrollment tests fake theirs. */
class PlannerRegistrationConfigureTest {
    @TempDir lateinit var root:Path

    private fun body(sessionId:String="ses_configure_one",directory:Path):ByteArray=
        StrictJson.encode(obj("formatVersion" to num(1),
            "serve" to obj("url" to str("http://127.0.0.1:18680"),"password" to str("pw-123")),
            "session" to obj("id" to str(sessionId),"directory" to str(directory.toString()))))

    private fun identity(projectId:java.util.UUID):ByteArray=StrictJson.encode(obj("formatVersion" to num(1),
        "operation" to str("identity"),"projectId" to uuid(projectId)))

    /** Full service-side stack on retained roots: real broker with approval-client custody, real
     * controller-runtime manager with the production configuration factory and the production
     * passive/checks/cleanup provisioning. The endpoint's activation callback routes through a
     * swappable manager so the failure/recovery path can rebuild it like a service restart. */
    private inner class Stack(work:Path,controlPlaneOnly:Boolean):AutoCloseable {
        val git=Path.of("/usr/bin/git").toRealPath()
        val gitDigest=Digest.of(Files.readAllBytes(git))
        val privateRoot=root.resolve("private")
        val instance=LinuxTestClientInstance.open(privateRoot.resolve("instance"),
            H1Options(CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts),workModelVersion=4))
        val plugin=root.resolve("plugin")
        val profile=LinuxAutomaticClientProfile(root,plugin,root.resolve("node"),Digest.parse("1".repeat(64)),
            root.resolve("cli"),gitDigest,git,gitDigest,emptyMap(),controlPlaneOnly)
        val broker=LinuxTestClientEnrollment(instance.app,privateRoot.resolve("enrollment"),instance.storeId,
            instance.anchorProjectId,instance.ownerToken,LinuxTestClientRepository(git,gitDigest),
            "http://127.0.0.1:18679") {LinuxTestClientEnrollment.ObservedTestClientSession(it,work,null)}
        private val passive=AutomaticPassiveDeployment(root.resolve("worktrees"),privateRoot,git,gitDigest)
        private val projectChecks=AutomaticProjectCheckDeployment(root.resolve("installation"))
        private val importCleanup=PackagedImportCleanup(root.resolve("installation"))
        var router=NativeRuntimeEndpointRouter()
        val activations=mutableListOf<String>()
        private fun newManager()=SharedH1ControllerRuntime(instance.app,router,privateRoot.resolve("controllers"),SharedH1ControllerFacts(),
            configuration=controllerRuntimeConfiguration(profile,privateRoot.resolve("state/opencode/service.json"),
                "http://127.0.0.1:18681",privateRoot),
            provisionPassive={binding,controllerRoot->
                passive.provision(binding.projectId,binding.controllerId,binding.workRoot,controllerRoot)
                projectChecks.provision(binding.workRoot,controllerRoot,requireNotNull(PassiveRuntimeLayout.read(controllerRoot)).worktreeParent)
                importCleanup.provision(binding.workRoot,controllerRoot,
                    privateRoot.resolve("import-resources").resolve(binding.projectId.toString()))},
            importOnboarding=broker::importOnboarding)
        var manager=newManager()
        val proof=ByteArray(32).also {SecureRandom().nextBytes(it)}
        val endpoint=PlannerRegistrationEndpoint(broker,privateRoot.resolve("registered-serves"),proof,
            {_,_,id->PlannerRegistrationEndpoint.ObservedPlannerSession(
                LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="build"),"all","2.4.2")},
            {binding ->activations.add(requireNotNull(binding.nativeSessionId));manager.configure(binding)})
        init {
            Files.createDirectories(plugin).also {Files.setPosixFilePermissions(it,java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"))}
            Files.createDirectories(plugin.resolve("build")).also {Files.setPosixFilePermissions(it,java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"))}
            Files.write(plugin.resolve("package.json"),"""{"exports":{".":"./build/index.js"}}""".toByteArray())
            Files.write(plugin.resolve("build/index.js"),"export default 1".toByteArray())
        }
        /** Rebuild the controller-runtime manager on the same retained roots, like a service
         * restart rebinding a fresh router/manager while custody stays retained. */
        fun rebuildManager() {
            router=NativeRuntimeEndpointRouter()
            manager=newManager()
        }
        override fun close(){try{endpoint.close()}finally{try{manager.close()}finally{instance.close()}}}
    }

    private fun stack(work:Path,controlPlaneOnly:Boolean=false,block:(Stack)->Unit) {
        Stack(work,controlPlaneOnly).use(block)
    }

    /** Recursively listed regular files with sizes: the retained areas a duplicate activation
     * would have to grow. */
    private fun listing(directory:Path):Map<String,Long> {
        if(!Files.exists(directory,LinkOption.NOFOLLOW_LINKS))return emptyMap()
        val result=linkedMapOf<String,Long>()
        Files.walk(directory).use {paths->paths.filter {Files.isRegularFile(it,LinkOption.NOFOLLOW_LINKS)}
            .sorted().forEach {result[directory.relativize(it).toString()]=Files.size(it)}}
        return result
    }

    @Test fun controlPlaneOnlyRegistrationActivatesTheRuntimeWhilePairedAdmissionStillRefuses() {
        val work=Files.createDirectory(root.resolve("source"))
        stack(work,controlPlaneOnly=true) {stack->
            val reply=stack.endpoint.read(body(directory=work))
            assertEquals(200,reply.status)
            val value=assertIs<JObject>(StrictJson.decode(reply.bytes())).entries
            assertEquals(setOf("formatVersion","kind","sessionID","projectId","directory"),value.keys,
                "The activation must not change the closed registration reply shape")
            assertEquals("planner-registered",value.getValue("kind").string())
            assertEquals("ses_configure_one",value.getValue("sessionID").string())
            // The controller runtime is activated: retained dispatch, passive deployment and a
            // router-registered native endpoint answering for the controller's own proof.
            val binding=stack.broker.session("ses_configure_one")
            val controllerRoot=stack.privateRoot.resolve("controllers/controller-${binding.controllerId}")
            val dispatch=stack.privateRoot.resolve("controllers/${binding.controllerId}.dispatch")
            val profile=assertIs<JObject>(StrictJson.decode(Files.readAllBytes(dispatch))).entries
            val selected=assertNotNull(stack.router.select(profile.getValue("serviceProof").string()))
            assertEquals(200,selected.read(binding.token,identity(binding.projectId)).status)
            assertNull(stack.router.select("A".repeat(43)),"No foreign proof may select a controller")
            assertTrue(Files.isRegularFile(controllerRoot.resolve(
                "bootstrap/passive-profile-${Digest.of("current".toByteArray()).hex}.json")))
            assertEquals(listOf("ses_configure_one"),stack.activations)
            // The paired path still refuses in a control-plane-only installation: an admission-born
            // controller has no retained serve record, so its configuration reads the never-existing
            // paired registration file through the A5 guard.
            val paired=stack.broker.session("ses_paired_one")
            assertEquals("Paired native runtime configuration is unavailable in a control-plane-only installation",
                assertFailsWith<IllegalStateException>{stack.manager.configure(paired)}.message)
            assertEquals(listOf("ses_configure_one"),stack.activations,
                "The refused paired activation must not run the registration callback")
        }
    }

    @Test fun reRegistrationReTriggersActivationWithoutDuplicatingRetainedWork() {
        val work=Files.createDirectory(root.resolve("source"))
        stack(work) {stack->
            val first=stack.endpoint.read(body(directory=work))
            assertEquals(200,first.status)
            val binding=stack.broker.session("ses_configure_one")
            val controllerRoot=stack.privateRoot.resolve("controllers/controller-${binding.controllerId}")
            val dispatch=stack.privateRoot.resolve("controllers/${binding.controllerId}.dispatch")
            val dispatchBytes=Files.readAllBytes(dispatch)
            val retained=listOf(stack.privateRoot.resolve("controllers"),root.resolve("worktrees"),
                stack.privateRoot.resolve("import-resources"),stack.privateRoot.resolve("enrollment/approval-clients"),
                stack.privateRoot.resolve("registered-serves")).map(::listing)
            // Digest-keyed cleanup bootstrap (H1-CONTROLLER-STARTUP-REPLAY-001): exactly one
            // record, named by the packaged helper digest that the installation retains.
            val helperDigest=Files.list(root.resolve("installation/import-cleanup")).use {stream ->stream.map {it.fileName.toString()}
                .filter {it.matches(Regex("import-cleanup-[0-9a-f]{64}"))}.toList().single().removePrefix("import-cleanup-")}
            val cleanupRecords=Files.list(controllerRoot.resolve("bootstrap")).use {stream ->stream.map {it.fileName.toString()}
                .filter {it.matches(Regex("import-cleanup-bootstrap-[0-9a-f]{64}\\.json"))}.toList()}
            assertEquals(listOf("import-cleanup-bootstrap-$helperDigest.json"),cleanupRecords,
                "The cleanup bootstrap record must be keyed by the packaged helper digest")
            val keyFiles=listOf(dispatch,
                controllerRoot.resolve("bootstrap/passive-profile-${Digest.of("current".toByteArray()).hex}.json"),
                controllerRoot.resolve("bootstrap/import-cleanup-bootstrap-$helperDigest.json"))
            val times=keyFiles.map {Files.getLastModifiedTime(it)}
            // Idempotent re-registration: same reply, re-triggered activation, byte-identical
            // dispatch, no new retained areas, no rewritten custody file.
            val second=stack.endpoint.read(body(directory=work))
            assertEquals(200,second.status)
            assertContentEquals(first.bytes(),second.bytes())
            assertEquals(listOf("ses_configure_one","ses_configure_one"),stack.activations)
            assertContentEquals(dispatchBytes,Files.readAllBytes(dispatch),"Retained dispatch must keep its exact bytes")
            assertEquals(retained,listOf(stack.privateRoot.resolve("controllers"),root.resolve("worktrees"),
                stack.privateRoot.resolve("import-resources"),stack.privateRoot.resolve("enrollment/approval-clients"),
                stack.privateRoot.resolve("registered-serves")).map(::listing),"Re-activation must not duplicate any retained area")
            assertEquals(times,keyFiles.map {Files.getLastModifiedTime(it)},"Idempotent provisioning must not rewrite custody files")
            val profile=assertIs<JObject>(StrictJson.decode(Files.readAllBytes(dispatch))).entries
            assertEquals(200,assertNotNull(stack.router.select(profile.getValue("serviceProof").string()))
                .read(binding.token,identity(binding.projectId)).status)
        }
    }

    @Test fun activationFailureFailsRegistrationHonestlyAndReRegistrationRecovers() {
        val work=Files.createDirectory(root.resolve("source"))
        stack(work) {stack->
            stack.manager.close() // the controller runtime is unavailable, like a dead stack
            val failure=assertFailsWith<ServiceFault>{stack.endpoint.read(body(sessionId="ses_broken_one",directory=work))}
            assertEquals("UNAVAILABLE",failure.code);assertEquals(503,failure.status)
            // The enrollment and serve retention stay in place: the partial state is recoverable.
            val hash=Digest.of("ses_broken_one".toByteArray(Charsets.UTF_8)).hex
            val bindingRecord=assertIs<JObject>(StrictJson.decode(Files.readAllBytes(
                stack.privateRoot.resolve("enrollment/approval-clients/$hash/binding.json")))).entries
            val controllerId=java.util.UUID.fromString(bindingRecord.getValue("controllerId").string())
            assertTrue(Files.isRegularFile(stack.privateRoot.resolve(
                "registered-serves/${Digest.of("http://127.0.0.1:18680".toByteArray(Charsets.UTF_8)).hex}.serve")))
            assertFalse(Files.exists(stack.privateRoot.resolve("controllers/$controllerId.dispatch")),
                "A failed activation must not leave a half-configured controller")
            // A fresh manager on the same retained roots recovers the registration completely.
            stack.rebuildManager()
            val recovered=stack.endpoint.read(body(sessionId="ses_broken_one",directory=work))
            assertEquals(200,recovered.status)
            val binding=stack.broker.session("ses_broken_one")
            assertEquals(controllerId,binding.controllerId,"Re-registration reuses the retained controller binding")
            val profile=assertIs<JObject>(StrictJson.decode(Files.readAllBytes(
                stack.privateRoot.resolve("controllers/$controllerId.dispatch")))).entries
            assertEquals(200,assertNotNull(stack.router.select(profile.getValue("serviceProof").string()))
                .read(binding.token,identity(binding.projectId)).status)
        }
    }
}
