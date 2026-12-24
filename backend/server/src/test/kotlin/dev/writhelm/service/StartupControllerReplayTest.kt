// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.*
import java.security.SecureRandom
import java.util.UUID
import kotlin.test.*

/** Startup replay contract (H1-CONTROLLER-STARTUP-REPLAY-001, owner-approved design 2026-12-24):
 * a restarted service rebuilds its in-memory native-endpoint router from retained custody alone —
 * the enrollment broker's own controller bindings plus each controller's retained dispatch —
 * through exactly the activation registration uses. Replay restores router-selected identity
 * answers without any re-registration, keeps every retained record byte-identical (dispatch,
 * locator, passive deployment, digest-keyed cleanup bootstrap), skips controllers that were never
 * activated (their recovery stays re-registration), reports drifted enrollment records instead of
 * dropping them silently, and holds a failing controller without blocking the others. No network
 * is involved: the serve observation is the endpoint fixture, exactly like the registration
 * tests. */
class StartupControllerReplayTest {
    @TempDir lateinit var root:Path

    private fun body(sessionId:String,directory:Path):ByteArray=
        StrictJson.encode(obj("formatVersion" to num(1),
            "serve" to obj("url" to str("http://127.0.0.1:18680"),"password" to str("pw-123")),
            "session" to obj("id" to str(sessionId),"directory" to str(directory.toString()))))

    private fun identity(projectId:UUID):ByteArray=StrictJson.encode(obj("formatVersion" to num(1),
        "operation" to str("identity"),"projectId" to uuid(projectId)))

