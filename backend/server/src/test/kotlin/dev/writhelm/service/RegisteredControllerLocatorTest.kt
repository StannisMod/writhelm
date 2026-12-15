// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.app.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.security.SecureRandom
import kotlin.test.*

/** Registered-controller locator contract (H1-PLANNER-REGISTRATION-001 B2): the registration-time
 * activation retains, under the shared primary bootstrap custody, the closed-shape record a
 * satellite worker runtime on the user's own serve needs to reach this controller's dispatch —
 * store/project/controller/host identities, the service origin of the /internal/native/v1
 * endpoint and the two distinct proofs. The record mirrors the retained dispatch profile's
 * non-root fields, is byte-identical across idempotent re-registrations (no rewrite), and is
 * retained ONLY for controllers a retained registered-serve record names: admission-born
 * activations keep their byte-identical configure with no locator, and a conflicting existing
 * record is an explicit migration hold that fails the registration honestly while the enrolled
 * custody stays retained. No network is involved: the serve observation is the endpoint fixture,
 * exactly like the B1 configure tests. */
class RegisteredControllerLocatorTest {
    @TempDir lateinit var root:Path

    private val serviceOrigin="http://127.0.0.1:18690"

    private fun body(sessionId:String="ses_locator_one",directory:Path):ByteArray=StrictJson.encode(obj("formatVersion" to num(1),
        "serve" to obj("url" to str("http://127.0.0.1:18680"),"password" to str("pw-123")),
        "session" to obj("id" to str(sessionId),"directory" to str(directory.toString()))))

    /** Full service-side stack on retained roots (the B1 configure-test fixture), with the
     * production B2 registration callback: the wrapper that activates the controller runtime and
     * then retains the locator. The admission endpoint keeps the raw manager callback, exactly
     * like LocalH1Runtime wires them. */
    private inner class Stack(work:Path):AutoCloseable {
        val git=Path.of("/usr/bin/git").toRealPath()
        val gitDigest=Digest.of(Files.readAllBytes(git))
        val privateRoot=root.resolve("private")
        val instance=LinuxTestClientInstance.open(privateRoot.resolve("instance"),
            H1Options(CanonicalTaskDecisionFacts(UnavailableH1RuntimeFacts),workModelVersion=4))
        val plugin=root.resolve("plugin")
        val profile=LinuxAutomaticClientProfile(root,plugin,root.resolve("node"),Digest.parse("1".repeat(64)),
            root.resolve("cli"),gitDigest,git,gitDigest,emptyMap(),false)
        val broker=LinuxTestClientEnrollment(instance.app,privateRoot.resolve("enrollment"),instance.storeId,
            instance.anchorProjectId,instance.ownerToken,LinuxTestClientRepository(git,gitDigest),
            "http://127.0.0.1:18679") {LinuxTestClientEnrollment.ObservedTestClientSession(it,work,null)}
        private val passive=AutomaticPassiveDeployment(root.resolve("worktrees"),privateRoot,git,gitDigest)
        private val projectChecks=AutomaticProjectCheckDeployment(root.resolve("installation"))
        private val importCleanup=PackagedImportCleanup(root.resolve("installation"))
        val router=NativeRuntimeEndpointRouter()
        val manager=SharedH1ControllerRuntime(instance.app,router,privateRoot.resolve("controllers"),SharedH1ControllerFacts(),
            configuration=controllerRuntimeConfiguration(profile,privateRoot.resolve("state/opencode/service.json"),
                "http://127.0.0.1:18681",privateRoot),
            provisionPassive={binding,controllerRoot->
                passive.provision(binding.projectId,binding.controllerId,binding.workRoot,controllerRoot)
                projectChecks.provision(binding.workRoot,controllerRoot,requireNotNull(PassiveRuntimeLayout.read(controllerRoot)).worktreeParent)
                importCleanup.provision(binding.workRoot,controllerRoot,
                    privateRoot.resolve("import-resources").resolve(binding.projectId.toString()))},
            importOnboarding=broker::importOnboarding)
        val proof=ByteArray(32).also {SecureRandom().nextBytes(it)}
        val activation=registeredControllerActivation(manager,privateRoot,instance.storeId,serviceOrigin)
        val endpoint=PlannerRegistrationEndpoint(broker,privateRoot.resolve("registered-serves"),proof,
            {_,_,id->PlannerRegistrationEndpoint.ObservedPlannerSession(
                LinuxTestClientEnrollment.ObservedTestClientSession(id,work,null,agent="build"),"all","2.4.2")},
            activation)
        init {
            Files.createDirectories(plugin).also {Files.setPosixFilePermissions(it,PosixFilePermissions.fromString("rwx------"))}
            Files.createDirectories(plugin.resolve("build")).also {Files.setPosixFilePermissions(it,PosixFilePermissions.fromString("rwx------"))}
            Files.write(plugin.resolve("package.json"),"""{"exports":{".":"./build/index.js"}}""".toByteArray())
            Files.write(plugin.resolve("build/index.js"),"export default 1".toByteArray())
        }
        /** Protected paired registration file so an admission-born binding can activate through
         * the paired branch without any network, exactly like a mixed installation. */
        fun writePairedRegistration() {
            val paired=privateRoot.resolve("state/opencode/service.json")
            Files.createDirectories(paired.parent).also {Files.setPosixFilePermissions(it,PosixFilePermissions.fromString("rwx------"))}
            Files.write(paired,StrictJson.encode(obj("url" to str("http://127.0.0.1:18681"),
                "password" to str("pw-paired"),"version" to str("2.4.2"))))
            Files.setPosixFilePermissions(paired,PosixFilePermissions.fromString("rw-------"))
        }
        override fun close(){try{endpoint.close()}finally{try{manager.close()}finally{instance.close()}}}
    }

