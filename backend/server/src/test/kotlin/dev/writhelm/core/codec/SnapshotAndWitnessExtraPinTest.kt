// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.codec

import dev.writhelm.core.knowledge.Digest
import dev.writhelm.core.knowledge.encodeUtf8
import dev.writhelm.core.work.CBindAssignment
import dev.writhelm.core.work.CBindAssignmentOperation
import dev.writhelm.core.work.CReserveAssignment
import dev.writhelm.core.work.CReserveAssignmentOperation
import dev.writhelm.core.work.CReserveAssignmentResourcesItem
import dev.writhelm.core.work.ReviewProbeFixture
import dev.writhelm.core.work.WAssignmentBindings
import dev.writhelm.core.work.WAssignmentBindingsPayload
import dev.writhelm.core.work.WAssignmentSubject
import dev.writhelm.core.work.WBase
import dev.writhelm.core.work.WExecution
import dev.writhelm.core.work.WExecutionIntent
import dev.writhelm.core.work.WInputManifests
import dev.writhelm.core.work.WInputManifestsPayload
import dev.writhelm.core.work.WManifestItem
import dev.writhelm.core.work.WNativeIntentsPayload
import dev.writhelm.core.work.WorkNativeObservation
import dev.writhelm.core.work.WSnapshot
import dev.writhelm.core.work.WSourceVariant1
import dev.writhelm.core.work.WSourceVariant1Value
import dev.writhelm.core.work.WorkCommand
import dev.writhelm.core.work.WorkCodec
import dev.writhelm.core.work.WorkFamily
import dev.writhelm.core.work.WorkFault
import dev.writhelm.core.work.WorkGitOid
import dev.writhelm.core.work.WorkKey
import dev.writhelm.core.work.WorkProblem
import dev.writhelm.core.work.WorkRecord
import dev.writhelm.core.work.WorkRecordIdentity
import dev.writhelm.core.work.WorkReference
import dev.writhelm.core.workflow.WorkflowFixture
import org.junit.jupiter.api.Test
import java.util.UUID
import kotlin.test.*

/** Deterministic synthetic UUID vector, never a live identity. */
private fun pin(n: Long): UUID = UUID(0, n)

/**
 * Extra behavioural pins for two contract blocks:
 *
 * - state-codec.md CD-01b (L68-L82): the entry stream is ordered header first, then generated
 *   relative entry keys in unsigned UTF-8 byte order; standalone `restore` refuses a stream whose
 *   entries were reordered (including the header) instead of silently sorting or accepting it.
 * - execution.md EX-09 clarification (L175-L181): OS-process facts (pid, start time, executable
 *   digest, boot id) are not representable in the closed admission/witness command and record
 *   schemas and do not substitute authority; phase admission matches the trusted logical
 *   execution identity only.
 */
class SnapshotAndWitnessExtraPinTest {
    /** OS-process identity vocabulary that must never be representable in the closed schemas. */
    private val osProcessKeys = listOf("pid", "processId", "startTime", "startTimeEpochMs", "executableDigest", "bootId")

    /** Deterministic closed-model shapes for the admission/witness commands (no live identity). */
    private class AdmissionShapes(private val codec: WorkCodec) {
        val project = pin(1)
        val workspace = pin(4)
        val snapshot = WSnapshot(pin(13), WorkGitOid("sha1", "0".repeat(40)), WorkGitOid("sha1", "1".repeat(40)), null, pin(14))
        val source = WSourceVariant1Value(WSourceVariant1("artifact", snapshot))
        val taskKey = WorkKey.TaskRevision(project, pin(5), 0)
        val profileKey = WorkKey.Profile(project, pin(6), 0)
        val manifest: WorkReference

        init {
            val base = WBase(listOf(snapshot), pin(15), Digest.of(byteArrayOf(2)))
            val record = WorkRecord(WorkRecordIdentity(WorkFamily.INPUT_MANIFESTS, WorkKey.Id(project, pin(9))),
                WInputManifestsPayload(WInputManifests(taskKey, base, WorkKey.Revision(project, pin(8), 0),
                    listOf(WManifestItem(source, true, "exact input pin", emptyList())), source, emptyList())))
            manifest = WorkReference(record.identity, codec.digest(record))
        }
    }

