// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.store

import dev.writhelm.core.codec.*
import java.nio.file.Files
import java.util.concurrent.TimeUnit
import org.junit.jupiter.api.Test
import kotlin.test.*

/** Real Linux Git/child-process checks. Domain authorization is explicitly a synthetic port. */
class StartupValidationTest {
    private fun genesis()=listOf(
        StoreFile("core/format.json",StrictJson.encode(CoreRecordCodec.header())),
        StoreFile("auth/format.json",StrictJson.encode(obj("formatVersion" to num(1),"profileVersion" to num(1)))),
        StoreFile("policy/format.json",StrictJson.encode(obj("formatVersion" to num(1)))))
    private fun ports(historical:(StoreSnapshot,Receipt)->Unit={_,_->})=StorePorts(mapOf(
        "auth" to NamespaceValidator(obj("formatVersion" to num(1),"profileVersion" to num(1))) {},
        "policy" to NamespaceValidator(obj("formatVersion" to num(1))) {}),
        {_,_,_,_->},historical)
    private fun populate(count:Int):java.nio.file.Path {
        val dir=storeTestDirectory("startup-validation-")
        GitCommandStore.initialize(dir,id(1),genesis(),ports()).use {store->
            repeat(count){n->
                assertIs<CommandResult.Settled>(store.execute(authCommand(100+n),
                    CommandAccess {_,_->AuthenticatedActor(id(3),id(4))},
                    CommandEvaluator {_,_,_->Evaluation(LogicalOutcome.Rejected("auth","AUTH_TARGET_NOT_FOUND"),emptyList())}))
            }
        }
        return dir
    }
    @Test fun ordinaryOpenChecksJournalButDoesNotInvokeTemporalAuditAndCachesImmutableObjects(){
        val dir=populate(60)
        var historical=0
        val start=System.nanoTime()
        GitCommandStore.open(dir,id(1),ports {_,_->historical++}).use {store->
            assertEquals(0,historical,"Normal startup is not temporal authorization auditing")
            val stats=store.verificationStatistics
            assertTrue(stats.blobLoads<=70,stats.toString())
            assertTrue(stats.invocations<350,stats.toString())
            assertTrue(stats.cacheHits>60,stats.toString())
            println("STARTUP_60 ${TimeUnit.NANOSECONDS.toMillis(System.nanoTime()-start)}ms $stats")
            store.auditHistory()
            assertEquals(60,historical,"Explicit audit still assesses every historical receipt")
        }
        assertFalse(Files.exists(dir.resolve("runtime-active")))
    }
    @Test fun historicalAuthorityFailureIsSeparateFromCurrentStructuralValidity(){
        val dir=populate(2)
        GitCommandStore.open(dir,id(1),ports {_,_->fail(StoreProblem.INTEGRITY)}).use {store->
            assertEquals(StoreProblem.INTEGRITY,assertFailsWith<StoreFault>{store.auditHistory()}.problem)
            // A discovered integrity violation cannot be ignored to publish/read as validated.
            assertEquals(StoreProblem.INTEGRITY,assertFailsWith<StoreFault>{
                store.read(id(2),ReadAccess {_,_->true}){it.file("core/format.json")}
            }.problem)
        }
        assertFalse(Files.exists(dir.resolve("runtime-active")),"Known integrity failure is not unknown publication")
    }
    @Test fun confirmedReadOnlyChildTimeoutDoesNotLeaveAnUnrecoverableRuntimeMarker(){
        val dir=populate(1)
        RuntimeOwner.acquire(dir).use {owner->
            var original:Process?=null
            var delay=false
            val git=NativeGit(owner,ProcessBounds(millis=100)) {child->
                original=child
                if(delay)Thread.sleep(150)
            }
            git.verifyRepository();delay=true
            val fault=assertFailsWith<StoreFault>{git.head()}
            assertEquals(StoreProblem.UNAVAILABLE,fault.problem)
            assertNotNull(fault.cause)
            assertFalse(original!!.isAlive,"The original child really completed")
        }
        assertFalse(Files.exists(dir.resolve("runtime-active")))
        GitCommandStore.open(dir,id(1),ports()).close()
    }
    @Test fun timeoutOfPotentialMutationRemainsUnknownEvenWhenReadOnlyCleanupWouldSucceed(){
        val dir=populate(1)
        RuntimeOwner.acquire(dir).use {owner->
            val git=NativeGit(owner,ProcessBounds(millis=100)){Thread.sleep(150)}
            val fault=assertFailsWith<StoreFault>{git.blob("private orphan".toByteArray())}
            assertEquals(StoreProblem.RECOVERY_REQUIRED,fault.problem)
        }
        assertTrue(Files.exists(dir.resolve("runtime-active")))
        assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault>{
            GitCommandStore.open(dir,id(1),ports())
        }.problem)
    }
    @Test fun blobCacheCannotBeMutatedThroughAnEarlierRead(){
        val dir=populate(1)
        RuntimeOwner.acquire(dir).use {owner->
            val git=NativeGit(owner);val bytes="immutable".toByteArray();val oid=git.blob(bytes)
            val first=git.readBlob(oid);first[0]=0
            assertContentEquals(bytes,git.readBlob(oid))
            assertEquals(1,git.statistics.blobLoads)
            assertEquals(1,git.statistics.cacheHits)
            assertFailsWith<StoreFault>{git.readBlob(oid,maximum=1)}
        }
    }
    @Test fun blobCacheEvictsRatherThanGrowingBeyondItsLifetimeBudget(){
        val dir=populate(1)
        RuntimeOwner.acquire(dir).use {owner->
            val git=NativeGit(owner)
            val originals=(1..3).map {n->
                val bytes=ByteArray(6*1024*1024){n.toByte()}
                git.blob(bytes).also {assertContentEquals(bytes,git.readBlob(it))}
            }
            assertEquals(3,git.statistics.blobLoads)
            assertEquals(1,git.readBlob(originals.first()).first().toInt())
            assertEquals(4,git.statistics.blobLoads,"The oldest 6 MiB object must have been evicted")
        }
    }
    @Test fun unverifiedRepositoryCannotClaimReadOnlyTimeoutCleanup(){
        val dir=populate(1)
        RuntimeOwner.acquire(dir).use {owner->
            val git=NativeGit(owner,ProcessBounds(millis=100)){Thread.sleep(150)}
            assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault>{git.head()}.problem)
        }
        assertTrue(Files.exists(dir.resolve("runtime-active")))
    }
    @Test fun explicitFencedReadOnlyRecoveryPreservesPublishedBytesAndReopens(){
        val dir=populate(3)
        val ref=dir.resolve("data.git/refs/heads/state")
        val before=Files.readAllBytes(ref)
        val head=GitOid("sha1",before.toString(Charsets.US_ASCII).trim())
        RuntimeOwner.acquire(dir).use {it.unknown()} // Test's own known non-publishing failure.
        val witness=Files.readAllBytes(dir.resolve("runtime-active"))
        var admissions=0
        GitCommandStore.reconcileReadOnlyStartup(dir,id(1),ports(),head,witness){admissions++}
        assertEquals(3,admissions,"Fence is checked outside and throughout the owned validation")
        assertContentEquals(before,Files.readAllBytes(ref))
        assertFalse(Files.exists(dir.resolve("runtime-active")))
        GitCommandStore.open(dir,id(1),ports()).close()
    }
    @Test fun recoveryRefusesMissingFenceChangedWitnessHeadOrUnknownPublication(){
        for(mode in listOf("fence","late-fence","witness","head","publication","owned")){
            val dir=populate(1)
            val ref=dir.resolve("data.git/refs/heads/state");val before=Files.readAllBytes(ref)
            val head=GitOid("sha1",before.toString(Charsets.US_ASCII).trim())
            RuntimeOwner.acquire(dir).use {it.unknown()}
            val marker=dir.resolve("runtime-active");val witness=Files.readAllBytes(marker)
            if(mode=="publication")Files.writeString(dir.resolve("publication-in-flight"),"unknown original publication")
            // Hold the actual exclusion resource, not a simulated lock result.
            val channel=java.nio.channels.FileChannel.open(dir.resolve("owner.lock"),java.nio.file.StandardOpenOption.WRITE)
            val lock=if(mode=="owned")channel.lock() else null
            var admits=0
            try{
                assertFails(mode){
                    GitCommandStore.reconcileReadOnlyStartup(dir,id(1),ports(),
                        if(mode=="head")GitOid("sha1","e".repeat(40)) else head,
                        if(mode=="witness")"different".toByteArray() else witness){
                        admits++
                        check(mode!="fence" && !(mode=="late-fence" && admits==3))
                    }
                }
            }finally{lock?.release();channel.close()}
            assertContentEquals(witness,Files.readAllBytes(marker),mode)
            assertContentEquals(before,Files.readAllBytes(ref),mode)
            if(mode=="publication")assertTrue(Files.exists(dir.resolve("publication-in-flight")))
        }
    }
    @Test fun reconciliationOwnerNeverGrantsMutationWhileOriginalWitnessIsHeld(){
        val dir=populate(1)
        RuntimeOwner.acquire(dir).use {it.unknown()}
        val marker=dir.resolve("runtime-active");val original=Files.readAllBytes(marker)
        RuntimeOwner.acquireReadOnlyReconciliation(dir).use {owner->
            val git=NativeGit(owner);git.verifyRepository();assertNotNull(git.head())
            assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault>{
                git.blob("must not write".toByteArray())
            }.problem)
            assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault>{owner.beginPublication()}.problem)
        }
        assertContentEquals(original,Files.readAllBytes(marker))
    }
}
