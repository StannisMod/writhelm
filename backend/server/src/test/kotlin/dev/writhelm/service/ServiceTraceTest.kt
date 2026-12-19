// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import java.nio.file.*
import java.nio.file.attribute.PosixFilePermissions
import kotlin.test.*

/** Bounded rolling service trace (H1-PLANNER-REGISTRATION-001 E-g-4, owner directive
 * 2026-12-17): supervisor transitions, stops and RPC refusals become visible in the
 * installation's private/logs, with a strictly bounded volume — one active file plus a fixed
 * number of drop-oldest rotations, a hard total cap, defect deduplication by class plus
 * counter, and DEBUG only behind the explicit start flag. */
class ServiceTraceTest {
    @Test fun traceWritesBoundedInfoLinesIntoPrivateLogsWithOwnerOnlyPermissions(){
        val root=Files.createTempDirectory("service-trace-unit-")
        try{
            val trace=ServiceTrace.open(root)
            trace.info("service","start generation=g")
            trace.transition(SupervisorStatus(SupervisorPhase.READY,1,"ready",null,false))
            val active=root.resolve("private/logs/service-trace.log")
            assertTrue(Files.isRegularFile(active,LinkOption.NOFOLLOW_LINKS))
            val text=Files.readString(active)
            assertTrue(text.contains(" INFO service start generation=g"))
            assertTrue(text.contains(" INFO supervisor phase=READY stage=ready attempt=1"))
            assertEquals("rw-------",PosixFilePermissions.toString(Files.getPosixFilePermissions(active)))
            assertEquals("rwx------",PosixFilePermissions.toString(Files.getPosixFilePermissions(active.parent)))
        }finally{recursivelyDelete(root)}
    }

    @Test fun failedTransitionCarriesTheCauseClassInDefect(){
        val root=Files.createTempDirectory("service-trace-unit-")
        try{
            val trace=ServiceTrace.open(root)
            trace.transition(SupervisorStatus(SupervisorPhase.FAILED,2,"native-start","NATIVE_STOP_REFUSED",true))
            val text=Files.readString(root.resolve("private/logs/service-trace.log"))
            assertTrue(text.contains("DEFECT supervisor defect=NATIVE_STOP_REFUSED phase=FAILED"))
            assertFalse(text.contains("IllegalStateException"),"no stack or message text, fixed codes only")
        }finally{recursivelyDelete(root)}
    }

    @Test fun repeatedDefectsCollapseToClassAndCounter(){
        val root=Files.createTempDirectory("service-trace-unit-")
        try{
            val trace=ServiceTrace.open(root)
            repeat(250){trace.defect("control","CONTROL_REFUSED")}
            trace.defect("control","STORE_UNAVAILABLE")
            val text=Files.readString(root.resolve("private/logs/service-trace.log"))
            val controlLines=text.lines().filter {it.contains("defect=CONTROL_REFUSED")}.count()
            // First occurrence plus every DEFECT_REPEAT_EVERY repeats: 1 + 2 = 3 lines for 250
            // events, never a line per event.
            assertEquals(3,controlLines)
            assertTrue(text.contains("defect=CONTROL_REFUSED repeats=101"))
            assertTrue(text.contains("defect closed repeats=249"))
            assertTrue(text.contains("defect=STORE_UNAVAILABLE"))
        }finally{recursivelyDelete(root)}
    }

    @Test fun rotationDropsOldestAndNeverExceedsTheTotalCap(){
        val root=Files.createTempDirectory("service-trace-unit-")
        try{
            val maxBytes=300L
            val trace=ServiceTrace.open(root,maxBytes=maxBytes,rotations=2)
            var counter=0
            // Each line is ~60-90 bytes; write far beyond 4 capacity windows.
            repeat(200){trace.info("bench","event-${counter++} padded-0123456789abcdef0123456789abcdef")}
            val logs=root.resolve("private/logs")
            val files=Files.list(logs).use {it.filter {path->path.fileName.toString().startsWith("service-trace")}.toList()}
            assertEquals(3,files.size,"one active file plus exactly two rotations; actual=${files.map {it.fileName.toString()}} sizes=${files.map {Files.size(it)}}")
            val total=files.sumOf {Files.size(it)}
            // Hard cap: (rotations+1)*maxBytes plus the rotation headroom of one line budget.
            assertTrue(total<=(2+1)*maxBytes+200,"total volume $total stays inside the hard cap")
            val active=Files.readString(logs.resolve("service-trace.log"))
            assertTrue(active.contains("event-199"),"the freshest events survive in the active file")
            val oldest=Files.readString(logs.resolve("service-trace.log.2"))
            assertFalse(oldest.contains("event-0"),"drop-oldest rotation removed the earliest events")
            assertFalse(oldest.contains("event-199"),"rotations hold only older windows")
        }finally{recursivelyDelete(root)}
    }

    @Test fun debugLinesRequireTheExplicitStartFlag(){
        val root=Files.createTempDirectory("service-trace-unit-")
        try{
            val quiet=ServiceTrace.open(root)
            quiet.debug("bench","quiet-debug")
            val limited=ServiceTrace.open(root,debug=true)
            limited.debug("bench","loud-debug")
            val text=Files.readString(root.resolve("private/logs/service-trace.log"))
            assertFalse(text.contains("quiet-debug"))
            assertTrue(text.contains(" DEBUG bench loud-debug"))
        }finally{recursivelyDelete(root)}
    }

    @Test fun detailIsTruncatedToTheFixedLineBudget(){
        val root=Files.createTempDirectory("service-trace-unit-")
        try{
            val trace=ServiceTrace.open(root)
            trace.info("bench","x".repeat(5000))
            val line=Files.readString(root.resolve("private/logs/service-trace.log")).trim()
            assertTrue(line.endsWith("…"))
            assertTrue(line.toByteArray().size<600,"a single line never exceeds the line budget")
        }finally{recursivelyDelete(root)}
    }

    /** E-g-4b (2026-12-19): the live stand regeneration measured that Files.createDirectories
     * applied the default umask to the intermediate private/ level (775), and the supervisor's
     * later LinuxConnectedCustody refused to repair the existing non-conforming directory —
     * profile-validation failed with IllegalArgumentException and the service never started.
     * The trace must pre-create EVERY level at the owner-only custody mode so the custody
     * accepts it unchanged; this test runs the real custody constructor against the
     * trace-prepared tree, the exact interaction the admission-failing tests never reached. */
    @Test fun traceDirectoriesSatisfyTheInstallationCustodyConvention(){
        val root=Files.createTempDirectory("service-trace-unit-")
        try{
            val trace=ServiceTrace.open(root)
            trace.info("service","start generation=g")
            assertEquals("rwx------",PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("private"))),
                "the intermediate private/ level is created owner-only, not umask-loose")
            assertEquals("rwx------",PosixFilePermissions.toString(Files.getPosixFilePermissions(root.resolve("private/logs"))))
            // The supervisor's own custody initialization must accept the pre-created tree.
            dev.writhelm.core.app.LinuxConnectedCustody(root.resolve("private"))
            dev.writhelm.core.app.LinuxConnectedCustody(root.resolve("private/logs"))
            assertTrue(Files.isRegularFile(root.resolve("private/logs/service-trace.log"),LinkOption.NOFOLLOW_LINKS),
                "the trace keeps writing after custody acceptance")
        }finally{recursivelyDelete(root)}
    }

    private fun recursivelyDelete(root:Path){
        if(Files.exists(root))Files.walk(root).use {paths->paths.toList().sortedByDescending {it.toString()}.forEach {Files.deleteIfExists(it)}}
    }
}
