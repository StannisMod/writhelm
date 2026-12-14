// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.store

import dev.writhelm.core.codec.*
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout

/** H1-OWNER-GATE-LATENCY-001 S2 construction proof: reads are snapshot-isolated over the last
 * completed publication and never wait for an in-flight command's publication, materialization or
 * audit. The publication driver deterministically holds the exact in-flight window (update-ref
 * done, publication barrier set, validated head not yet swapped), so no retry-loop timing is
 * involved: with the pre-S2 monitor this read would block on the store monitor until the driver
 * is released, and the bounded future turns that regression into a failure instead of a hang. */
class ReadIsolationTest {
    private fun ports()=StorePorts(mapOf("auth" to NamespaceValidator(obj("formatVersion" to num(1),"profileVersion" to num(1))) { },"policy" to NamespaceValidator(obj("formatVersion" to num(1))) { }),{ _,_,_,_-> },{ _,_-> })
    private fun genesis()=listOf(StoreFile("core/format.json",StrictJson.encode(CoreRecordCodec.header())),StoreFile("auth/format.json",StrictJson.encode(obj("formatVersion" to num(1),"profileVersion" to num(1)))),StoreFile("policy/format.json",StrictJson.encode(obj("formatVersion" to num(1)))))
    private fun rejecting()=CommandEvaluator { _,_,_-> Evaluation(LogicalOutcome.Rejected("auth","AUTH_TARGET_NOT_FOUND"),emptyList()) }
    private fun access()=CommandAccess { _,_-> AuthenticatedActor(id(3),id(4)) }
    private fun readAccess()=ReadAccess { _,_->true }

    @Test @Timeout(120) fun `read serves previous validated head during in-flight publication and published head after settle`() {
        val entered=CountDownLatch(1); val release=CountDownLatch(1)
        val driver=PublicationDriver { git,h,c ->
            git.update(h,c).checked()
            // Publication is now in flight: refs/heads/state advanced, publication barrier held,
            // validated head not yet swapped. Hold exactly this window open.
            entered.countDown(); release.await()
            GitReply(0,byteArrayOf(),byteArrayOf())
        }
        val readers=Executors.newSingleThreadExecutor()
        try {
            GitCommandStore.initialize(storeTestDirectory("read-isolation-"),id(1),genesis(),ports(),publication=driver).use { s ->
                val before=s.read(id(2),readAccess()) { h -> h.oid }
                val command=authCommand()
                val worker=Thread { s.execute(command,access(),rejecting()) }
                worker.start()
                try {
                    assertTrue(entered.await(30,TimeUnit.SECONDS),"publication driver never entered the in-flight window")
                    val during=readers.submit<GitOid> { s.read(id(2),readAccess()) { h -> h.oid } }
                    // The read must complete while the publication is still held open.
                    assertEquals(before,during.get(30,TimeUnit.SECONDS),"lock-free read must serve the previous validated head, not wait for the in-flight publication")
                } finally { release.countDown(); worker.join(30000) }

                val settled=s.read(id(2),readAccess()) { h -> h.oid }
                assertNotEquals(before,settled,"after the command settled, reads must observe the published head")
                assertTrue((s.execute(command,access(),rejecting()) as CommandResult.Settled).commandReplayed)
            }
        } finally { readers.shutdown() }
    }

    @Test @Timeout(60) fun `read never re-derives a head moved by an in-flight publication`() {
        // S1+S2 composite: even though the driver has already advanced refs/heads/state, the read
        // path serves the process-validated head without any git subprocess or ancestry recheck;
        // command execution alone reconciles head movement.
        val entered=CountDownLatch(1); val release=CountDownLatch(1)
        val driver=PublicationDriver { git,h,c ->
            git.update(h,c).checked()
            entered.countDown(); release.await()
            GitReply(0,byteArrayOf(),byteArrayOf())
        }
        GitCommandStore.initialize(storeTestDirectory("read-isolation-rederive-"),id(1),genesis(),ports(),publication=driver).use { s ->
            val before=s.read(id(2),readAccess()) { h -> h.oid }
            val worker=Thread { s.execute(authCommand(),access(),rejecting()) }
            worker.start()
            try {
                assertTrue(entered.await(30,TimeUnit.SECONDS))
                val statisticsBefore=s.verificationStatistics.invocations
                val served=s.read(id(2),readAccess()) { h -> h.oid }
                assertEquals(before,served)
                assertEquals(statisticsBefore,s.verificationStatistics.invocations,"a lock-free read must not spawn git subprocesses")
            } finally { release.countDown(); worker.join(30000) }
            assertNotEquals(before,s.read(id(2),readAccess()) { h -> h.oid })
        }
    }
}
