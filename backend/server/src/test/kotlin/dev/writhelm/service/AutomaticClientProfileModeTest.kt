// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import java.nio.file.Path
import org.junit.jupiter.api.Test
import kotlin.test.*

/** Unit pins of the opt-in control-plane-only installation mode (H1-PLANNER-REGISTRATION-001 A5):
 * the profile-custody record's closed shape, the byte-identity of default records, and the
 * reader's mode selection. No process, socket, native CLI or store is involved. */
class AutomaticClientProfileModeTest {
    private fun profile(controlPlaneOnly:Boolean)=LinuxAutomaticClientProfile(Path.of("/synthetic/client"),
        Path.of("/synthetic/plugin"),Path.of("/synthetic/node"),Digest.parse("1".repeat(64)),
        Path.of("/synthetic/cli"),Digest.parse("2".repeat(64)),Path.of("/synthetic/git"),
        Digest.parse("3".repeat(64)),emptyMap(),controlPlaneOnly)

    @Test fun defaultRecordKeepsTheExactLegacyShapeAndBytes(){
        val bytes=AutomaticTestClientInstall.installProfileRecord(profile(false))
        val legacy=StrictJson.encode(obj("formatVersion" to num(1),"root" to str("/synthetic/client"),"plugin" to str("/synthetic/plugin"),
            "node" to obj("path" to str("/synthetic/node"),"sha256" to digest(Digest.parse("1".repeat(64)))),
            "cli" to obj("path" to str("/synthetic/cli"),"sha256" to digest(Digest.parse("2".repeat(64)))),
            "git" to obj("path" to str("/synthetic/git"),"sha256" to digest(Digest.parse("3".repeat(64))))))
        assertContentEquals(legacy,bytes,"A default installation must retain the exact legacy record bytes")
        assertEquals(false,automaticClientProfileMode(StrictJson.decode(bytes)))
    }

    @Test fun optedInRecordAppendsTheModeFieldAndRoundTrips(){
        val bytes=AutomaticTestClientInstall.installProfileRecord(profile(true))
        val record=assertIs<JObject>(StrictJson.decode(bytes))
        assertEquals(setOf("formatVersion","root","plugin","node","cli","git","controlPlaneOnly"),record.entries.keys,
            "The mode is one extra field of the closed shape, nothing else changes")
        assertEquals(JBoolean(true),record.entries.getValue("controlPlaneOnly"))
        assertEquals(true,automaticClientProfileMode(StrictJson.decode(bytes)))
    }

    @Test fun malformedModeFieldsRefuseInsteadOfSelectingAMode(){
        val base=obj("formatVersion" to num(1),"root" to str("/synthetic/client"),"plugin" to str("/synthetic/plugin"),
            "node" to obj("path" to str("/synthetic/node"),"sha256" to digest(Digest.parse("1".repeat(64)))),
            "cli" to obj("path" to str("/synthetic/cli"),"sha256" to digest(Digest.parse("2".repeat(64)))),
            "git" to obj("path" to str("/synthetic/git"),"sha256" to digest(Digest.parse("3".repeat(64)))))
        for(value in listOf(
            JObject(base.entries+("controlPlaneOnly" to JBoolean(false))),   // present-but-false: the installer never writes it
            JObject(base.entries+("controlPlaneOnly" to str("true"))),       // non-boolean
            JObject(base.entries+("unexpected" to JBoolean(true))),          // unknown extra field
            JObject(base.entries-("git")),                                    // missing legacy field
            JArray(listOf()))) {
            assertFails { automaticClientProfileMode(value) }
        }
    }
}
