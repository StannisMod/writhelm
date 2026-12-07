// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.jupiter.api.Test
import kotlin.test.*

class ServiceSupervisorTest {
    @Test fun wrappedStorageCauseKeepsAvailabilitySeparateFromUnknownEffects(){
        for(problem in listOf(dev.writhelm.core.store.StoreProblem.UNAVAILABLE,dev.writhelm.core.store.StoreProblem.RECOVERY_REQUIRED)){
            val cause=dev.writhelm.core.store.StoreFault(problem)
            val wrapped=dev.writhelm.core.codec.CodecFault(dev.writhelm.core.codec.CodecProblem.RESOURCE_UNAVAILABLE).also {it.initCause(cause)}
            val supervisor=ServiceSupervisor<AutoCloseable>({stage->
                stage("store-open");throw wrapped
            },{},{})
            val status=supervisor.start().get(5,TimeUnit.SECONDS)
            assertEquals(problem.name,status.problem)
            assertEquals("store-open",status.stage)
            supervisor.close()
        }
    }
    @Test fun failedStartupRetainsManagementAndExplicitRetryCanRestoreService(){
        val starts=AtomicInteger();var reconciliations=0;var closes=0
        val records=java.util.Collections.synchronizedList(mutableListOf<SupervisorStatus>())
        val supervisor=ServiceSupervisor<AutoCloseable>({ stage->
            stage("native-start")
            if(starts.incrementAndGet()==1)throw IllegalStateException("not retained as diagnostic text")
            AutoCloseable{closes++}
        },{reconciliations++},{records.add(it)})
        assertEquals(SupervisorPhase.FAILED,supervisor.start().get(5,TimeUnit.SECONDS).phase)
        assertEquals("native-start",supervisor.status().stage)
        assertEquals(SupervisorPhase.READY,supervisor.start().get(5,TimeUnit.SECONDS).phase)
        assertEquals(2L,supervisor.status().attempt)
        assertEquals(1,reconciliations)
        supervisor.close()
        assertEquals(1,closes);assertEquals(2,reconciliations)
        assertEquals(SupervisorPhase.CLOSED,records.last().phase)
    }

    @Test fun controlRemainsReadableDuringStartupAndStopNeverPublishesReady(){
        val entered=CountDownLatch(1);val release=CountDownLatch(1);var closes=0
        val records=java.util.Collections.synchronizedList(mutableListOf<SupervisorStatus>())
        val supervisor=ServiceSupervisor<AutoCloseable>({ stage->
            stage("application-start");entered.countDown();check(release.await(5,TimeUnit.SECONDS))
            AutoCloseable{closes++}
        },{},{records.add(it)})
        val start=supervisor.start()
        assertTrue(entered.await(5,TimeUnit.SECONDS))
        assertSame(start,supervisor.start(),"Repeated start observes the original operation")
        assertEquals(SupervisorPhase.STARTING,supervisor.status().phase)
        val stop=supervisor.stop();release.countDown()
        assertEquals(SupervisorPhase.CLOSED,stop.get(5,TimeUnit.SECONDS).phase)
        assertEquals(1,closes)
        assertFalse(records.any{it.phase==SupervisorPhase.READY})
        supervisor.close()
    }

    @Test fun unresolvedCleanupRetainsResourcesAndCannotStartAConflictingApplication(){
        var closeAllowed=false;var reconciled=false;var starts=0
        val supervisor=ServiceSupervisor<AutoCloseable>({
            starts++;AutoCloseable{check(closeAllowed)}
        },{check(reconciled)},{})
        assertEquals(SupervisorPhase.READY,supervisor.start().get(5,TimeUnit.SECONDS).phase)
        assertEquals(SupervisorPhase.FAILED,supervisor.stop().get(5,TimeUnit.SECONDS).phase)
        assertTrue(supervisor.status().resourcesPending)
        assertFails{supervisor.start()}
        closeAllowed=true;reconciled=true
        assertEquals(SupervisorPhase.CLOSED,supervisor.stop().get(5,TimeUnit.SECONDS).phase)
        assertEquals(1,starts)
        supervisor.close()
    }

    @Test fun aFailedStartCannotTurnMissingReconciliationIntoLaunchPermission(){
        var starts=0;var safe=false
        val supervisor=ServiceSupervisor<AutoCloseable>({
            starts++;throw IllegalStateException("startup refused")
        },{check(safe)},{})
        assertEquals(SupervisorPhase.FAILED,supervisor.start().get(5,TimeUnit.SECONDS).phase)
        assertTrue(supervisor.status().resourcesPending)
        assertEquals(SupervisorPhase.FAILED,supervisor.start().get(5,TimeUnit.SECONDS).phase)
        assertEquals(1,starts)
        safe=true
        supervisor.close()
    }
    @Test fun statusRetentionFailureDoesNotKillManagementOrStartTheApplication(){
        var writable=false;var starts=0
        val supervisor=ServiceSupervisor<AutoCloseable>({
            starts++;AutoCloseable{}
        },{},{if(!writable)throw IllegalStateException("disk unavailable")})
        assertEquals(SupervisorPhase.FAILED,supervisor.start().get(5,TimeUnit.SECONDS).phase)
        assertEquals("StatusRetentionFailure",supervisor.status().problem)
        assertEquals(0,starts)
        writable=true
        assertEquals(SupervisorPhase.READY,supervisor.start().get(5,TimeUnit.SECONDS).phase)
        assertEquals(1,starts)
        supervisor.close()
    }
    @Test fun aKnownStartupRefusalRetainsItsSafeCodeAndExactStage(){
        val supervisor=ServiceSupervisor<AutoCloseable>({stage->
            stage("bootstrap-preparation")
            throw ServicePhaseFault("BOOTSTRAP_REFUSED")
        },{},{})
        val failed=supervisor.start().get(5,TimeUnit.SECONDS)
        assertEquals(SupervisorPhase.FAILED,failed.phase)
        assertEquals("BOOTSTRAP_REFUSED",failed.problem)
        assertEquals("bootstrap-preparation",failed.stage)
        assertTrue(failed.resourcesPending)
        supervisor.close()
    }
    @Test fun aPendingStopCannotBeFollowedByAQueuedConflictingStart(){
        val entered=CountDownLatch(1);val release=CountDownLatch(1);var starts=0
        val supervisor=ServiceSupervisor<AutoCloseable>({
            starts++;AutoCloseable{}
        },{entered.countDown();check(release.await(5,TimeUnit.SECONDS))},{})
        val stop=supervisor.stop()
        assertTrue(entered.await(5,TimeUnit.SECONDS))
        assertFails{supervisor.start()}
        release.countDown()
        assertEquals(SupervisorPhase.CLOSED,stop.get(5,TimeUnit.SECONDS).phase)
        assertEquals(0,starts)
        supervisor.close()
    }
}
