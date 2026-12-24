// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.codec.*
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermission
import java.nio.file.attribute.PosixFilePermissions
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/** Bounded UTC timestamp of observability records; never a domain, safety or authority fact. */
internal object UtcStamp {
    private val FORMAT=DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
    fun now():String=FORMAT.format(Instant.now())
    fun format(instant:Instant):String=FORMAT.format(instant)
}

/** Atomic staged replacement inside an owner-only custody directory: the staged sibling is
 * created with [permissions], fully written and forced, then atomically renamed over [file]
 * (readers observe either the complete old or the complete new bytes) and the directory entry
 * is forced. A failed move removes only the staged sibling; [file] is never partially replaced. */
internal fun atomicReplace(file:Path,bytes:ByteArray,
    permissions:Set<PosixFilePermission> =PosixFilePermissions.fromString("rw-------")){
    val incoming=file.resolveSibling(".${file.fileName}.${UUID.randomUUID()}.incoming")
    FileChannel.open(incoming,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
        PosixFilePermissions.asFileAttribute(permissions)).use {channel->
        val buffer=ByteBuffer.wrap(bytes);while(buffer.hasRemaining())channel.write(buffer);channel.force(true)
    }
    try{Files.move(incoming,file,StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING)}
    catch(error:Throwable){Files.deleteIfExists(incoming);throw error}
    FileChannel.open(file.parent,StandardOpenOption.READ).use {it.force(true)}
}

/**
 * Owner-approved observability heartbeat (H1-SERVICE-OBSERVABILITY-001, design approved
 * 2026-12-24): one bounded atomic record every [intervalMillis] in the installation lifecycle
 * directory, so an ungracefully killed service leaves its last beat, status and trace on disk.
 *
 * OBSERVABILITY ONLY: a beat is never a safety/authority proof and never triggers recovery
 * (RUN-02/04/07 semantics unchanged); the «dead after 3 missed beats» rule belongs to observers
 * — the service itself never declares itself dead. A broken sink must not kill the independent
 * management lifetime: every beat is best-effort, reports failure through [onDefect] and
 * continues with the next scheduled beat.
 */
internal class ServiceHeartbeat(
    private val directory:Path,
    private val generation:String,
    private val status:()->SupervisorStatus,
    private val intervalMillis:Long=INTERVAL_MILLIS,
    private val onDefect:(String)->Unit={},
):AutoCloseable{
    private val file=directory.resolve(FILE_NAME)
    private val sequence=java.util.concurrent.atomic.AtomicLong()
    private val executor:ScheduledExecutorService=Executors.newSingleThreadScheduledExecutor {runnable->
        Thread(runnable,"writhelm-service-heartbeat").apply {isDaemon=true}
    }
    init{beat()} // A fresh service publishes its first beat before any application/native effect.

    fun start(){executor.scheduleAtFixedRate(::beat,intervalMillis,intervalMillis,TimeUnit.MILLISECONDS)}

    /** One beat; false (reported, never thrown) when the sink refuses. */
    fun beat():Boolean=try{
        val current=status()
        atomicReplace(file,StrictJson.encode(obj("formatVersion" to num(1),"time" to str(UtcStamp.now()),
            "seq" to JNumber(sequence.incrementAndGet()),"generation" to str(generation),
            "phase" to str(current.phase.name),"attempt" to JNumber(current.attempt),"stage" to str(current.stage),
            "problem" to (current.problem?.let(::str)?:JNull),"resourcesPending" to JBoolean(current.resourcesPending))))
        true
    }catch(_:Throwable){onDefect("HEARTBEAT_WRITE_FAILED");false}

    override fun close(){
        executor.shutdown()
        try{if(!executor.awaitTermination(2,TimeUnit.SECONDS))executor.shutdownNow()}
        catch(_:InterruptedException){Thread.currentThread().interrupt();executor.shutdownNow()}
    }

    companion object{
        const val INTERVAL_MILLIS=5000L
        const val FILE_NAME="heartbeat.json"
    }
}