    @Test
    fun `restore refuses every adjacent entry transposition after the header`() {
        val f = WorkflowFixture().baseline()
        val all = entries(f.state)
        assertTrue(all.size >= 6, "expected a multi-family export")
        assertEquals("core/format.json", all.first().path)
        // The exported stream is header first, then strictly ascending generated entry keys in
        // unsigned UTF-8 byte order. Every generated key is pure ASCII (family [a-z], shard and
        // digest [0-9a-f], fixed separators) — the only alphabet this format can ever contain —
        // so the unsigned law is exercised on the real alphabet, where signed and unsigned order
        // coincide by construction and cannot diverge inside a key.
        assertTrue(all.all { e -> e.path.all { c -> c.code < 0x80 } })
        all.drop(1).zipWithNext().forEach { (a, b) ->
            assertTrue(unsignedCompare(encodeUtf8(a.path), encodeUtf8(b.path)) < 0, "${a.path} must sort before ${b.path}")
        }
        // Positive control: the untouched stream restores to an equivalent state.
        assertTrue(sameEntries(f.state, CoreSnapshotCodec().restore(all.asSequence())))
        // Negative: ONLY the order of two neighbouring entries changes (same entries, same bytes,
        // same digests) — restore must refuse explicitly with the exact problem, never silently
        // sort the stream or accept it.
        for (i in 1 until all.size - 1) {
            val swapped = ArrayList(all)
            val moved = swapped[i]
            swapped[i] = swapped[i + 1]
            swapped[i + 1] = moved
            assertEquals(CodecProblem.INVALID_GRAPH,
                assertFailsWith<CodecFault> { CoreSnapshotCodec().restore(swapped.asSequence()) }.problem,
                "transposition at $i (${all[i].path} <-> ${all[i + 1].path})")
            assertEquals(all.map { it.path }.sorted(), swapped.map { it.path }.sorted())
            assertEquals(all.size, swapped.size)
        }
        // The untouched stream still restores after all refusals (refusals have no side effect).
        assertTrue(sameEntries(f.state, CoreSnapshotCodec().restore(all.asSequence())))
    }

    @Test
    fun `restore requires the format header first`() {
        val f = WorkflowFixture().baseline()
        val all = entries(f.state)
        assertTrue(all.size >= 2)
        // Moving the header to second place (entry bytes and keys untouched) breaks the
        // header-first rule with the exact graph problem.
        val swapped = ArrayList(all)
        val header = swapped[0]
        swapped[0] = swapped[1]
        swapped[1] = header
        assertTrue(all[0].path != all[1].path)
        assertEquals(CodecProblem.INVALID_GRAPH,
            assertFailsWith<CodecFault> { CoreSnapshotCodec().restore(swapped.asSequence()) }.problem)
        assertContentEquals(all[0].bytes(), swapped[1].bytes())
        assertContentEquals(all[1].bytes(), swapped[0].bytes())
        // Positive control: the untouched stream still restores.
        assertTrue(sameEntries(f.state, CoreSnapshotCodec().restore(all.asSequence())))
    }

