// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.tools

import dev.writhelm.core.codec.*
import java.io.ByteArrayOutputStream
import java.io.PrintStream
import java.nio.file.*
import java.nio.file.attribute.BasicFileAttributes
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.test.*
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.io.TempDir

class WrithelmStatusTest {
    @TempDir lateinit var temp: Path

    @BeforeEach fun requireFrozenLinuxGitAdapter() {
        assumeTrue(System.getProperty("os.name")=="Linux" && Files.isExecutable(Path.of("/usr/bin/git")),
            "State history reads use the frozen Linux git adapter")
    }

    private class Report(val code: Int,val out: String,val err: String)

    private fun runTool(vararg args: String): Report {
        val out=ByteArrayOutputStream();val err=ByteArrayOutputStream()
        val code=WrithelmStatus.run(PrintStream(out,true,"UTF-8"),PrintStream(err,true,"UTF-8"),args.toList().toTypedArray())
        return Report(code,out.toString("UTF-8"),err.toString("UTF-8"))
    }

    /** Fixture Git only. The handle under test stays read-only; these commands prepare the
     * fake primary root exactly like the frozen store adapter does (bare, state branch, pinned
     * identity and dates, cleared environment). */
    private fun git(vararg arguments: String): String {
        val process=ProcessBuilder(listOf("/usr/bin/git")+arguments.toList()).apply {
            environment().clear()
            environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LC_ALL" to "C","GIT_CONFIG_NOSYSTEM" to "1",
                "GIT_CONFIG_GLOBAL" to "/dev/null","GIT_TERMINAL_PROMPT" to "0","GIT_AUTHOR_NAME" to "Writhelm",
                "GIT_AUTHOR_EMAIL" to "store@invalid","GIT_COMMITTER_NAME" to "Writhelm","GIT_COMMITTER_EMAIL" to "store@invalid",
                "GIT_AUTHOR_DATE" to "2000-01-01T00:00:00Z","GIT_COMMITTER_DATE" to "2000-01-01T00:00:00Z"))
        }.start()
        try {
            process.outputStream.use { it.write(byteArrayOf()) }
            val output=process.inputStream.readNBytes(16385)
            check(output.size<=16384 && process.waitFor(15,TimeUnit.SECONDS)) { "fixture git failed: ${arguments.joinToString(" ")}" }
            check(process.exitValue()==0) { "fixture git failed: ${arguments.joinToString(" ")}" }
            return output.toString(Charsets.UTF_8).trim()
        } finally {
            if(process.isAlive) { process.destroy(); if(!process.waitFor(2,TimeUnit.SECONDS))process.destroyForcibly() }
        }
    }

    private fun primaryRoot(): Path {
        val root=Files.createDirectory(temp.resolve("private"))
        val repository=Files.createDirectories(root.resolve("instance/store")).resolve("data.git")
        git("init","--bare","--initial-branch=state",repository.toString())
        val tree=git("--git-dir",repository.toString(),"hash-object","-t","tree","-w","--stdin")
        val first=git("--git-dir",repository.toString(),"commit-tree",tree,"-m","state")
        val second=git("--git-dir",repository.toString(),"commit-tree",tree,"-p",first,"-m","state")
        git("--git-dir",repository.toString(),"update-ref","refs/heads/state",second)
        fun slot(name: String): Path=Files.createDirectory(
            Files.createDirectories(root.resolve("enrollment/approval-clients")).resolve(name))
        fun binding(sessionId: String,directory: String,projectRoot: String,projectId: UUID): ByteArray=
            StrictJson.encode(obj("formatVersion" to num(1),"storeId" to uuid(UUID.fromString("61fdb10a-df10-4705-aee9-152c48d55969")),
                "projectId" to uuid(projectId),"sessionId" to str(sessionId),"directory" to str(directory),
                "projectRoot" to str(projectRoot),"controllerId" to uuid(UUID.randomUUID())))
        Files.write(slot("client-aaa").resolve("binding.json"),
            binding("ses_test_session_alpha","/writhelm/projects/one","/writhelm/projects/one",UUID.fromString("7fc01c8f-a020-48a4-a709-b31b22b8c9b1")))
        Files.write(slot("client-bbb").resolve("binding.json"),"{ not json".toByteArray(Charsets.UTF_8))
        Files.write(slot("client-ccc").resolve("binding.json"),
            StrictJson.encode(obj("formatVersion" to num(1),"kind" to str("foreign"))))
        val bootstrap=Files.createDirectory(root.resolve("bootstrap"))
        val automaticProof="protected proof material"
        Files.write(bootstrap.resolve("automatic-bootstrap-deadbeef01.json"),automaticProof.toByteArray(Charsets.UTF_8))
        Files.write(bootstrap.resolve("primary-bootstrap-0123456789abcdef.json"),"protected primary material".toByteArray(Charsets.UTF_8))
        val serves=Files.createDirectory(root.resolve("registered-serves"))
        Files.write(serves.resolve("0011223344556677889900aabbccddeeff00112233445566778899aabbccddee.serve"),
            "serve credentials".toByteArray(Charsets.UTF_8))
        Files.createDirectories(root.resolve("controllers/controller-one"))
        Files.createDirectories(root.resolve("controllers/controller-two"))
        Files.createDirectories(root.resolve("session-creations"))
        Files.writeString(root.resolve("session-creations/session-creation-aaa.json"),"{}")
        return root
    }

    private fun snapshot(root: Path): Map<String,Pair<Long,Long>> {
        val observed=HashMap<String,Pair<Long,Long>>()
        Files.walk(root).use { stream ->
            stream.forEach { path ->
                val attributes=Files.readAttributes(path,BasicFileAttributes::class.java,LinkOption.NOFOLLOW_LINKS)
                observed[path.toString()]=attributes.size() to attributes.lastModifiedTime().toMillis()
            }
        }
        return observed
    }

    @Test fun `list reports the stored control-plane state without modifying the root`() {
        val root=primaryRoot()
        val before=snapshot(root)
        val report=runTool(root.toString(),"list")
        assertEquals(0,report.code)
        assertEquals("",report.err)
        val text=report.out
        assertTrue(text.contains("root: $root"))
        assertTrue(text.contains("store: $root/instance/store/data.git"))
        assertTrue(text.contains("commits: 2"))
        assertTrue(text.contains("last state commits (up to 10):"))
        assertTrue(Regex("[0-9a-f]{7,40} 2000-01-01 00:00:00 \\+0000").containsMatchIn(text))
        assertTrue(text.contains("bindings: 1 (skipped 2)"))
        assertTrue(text.contains("binding client-aaa:"))
        assertTrue(text.contains("session: ses_test_session_alp"))
        assertTrue(text.contains("directory: /writhelm/projects/one"))
        assertTrue(text.contains("projectRoot: /writhelm/projects/one"))
        assertTrue(text.contains("projectId: 7fc01c8f-a020-48a4-a709-b31b22b8c9b1"))
        assertTrue(text.contains("bootstrap files: 2"))
        assertTrue(text.contains("automatic-bootstrap-deadbeef01.json: ${"protected proof material".toByteArray(Charsets.UTF_8).size} bytes"))
        assertTrue(text.contains("registered serves: 1"))
        assertTrue(text.contains("serve 0011223344556677889900aabbccddeeff00112233445566778899aabbccddee.serve: ${"serve credentials".toByteArray(Charsets.UTF_8).size} bytes"))
        assertTrue(text.contains("approval-delivery: 0"))
        assertTrue(text.contains("controllers: 2"))
        assertTrue(text.contains("session-creations: 1"))
        assertTrue(text.contains("review-display: 0"))
        // Bootstrap bodies and every other protected byte never reach the report.
        assertFalse(text.contains("protected proof material"))
        assertFalse(text.contains("protected primary material"))
        assertFalse(text.contains("serve credentials"))
        // READ-ONLY: no file was created, modified or removed anywhere under the root.
        assertEquals(before,snapshot(root))
    }

    @Test fun `status summarizes counts and the last state commit`() {
        val root=primaryRoot()
        val report=runTool(root.toString())
        assertEquals(0,report.code)
        val text=report.out
        assertTrue(Regex("store: present, 2 commits, last [0-9a-f]{7,40} 2000-01-01 00:00:00 \\+0000").containsMatchIn(text))
        assertTrue(text.contains("bindings: 1 (skipped 2), projects: 1"))
        assertTrue(text.contains("bootstrap files: 2"))
        assertTrue(text.contains("registered serves: 1"))
        assertTrue(text.contains("planner-incidents: 0"))
        assertFalse(text.contains("protected"))
    }

    @Test fun `malformed and foreign bindings are skipped silently and counted`() {
        val root=primaryRoot()
        val report=runTool(root.toString(),"list")
        assertEquals(0,report.code)
        assertEquals("",report.err)
        assertTrue(report.out.contains("bindings: 1 (skipped 2)"))
        assertFalse(report.out.contains("client-bbb"))
        assertFalse(report.out.contains("client-ccc"))
        assertTrue(report.out.contains("binding client-aaa:"))
    }

    @Test fun `every absent piece is tolerated as zero or absent`() {
        val root=Files.createDirectory(temp.resolve("empty-private"))
        for(mode in listOf("status","list")) {
            val report=runTool(root.toString(),mode)
            assertEquals(0,report.code)
            assertEquals("",report.err)
            assertTrue(report.out.contains("store: absent"))
            assertTrue(report.out.contains("bindings: 0 (skipped 0)"))
            assertTrue(report.out.contains("bootstrap files: 0"))
            assertTrue(report.out.contains("registered serves: 0"))
            assertTrue(report.out.contains("owner-orders: 0"))
            assertTrue(report.out.contains("planner-incidents: 0"))
        }
    }

    @Test fun `usage refusals exit 2 with guidance`() {
        val root=primaryRoot()
        assertEquals(2,runTool().code)
        assertEquals(2,runTool("relative/path").code)
        assertEquals(2,runTool(root.toString(),"unknown").code)
        assertEquals(2,runTool(root.toString(),"status","extra").code)
        assertTrue(runTool().err.contains("usage:"))
    }

    @Test fun `an absent primary root is refused without reading anything`() {
        val missing=temp.resolve("missing-private")
        val report=runTool(missing.toString(),"list")
        assertEquals(2,report.code)
        assertTrue(report.err.contains("not found"))
        assertFalse(Files.exists(missing))
    }
}