    private fun stack(work:Path,block:(Stack)->Unit) {Stack(work).use(block)}

    @Test fun registrationRetainsTheClosedShapeLocatorMirroringTheDispatchProfile() {
        val work=Files.createDirectory(root.resolve("source"))
        stack(work) {stack->
            assertEquals(200,stack.endpoint.read(body(directory=work)).status)
            val binding=stack.broker.session("ses_locator_one")
            val file=RegisteredControllerLocator.file(stack.privateRoot.resolve("bootstrap"),binding.controllerId)
            assertTrue(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS),"the locator is retained under the shared bootstrap")
            assertEquals(PosixFilePermissions.fromString("rw-------"),Files.getPosixFilePermissions(file),"owner-private like every custody record")
            val fields=(StrictJson.decode(Files.readAllBytes(file)) as JObject).entries
            assertEquals(setOf("formatVersion","kind","storeId","projectId","controllerId","hostId",
                "serviceOrigin","transportOrigin","serviceProof","transportProof"),fields.keys,"closed shape")
            assertEquals(1L,fields.getValue("formatVersion").long())
            assertEquals(RegisteredControllerLocator.kind,fields.getValue("kind").string())
            assertEquals(stack.instance.storeId,uuid(fields.getValue("storeId")))
            assertEquals(binding.projectId,uuid(fields.getValue("projectId")))
            assertEquals(binding.controllerId,uuid(fields.getValue("controllerId")))
            assertEquals(serviceOrigin,fields.getValue("serviceOrigin").string())
            // The dispatch profile's non-root fields are mirrored exactly; the two proofs stay
            // distinct 43-character base64url values and the two origins distinct loopbacks.
            val dispatch=(StrictJson.decode(Files.readAllBytes(
                stack.privateRoot.resolve("controllers/${binding.controllerId}.dispatch"))) as JObject).entries
            assertEquals(dispatch.getValue("hostId").string(),fields.getValue("hostId").string())
            assertEquals(dispatch.getValue("transportOrigin").string(),fields.getValue("transportOrigin").string())
            assertEquals(dispatch.getValue("serviceProof").string(),fields.getValue("serviceProof").string())
            assertEquals(dispatch.getValue("transportProof").string(),fields.getValue("transportProof").string())
            assertNotEquals(fields.getValue("serviceProof").string(),fields.getValue("transportProof").string())
            assertNotEquals(fields.getValue("serviceOrigin").string(),fields.getValue("transportOrigin").string(),
                "the service and transport origins are distinct loopback endpoints")
            // The protected reader round-trips the exact retained record.
            val read=RegisteredControllerLocator.read(file)
            assertEquals(stack.instance.storeId,read.storeId);assertEquals(binding.projectId,read.projectId)
            assertEquals(binding.controllerId,read.controllerId);assertEquals(serviceOrigin,read.serviceOrigin)
            assertEquals(dispatch.getValue("transportOrigin").string(),read.transportOrigin)
            assertEquals(dispatch.getValue("serviceProof").string(),read.serviceProof)
            assertEquals(dispatch.getValue("transportProof").string(),read.transportProof)
        }
    }

    @Test fun reRegistrationRetainsByteIdenticalLocatorWithoutRewrite() {
        val work=Files.createDirectory(root.resolve("source"))
        stack(work) {stack->
            assertEquals(200,stack.endpoint.read(body(directory=work)).status)
            val binding=stack.broker.session("ses_locator_one")
            val file=RegisteredControllerLocator.file(stack.privateRoot.resolve("bootstrap"),binding.controllerId)
            val bytes=Files.readAllBytes(file)
            val time=Files.getLastModifiedTime(file)
            val bootstrap=stack.privateRoot.resolve("bootstrap")
            val names=Files.list(bootstrap).use {it.sorted().map(bootstrap::relativize).toList()}
            assertEquals(200,stack.endpoint.read(body(directory=work)).status)
            assertContentEquals(bytes,Files.readAllBytes(file),"idempotent re-registration keeps the exact locator bytes")
            assertEquals(time,Files.getLastModifiedTime(file),"no rewrite, exactly like the dispatch profile")
            assertEquals(names,Files.list(bootstrap).use {it.sorted().map(bootstrap::relativize).toList()},
                "no additional bootstrap record appears")
        }
    }

    @Test fun admissionBornActivationKeepsNoLocatorAndAGateMissRetainsNothing() {
        val work=Files.createDirectory(root.resolve("source"))
        stack(work) {stack->
            // One registered controller owns its locator; the admission-born controller activates
            // through the paired branch on the same installation and must retain nothing extra.
            assertEquals(200,stack.endpoint.read(body(directory=work)).status)
            val registered=stack.broker.session("ses_locator_one")
            val bootstrap=stack.privateRoot.resolve("bootstrap")
            val locatorFile=RegisteredControllerLocator.file(bootstrap,registered.controllerId)
            assertTrue(Files.isRegularFile(locatorFile,LinkOption.NOFOLLOW_LINKS))
            stack.writePairedRegistration()
            val admission=stack.broker.session("ses_paired_locator_one")
            val profile=assertIs<JObject>(stack.activation(admission))
            assertTrue(Files.isRegularFile(stack.privateRoot.resolve("controllers/${admission.controllerId}.dispatch")),
                "the admission-born activation itself completed byte-identically")
            assertFalse(Files.exists(RegisteredControllerLocator.file(bootstrap,admission.controllerId),LinkOption.NOFOLLOW_LINKS),
                "no retained serve record names the admission session, so no locator is retained")
            assertEquals(profile.entries.keys,StrictJson.decode(Files.readAllBytes(
                stack.privateRoot.resolve("controllers/${admission.controllerId}.dispatch"))).let {assertIs<JObject>(it).entries.keys},
                "the wrapper returns the activation profile unchanged")
            val names=Files.list(bootstrap).use {it.sorted().map(bootstrap::relativize).toList()}
            assertEquals(listOf(bootstrap.relativize(locatorFile)),names,
                "the bootstrap still carries exactly the one registered controller's locator")
        }
    }

    @Test fun aConflictingExistingLocatorHoldsTheRegistrationWithCustodyRetained() {
        val work=Files.createDirectory(root.resolve("source"))
        stack(work) {stack->
            assertEquals(200,stack.endpoint.read(body(directory=work)).status)
            val binding=stack.broker.session("ses_locator_one")
            val file=RegisteredControllerLocator.file(stack.privateRoot.resolve("bootstrap"),binding.controllerId)
            val original=Files.readAllBytes(file)
            // A foreign or migrated record already occupying the exact path: original intent is
            // never overwritten, so re-registering the SAME session (same retained controller)
            // must hold explicitly.
            val conflicting=StrictJson.encode(obj("formatVersion" to num(1),"kind" to str(RegisteredControllerLocator.kind),
                "storeId" to uuid(stack.instance.storeId),"projectId" to uuid(binding.projectId),
                "controllerId" to uuid(binding.controllerId),"hostId" to uuid(java.util.UUID.randomUUID()),
                "serviceOrigin" to str(serviceOrigin),"transportOrigin" to str("http://127.0.0.1:18699"),
                "serviceProof" to str("A".repeat(43)),"transportProof" to str("B".repeat(43))))
            Files.write(file,conflicting)
            Files.setPosixFilePermissions(file,PosixFilePermissions.fromString("rw-------"))
            val failure=assertFailsWith<ServiceFault>{stack.endpoint.read(body(directory=work))}
            assertEquals("UNAVAILABLE",failure.code);assertEquals(503,failure.status)
            assertContentEquals(conflicting,Files.readAllBytes(file),"the conflicting record is never overwritten")
            assertTrue(Files.isRegularFile(stack.privateRoot.resolve("controllers/${binding.controllerId}.dispatch")),
                "the activation itself stays retained and recoverable")
            // Re-registration of the ORIGINAL session recovers once the conflicting record is
            // migrated away: the locator is retained again with the original bytes.
            Files.write(file,original)
            Files.setPosixFilePermissions(file,PosixFilePermissions.fromString("rw-------"))
            assertEquals(200,stack.endpoint.read(body(directory=work)).status)
            assertContentEquals(original,Files.readAllBytes(file))
        }
    }
}
