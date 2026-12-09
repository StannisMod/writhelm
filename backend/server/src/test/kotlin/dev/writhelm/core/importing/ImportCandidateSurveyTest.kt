// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import kotlin.test.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.condition.EnabledOnOs
import org.junit.jupiter.api.condition.OS

@EnabledOnOs(OS.LINUX)
class ImportCandidateSurveyTest {
    @Test fun `metadata onboarding finds arbitrary nested documentation without reading or initializing Git`() {
        val root=Files.createTempDirectory("writhelm-import-hints-")
        val nested=Files.createDirectories(root.resolve("unusual place/notes"))
        val file=nested.resolve("policy.md")
        val bytes=byteArrayOf(0,1,-1,3);Files.write(file,bytes)
        Files.setPosixFilePermissions(file,emptySet())
        try{
            val access=ImportSourceAccess(root)
            assertFails {access.read("unusual place/notes/policy.md")}
            val hints=importCandidateHints(access)
            assertEquals(listOf("unusual place/notes/policy.md"),hints.paths)
            assertFalse(hints.incomplete)
            assertFalse(Files.exists(root.resolve(".git")))
        }finally{Files.setPosixFilePermissions(file,PosixFilePermissions.fromString("rw-------"))}
        assertContentEquals(bytes,Files.readAllBytes(file))
    }
    @Test fun `bounded discovery reports incomplete instead of claiming complete absence`() {
        val root=Files.createTempDirectory("writhelm-import-hints-bounded-")
        repeat(140){Files.writeString(root.resolve("candidate-$it.md"),"unchanged")}
        val hints=importCandidateHints(ImportSourceAccess(root))
        assertTrue(hints.incomplete)
        assertEquals(128,hints.paths.size)
        assertEquals(140,Files.list(root).use {it.count()})
    }
}
