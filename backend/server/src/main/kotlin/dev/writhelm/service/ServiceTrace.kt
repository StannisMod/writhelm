// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import java.nio.channels.FileChannel
import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import java.time.ZonedDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * Bounded rolling file trace of the managed service lifetime
 * (H1-PLANNER-REGISTRATION-001 E-g-4, owner directive 2026-12-17). The 14:06 reboot measured
 * service death and stops as invisible: SLF4J is a no-op in this build, so the only surviving
 * evidence was the lifecycle custody. This trace writes one bounded line per management event —
 * supervisor transitions, stops and management RPC refusals — into the installation's
 * private/logs (never /tmp), with owner-only permissions.
 *
 * The volume is strictly bounded (the directive: "он должен быть ограничен"): one active file
 * of at most [maxBytes] (~5 MiB) plus exactly [rotations] rotated files (3 by default), a hard
 * total cap of (rotations+1)*maxBytes (20 MiB at the defaults), drop-oldest rotation — never
 * unbounded growth, no unbounded in-memory buffer. Repeated identical defects collapse to the
 * defect class plus a counter (the count is published every [DEFECT_REPEAT_EVERY] repeats and
 * on class change), never a repeated stack; details are truncated to a fixed line budget and
 * carry no credential-bearing payloads (fixed codes and lifecycle facts only).
 *
 * Levels: INFO by default (transitions, stops, RPC refusals); DEBUG only when the process was
 * started with the explicit --trace-debug flag. A trace failure must never kill the managed
 * lifetime: every write is best-effort and silently gives up when the sink is broken.
 */
