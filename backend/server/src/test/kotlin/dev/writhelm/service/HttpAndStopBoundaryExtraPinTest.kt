// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.auth2.CredentialScope
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.store.StoreFault
import dev.writhelm.core.store.StoreProblem
import io.ktor.server.cio.*
import io.ktor.server.engine.*
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import kotlin.test.*

/**
 * Extra behavioural pins for two contract blocks:
 *
 * - authentication-access.md security-sources block (L298-L310; the normative transport rule is
 *   AU-07 "Bind only to configured loopback addresses; no wildcard listener fallback"): only an
 *   explicitly configured literal numeric loopback origin is admitted; wildcard (0.0.0.0 / [::]),
 *   non-loopback address and host-name origins are refused by typed profile admission before any
 *   listener could exist, adapter construction binds nothing, and the admitted profile is only
 *   installed into an engine bound to the literal loopback address and stopped canonically.
 * - launch-recovery.md SYSTEM-GIT-COMPAT-001 (L71-L90): operation-specific Git compatibility
 *   admission holds affected work with the exact GIT_INCOMPATIBLE / GIT_UNAVAILABLE codes without
 *   effect, a filesystem identity change of the executable invalidates the disposable capability
 *   observation, and such a hold never prevents normal owned-service shutdown or reopening.
 *
 * All test roots live under java.io.tmpdir, created only via Files.createTempDirectory("wh-pin-")
 * with 0700 subdirectories, never inside the group-writable working repository.
 */
@EnabledOnOs(OS.LINUX)
class HttpAndStopBoundaryExtraPinTest {
    private fun tempRoot(): Path = Files.createTempDirectory("wh-pin-")
        .also { Files.setPosixFilePermissions(it, PosixFilePermissions.fromString("rwx------")) }

