// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.store

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import dev.writhelm.service.ServiceHeartbeat
import dev.writhelm.service.SupervisorPhase
import dev.writhelm.service.SupervisorStatus
import dev.writhelm.core.work.WorkBodyReference
import dev.writhelm.core.work.identityCodec
import dev.writhelm.core.work.WorkFamily
import dev.writhelm.core.work.WorkKey
import dev.writhelm.core.work.WorkRecordIdentity
import dev.writhelm.core.work.WorkReference
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.TimeUnit
import kotlin.test.*
import org.junit.jupiter.api.Test

/**
 * WS-01/EV-07/H1-01 pins over the real Linux Git command store (internal H1PublicationTest.Fixture
 * ports with a synthetic set_task_head reducer). No environment variable and no external model:
 * the store drives its own qualified system git, and this test additionally inspects the already
 * published history read-only through /usr/bin/git. Temporary roots are removed recursively in
 * finally after the store and the heartbeat are closed.
 */
class CanonicalJournalContractPinTest {
    /** Frozen physical registry (GitCommandStore.validatePhysicalPath); no other prefix is canonical. */
    private val allowedPathPrefixes=setOf("store.json","core/","auth/","work/","commands/","policy/")
    private val forbiddenNameTokens=listOf(".db",".sqlite","canonical.json","export.json","dump","transcript","messages","conversationHistory")

