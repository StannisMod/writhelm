// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.work.*
import dev.writhelm.service.*
import org.junit.jupiter.api.Test
import kotlin.test.*

/** Synthetic private-proof port; actual authenticated HTTP/native/Git path is separately exercised
 * by the scripted journey. The port can contribute only one exact original retained snapshot. */
class NativePreparedSourceFactsTest {
    private val epoch="a".repeat(64)
    private fun controller(f:JointFixture)=Model2ControllerExecution(f.controller,id(99001),
        f.intended.nativeHostId,"ses_original_preparation")
    @Test fun exactProofAddsOnlyTheOriginalSnapshotAndBindsEveryCurrentRequest() {
        val f=JointFixture();val provenance=controller(f)
        val original=UnavailableH1RuntimeFacts.capture(f.base,f.reserveCommand())
        val requests=mutableListOf<String>()
        val facts=NativePreparedSourceFacts(UnavailableH1RuntimeFacts,NativePreparedSourceControl {raw->
            requests+=raw
            val request=StrictJson.decode(raw.toByteArray()) as JObject
            obj("formatVersion" to num(1),"requestJSON" to str(raw),
                "snapshotJSON" to request.entries.getValue("snapshotJSON"))
        },provenance,epoch)
        val observed=facts.capture(f.base,f.reserveCommand())
        assertEquals(setOf(f.snapshot),observed.facts.retainedSnapshots)
        assertEquals(original.facts.copy(retainedSnapshots=setOf(f.snapshot)),observed.facts)
        assertEquals(original.qualifiedProfiles,observed.qualifiedProfiles)
        assertEquals(original.executionAdmission,observed.executionAdmission)
        val request=StrictJson.decode(requests.single().toByteArray()).fields("formatVersion","storeId","projectId",
            "controllerId","hostId","sessionID","epoch","basis","commandDigest","taskJSON","snapshotJSON")
        assertEquals(str(provenance.nativeSessionId),request.getValue("sessionID"))
        assertEquals(str(epoch),request.getValue("epoch"))
        assertEquals(identityCodec.encodeKey(f.task).decodeToString(),request.getValue("taskJSON").string())
        facts.capture(f.base,f.reserveCommand().copy(requestKey=id(99002)))
        assertNotEquals(requests[0],requests[1],"Original proof cannot be reused for a different reservation key")
        assertTrue(observed.facts.verifiedPackets.isEmpty(),"Snapshot evidence is NOT packet verification")
        assertTrue(observed.facts.prebindingClosures.isEmpty(),"Snapshot evidence is NOT a closure assessment")
    }
    @Test fun missingCorruptChangedOrForeignProofCannotAddFactsOrEffects() {
        val f=JointFixture()
        val original=UnavailableH1RuntimeFacts.capture(f.base,f.reserveCommand())
        val controls=listOf<NativePreparedSourceControl>(
            NativePreparedSourceControl {null},
            NativePreparedSourceControl {obj("retained" to JBoolean(true))},
            NativePreparedSourceControl {raw->obj("formatVersion" to num(1),"requestJSON" to str(raw+" "),
                "snapshotJSON" to str(StrictJson.encode(encodeWSnapshot(f.snapshot)).decodeToString()))},
            NativePreparedSourceControl {raw->obj("formatVersion" to num(1),"requestJSON" to str(raw),
                "snapshotJSON" to str(StrictJson.encode(encodeWSnapshot(f.snapshot.copy(retainedLocatorId=id(99003)))).decodeToString()))},
            NativePreparedSourceControl {throw IllegalStateException("Observation unavailable")}
        )
        controls.forEach {control->
            assertEquals(original.facts,NativePreparedSourceFacts(UnavailableH1RuntimeFacts,control,controller(f),epoch)
                .capture(f.base,f.reserveCommand()).facts)
        }
        var calls=0
        val facts=NativePreparedSourceFacts(UnavailableH1RuntimeFacts,NativePreparedSourceControl {calls++;null},
            controller(f).copy(controllerId=id(99004)),epoch)
        assertEquals(original.facts,facts.capture(f.base,f.reserveCommand()).facts)
        assertEquals(0,calls,"Foreign controller refuses before native observation")
        assertTrue(f.base.work.getValue(project).records.values.none {it.payload is WAssignmentsPayload || it.payload is WAcceptancesPayload})
    }
    @Test fun distinctExecutionHostRequiresExplicitCompositionAndPreservesOriginalSourceAttribution() {
        val f=JointFixture()
        val source=controller(f).copy(nativeHostId=id(99005))
        val command=f.reserveCommand()
        val original=UnavailableH1RuntimeFacts.capture(f.base,command)
        var calls=0
        val control=NativePreparedSourceControl {raw->
            calls++
            val request=StrictJson.decode(raw.toByteArray()).fields("formatVersion","storeId","projectId",
                "controllerId","hostId","sessionID","epoch","basis","commandDigest","taskJSON","snapshotJSON")
            assertEquals(source.nativeHostId,uuid(request.getValue("hostId")))
            assertEquals(source.nativeSessionId,request.getValue("sessionID").string())
            assertEquals(epoch,request.getValue("epoch").string())
            obj("formatVersion" to num(1),"requestJSON" to str(raw),"snapshotJSON" to request.getValue("snapshotJSON"))
        }
        assertEquals(original.facts,NativePreparedSourceFacts(UnavailableH1RuntimeFacts,control,source,epoch)
            .capture(f.base,command).facts)
        assertEquals(0,calls,"Historical single-host observation cannot silently adopt another execution host")
        val observed=NativePreparedSourceFacts(UnavailableH1RuntimeFacts,control,source,epoch,f.intended.nativeHostId)
            .capture(f.base,command)
        assertEquals(1,calls)
        assertEquals(original.facts.copy(retainedSnapshots=setOf(f.snapshot)),observed.facts)
        assertEquals(original.qualifiedProfiles,observed.qualifiedProfiles)
        assertEquals(original.executionAdmission,observed.executionAdmission)
        assertEquals(original.facts,NativePreparedSourceFacts(UnavailableH1RuntimeFacts,control,source,epoch,id(99006))
            .capture(f.base,command).facts)
        assertEquals(1,calls,"A third host cannot reuse the selected source/target composition")
    }
}
