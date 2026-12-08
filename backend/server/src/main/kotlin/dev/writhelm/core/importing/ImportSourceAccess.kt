// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import dev.writhelm.core.knowledge.Digest
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.channels.SeekableByteChannel
import java.nio.file.*
import java.nio.file.attribute.BasicFileAttributeView
import java.nio.file.attribute.BasicFileAttributes

internal enum class ImportFileKind { FILE, DIRECTORY, LINK, UNSUPPORTED }
internal data class ImportDirectoryEntry(val relativePath: String, val kind: ImportFileKind)
internal class ImportObservedFile(val relativePath: String, content: ByteArray, val pathIdentity: Digest) {
    private val retained = content.copyOf()
    val digest = Digest.of(retained)
    fun bytes() = retained.copyOf()
}
internal class ImportSourceUnavailable : RuntimeException("IMPORT_SOURCE_UNAVAILABLE")

/**
 * Descriptor-relative read-only source adapter. Never follows symlinks or invokes Git/shell.
 * SecureDirectoryStream support is required; absence is a held adapter, not an unsafe fallback.
 * This is not a qualified destructive cleanup adapter or a guarantee against arbitrary outside writers.
 */
internal class ImportSourceAccess(private val root: Path, private val maxEntries: Int = 8192,
    private val maxBytes: Int = 1024 * 1024) {
    private val rootKey: Any
    private val rootObjectIdentity: Digest
    init {
        require(root.isAbsolute && root.normalize() == root)
        require(maxEntries in 1..32768 && maxBytes in 1..1024 * 1024)
        if (root.toRealPath() != root) throw ImportSourceUnavailable()
        val attributes = Files.readAttributes(root, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        if (!attributes.isDirectory || attributes.fileKey() == null) throw ImportSourceUnavailable()
        rootKey = attributes.fileKey()
        // Object identity must survive a remount of the same filesystem. st_dev is an anonymous
        // per-mount device number on ZFS/btrfs and changes across reboot/remount, so a
        // (device,inode) pin falsely holds the exact same directory after a cold restart.
        // The stable on-disk object facts are the creation (birth) time and the inode; the
        // mount-scoped fileKey remains only as an intra-run consistency check in at().
        rootObjectIdentity = objectIdentity(listOf(attributes.creationTime().toInstant().toString(),
            "ino=" + stableInode(attributes.fileKey())))
    }
    /** Opaque adapter observation of the held directory object, not a logical owner or a lease. */
    fun rootIdentity(): Digest = at(emptyList()) { rootObjectIdentity }
    /** Inode extracted from the JDK's opaque fileKey. The mount-scoped device number inside the
     *  same string is deliberately discarded (anonymous per-mount on ZFS/btrfs). An unknown
     *  fileKey representation holds the adapter instead of guessing an object identity. */
    internal fun stableInode(fileKey: Any): Long {
        val match = Regex("^\\(dev=[0-9a-f]+,ino=([0-9]+)\\)$").find(fileKey.toString()) ?: throw ImportSourceUnavailable()
        return match.groupValues[1].toLong()
    }
    internal fun objectIdentity(parts: List<String>): Digest =
        Digest.of(("writhelm.import-file-object.v2\u0000" + parts.joinToString("\u0000")).toByteArray(Charsets.UTF_8))
    private fun parts(relative: String, allowRoot: Boolean = false): List<String> {
        if (relative.isEmpty() && allowRoot) return emptyList()
        importRequire(relative.isNotEmpty() && relative.length <= 4096 && !relative.startsWith("/") &&
            relative.none { it.isISOControl() } && !relative.contains('\\') && !relative.contains(':'))
        val parts = relative.split('/')
        importRequire(parts.all { it.isNotEmpty() && it !in setOf(".", "..", ".git") })
        return parts
    }
    private fun <T> at(relativeDirectory: List<String>, block: (SecureDirectoryStream<Path>) -> T): T {
        if (Files.isSymbolicLink(root)) throw ImportSourceUnavailable()
        return Files.newDirectoryStream(root).use { initial ->
            @Suppress("UNCHECKED_CAST")
            val secure = initial as? SecureDirectoryStream<Path> ?: throw ImportSourceUnavailable()
            if (secure.getFileAttributeView(BasicFileAttributeView::class.java).readAttributes().fileKey() != rootKey)
                throw ImportSourceUnavailable()
            fun descend(current: SecureDirectoryStream<Path>, index: Int): T =
                if (index == relativeDirectory.size) block(current)
                else current.newDirectoryStream(Path.of(relativeDirectory[index]), LinkOption.NOFOLLOW_LINKS).use {
                    descend(it, index + 1)
                }
            descend(secure, 0)
        }
    }
    fun list(relativeDirectory: String = ""): List<ImportDirectoryEntry> {
        val components = parts(relativeDirectory, true)
        return at(components) { directory ->
            val entries = ArrayList<ImportDirectoryEntry>()
            directory.forEach { path ->
                val name = path.fileName.toString()
                if (name == ".git") return@forEach
                importRequire(entries.size < maxEntries, ImportProblem.LIMIT)
                // Preserve unsupported names as a held observation rather than silently omitting them.
                val relative = (components + name).joinToString("/")
                val attributes = directory.getFileAttributeView(Path.of(name),
                    BasicFileAttributeView::class.java, LinkOption.NOFOLLOW_LINKS).readAttributes()
                val kind = when {
                    attributes.isSymbolicLink -> ImportFileKind.LINK
                    attributes.isRegularFile -> ImportFileKind.FILE
                    attributes.isDirectory -> ImportFileKind.DIRECTORY
                    else -> ImportFileKind.UNSUPPORTED
                }
                entries.add(ImportDirectoryEntry(relative, kind))
            }
            java.util.List.copyOf(entries.sortedBy { it.relativePath })
        }
    }
    fun read(relativePath: String): ImportObservedFile {
        val components = parts(relativePath)
        return at(components.dropLast(1)) { directory ->
            val name = Path.of(components.last())
            val before = directory.getFileAttributeView(name, BasicFileAttributeView::class.java,
                LinkOption.NOFOLLOW_LINKS).readAttributes()
            importRequire(before.isRegularFile && !before.isSymbolicLink)
            importRequire(before.size() <= maxBytes, ImportProblem.LIMIT)
            directory.newByteChannel(name, setOf(StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS)).use { channel ->
                val bytes = boundedRead(channel)
                val after = directory.getFileAttributeView(name, BasicFileAttributeView::class.java,
                    LinkOption.NOFOLLOW_LINKS).readAttributes()
                importRequire(before.fileKey() != null && before.fileKey() == after.fileKey() &&
                    before.size() == after.size() && before.lastModifiedTime() == after.lastModifiedTime() &&
                    bytes.size.toLong() == after.size(), ImportProblem.SOURCE_CHANGED)
                // Same remount-stable object observation as the root identity: birth time plus
                // inode, never the anonymous per-mount device number.
                ImportObservedFile(relativePath, bytes, objectIdentity(listOf(before.creationTime().toInstant().toString(),
                    "ino=" + stableInode(before.fileKey()!!))))
            }
        }
    }
    private fun boundedRead(channel: SeekableByteChannel): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteBuffer.allocate(8192)
        while (true) {
            buffer.clear()
            val count = channel.read(buffer)
            if (count < 0) break
            importRequire(output.size().toLong() + count <= maxBytes, ImportProblem.LIMIT)
            output.write(buffer.array(), 0, count)
        }
        return output.toByteArray()
    }
}
