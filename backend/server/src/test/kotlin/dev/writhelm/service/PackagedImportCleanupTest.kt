// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.channels.FileChannel
import java.nio.file.*
import kotlin.test.*

/** Digest-keyed cleanup bootstrap records (H1-CONTROLLER-STARTUP-REPLAY-001): the packaged helper
 * is content-addressed but its digest is not stable across rebuilds of identical code (the linker
 * writes a fresh ELF build-id), so a fixed "current"-keyed bootstrap record turned every repackage
 * into the «Cleanup installation conflict» explicit-migration hold — measured live 2026-12-24 when
 * a rebuilt package could not re-activate an already-registered controller. The record is keyed by
 * the helper digest: a new package publishes its own record, the legacy fixed-name record stays
 * untouched history, and differing bytes under the SAME digest still refuse (anti-drift). */
class PackagedImportCleanupTest {
    @TempDir lateinit var root:Path

    private fun stack():Triple<PackagedImportCleanup,Path,Path> {
        val installation=root.resolve("installation")
        val source=Files.createDirectory(root.resolve("source"))
        val controllerRoot=Files.createDirectory(root.resolve("controller"))
        return Triple(PackagedImportCleanup(installation),source,controllerRoot)
    }

    private fun helperDigest(installation:Path):String=Files.list(installation.resolve("import-cleanup")).use {stream ->
        stream.map {it.fileName.toString()}.filter {it.matches(Regex("import-cleanup-[0-9a-f]{64}"))}
            .toList().single().removePrefix("import-cleanup-")}

    @Test fun provisionPublishesADigestKeyedRecordAndKeepsALegacyFixedNameRecordAsHistory() {
        val (cleanup,source,controllerRoot)=stack()
        val bootstrap=controllerRoot.resolve("bootstrap")
        Files.createDirectory(bootstrap,java.nio.file.attribute.PosixFilePermissions.asFileAttribute(
            java.nio.file.attribute.PosixFilePermissions.fromString("rwx------")))
        // The retained legacy world: a fixed sha256("current")-keyed record from an older package
        // whose helper digest differs (exactly the 2026-12-24 incident condition).
        val legacyName="import-cleanup-bootstrap-${Digest.of("current".toByteArray()).hex}.json"
        val legacyBytes=StrictJson.encode(obj("formatVersion" to num(1),"profile" to str("linux-cooperative-v1"),
            "helper" to str(root.resolve("old-package/import-cleanup-old").toString()),"helperDigest" to str("1".repeat(64)),
            "recoveryRoot" to str(root.resolve("old-package/import-recovery").toString())))
        val legacy=bootstrap.resolve(legacyName)
        FileChannel.open(legacy,setOf(StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE),
            java.nio.file.attribute.PosixFilePermissions.asFileAttribute(java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"))).use {channel ->
                val buffer=java.nio.ByteBuffer.wrap(legacyBytes);while(buffer.hasRemaining())channel.write(buffer);channel.force(true)}
        val published=assertNotNull(cleanup.provision(source,controllerRoot,root.resolve("resources")))
        assertEquals("import-cleanup-bootstrap-${helperDigest(root.resolve("installation"))}.json",
            published.fileName.toString(),"The bootstrap record is keyed by the packaged helper digest")
        assertContentEquals(legacyBytes,Files.readAllBytes(legacy),"The legacy record stays untouched history")
        val records=Files.list(bootstrap).use {stream ->stream.map {it.fileName.toString()}
            .filter {it.startsWith("import-cleanup-bootstrap-")}.sorted().toList()}
        assertEquals(listOf(legacyName,published.fileName.toString()).sorted(),records,
            "Both the legacy and the digest-keyed record are retained")
    }

    @Test fun repeatedProvisionWithTheSameDigestIsANoOp() {
        val (cleanup,source,controllerRoot)=stack()
        val first=assertNotNull(cleanup.provision(source,controllerRoot,root.resolve("resources")))
        val time=Files.getLastModifiedTime(first)
        val second=assertNotNull(cleanup.provision(source,controllerRoot,root.resolve("resources")))
        assertEquals(first,second)
        assertEquals(time,Files.getLastModifiedTime(first),"Idempotent provisioning must not rewrite the record")
        val records=Files.list(controllerRoot.resolve("bootstrap")).use {stream ->stream.map {it.fileName.toString()}
            .filter {it.startsWith("import-cleanup-bootstrap-")}.toList()}
        assertEquals(listOf(first.fileName.toString()),records)
    }

    @Test fun differingBytesUnderTheSameDigestStillRefuse() {
        val (cleanup,source,controllerRoot)=stack()
        val published=assertNotNull(cleanup.provision(source,controllerRoot,root.resolve("resources")))
        // Same record name, drifted bytes: real drift must stay an explicit migration hold.
        FileChannel.open(published,setOf(StandardOpenOption.WRITE,StandardOpenOption.TRUNCATE_EXISTING)).use {channel ->
            channel.write(java.nio.ByteBuffer.wrap(StrictJson.encode(obj("formatVersion" to num(1)))))}
        val failure=assertFailsWith<IllegalArgumentException> {cleanup.provision(source,controllerRoot,root.resolve("resources"))}
        assertEquals("Cleanup installation conflict",failure.message)
    }
}
