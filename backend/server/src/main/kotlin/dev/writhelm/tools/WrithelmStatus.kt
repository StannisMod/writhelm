// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.tools

import dev.writhelm.core.codec.*
import dev.writhelm.core.store.LinuxSystemGit
import java.io.PrintStream
import java.nio.file.*
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Owner-facing read-only handle over one Writhelm primary root (H1-PLANNER-REGISTRATION-001
 * substage C). It answers from stored artifacts only: state-commit history of the bare git store,
 * chat/controller bindings, bootstrap presence, registered serves and control-plane directory
 * counts. It never creates, modifies or deletes a file, starts no server and touches no network.
 * The store's NativeGit adapter is deliberately NOT used here: its RuntimeOwner writes admission
 * markers, so reads go through a bounded read-only `git log`/`rev-list --count` invocation that
 * mirrors the repository's Git execution shape (observed executable, cleared environment, no
 * shell, hooks, config or credential inheritance). Bootstrap and credential bodies are never
 * opened, so only names, sizes, identifiers and paths can reach the output. Absence of every
 * piece is tolerated and reported, never repaired. */
object WrithelmStatus {
    private const val usage="usage: writhelm-status <root> [status|list]"

    @JvmStatic fun main(args: Array<String>) { kotlin.system.exitProcess(run(System.out,System.err,args)) }

    /** Exit codes: 0 report produced, 2 refused arguments or primary root, 3 observation held. */
    internal fun run(out: PrintStream,err: PrintStream,args: Array<String>): Int {
        val parsed=parseArguments(args)
        if(parsed==null) { err.println(usage); return 2 }
        val root=parsed.first
        if(!Files.isDirectory(root,LinkOption.NOFOLLOW_LINKS)) {
            err.println("Writhelm primary root not found or not a directory: $root")
            return 2
        }
        return try {
            val facts=observe(root)
            out.print(if(parsed.second=="status")statusText(facts) else listText(facts))
            0
        } catch(_: Exception) {
            err.println("Writhelm status held: primary root observation failed without modifying it")
            3
        }
    }

    /** First CLI argument is the absolute primary root; an optional second argument selects the
     * report mode and defaults to status. Every other shape is a usage refusal. */
    internal fun parseArguments(args: Array<String>): Pair<Path,String>? {
        if(args.isEmpty() || args.size>2)return null
        val root=Path.of(args[0])
        if(!root.isAbsolute)return null
        val mode=if(args.size==2)args[1] else "status"
        if(mode !in setOf("status","list"))return null
        return root to mode
    }

    private val directoryNames=listOf("approval-delivery","controllers","imports","owner-orders",
        "session-creations","planner-incidents","review-display")

    internal fun observe(root: Path): RootObservation=RootObservation(root,observeStore(root),observeBindings(root),
        observeBootstrap(root),observeServes(root),directoryNames.map { name -> name to countEntries(root.resolve(name)) })

    /** Presence of the bare store repository plus its state history. A present repository whose
     * history cannot be read is still reported as present; the reason is carried, never guessed. */
    private fun observeStore(root: Path): StoreObservation {
        val repository=root.resolve("instance/store/data.git")
        if(!Files.isDirectory(repository,LinkOption.NOFOLLOW_LINKS))return StoreObservation(null,null,emptyList(),null)
        return try { readStore(repository) } catch(_: Exception) { StoreObservation(repository,null,emptyList(),"state history unreadable") }
    }