internal class ServiceTrace private constructor(
    private val active:Path,
    private val rotations:Int,
    private val maxBytes:Long,
    private val debugEnabled:Boolean,
){
    private val lock=Any()
    private var activeBytes:Long=initialSize(active)
    private var defectCode:String?=null
    private var defectRepeats:Long=0

    fun info(kind:String,detail:String)=write("INFO",kind,detail)
    fun debug(kind:String,detail:String){ if(debugEnabled)write("DEBUG",kind,detail) }

    /** A repeated defect keeps its class and a counter instead of a fresh line per event. */
    fun defect(kind:String,code:String){
        synchronized(lock){
            val previous=defectCode
            if(previous==code){
                defectRepeats++
                if(defectRepeats%DEFECT_REPEAT_EVERY!=0L)return
            }else{
                if(previous!=null&&defectRepeats>0)
                    writeLocked("INFO",previous,"defect closed repeats=$defectRepeats")
                defectCode=code;defectRepeats=0
            }
            writeLocked("DEFECT",kind,"defect=$code repeats=${defectRepeats+1}")
        }
    }

    /** A supervisor transition is the core INFO event: phase, stage, attempt and — on FAILED —
     * the cause class in defect=. */
    fun transition(status:SupervisorStatus){
        val detail=buildString{
            append("phase=").append(status.phase.name)
            append(" stage=").append(status.stage)
            append(" attempt=").append(status.attempt)
            append(" resourcesPending=").append(status.resourcesPending)
            status.problem?.let {append(" defect=").append(it)}
        }
        if(status.phase==SupervisorPhase.FAILED&&status.problem!=null)
            synchronized(lock){writeLocked("DEFECT","supervisor","defect=${status.problem} phase=FAILED stage=${status.stage} attempt=${status.attempt}")}
        else info("supervisor",detail)
    }

    private fun write(level:String,kind:String,detail:String){
        synchronized(lock){writeLocked(level,kind,detail)}
    }

    private fun writeLocked(level:String,kind:String,detail:String){
        try{
            if(activeBytes>maxBytes)rotateLocked()
            val bounded=detail.toByteArray(Charsets.UTF_8).let {bytes->
                if(bytes.size<=DETAIL_BUDGET)detail
                else String(bytes,0,DETAIL_BUDGET,Charsets.UTF_8)+"…"
            }
            val line="${TIMESTAMP.format(ZonedDateTime.now(ZoneOffset.UTC))} $level $kind $bounded\n"
            if(!Files.exists(active,LinkOption.NOFOLLOW_LINKS)){
                FileChannel.open(active,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
                    PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use{it.close()}
            }
            Files.write(active,line.toByteArray(Charsets.UTF_8),StandardOpenOption.WRITE,StandardOpenOption.APPEND)
            activeBytes+=line.toByteArray(Charsets.UTF_8).size
        }catch(_:Throwable){
            // A broken sink never kills the independent management lifetime; the lifecycle
            // custody remains the durable witness.
        }
    }

    /** Drop-oldest rotation: the oldest rotation (.K) is deleted, the remaining rotations shift
     * up by one, the active file becomes rotation 1 and a fresh active file starts on the next
     * write. The total volume never exceeds (rotations+1)*maxBytes plus one line budget. */
    private fun rotateLocked(){
        try{
            LinuxServiceResourceGuard.withLock(active.parent){
                val oldest=active.resolveSibling("$NAME_PREFIX.$rotations")
                if(Files.exists(oldest,LinkOption.NOFOLLOW_LINKS))Files.delete(oldest)
                for(index in rotations-1 downTo 1){
                    val from=active.resolveSibling("$NAME_PREFIX.$index")
                    val to=active.resolveSibling("$NAME_PREFIX.${index+1}")
                    if(Files.exists(from,LinkOption.NOFOLLOW_LINKS))
                        Files.move(from,to,StandardCopyOption.ATOMIC_MOVE)
                }
                if(Files.exists(active,LinkOption.NOFOLLOW_LINKS))
                    Files.move(active,active.resolveSibling("$NAME_PREFIX.1"),StandardCopyOption.ATOMIC_MOVE)
                activeBytes=0
            }
        }catch(_:Throwable){}
    }

    companion object{
        const val NAME_PREFIX="service-trace.log"
        const val DEFAULT_MAX_BYTES:Long=5L*1024*1024
        const val DEFAULT_ROTATIONS=3
        const val DEFECT_REPEAT_EVERY=100L
        private const val DETAIL_BUDGET=400
        private val TIMESTAMP=DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

        private fun initialSize(file:Path):Long=
            try{if(Files.exists(file,LinkOption.NOFOLLOW_LINKS))Files.size(file)else 0L}catch(_:Throwable){0L}

        /** Opens (or attaches to) the installation's trace. The directory is owner-only. */
        fun open(root:Path,debug:Boolean=false,maxBytes:Long=DEFAULT_MAX_BYTES,
            rotations:Int=DEFAULT_ROTATIONS):ServiceTrace{
            require(maxBytes>0&&rotations>0)
            // E-g-4b (2026-12-19, found by the live stand regeneration): every directory level the
            // trace pre-creates must carry the installation's owner-only custody mode at CREATION
            // time — Files.createDirectories applies the default umask to intermediate levels
            // (private/ landed at 775 on the regenerated stand), and the supervisor's later
            // LinuxConnectedCustody refuses to repair an existing non-conforming directory, so a
            // umask-loose private/ blocked profile-validation and the whole service start. Each
            // level is created with the explicit rwx------ attribute, exactly like the custody
            // itself; existing levels are never chmod-repaired (the custody's own rule).
            var current=root
            for(part in listOf("private","logs")){
                current=current.resolve(part)
                if(!Files.exists(current,LinkOption.NOFOLLOW_LINKS))
                    try{Files.createDirectory(current,PosixFilePermissions.asFileAttribute(
                        PosixFilePermissions.fromString("rwx------")))}
                    // H1-RECOVERY-OWNERSHIP-ONE-OFF-001 (2026-12-31, measured on two retained
                    // failures): a concurrent launch — recovery racing a normal start, or two
                    // recoveries — can create this level between the exists-check and the mkdir;
                    // the loser must adopt the winner's level (created by this same code with the
                    // same explicit owner-only attribute) instead of dying and killing the whole
                    // management lifetime, which the trace contract forbids. Only a real
                    // directory is adoptable; a file or symlink at the path is a genuine
                    // installation defect and still refuses. No chmod repair, ever.
                    catch(error:FileAlreadyExistsException){
                        if(!Files.isDirectory(current,LinkOption.NOFOLLOW_LINKS))throw error
                    }
            }
            return ServiceTrace(current.resolve(NAME_PREFIX),rotations,maxBytes,debug)
        }
    }
}
