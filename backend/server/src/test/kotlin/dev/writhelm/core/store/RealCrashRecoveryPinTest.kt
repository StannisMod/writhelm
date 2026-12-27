// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.store

import dev.writhelm.core.codec.*
import java.io.File
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE
import java.nio.file.StandardOpenOption.READ
import java.nio.file.StandardOpenOption.TRUNCATE_EXISTING
import java.nio.file.StandardOpenOption.WRITE
import java.nio.file.attribute.PosixFilePermissions
import java.util.concurrent.TimeUnit
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import kotlin.test.*

/** Real SIGKILL-level crash inside the publication window: the child initializes the store, then
 * halts the JVM from inside the publication driver (Runtime.halt(137)) either before or after the
 * expected-old ref update. The parent then verifies the PB-01 guarantees against the surviving
 * on-disk state with an independent /usr/bin/git observer. */
object RealCrashChild {
    @JvmStatic fun main(args: Array<String>) {
        val directory=Path.of(args[0]);val mode=args[1];val signal=Path.of(args[2]);val baseline=Path.of(args[3])
        fun synced(file: Path,text: String) {
            FileChannel.open(file,setOf(CREATE,WRITE,TRUNCATE_EXISTING)).use { channel ->
                val buffer=ByteBuffer.wrap(text.toByteArray(Charsets.UTF_8))
                while(buffer.hasRemaining())channel.write(buffer)
                channel.force(true)
            }
            FileChannel.open(file.parent,READ).use { it.force(true) }
        }
        val driver=PublicationDriver { git,h,c ->
            if(mode=="after-ref")git.update(h,c).checked()
            synced(signal,"crash-point:$mode")
            Runtime.getRuntime().halt(137)
            error("unreachable after halt")
        }
        val store=GitCommandStore.initialize(directory,id(1),crashGenesis(),crashPorts(),publication=driver)
        synced(baseline,Files.readString(directory.resolve("data.git/refs/heads/state")).trim())
        store.execute(authCommand(),CommandAccess { _,_->AuthenticatedActor(id(3),id(4)) },CommandEvaluator { _,_,_->
            Evaluation(LogicalOutcome.Rejected("auth","AUTH_TARGET_NOT_FOUND"),emptyList()) })
        error("unreachable after execute")
    }
}

private fun crashPorts()=StorePorts(mapOf("auth" to NamespaceValidator(obj("formatVersion" to num(1),"profileVersion" to num(1))) { },
    "policy" to NamespaceValidator(obj("formatVersion" to num(1))) { }),{ _,_,_,_-> },{ _,_-> })
private fun crashGenesis()=listOf(StoreFile("core/format.json",StrictJson.encode(CoreRecordCodec.header())),
    StoreFile("auth/format.json",StrictJson.encode(obj("formatVersion" to num(1),"profileVersion" to num(1)))),
    StoreFile("policy/format.json",StrictJson.encode(obj("formatVersion" to num(1)))))

/** PB-01 pins with a real process crash: the atomic expected-old ref decides what is published,
 * crash markers fail every ordinary reopen closed, and no state byte moves across the refusals. */
class RealCrashRecoveryPinTest {
    private val markerText="recovery-required unless cleanly closed; no canonical facts\n".toByteArray(Charsets.UTF_8)
    private val genesisPaths=listOf("auth/format.json","commands/format.json","core/format.json",
        "policy/admission.json","policy/format.json","store.json")

    private fun until(seconds: Long,message: ()->String,condition: ()->Boolean) {
        val end=System.nanoTime()+TimeUnit.SECONDS.toNanos(seconds)
        while(System.nanoTime()<end){if(condition())return;Thread.sleep(50)}
        error("crash child condition not reached: ${message()}")
    }