    /** Plain read-only `git log`/`rev-list --count` over the state branch. Output and lifetime
     * are bounded exactly like the repository's other Git invocations; stderr is discarded so no
     * repository text beyond the requested lines can reach the report. */
    private fun readStore(repository: Path): StoreObservation {
        if(System.getProperty("os.name")!="Linux")return StoreObservation(repository,null,emptyList(),"state history requires the Linux git adapter")
        val executable=try { LinuxSystemGit.defaultExecutable().also { LinuxSystemGit.observe(it,LinuxSystemGit.Profile.STORE) } }
            catch(_: Exception) { return StoreObservation(repository,null,emptyList(),"git adapter unavailable") }
        fun git(vararg arguments: String): Pair<Int,String>? {
            val argv=listOf(executable.toString(),"--no-replace-objects","-c","core.hooksPath=/dev/null","-c","gc.auto=0",
                "-c","maintenance.auto=false","-c","protocol.allow=never","--git-dir=$repository")+arguments.toList()
            val process=try {
                ProcessBuilder(argv).redirectError(ProcessBuilder.Redirect.DISCARD).also { builder ->
                    builder.environment().clear()
                    builder.environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LANG" to "C","LC_ALL" to "C",
                        "GIT_CONFIG_NOSYSTEM" to "1","GIT_CONFIG_GLOBAL" to "/dev/null","GIT_NO_REPLACE_OBJECTS" to "1",
                        "GIT_TERMINAL_PROMPT" to "0"))
                }.start()
            } catch(_: Exception) { return null }
            try {
                process.outputStream.close()
                val output=process.inputStream.readNBytes(65537)
                if(output.size>65536 || !process.waitFor(15,TimeUnit.SECONDS))return null
                return process.exitValue() to output.toString(Charsets.UTF_8)
            } finally {
                if(process.isAlive) { process.destroy(); if(!process.waitFor(2,TimeUnit.SECONDS))process.destroyForcibly() }
            }
        }
        val counted=git("rev-list","--count","refs/heads/state")
        val logged=git("log","-n","10","--format=%h %ci","refs/heads/state")
        if(counted==null || logged==null)return StoreObservation(repository,null,emptyList(),"git invocation unavailable")
        if(counted.first!=0 || logged.first!=0)return StoreObservation(repository,0,emptyList(),"state branch has no readable commits")
        val commits=counted.second.trim().toIntOrNull()
            ?: return StoreObservation(repository,null,emptyList(),"state history unreadable")
        val history=logged.second.lines().map { it.trim() }.filter { it.isNotEmpty() }
        return StoreObservation(repository,commits,history,null)
    }

    /** Each approval-client slot holds one chat/controller binding record written by enrollment.
     * Records that are unparsable or foreign to the closed binding contract are skipped silently
     * and counted; nothing is repaired or listed per skipped slot. */
    private fun observeBindings(root: Path): BindingObservation {
        val clients=root.resolve("enrollment/approval-clients")
        val records=ArrayList<BindingRecord>()
        var skipped=0
        if(!Files.isDirectory(clients,LinkOption.NOFOLLOW_LINKS))return BindingObservation(records,0)
        val slots=try {
            Files.newDirectoryStream(clients).use { stream ->
                stream.filter { Files.isDirectory(it,LinkOption.NOFOLLOW_LINKS) }
                    .map { it.fileName.toString() }.sorted()
            }
        } catch(_: Exception) { return BindingObservation(records,0) }
        for(name in slots.take(1024)) {
            val file=clients.resolve(name).resolve("binding.json")
            val record=try {
                require(Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS))
                require(Files.size(file) in 1..16384)
                val decoded=StrictJson.decode(Files.readAllBytes(file),
                    JsonLimits(bytes=16384,stringBytes=4096,nameBytes=64,depth=8,collection=16,tokens=256))
                val f=decoded.fields("formatVersion","storeId","projectId","sessionId","directory","projectRoot","controllerId")
                version(f.getValue("formatVersion"))
                uuid(f.getValue("storeId"))
                val project=uuid(f.getValue("projectId"))
                uuid(f.getValue("controllerId"))
                // Enrollment session/path shapes; record content must not forge report lines.
                val sessionId=f.getValue("sessionId").string()
                require(sessionId.matches(Regex("ses_[A-Za-z0-9_-]{1,240}")))
                fun location(value: String): String {
                    require(value.none { it.code<0x20 } && Path.of(value).isAbsolute)
                    return value
                }
                BindingRecord(name,sessionId,location(f.getValue("directory").string()),
                    location(f.getValue("projectRoot").string()),project)
            } catch(_: Exception) { null }
            if(record==null)skipped++ else records.add(record)
        }
        return BindingObservation(records,skipped)
    }

    /** Bootstrap file names and sizes only. Bodies contain proofs and tokens and are never
     * opened by this handle, so their bytes cannot reach the report. */
    private fun observeBootstrap(root: Path): List<Pair<String,Long>> {
        val directory=root.resolve("bootstrap")
        if(!Files.isDirectory(directory,LinkOption.NOFOLLOW_LINKS))return emptyList()
        return try {
            Files.newDirectoryStream(directory).use { stream ->
                stream.filter { Files.isRegularFile(it,LinkOption.NOFOLLOW_LINKS) }
                    .map { it.fileName.toString() to Files.size(it) }
                    .sortedBy { it.first }.take(512)
            }
        } catch(_: Exception) { emptyList() }
    }

    /** Future registration surface (substage A1): counted only. Registered serves are flat
     * custody records `<root>/registered-serves/<sha256hex>.serve`; they hold serve credentials
     * and are never opened, so only file names and sizes reach the report. */
    private fun observeServes(root: Path): List<Pair<String,Long>> {
        val directory=root.resolve("registered-serves")
        if(!Files.isDirectory(directory,LinkOption.NOFOLLOW_LINKS))return emptyList()
        return try {
            Files.newDirectoryStream(directory).use { stream ->
                stream.filter { file -> Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) && file.fileName.toString().endsWith(".serve") }
                    .map { it.fileName.toString() to Files.size(it) }
                    .sortedBy { it.first }.take(512)
            }
        } catch(_: Exception) { emptyList() }
    }

    /** Presence counts only; entries are never opened or followed. The cap reports saturation
     * instead of silently truncating. */
    private fun countEntries(directory: Path): Int {
        if(!Files.isDirectory(directory,LinkOption.NOFOLLOW_LINKS))return 0
        return try {
            Files.newDirectoryStream(directory).use { stream ->
                var count=0
                for(entry in stream) { if(++count>=65536)break }
                count
            }
        } catch(_: Exception) { 0 }
    }

    /** One-screen summary: counts plus the store's last state commit. */
    internal fun statusText(facts: RootObservation): String=buildString {
        appendLine("root: ${facts.root}")
        appendLine(storeSummary(facts.store))
        val projects=facts.bindings.records.map { it.projectId }.distinct().size
        appendLine("bindings: ${facts.bindings.records.size} (skipped ${facts.bindings.skipped}), projects: $projects")
        appendLine("bootstrap files: ${facts.bootstrap.size}")
        appendLine("registered serves: ${facts.serves.size}")
        appendLine(facts.directories.joinToString(", ") { "${it.first}: ${entryCount(it.second)}" })
    }

    /** Detailed listing: state history, every valid binding, bootstrap inventory, serves and
     * directory counts. Identifiers and paths only; no record body is ever reproduced. */
    internal fun listText(facts: RootObservation): String=buildString {
        appendLine("root: ${facts.root}")
        if(facts.store.repository==null)appendLine("store: absent")
        else {
            appendLine("store: ${facts.store.repository}")
            appendLine("  commits: ${facts.store.commits ?: "unknown"}")
            if(facts.store.history.isNotEmpty()) {
                appendLine("  last state commits (up to 10):")
                facts.store.history.forEach { appendLine("    $it") }
            } else appendLine("  ${facts.store.problem ?: "no state commits"}")
        }
        appendLine("bindings: ${facts.bindings.records.size} (skipped ${facts.bindings.skipped})")
        if(facts.bindings.records.isEmpty())appendLine("  none")
        facts.bindings.records.forEach { record ->
            appendLine("  binding ${record.slot}:")
            appendLine("    session: ${record.sessionId.take(20)}")
            appendLine("    directory: ${record.directory}")
            appendLine("    projectRoot: ${record.projectRoot}")
            appendLine("    projectId: ${record.projectId}")
        }
        appendLine("bootstrap files: ${facts.bootstrap.size}")
        if(facts.bootstrap.isEmpty())appendLine("  none")
        facts.bootstrap.forEach { (name,size) -> appendLine("  $name: $size bytes") }
        appendLine("registered serves: ${facts.serves.size}")
        if(facts.serves.isEmpty())appendLine("  none")
        facts.serves.forEach { (name,size) -> appendLine("  serve $name: $size bytes") }
        appendLine("directories:")
        facts.directories.forEach { (name,count) -> appendLine("  $name: ${entryCount(count)}") }
    }

    private fun storeSummary(store: StoreObservation): String=when {
        store.repository==null -> "store: absent"
        store.problem!=null -> "store: present, ${store.commits ?: "unknown"} commits (${store.problem})"
        store.history.isEmpty() -> "store: present, ${store.commits} commits"
        else -> "store: present, ${store.commits} commits, last ${store.history.first()}"
    }

    private fun entryCount(count: Int)=if(count>=65536)"65536+" else "$count"
}

/** Observed primary-root facts. Every field tolerates absence; none of this is mutable state. */
internal data class StoreObservation(val repository: Path?,val commits: Int?,val history: List<String>,val problem: String?)
internal data class BindingRecord(val slot: String,val sessionId: String,val directory: String,
    val projectRoot: String,val projectId: UUID)
internal data class BindingObservation(val records: List<BindingRecord>,val skipped: Int)
internal data class RootObservation(val root: Path,val store: StoreObservation,val bindings: BindingObservation,
    val bootstrap: List<Pair<String,Long>>,val serves: List<Pair<String,Long>>,val directories: List<Pair<String,Int>>)