    /** Full service-side stack on retained roots, mirroring PlannerRegistrationConfigureTest: real
     * broker with approval-client custody, real controller-runtime manager with the production
     * configuration factory and production provisioning. rebuildManager() simulates the service
     * restart (fresh router/manager/activation over unchanged custody). */
    private inner class Stack(work:Path):AutoCloseable {
        val git=Path.of("/usr/bin/git").toRealPath()
        val gitDigest=Digest.of(Files.readAllBytes(git))
        val privateRoot=root.resolve("private")
        val instance=LinuxTestClientInstance.open(privateRoot.resolve("instance"),
            H1Options(CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts),workModelVersion=4))
        val plugin=root.resolve("plugin")
        val profile=LinuxAutomaticClientProfile(root,plugin,root.resolve("node"),Digest.parse("1".repeat(64)),
            root.resolve("cli"),gitDigest,git,gitDigest,emptyMap(),true)
        val broker=LinuxTestClientEnrollment(instance.app,privateRoot.resolve("enrollment"),instance.storeId,
            instance.anchorProjectId,instance.ownerToken,LinuxTestClientRepository(git,gitDigest),
            "http://127.0.0.1:18679") {LinuxTestClientEnrollment.ObservedTestClientSession(it,work,null)}
        private val passive=AutomaticPassiveDeployment(root.resolve("worktrees"),privateRoot,git,gitDigest)
        private val projectChecks=AutomaticProjectCheckDeployment(root.resolve("installation"))
        private val importCleanup=PackagedImportCleanup(root.resolve("installation"))
        var router=NativeRuntimeEndpointRouter()
        var activation:((LinuxTestClientEnrollment.Controller)->JsonValue)?=null
        private fun newManager():SharedH1ControllerRuntime {
            val manager=SharedH1ControllerRuntime(instance.app,router,privateRoot.resolve("controllers"),SharedH1ControllerFacts(),
                configuration=controllerRuntimeConfiguration(profile,privateRoot.resolve("state/opencode/service.json"),
                    "http://127.0.0.1:18681",privateRoot),
                provisionPassive={binding,controllerRoot->
                    passive.provision(binding.projectId,binding.controllerId,binding.workRoot,controllerRoot)
                    projectChecks.provision(binding.workRoot,controllerRoot,requireNotNull(PassiveRuntimeLayout.read(controllerRoot)).worktreeParent)
                    importCleanup.provision(binding.workRoot,controllerRoot,
                        privateRoot.resolve("import-resources").resolve(binding.projectId.toString()))},
                importOnboarding=broker::importOnboarding)
            activation=registeredControllerActivation(manager,privateRoot,instance.storeId,"http://127.0.0.1:18679")
            return manager
        }
        var manager=newManager()
        val proof=ByteArray(32).also {SecureRandom().nextBytes(it)}
        val endpoint=PlannerRegistrationEndpoint(broker,privateRoot.resolve("registered-serves"),proof,
            {_,_,id->PlannerRegistrationEndpoint.ObservedPlannerSession(
                LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="build"),"all","2.4.2")},
            activation)
        init {
            Files.createDirectories(plugin).also {Files.setPosixFilePermissions(it,java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"))}
            Files.createDirectories(plugin.resolve("build")).also {Files.setPosixFilePermissions(it,java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"))}
            Files.write(plugin.resolve("package.json"),"""{"exports":{".":"./build/index.js"}}""".toByteArray())
            Files.write(plugin.resolve("build/index.js"),"export default 1".toByteArray())
        }
        /** Restart: fresh router, manager and activation over the same retained roots. */
        fun rebuildManager() {
            router=NativeRuntimeEndpointRouter()
            manager=newManager()
        }
        fun replay(events:MutableList<String>) {
            replayRetainedControllers(broker,privateRoot,checkNotNull(activation)) {kind,detail ->events.add("$kind $detail")}
        }
        override fun close(){try{endpoint.close()}finally{try{manager.close()}finally{instance.close()}}}
    }

    private fun stack(work:Path,block:(Stack)->Unit) {Stack(work).use(block)}

    private fun listing(directory:Path):Map<String,Long> {
        if(!Files.exists(directory,LinkOption.NOFOLLOW_LINKS))return emptyMap()
        val result=linkedMapOf<String,Long>()
        Files.walk(directory).use {paths->paths.filter {Files.isRegularFile(it,LinkOption.NOFOLLOW_LINKS)}
            .sorted().forEach {result[directory.relativize(it).toString()]=Files.size(it)}}
        return result
    }

    @Test fun restartReplayRestoresTheNativeRouterFromRetainedCustodyWithoutNewBytes() {
        val work=Files.createDirectory(root.resolve("source"))
        stack(work) {stack->
            assertEquals(200,stack.endpoint.read(body("ses_replay_one",work)).status)
            val binding=stack.broker.session("ses_replay_one")
            val controllers=stack.privateRoot.resolve("controllers")
            val dispatch=controllers.resolve("${binding.controllerId}.dispatch")
            val dispatchBytes=Files.readAllBytes(dispatch)
            val serviceProof=(StrictJson.decode(dispatchBytes) as JObject).entries.getValue("serviceProof").string()
            val locator=RegisteredControllerLocator.file(stack.privateRoot.resolve("bootstrap"),binding.controllerId)
            val locatorBytes=Files.readAllBytes(locator)
            val cleanupRecord=Files.list(controllers.resolve("controller-${binding.controllerId}/bootstrap")).use {stream ->
                stream.filter {it.fileName.toString().matches(Regex("import-cleanup-bootstrap-[0-9a-f]{64}\\.json"))}.toList().single()}
            val keyFiles=listOf(dispatch,locator,cleanupRecord,
                controllers.resolve("controller-${binding.controllerId}/bootstrap/passive-profile-${Digest.of("current".toByteArray()).hex}.json"))
            val times=keyFiles.map {Files.getLastModifiedTime(it)}
            val retained=listOf(controllers,root.resolve("worktrees"),stack.privateRoot.resolve("import-resources"),
                stack.privateRoot.resolve("enrollment"),stack.privateRoot.resolve("bootstrap"),
                stack.privateRoot.resolve("registered-serves")).map(::listing)
            // The restart: a fresh router starts empty — the measured incident condition.
            stack.rebuildManager()
            assertNull(stack.router.select(serviceProof),"A restarted router must start with no native endpoints")
            val events=mutableListOf<String>()
            stack.replay(events)
            assertEquals(200,assertNotNull(stack.router.select(serviceProof),"Replay must restore the controller's endpoint")
                .read(binding.token,identity(binding.projectId)).status,"Replay must restore native identity answers")
            assertNull(stack.router.select("A".repeat(43)),"No foreign proof may select a controller")
            assertContentEquals(dispatchBytes,Files.readAllBytes(dispatch),"Replay must keep the retained dispatch bytes")
            assertContentEquals(locatorBytes,Files.readAllBytes(locator),"Replay must keep the retained locator bytes")
            assertEquals(retained,listOf(controllers,root.resolve("worktrees"),stack.privateRoot.resolve("import-resources"),
                stack.privateRoot.resolve("enrollment"),stack.privateRoot.resolve("bootstrap"),
                stack.privateRoot.resolve("registered-serves")).map(::listing),"Replay must not grow any retained area")
            assertEquals(times,keyFiles.map {Files.getLastModifiedTime(it)},"Replay must not rewrite retained custody files")
            assertTrue(events.any {it.startsWith("controller-replay activated controller=")},"Replay reports the activation")
            assertTrue(events.none {it.contains("held")},"A healthy replay holds nothing")
        }
    }

    @Test fun replaySkipsNeverActivatedControllersAndReportsDriftedRecords() {
        val work=Files.createDirectory(root.resolve("source"))
        stack(work) {stack->
            assertEquals(200,stack.endpoint.read(body("ses_replay_two",work)).status)
            val activated=stack.broker.session("ses_replay_two")
            val dispatch=stack.privateRoot.resolve("controllers/${activated.controllerId}.dispatch")
            val serviceProof=(StrictJson.decode(Files.readAllBytes(dispatch)) as JObject).entries.getValue("serviceProof").string()
            // An enrolled-but-never-activated session: enrollment custody exists, no dispatch.
            val never=stack.broker.session("ses_never_activated")
            // A drifted enrollment record the broker never wrote.
            val drift=stack.privateRoot.resolve("enrollment/${UUID.randomUUID()}.command")
            Files.write(drift,StrictJson.encode(obj("formatVersion" to num(1),"kind" to str("mystery"))))
            Files.setPosixFilePermissions(drift,java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"))
            stack.rebuildManager()
            val events=mutableListOf<String>()
            stack.replay(events)
            assertTrue(events.contains("controller-replay skipped controller=${never.controllerId} reason=no-retained-dispatch"),
                "A controller without a retained dispatch is skipped, never activated")
            assertTrue(events.any {it.startsWith("controller-replay held file=") && it.endsWith("reason=kind unknown")},
                "A drifted enrollment record is reported, not dropped")
            assertTrue(events.contains("controller-replay activated controller=${activated.controllerId}"))
            assertEquals(200,assertNotNull(stack.router.select(serviceProof)).read(activated.token,identity(activated.projectId)).status)
            assertNull(stack.router.select("B".repeat(43)),"The never-activated controller must not appear")
        }
    }

    @Test fun aHeldControllerDoesNotBlockOtherReplays() {
        val work=Files.createDirectory(root.resolve("source"))
        stack(work) {stack->
            assertEquals(200,stack.endpoint.read(body("ses_ok",work)).status)
            assertEquals(200,stack.endpoint.read(body("ses_bad",work)).status)
            val ok=stack.broker.session("ses_ok")
            val bad=stack.broker.session("ses_bad")
            val okProof=(StrictJson.decode(Files.readAllBytes(stack.privateRoot.resolve("controllers/${ok.controllerId}.dispatch"))) as JObject)
                .entries.getValue("serviceProof").string()
            val badProof=(StrictJson.decode(Files.readAllBytes(stack.privateRoot.resolve("controllers/${bad.controllerId}.dispatch"))) as JObject)
                .entries.getValue("serviceProof").string()
            // Break only the bad controller's operational area: its retained dispatch stays, its
            // activation cannot complete (the operational path is no longer a custody directory).
            val badRoot=stack.privateRoot.resolve("controllers/controller-${bad.controllerId}")
            Files.walk(badRoot).use {paths->paths.toList().sortedByDescending {it.toString()}.forEach {Files.delete(it)}}
            Files.createFile(badRoot)
            stack.rebuildManager()
            val events=mutableListOf<String>()
            stack.replay(events)
            assertTrue(events.contains("controller-replay activated controller=${ok.controllerId}"))
            assertTrue(events.any {it.startsWith("controller-replay held controller=${bad.controllerId}")},
                "The failing controller is held with a bounded, credential-free reason")
            assertEquals(200,assertNotNull(stack.router.select(okProof)).read(ok.token,identity(ok.projectId)).status,
                "The healthy controller is fully replayed despite the sibling failure")
            assertNull(stack.router.select(badProof),"The held controller must not be reachable")
        }
    }
}
