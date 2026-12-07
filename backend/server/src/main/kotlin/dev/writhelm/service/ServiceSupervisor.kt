// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

internal enum class SupervisorPhase { IDLE, STARTING, READY, FAILED, STOPPING, CLOSED }
internal class ServicePhaseFault(val code:String):IllegalStateException(code) {
    init{require(code.matches(Regex("[A-Z_]{1,64}")))}
}
internal data class SupervisorStatus(
    val phase:SupervisorPhase,
    val attempt:Long,
    val stage:String,
    val problem:String?,
    val resourcesPending:Boolean,
)

/**
 * Management lifetime is independent of application startup. No process identity or platform
 * recovery inference: [reconcile] must establish the selected adapter's actual resource safety.
 * A refusal keeps management alive; only a positive reconciled close permits retirement.
 */
internal class ServiceSupervisor<T:AutoCloseable>(
    private val startApplication:((String)->Unit)->T,
    private val reconcile:(SupervisorStatus)->Unit,
    private val retain:(SupervisorStatus)->Unit,
    private val executor:ExecutorService=Executors.newSingleThreadExecutor(),
    restoredFailure:Boolean=false,
):AutoCloseable {
    @Volatile private var status=SupervisorStatus(
        if(restoredFailure)SupervisorPhase.FAILED else SupervisorPhase.IDLE,0,
        if(restoredFailure)"recovery-required" else "idle",null,restoredFailure)
    @Volatile private var stopRequested=false
    private var application:T?=null
    private var startOperation:CompletableFuture<SupervisorStatus>?=null
    private var stopOperation:CompletableFuture<SupervisorStatus>?=null

    fun status()=status
    @Synchronized fun start():CompletableFuture<SupervisorStatus> {
        check(stopOperation?.isDone!=false){"Original stop operation is still pending"}
        if(status.phase==SupervisorPhase.STARTING)return checkNotNull(startOperation)
        if(status.phase==SupervisorPhase.READY)return CompletableFuture.completedFuture(status)
        check(status.phase!=SupervisorPhase.CLOSED && status.phase!=SupervisorPhase.STOPPING)
        check(application==null){"Application resources require original-operation reconciliation"}
        stopRequested=false
        val result=CompletableFuture<SupervisorStatus>()
        startOperation=result
        val previous=status
        try{
            transition(SupervisorStatus(SupervisorPhase.STARTING,Math.addExact(previous.attempt,1),"admission",null,previous.resourcesPending))
        }catch(error:Throwable){
            fail(error);result.complete(status);return result
        }
        executor.execute {
            try {
                if(previous.phase==SupervisorPhase.FAILED){
                    reconcile(previous)
                    transition(status.copy(resourcesPending=false))
                }
                if(!stopRequested){
                    transition(status.copy(resourcesPending=true))
                    application=startApplication { stage->
                        require(stage.matches(Regex("[a-z][a-z0-9-]{0,63}")))
                        transition(status.copy(stage=stage))
                    }
                    transition(status.copy(resourcesPending=true))
                    if(!stopRequested)transition(status.copy(phase=SupervisorPhase.READY,stage="ready"))
                }
            }catch(error:Throwable){
                fail(error)
            }finally{
                result.complete(status)
            }
        }
        return result
    }

    @Synchronized fun stop():CompletableFuture<SupervisorStatus> {
        if(status.phase==SupervisorPhase.CLOSED)return CompletableFuture.completedFuture(status)
        stopOperation?.let { if(!it.isDone)return it }
        stopRequested=true
        val result=CompletableFuture<SupervisorStatus>()
        stopOperation=result
        executor.execute {
            try {
                val previous=status
                transition(status.copy(phase=SupervisorPhase.STOPPING,stage="application-stop"))
                application?.close()
                application=null
                // Includes failed-start/native/child/publication reconciliation, not lock absence.
                transition(status.copy(stage="resource-reconciliation"))
                reconcile(previous)
                transition(status.copy(phase=SupervisorPhase.CLOSED,stage="closed",problem=null,resourcesPending=false))
            }catch(error:Throwable){
                fail(error)
            }finally{
                result.complete(status)
            }
        }
        return result
    }

    private fun transition(next:SupervisorStatus){
        retain(next) // Persist before the next effect or claiming READY/CLOSED.
        status=next
    }
    private fun fail(error:Throwable){
        val storageFailure=generateSequence(error){it.cause}.take(16)
            .filterIsInstance<dev.writhelm.core.store.StoreFault>().firstOrNull()
        val failed=status.copy(phase=SupervisorPhase.FAILED,
            problem=when{
                storageFailure!=null -> storageFailure.problem.name
                error is dev.writhelm.core.codec.CodecFault &&
                    error.problem==dev.writhelm.core.codec.CodecProblem.RESOURCE_UNAVAILABLE -> "UNAVAILABLE"
                error is ServicePhaseFault -> error.code
                else -> error.javaClass.simpleName.takeIf {it.matches(Regex("[A-Za-z0-9_]{1,64}"))} ?: "Failure"
            },resourcesPending=application!=null || status.resourcesPending)
        // Even a broken status sink must not kill the independent management lifetime.
        status=failed
        try{retain(failed)}catch(_:Throwable){status=failed.copy(problem="StatusRetentionFailure")}
    }
    override fun close(){
        val closed=stop().get()
        check(closed.phase==SupervisorPhase.CLOSED){"Supervisor still owns unfinished recovery"}
        executor.shutdown()
    }
}