    /** Independent read-only observer; never the store's own code path. */
    private fun git(directory: Path,vararg args: String): String {
        val builder=ProcessBuilder("/usr/bin/git","--git-dir=${directory.resolve("data.git")}",*args)
        builder.environment().clear()
        builder.environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LC_ALL" to "C","GIT_CONFIG_NOSYSTEM" to "1",
            "GIT_CONFIG_GLOBAL" to "/dev/null","GIT_TERMINAL_PROMPT" to "0"))
        val process=builder.start()
        try {
            process.outputStream.close()
            val output=process.inputStream.readNBytes(1 shl 20)
            check(process.waitFor(15,TimeUnit.SECONDS)) {"git observer did not exit for ${args.toList()}"}
            check(process.exitValue()==0) {"git observer failed for ${args.toList()}"}
            return output.toString(Charsets.UTF_8)
        } finally { if(process.isAlive){process.destroyForcibly();process.waitFor(5,TimeUnit.SECONDS)} }
    }

    private fun directoryState(directory: Path): Map<String,ByteArray> {
        val result=LinkedHashMap<String,ByteArray>()
        Files.walk(directory).use { paths -> paths.filter { Files.isRegularFile(it,LinkOption.NOFOLLOW_LINKS) }.sorted()
            .forEach { path -> result[directory.relativize(path).toString()]=Files.readAllBytes(path) } }
        return result
    }

    private fun assertUnchanged(directory: Path,before: Map<String,ByteArray>) {
        val current=directoryState(directory)
        assertEquals(before.keys,current.keys)
        before.forEach { (path,bytes) -> assertContentEquals(bytes,current.getValue(path),"crash state file $path changed") }
    }

    /** Runs the crashing child and returns (storeDirectory, pre-crash head hex, post-crash head hex). */
    private fun crashAndObserve(mode: String): Triple<Path,String,String> {
        val root=Files.createTempDirectory("pb01-$mode-")
        val directory=Files.createTempDirectory(root,"store-",
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
        val signal=root.resolve("signal.txt");val baseline=root.resolve("baseline.txt")
        val log=root.resolve("child.log")
        fun logText()=runCatching { Files.readString(log) }.getOrDefault("")
        val child=ProcessBuilder(Path.of(System.getProperty("java.home"),"bin","java").toString(),"-Xmx128m","-XX:ActiveProcessorCount=2","-cp",
            requireNotNull(System.getProperty("writhelm.test.childClasspath")),RealCrashChild::class.java.name,
            directory.toString(),mode,signal.toString(),baseline.toString())
            .redirectErrorStream(true).redirectOutput(log.toFile()).start()
        try {
            until(30,::logText){Files.exists(signal)}
            assertTrue(child.waitFor(30,TimeUnit.SECONDS), "crash child did not exit; log: ${logText()}")
            assertEquals(137,child.exitValue(),"halt(137) must be the observed exit; log: ${logText()}")
        } finally { if(child.isAlive){child.destroyForcibly();child.waitFor(10,TimeUnit.SECONDS)} }
        return Triple(directory,Files.readString(baseline).trim(),
            Files.readString(directory.resolve("data.git/refs/heads/state")).trim())
    }

    @Test
    @Timeout(90)
    fun realCrashBeforeTheRefKeepsTheHeadAndRefusesEveryOrdinaryReplay() {
        val (directory,baselineHex,headHex)=crashAndObserve("before-ref")
        try {
            // The expected-old ref never moved: nothing was published by the crashed attempt.
            assertEquals(baselineHex,headHex)
            assertEquals(headHex,git(directory,"rev-parse","refs/heads/state").trim())
            assertEquals("1",git(directory,"rev-list","--count","refs/heads/state").trim())
            assertEquals(genesisPaths,git(directory,"ls-tree","-r","--name-only","refs/heads/state").lines().filter { it.isNotBlank() })
            // Fail-closed crash witnesses survive the SIGKILL.
            assertTrue(Files.exists(directory.resolve("runtime-active")))
            assertTrue(Files.exists(directory.resolve("publication-in-flight")))
            assertContentEquals(markerText,Files.readAllBytes(directory.resolve("runtime-active")))
            assertContentEquals(markerText,Files.readAllBytes(directory.resolve("publication-in-flight")))
            // Ordinary open refuses typed, repeatedly, and never modifies the crashed state.
            val before=directoryState(directory)
            assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault> { GitCommandStore.open(directory,id(1),crashPorts()) }.problem)
            assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault> { GitCommandStore.open(directory,id(1),crashPorts()) }.problem)
            assertUnchanged(directory,before)
            assertContentEquals("$headHex\n".toByteArray(Charsets.US_ASCII),
                Files.readAllBytes(directory.resolve("data.git/refs/heads/state")))
            // Positive control: the same fixture opens cleanly when no crash markers exist.
            val control=Files.createTempDirectory(directory.parent,"control-",
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
            GitCommandStore.initialize(control,id(1),crashGenesis(),crashPorts()).use { }
            GitCommandStore.open(control,id(1),crashPorts()).use { }
        } finally { deleteRecursively(directory.parent) }
    }

    @Test
    @Timeout(90)
    fun realCrashAfterTheRefPublishesExactlyOnceAndStillRefusesEveryOrdinaryReplay() {
        val (directory,baselineHex,headHex)=crashAndObserve("after-ref")
        try {
            // The ref advanced exactly once to the crashed candidate, which extends only the pre-crash head.
            assertNotEquals(baselineHex,headHex)
            assertEquals(headHex,git(directory,"rev-parse","refs/heads/state").trim())
            assertEquals("2",git(directory,"rev-list","--count","refs/heads/state").trim())
            assertEquals(listOf(headHex,baselineHex),git(directory,"rev-list","--parents","-n","1","refs/heads/state").trim().split(" "),
                "the published candidate must have exactly the pre-crash head as its single parent")
            val command=authCommand()
            val receiptPath=CommandIdentity(id(3),id(2),command.operation,command.requestKey).path
            assertEquals((genesisPaths+receiptPath).sorted(),
                git(directory,"ls-tree","-r","--name-only","refs/heads/state").lines().filter { it.isNotBlank() },
                "exactly one receipt for exactly this command identity is reachable")
            val expectedReceipt=JournalCodec.encode(Receipt(id(1),CommandIdentity(id(3),id(2),command.operation,command.requestKey),
                command.fingerprintVersion,command.fingerprint,GitOid("sha1",baselineHex),id(4),
                LogicalOutcome.Rejected("auth","AUTH_TARGET_NOT_FOUND"),emptyList()))
            assertEquals(expectedReceipt.toString(Charsets.UTF_8),git(directory,"show","refs/heads/state:$receiptPath"),
                "the published receipt is exactly the deterministic rejection receipt validated against the pre-crash head")
            // The crash still happened inside the publication window: markers and typed refusal.
            assertTrue(Files.exists(directory.resolve("runtime-active")))
            assertTrue(Files.exists(directory.resolve("publication-in-flight")))
            assertContentEquals(markerText,Files.readAllBytes(directory.resolve("runtime-active")))
            assertContentEquals(markerText,Files.readAllBytes(directory.resolve("publication-in-flight")))
            val before=directoryState(directory)
            assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault> { GitCommandStore.open(directory,id(1),crashPorts()) }.problem)
            assertEquals(StoreProblem.RECOVERY_REQUIRED,assertFailsWith<StoreFault> { GitCommandStore.open(directory,id(1),crashPorts()) }.problem)
            assertUnchanged(directory,before)
            assertContentEquals("$headHex\n".toByteArray(Charsets.US_ASCII),
                Files.readAllBytes(directory.resolve("data.git/refs/heads/state")))
            val control=Files.createTempDirectory(directory.parent,"control-",
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
            GitCommandStore.initialize(control,id(1),crashGenesis(),crashPorts()).use { }
            GitCommandStore.open(control,id(1),crashPorts()).use { }
        } finally { deleteRecursively(directory.parent) }
    }

    private fun deleteRecursively(root: Path?) {
        if(root==null||!Files.exists(root))return
        Files.walk(root).use { paths -> paths.sorted(Comparator.reverseOrder()).forEach { path ->
            try{Files.deleteIfExists(path)}catch(_:Exception){}
        } }
    }
}