    @Test
    fun `phase admission bind command schema is closed against os process facts`() {
        val codec = WorkCodec()
        val shapes = AdmissionShapes(codec)
        val bind = CBindAssignment(pin(3), 0, pin(11), 0, pin(18), "ses_pin_phase_admission",
            shapes.workspace, listOf(shapes.source), emptyList())
        val command = WorkCommand(pin(90), shapes.project, CBindAssignmentOperation(bind))
        // Positive control: the real codec round-trips the admission command byte-identically.
        val bytes = codec.encodeCommand(command)
        val decoded = codec.decodeCommand(bytes)
        assertEquals("bind_assignment", decoded.operation.name)
        assertEquals(command, decoded)
        assertContentEquals(bytes, codec.encodeCommand(decoded))
        val text = bytes.toString(Charsets.UTF_8)
        for (key in osProcessKeys) assertFalse(text.contains("\"$key\""), "admission encoder emitted \"$key\"")
        val root = StrictJson.decode(bytes) as JObject
        val payload = root.entries.getValue("payload") as JObject
        val facts = listOf(
            "pid" to JNumber(4242),
            "processId" to JNumber(4242),
            "startTime" to str("2026-12-27T00:00:00Z"),
            "startTimeEpochMs" to JNumber(1798761600000),
            "executableDigest" to str(Digest.of(byteArrayOf(1)).hex),
            "bootId" to str("pin-boot-id"),
        )
        for ((key, value) in facts) {
            // Exactly one extra OS-process fact in the admission payload: refused with the exact
            // problem; none of them ever decodes into the closed command schema.
            val inPayload = JObject(root.entries + ("payload" to JObject(payload.entries + (key to value))))
            assertEquals(CodecProblem.INVALID_SHAPE,
                assertFailsWith<CodecFault>(key) { codec.decodeCommand(StrictJson.encode(inPayload)) }.problem)
            // The same fact on the command envelope is equally refused.
            val inEnvelope = JObject(root.entries + (key to value))
            assertEquals(CodecProblem.INVALID_SHAPE,
                assertFailsWith<CodecFault>(key) { codec.decodeCommand(StrictJson.encode(inEnvelope)) }.problem)
        }
        // Nested observation item: the closed source vocabulary has no OS-process member either.
        val observation = (payload.entries.getValue("observations") as JArray).values.single() as JObject
        val nested = JObject(root.entries + ("payload" to JObject(payload.entries + ("observations" to
            JArray(listOf(JObject(observation.entries + ("processId" to JNumber(77)))))))))
        assertEquals(CodecProblem.INVALID_SHAPE,
            assertFailsWith<CodecFault> { codec.decodeCommand(StrictJson.encode(nested)) }.problem)
        // The original bytes are still valid after all refusals (negatives have no side effect).
        assertEquals(command, codec.decodeCommand(bytes))
    }

    @Test
    fun `reserve admission intent and binding witness record stay closed against os process facts`() {
        val codec = WorkCodec()
        val shapes = AdmissionShapes(codec)
        val intent = WExecutionIntent(pin(2), pin(17), "executor-v1", pin(18), "ses_pin_intent")
        val reserve = CReserveAssignment(pin(3), shapes.taskKey, shapes.manifest, shapes.profileKey, shapes.workspace,
            listOf(CReserveAssignmentResourcesItem(WorkKey.Resource(shapes.project, pin(10)), null)),
            emptyList(), pin(11), pin(23), emptyList(), intent)
        val reserveCommand = WorkCommand(pin(91), shapes.project, CReserveAssignmentOperation(reserve))
        val reserveBytes = codec.encodeCommand(reserveCommand)
        assertEquals(reserveCommand, codec.decodeCommand(reserveBytes))
        assertContentEquals(reserveBytes, codec.encodeCommand(codec.decodeCommand(reserveBytes)))
        val reserveText = reserveBytes.toString(Charsets.UTF_8)
        for (key in osProcessKeys) assertFalse(reserveText.contains("\"$key\""), "intent encoder emitted \"$key\"")
        val reserveRoot = StrictJson.decode(reserveBytes) as JObject
        val reservePayload = reserveRoot.entries.getValue("payload") as JObject
        val intended = reservePayload.entries.getValue("intendedExecution") as JObject
        val poisonedIntent = JObject(reserveRoot.entries + ("payload" to JObject(reservePayload.entries +
            ("intendedExecution" to JObject(intended.entries + ("executableDigest" to str(Digest.of(byteArrayOf(1)).hex)))))))
        assertEquals(CodecProblem.INVALID_SHAPE,
            assertFailsWith<CodecFault> { codec.decodeCommand(StrictJson.encode(poisonedIntent)) }.problem)
        // The durable binding witness record carries only the logical execution identity.
        val execution = WExecution(pin(17), pin(19), pin(20), pin(18), "ses_pin_witness", shapes.workspace)
        val binding = WAssignmentBindings(shapes.taskKey, shapes.manifest, shapes.profileKey, execution, shapes.workspace,
            listOf(WorkKey.Resource(shapes.project, pin(10))),
            WExecutionIntent(pin(2), pin(17), "executor-v1", pin(18), "ses_pin_witness"), pin(24), emptyList())
        val record = WorkRecord(WorkRecordIdentity(WorkFamily.ASSIGNMENT_BINDINGS,
            WorkKey.AssignmentBinding(shapes.project, pin(3), 0)), WAssignmentBindingsPayload(binding))
        val recordBytes = codec.encodeRecord(record)
        assertEquals(record, codec.decodeRecord(recordBytes))
        assertContentEquals(recordBytes, codec.encodeRecord(codec.decodeRecord(recordBytes)))
        val recordText = recordBytes.toString(Charsets.UTF_8)
        for (key in osProcessKeys) assertFalse(recordText.contains("\"$key\""), "witness encoder emitted \"$key\"")
        assertTrue(recordText.contains("\"nativeSessionId\":\"ses_pin_witness\""))
        val recordRoot = StrictJson.decode(recordBytes) as JObject
        val recordPayload = recordRoot.entries.getValue("payload") as JObject
        val poisonedRecord = JObject(recordRoot.entries + ("payload" to JObject(recordPayload.entries + ("pid" to JNumber(4242)))))
        assertEquals(CodecProblem.INVALID_SHAPE,
            assertFailsWith<CodecFault> { codec.decodeRecord(StrictJson.encode(poisonedRecord)) }.problem)
    }