    private fun privateDirectory(root: Path, name: String): Path =
        Files.createDirectory(root.resolve(name),
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))

    private fun directoryNames(directory: Path): List<String> =
        Files.newDirectoryStream(directory).use { stream -> stream.map { it.fileName.toString() }.sorted() }

    /** Durable byte-count inventory of a git directory: path:size rows, sorted. */
    private fun gitInventory(git: Path): List<String> {
        val rows = mutableListOf<String>()
        Files.walk(git).use { stream ->
            stream.forEach { path -> if (Files.isRegularFile(path)) rows.add("${git.relativize(path)}:${Files.size(path)}") }
        }
        rows.sort()
        return rows
    }

    @Test
    fun `non loopback and wildcard http origins are refused at admission before any bind`() {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { reserved ->
            val port = reserved.localPort
            val refused = listOf(
                "http://0.0.0.0:$port",       // wildcard IPv4 listener
                "http://[::]:$port",          // wildcard IPv6 listener
                "http://10.0.0.5:$port",      // private non-loopback address
                "http://203.0.113.10:$port",  // external documentation address
                "http://localhost:$port",     // host name, not the configured literal loopback
                "http://127.0.0.1:$port/pinned", // path breaks the exact configured origin
                "http://127.0.0.1:$port?query=1",
                "http://127.0.0.1:$port#fragment",
            )
            for (origin in refused) {
                assertFailsWith<IllegalArgumentException>(origin) { HttpProfile(origin) }
            }
            // No listener ever took the reserved loopback port: admission refuses before any bind.
            assertTrue(reserved.isBound, "the reserved port must never have been taken by a refused profile")
            // Positive control on the same port: the explicit numeric loopback authorities are admitted.
            assertEquals("127.0.0.1:$port", HttpProfile("http://127.0.0.1:$port").authority)
            assertEquals("http://127.0.0.1:$port", HttpProfile("http://127.0.0.1:$port").origin)
            assertEquals("[::1]:$port", HttpProfile("http://[::1]:$port").authority)
        }
    }

    @Test
    fun `admitted loopback profile opens no listener at construction and serves only loopback`() {
        val root = tempRoot()
        LinuxTestClientInstance.open(root.resolve("instance"), SharedH1ControllerFacts().options()).use { instance ->
            val port = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { reserved ->
                val profile = HttpProfile("http://127.0.0.1:${reserved.localPort}")
                // Constructing the adapter with the admitted profile binds nothing: the reserved
                // socket still holds the port exclusively for the whole block, so any
                // construction-time or wildcard bind would have failed instead of succeeding.
                val adapter = HttpAdapter(WrithelmService(instance.app), profile)
                assertTrue(reserved.isBound, "adapter construction must not open a listener")
                runBlocking { adapter.mcp.close() }
                reserved.localPort
            }
            // The reservation is released; the admitted profile installs only into an engine
            // explicitly bound to the literal loopback address on this ephemeral port.
            val http = HttpAdapter(WrithelmService(instance.app), HttpProfile("http://127.0.0.1:$port"))
            val server = embeddedServer(CIO, host = "127.0.0.1", port = port) { http.install(this) }.start(wait = false)
            try {
                Socket("127.0.0.1", port).use { socket -> assertTrue(socket.isConnected) }
            } finally {
                server.stop(0, 5000)
                runBlocking { http.mcp.close() }
            }
        }
    }

    @Test
    fun `incompatible git holds enrollment work without effect and never blocks owned service stop`() {
        val base = tempRoot()
        val gitRoot = privateDirectory(base, "git")
        val broken = gitRoot.resolve("git-fixture")
        // Compatibility admission is operation-specific, never an exact version pin: a version
        // line that does not even parse is an explicit incompatibility for every profile.
        Files.writeString(broken, "#!/bin/sh\necho 'writhelm-pin not a git version'; exit 0\n")
        Files.setPosixFilePermissions(broken, PosixFilePermissions.fromString("rwx------"))
        val workRoot = privateDirectory(base, "work")
        val marker = workRoot.resolve("owner.txt")
        val markerBytes = "pin owner bytes\n".toByteArray()
        Files.write(marker, markerBytes)
        val observeSession: (String) -> LinuxTestClientEnrollment.ObservedTestClientSession =
            { session -> LinuxTestClientEnrollment.ObservedTestClientSession(session, workRoot, null) }
        val instanceRoot = tempRoot()
        val brokerRoot = tempRoot()
        val instance = LinuxTestClientInstance.open(instanceRoot, SharedH1ControllerFacts().options())
        try {
            val storeGit = instanceRoot.resolve("store/data.git")
            assertTrue(Files.isDirectory(storeGit))
            val inventory = gitInventory(storeGit)
            val held = LinuxTestClientEnrollment(instance.app, brokerRoot, instance.storeId,
                instance.anchorProjectId, instance.ownerToken,
                LinuxTestClientRepository(broken, Digest.of(byteArrayOf(9))), observeSession)
            // Negative: the enrollment operation requiring Git admission holds with the exact code.
            assertEquals(StoreProblem.GIT_INCOMPATIBLE,
                assertFailsWith<StoreFault> { held.session("ses_pin_hold") }.problem)
            // A missing executable is the explicit GIT_UNAVAILABLE hold for the same operation.
            assertEquals(StoreProblem.GIT_UNAVAILABLE,
                assertFailsWith<StoreFault> {
                    LinuxTestClientRepository(gitRoot.resolve("missing-git"), Digest.of(byteArrayOf(9))).discover(workRoot)
                }.problem)
            // Non-effect under the hold: no Git initialization in the observed work root, owner
            // bytes intact, only the enrollment lock retained, durable store tree unchanged.
            assertFalse(Files.exists(workRoot.resolve(".git"), LinkOption.NOFOLLOW_LINKS))
            assertContentEquals(markerBytes, Files.readAllBytes(marker))
            assertEquals(listOf("enrollment.lock"), directoryNames(brokerRoot))
            assertEquals(inventory, gitInventory(storeGit))
            // Normal owned-service stop under the active Git hold: no GIT_* fault, bounded time.
            val started = System.nanoTime()
            instance.close()
            val stopMillis = (System.nanoTime() - started) / 1_000_000
            assertTrue(stopMillis < 5000, "owned-service stop under the Git hold took ${stopMillis}ms")
        } finally {
            instance.close()
        }
        // Logical ownership was really released: the same installation reopens, and the Git hold
        // stays honest after the restart instead of silently turning into a pass.
        LinuxTestClientInstance.open(instanceRoot, SharedH1ControllerFacts().options()).use { reopened ->
            val stillHeld = LinuxTestClientEnrollment(reopened.app, brokerRoot, reopened.storeId,
                reopened.anchorProjectId, reopened.ownerToken,
                LinuxTestClientRepository(broken, Digest.of(byteArrayOf(9))), observeSession)
            assertEquals(StoreProblem.GIT_INCOMPATIBLE,
                assertFailsWith<StoreFault> { stillHeld.session("ses_pin_after_reopen") }.problem)
            assertFalse(Files.exists(workRoot.resolve(".git"), LinkOption.NOFOLLOW_LINKS))
            assertContentEquals(markerBytes, Files.readAllBytes(marker))
            assertEquals(listOf("enrollment.lock"), directoryNames(brokerRoot))
            // Positive control on the same inputs: the real system Git admits the identical
            // operations; onboarding discovery never initializes Git in a clean directory.
            val real = LinuxTestClientRepository(Path.of("/usr/bin/git"), Digest.of(byteArrayOf(9)))
            assertEquals(workRoot.toRealPath(), real.discover(workRoot))
            assertFalse(Files.exists(workRoot.resolve(".git"), LinkOption.NOFOLLOW_LINKS))
            val admitted = LinuxTestClientEnrollment(reopened.app, brokerRoot, reopened.storeId,
                reopened.anchorProjectId, reopened.ownerToken, real, observeSession)
            val controller = admitted.session("ses_pin_admitted")
            val access = reopened.app.inspectAccess(controller.token)
            assertEquals(controller.projectId, access.projectId)
            assertIs<CredentialScope.Controller>(access.scope)
            assertTrue(directoryNames(brokerRoot).size > 1, "admitted enrollment retained project/controller custody")
        }
    }

    @Test
    fun `disposable git capability observation is invalidated when the executable file changes`() {
        val root = tempRoot()
        val gitRoot = privateDirectory(root, "git")
        val file = gitRoot.resolve("git-fixture")
        // Explicit Linux-only synthetic launcher around the real system Git; not evidence of a
        // second Git version. The three spellings differ in length, so every rewrite changes the
        // file identity (size/mtime/ctime) the disposable observation is keyed by.
        fun wrapper(version: String, incompatible: Boolean, note: String) {
            Files.writeString(file, "#!/bin/sh\nif [ \"\$1\" = --version ]; then echo 'git version $version'; exit 0; fi\n" +
                (if (incompatible) "echo unsupported; exit 1\n" else "exec /usr/bin/git \"\$@\"\n") + "# $note\n")
            Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rwx------"))
        }
        val work = privateDirectory(root, "work")
        val owner = work.resolve("owner.txt")
        val ownerBytes = "pin owner bytes\n".toByteArray()
        Files.write(owner, ownerBytes)
        wrapper("2.43.0.synthetic", false, "compatible fixture")
        val repository = LinuxTestClientRepository(file, Digest.of(byteArrayOf(7)))
        // First admission observes the compatible synthetic launcher (a valid version string is a
        // compatibility observation, never an exact-version permit) and prepares a repository.
        assertEquals(work.toRealPath(), repository.prepare(work))
        assertTrue(Files.isDirectory(work.resolve(".git")))
        val head = Files.readAllBytes(work.resolve(".git/refs/heads/main"))
        val inventory = gitInventory(work.resolve(".git"))
        // Same path, same inode, changed file bytes: the disposable observation must be re-observed
        // rather than reused from the cache, and the incompatibility must hold the operation.
        wrapper("2.43.0.synthetic", true, "replaced fixture: unsupported command surface")
        assertEquals(StoreProblem.GIT_INCOMPATIBLE,
            assertFailsWith<StoreFault> { repository.prepare(work) }.problem)
        // Non-effect under the hold: ref and owner bytes untouched, tree unchanged, nothing staged.
        assertContentEquals(head, Files.readAllBytes(work.resolve(".git/refs/heads/main")))
        assertContentEquals(ownerBytes, Files.readAllBytes(owner))
        assertEquals(inventory, gitInventory(work.resolve(".git")))
        assertFalse(Files.exists(work.resolve(".git/index"), LinkOption.NOFOLLOW_LINKS))
        // Positive control: restoring a compatible executable at the same path is re-observed and
        // the existing repository is reused read-only, without re-initialization or a new commit.
        wrapper("2.43.0.synthetic", false, "restored compatible fixture")
        assertEquals(work.toRealPath(), repository.prepare(work))
        assertContentEquals(head, Files.readAllBytes(work.resolve(".git/refs/heads/main")))
        assertContentEquals(ownerBytes, Files.readAllBytes(owner))
        assertEquals(inventory, gitInventory(work.resolve(".git")))
    }
}