    /** Read-only external git against the store's bare repository; never writes or moves refs. */
    private fun git(dir: Path,vararg args: String):ByteArray {
        val process=ProcessBuilder(listOf("/usr/bin/git","--git-dir=${dir.resolve("data.git")}")+args.toList())
            .also { builder ->
                builder.environment().clear()
                builder.environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LC_ALL" to "C",
                    "GIT_CONFIG_NOSYSTEM" to "1","GIT_CONFIG_GLOBAL" to "/dev/null","GIT_TERMINAL_PROMPT" to "0"))
            }.start()
        process.outputStream.close()
        val output=process.inputStream.use { it.readBytes() }
        val errors=process.errorStream.use { it.readBytes() }
        check(process.waitFor(30,TimeUnit.SECONDS)) {"external git did not terminate"}
        assertEquals(0,process.exitValue(),errors.toString(Charsets.UTF_8))
        return output
    }
    private fun gitText(dir: Path,vararg args: String)=git(dir,*args).toString(Charsets.UTF_8)
    private fun blob(dir: Path,spec: String)=git(dir,"cat-file","blob",spec)
    private fun commitCount(dir: Path)=gitText(dir,"rev-list","--count","refs/heads/state").trim().toInt()
    private fun headHex(dir: Path)=gitText(dir,"rev-parse","--verify","refs/heads/state").trim()
    private fun tracked(dir: Path,oid: String)=gitText(dir,"ls-tree","-r","--name-only",oid).lines().filter { it.isNotEmpty() }
    private fun parentLines(dir: Path,oid: String)=gitText(dir,"rev-list","--parents","-n","1",oid).trim().split(" ")
    private fun deleteRecursively(root: Path) {
        if(!Files.exists(root))return
        val paths=Files.walk(root).use { walk -> walk.toList() }
        paths.sortedByDescending { path -> path }.forEach { path -> Files.deleteIfExists(path) }
    }

    @Test fun journalCommitCarriesReceiptAndRecordTogetherWithExactlyOneParent() {
        val f=H1PublicationTest.Fixture()
        val dir=storeTestDirectory("k6-journal-")
        try {
            f.create(dir).use { s ->
                val genesis=headHex(dir)
                assertEquals(1,commitCount(dir),"genesis is the only commit before any command")
                val first=assertIs<CommandResult.Settled>(s.execute(f.command(),f.access,f.evaluator()))
                assertFalse(first.commandReplayed)
                val c=headHex(dir)
                assertEquals(GitOid("sha1",c),first.publication,"returned publication is the external head")
                assertEquals(2,commitCount(dir))
                assertEquals(listOf(c,genesis),parentLines(dir,c),"rev-list --parents prints [C, H]: commit C itself and exactly one parent H")
                val genesisPaths=tracked(dir,genesis)
                val cPaths=tracked(dir,c)
                assertTrue(genesisPaths.none { it.startsWith("commands/receipts/") },"genesis holds no journal receipt")
                assertEquals(listOf(first.receipt.path),cPaths.filter { it.startsWith("commands/receipts/") })
                assertFalse(genesisPaths.contains(f.key.path))
                assertTrue(cPaths.contains(f.key.path),"record write and journal receipt land in the same commit C")
                val receipt=JournalCodec.decode(blob(dir,"$c:${first.receipt.path}"),first.receipt.path)
                assertEquals(first.receipt.identity,receipt.identity)
                assertEquals(3,receipt.journalVersion)
                assertEquals(GitOid("sha1",genesis),receipt.validatedAt)
                assertEquals(listOf(f.key.path),receipt.writes.map { it.path })
                // The superseded head H stays byte-readable at every original genesis path.
                f.genesis().forEach { file -> assertContentEquals(file.bytes(),blob(dir,"$genesis:${file.path}")) }
                // The authoritative read path serves exactly the validated C content.
                assertContentEquals(f.record(),s.read(id(2),ReadAccess { _,_ -> true }) { it.file(f.key.path)!! })
            }
        } finally { deleteRecursively(dir) }
    }

    @Test fun replayAddsNoCommitAndNewCommandAppendsExactlyOneParentCommit() {
        val f=H1PublicationTest.Fixture()
        val dir=storeTestDirectory("k6-replay-")
        try {
            f.create(dir).use { s ->
                val first=assertIs<CommandResult.Settled>(s.execute(f.command(),f.access,f.evaluator()))
                val h1=f.head(s)
                assertEquals(h1.hex,headHex(dir))
                assertEquals(2,commitCount(dir))
                f.mode=1
                val replay=assertIs<CommandResult.Settled>(s.execute(f.command(),f.access,f.evaluator()))
                assertTrue(replay.commandReplayed)
                assertEquals(first.receipt.validatedAt,replay.receipt.validatedAt,"replay returns the original receipt")
                assertEquals(first.receipt.path,replay.receipt.path)
                assertEquals(h1,f.head(s))
                assertEquals(2,commitCount(dir),"settled replay publishes nothing")
                f.mode=0
                val second=assertIs<CommandResult.Settled>(s.execute(f.command(6,title="next",generation=num(0)),f.access,f.evaluator(f.record(1,"next"))))
                assertFalse(second.commandReplayed)
                assertEquals(3,commitCount(dir),"a new command is exactly one commit")
                val h2=f.head(s)
                assertEquals(h2.hex,headHex(dir))
                assertEquals(listOf(h2.hex,h1.hex),parentLines(dir,h2.hex),"append-only linear first-parent history: C2 has single parent H1")
                assertEquals(2,tracked(dir,h2.hex).count { it.startsWith("commands/receipts/") })
                assertEquals(1,tracked(dir,h1.hex).count { it.startsWith("commands/receipts/") },"H holds exactly one receipt less than C")
                // Identity and history are preserved: the old head's record stays byte-readable behind the tip.
                assertContentEquals(f.record(),blob(dir,"${h1.hex}:${f.key.path}"))
                assertContentEquals(f.record(1,"next"),s.read(id(2),ReadAccess { _,_ -> true }) { it.file(f.key.path)!! })
            }
            GitCommandStore.open(dir,id(1),f.ports()).use { s ->
                f.mode=1
                val replay=assertIs<CommandResult.Settled>(s.execute(f.command(6,title="next",generation=num(0)),f.access,f.evaluator(f.record(1,"next"))))
                assertTrue(replay.commandReplayed)
                assertEquals(3,commitCount(dir),"reopen replays the settled command without new publication")
            }
        } finally { deleteRecursively(dir) }
    }

    @Test fun canonicalSurfaceStaysInRegistryPathsAndObservabilityStaysOutsideTheStoreRoot() {
        val f=H1PublicationTest.Fixture()
        val dir=storeTestDirectory("k6-surface-")
        val runtime=Files.createTempDirectory("k6-heartbeat-")
        try {
            f.create(dir).use { s ->
                assertIs<CommandResult.Settled>(s.execute(f.command(),f.access,f.evaluator()))
                val head=f.head(s)
                val paths=tracked(dir,head.hex)
                assertTrue(paths.isNotEmpty())
                assertTrue(paths.all { p -> allowedPathPrefixes.any { p==it || p.startsWith(it) } },
                    "every canonical path stays inside the frozen registry: $paths")
                assertTrue(paths.none { p -> forbiddenNameTokens.any { p.contains(it) } },
                    "no database/dump/export/transcript path in the canonical tree")
                // One private instance Git root, bare, with exactly the state ref; no moving or extra refs.
                assertEquals("true\n",gitText(dir,"rev-parse","--is-bare-repository"))
                assertEquals(listOf("refs/heads/state"),gitText(dir,"for-each-ref","--format=%(refname)").lines().filter { it.isNotEmpty() })
                // No second canonical database or corpus export artifact anywhere under the store root.
                val names=Files.walk(dir).use { walk -> walk.map { path -> path.fileName.toString() }.toList() }
                assertTrue(names.none { n -> forbiddenNameTokens.any { n.contains(it) } },
                    "store root holds no database/dump/export/transcript file")
                assertEquals(setOf("data.git","owner.lock","runtime-active","empty-template"),
                    Files.list(dir).use { stream -> stream.map { path -> path.fileName.toString() }.toList() }.toSet())
                // The mutable work record is a frozen envelope, not a transcript or corpus export.
                val envelope=StrictJson.decode(s.read(id(2),ReadAccess { _,_ -> true }) { it.file(f.key.path)!! }) as JObject
                assertEquals(setOf("formatVersion","family","key","payload"),envelope.entries.keys)
                val payload=envelope.entries.getValue("payload") as JObject
                assertEquals(setOf("generation","title","draft","executable"),payload.entries.keys)
                // Reference identity shapes are exactly the frozen key sets.
                val sample=WorkReference(WorkRecordIdentity(WorkFamily.RESULTS,WorkKey.Id(id(30),id(31))),Digest.of("k6-reference".toByteArray()))
                assertEquals(setOf("family","key","digest"),(StrictJson.decode(identityCodec.encodeReference(sample)) as JObject).entries.keys)
                val body=WorkBodyReference(Digest.of("k6-body".toByteArray()),7)
                assertEquals(setOf("digest","byteLength"),(StrictJson.decode(identityCodec.encodeBodyReference(body)) as JObject).entries.keys)
                // A real observability heartbeat beats outside the canonical root and never moves it.
                ServiceHeartbeat(runtime,"k6-pin",{ SupervisorStatus(SupervisorPhase.READY,3,"ready",null,false) },60000L).use { heartbeat ->
                    assertTrue(heartbeat.beat())
                    assertTrue(Files.isRegularFile(runtime.resolve("heartbeat.json")))
                    assertEquals(head,f.head(s))
                    assertEquals(2,commitCount(dir))
                    assertTrue(Files.list(dir).use { stream -> stream.noneMatch { path -> path.fileName.toString()=="heartbeat.json" } })
                    assertTrue(tracked(dir,head.hex).none { it.startsWith("runtime") || it=="heartbeat.json" })
                }
            }
        } finally {
            deleteRecursively(runtime)
            deleteRecursively(dir)
        }
    }
}
