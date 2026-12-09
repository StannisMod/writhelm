// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.io.TempDir

class ImportSourceAccessTest {
    @TempDir lateinit var root: Path
    @BeforeEach fun requireDescriptorRelativeFileSystem() {
        Files.newDirectoryStream(root).use {
            assumeTrue(it is java.nio.file.SecureDirectoryStream<*>,
                "This adapter requires SecureDirectoryStream; other filesystem adapters remain held")
        }
    }

    @Test fun `enumerates arbitrary doc layouts without requiring Git`() {
        Files.createDirectories(root.resolve("custom/instructions"))
        Files.writeString(root.resolve("custom/instructions/rule.md"), "Правило.\r\n")
        val access = ImportSourceAccess(root)
        assertEquals(listOf(ImportDirectoryEntry("custom", ImportFileKind.DIRECTORY)), access.list())
        assertEquals(listOf(ImportDirectoryEntry("custom/instructions/rule.md", ImportFileKind.FILE)),
            access.list("custom/instructions"))
        assertContentEquals("Правило.\r\n".toByteArray(), access.read("custom/instructions/rule.md").bytes())
        assertFalse(Files.exists(root.resolve(".git")))
    }

    @Test fun `Git internals are not document sources and path escape is rejected`() {
        Files.createDirectories(root.resolve(".git"))
        Files.writeString(root.resolve(".git/config"), "not documentation")
        val access = ImportSourceAccess(root)
        assertTrue(access.list().isEmpty())
        listOf("../outside", "/absolute", ".git/config", "a/../b", "a//b", "a\\b", "C:/file").forEach {
            assertFailsWith<ImportFault> { access.read(it) }
        }
    }

    @Test fun `symlink entries are visible but cannot be read or traversed`() {
        Files.writeString(root.resolve("real.md"), "content")
        Files.createDirectories(root.resolve("real"))
        Files.writeString(root.resolve("real/rule.md"), "content")
        Files.createSymbolicLink(root.resolve("link.md"), Path.of("real.md"))
        Files.createSymbolicLink(root.resolve("link-dir"), Path.of("real"))
        val access = ImportSourceAccess(root)
        assertEquals(ImportFileKind.LINK, access.list().single { it.relativePath == "link.md" }.kind)
        assertFails { access.read("link.md") }
        assertFails { access.read("link-dir/rule.md") }
        assertFails { access.list("link-dir") }
    }

    @Test fun `entry and byte budgets refuse rather than silently truncate`() {
        Files.writeString(root.resolve("a.md"), "12345")
        Files.writeString(root.resolve("b.md"), "abc")
        assertEquals(ImportProblem.LIMIT, assertFailsWith<ImportFault> {
            ImportSourceAccess(root, maxEntries = 1).list()
        }.problem)
        assertEquals(ImportProblem.LIMIT, assertFailsWith<ImportFault> {
            ImportSourceAccess(root, maxBytes = 4).read("a.md")
        }.problem)
    }

    @Test fun `replacement of enrolled root cannot redirect reads`() {
        val enrolled = root.resolve("project")
        Files.createDirectory(enrolled)
        Files.writeString(enrolled.resolve("rule.md"), "original")
        val access = ImportSourceAccess(enrolled)
        Files.move(enrolled, root.resolve("old-project"))
        Files.createDirectory(enrolled)
        Files.writeString(enrolled.resolve("rule.md"), "replacement")
        assertFailsWith<ImportSourceUnavailable> { access.read("rule.md") }
    }

    /** Regression for the measured ZFS/btrfs defect: st_dev is an anonymous per-mount device
     *  number and changes across reboot/remount of the same filesystem. Object identity must
     *  depend only on remount-stable facts, or a cold restart falsely holds exact enrollment. */
    @Test fun `root identity excludes the mount device number`() {
        val project = root.resolve("project")
        Files.createDirectory(project)
        val access = ImportSourceAccess(project)
        val attributes = Files.readAttributes(project, java.nio.file.attribute.BasicFileAttributes::class.java)
        val ino = Files.getAttribute(project, "unix:ino") as Long
        // The exact formula is pinned deliberately: reintroducing the mount-scoped fileKey
        // digest (which embeds st_dev) would break this equality after a device renumbering.
        assertEquals(access.objectIdentity(listOf(attributes.creationTime().toInstant().toString(), "ino=$ino")),
            access.rootIdentity())
        assertEquals(access.rootIdentity(), ImportSourceAccess(project).rootIdentity())
    }

    @Test fun `file path identity excludes the mount device number and tracks object facts`() {
        val project = root.resolve("project")
        Files.createDirectory(project)
        Files.writeString(project.resolve("rule.md"), "content")
        val access = ImportSourceAccess(project)
        val attributes = Files.readAttributes(project.resolve("rule.md"),
            java.nio.file.attribute.BasicFileAttributes::class.java)
        val observed = access.read("rule.md")
        assertEquals(access.objectIdentity(listOf(attributes.creationTime().toInstant().toString(),
            "ino=" + (Files.getAttribute(project.resolve("rule.md"), "unix:ino") as Long))), observed.pathIdentity)
        assertEquals(observed.pathIdentity, ImportSourceAccess(project).read("rule.md").pathIdentity)
        // A different object at the same path (recreated file) must not inherit the identity,
        // including on filesystems whose timestamp granularity cannot distinguish the rewrite.
        Files.delete(project.resolve("rule.md"))
        Files.writeString(project.resolve("rule.md"), "content")
        assertNotEquals(observed.pathIdentity, ImportSourceAccess(project).read("rule.md").pathIdentity)
    }

    @Test fun `unknown fileKey representation holds the adapter instead of guessing identity`() {
        val access = ImportSourceAccess(root)
        assertFailsWith<ImportSourceUnavailable> { access.stableInode("opaque-vendor-filekey") }
    }
}