    @Test
    fun `bind admission matches only the trusted logical execution identity`() {
        val f = ReviewProbeFixture()
        f.reserve()
        f.enroll()
        val before = f.state
        val generation = before.assignment(f.assignmentId).generation
        // A trusted native observation reporting a DIFFERENT logical native execution (any other
        // serve process/session) must not admit the bind, even though every other fact matches.
        val hijacked = f.execution.copy(nativeSessionId = "ses_other_native_execution")
        f.facts = f.facts.copy(native = mapOf(f.intentId to WorkNativeObservation(WAssignmentSubject(f.assignmentId, 0),
            f.intentId, UUID(0, 23), "prepare", "confirmed", listOf(f.source), hijacked, true, "reserved")))
        assertEquals(WorkProblem.INVALID_BINDING, assertFailsWith<WorkFault> {
            f.apply(CBindAssignmentOperation(CBindAssignment(f.assignmentId, generation, f.intentId, 0,
                f.execution.nativeHostId, f.execution.nativeSessionId, f.workspace, listOf(f.source), emptyList())))
        }.problem)
        // Non-effect: nothing bound, no witness record, the prepare intent is still pending.
        assertEquals("reserved", f.state.assignment(f.assignmentId).state)
        assertEquals(before.records.size, f.state.records.size)
        assertFalse(f.state.records.keys.any { it.family == WorkFamily.ASSIGNMENT_BINDINGS })
        assertEquals("pending", f.state.records.values.single { it.payload is WNativeIntentsPayload }
            .let { (it.payload as WNativeIntentsPayload).value.outcome })
        // A command naming a foreign session while the observation matches the registered
        // execution is equally refused: the logical session identity is the admission condition,
        // and no OS-process fact is representable to substitute it.
        f.facts = f.facts.copy(native = mapOf(f.intentId to WorkNativeObservation(WAssignmentSubject(f.assignmentId, 0),
            f.intentId, UUID(0, 23), "prepare", "confirmed", listOf(f.source), f.execution, true, "reserved")))
        assertEquals(WorkProblem.INVALID_BINDING, assertFailsWith<WorkFault> {
            f.apply(CBindAssignmentOperation(CBindAssignment(f.assignmentId, generation, f.intentId, 0,
                f.execution.nativeHostId, "ses_foreign_session", f.workspace, listOf(f.source), emptyList())))
        }.problem)
        assertEquals("reserved", f.state.assignment(f.assignmentId).state)
        assertEquals(before.records.size, f.state.records.size)
        // Positive control: identical inputs with the matching trusted logical execution bind and
        // publish a witness carrying that logical execution identity and no OS-process fact.
        f.bind()
        assertEquals("bound", f.state.assignment(f.assignmentId).state)
        val witness = f.state.records.values.single { it.payload is WAssignmentBindingsPayload }
        assertEquals(f.execution, (witness.payload as WAssignmentBindingsPayload).value.execution)
        val witnessText = WorkCodec().encodeRecord(witness).toString(Charsets.UTF_8)
        for (key in osProcessKeys) assertFalse(witnessText.contains("\"$key\""), "witness encoder emitted \"$key\"")
    }
}
