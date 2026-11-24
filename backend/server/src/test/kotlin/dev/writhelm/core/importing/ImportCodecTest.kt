// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

class ImportCodecTest {
    private fun id(n: Int) = UUID(0, n.toLong())
    private fun hash(s: String) = Digest.of(s.toByteArray())
    private fun state() = ImportState.open(id(1), id(2), ImportActor(id(3), "ses_test", 0))
    private fun ImportState.survey(label: Digest) =
        survey(ImportSurvey(listOf(label.hex), sources.mapValues { it.value.digest }, emptyMap(), emptyList()))
    private val facts = object : ImportFacts {
        override fun knowledgeAvailable(reference: KnowledgeReference) = true
        override fun sourceUnchanged(source: ImportSource) = true
        override fun cleanupConfirmed(item: ImportCleanup, evidence: Digest) = true
        override fun gitCheckpointReady(importId: UUID) = true
        override fun cleanupQuiescent(importId: UUID) = true
    }
    private fun target(): ClauseReference {
        val text = Utf8Content.fromText("Правило.\n")
        return DocumentRevision(RevisionKey(DocumentKey(id(1), id(10)), id(11)), text,
            StructureIndex(listOf(ClauseSpan(ClauseId("RULE"), ByteSpan(0, text.sizeBytes))), emptyList()))
            .clauseReference(ClauseId("RULE"))
    }
    private fun roundtrip(s: ImportState): ImportState {
        val bytes = ImportCodec.encode(s)
        return ImportCodec.decode(bytes).also { assertContentEquals(bytes, ImportCodec.encode(it)) }
    }
    private fun edit(s: ImportState, change: (MutableMap<String, JsonValue>) -> Unit): ByteArray {
        val fields = (StrictJson.decode(ImportCodec.encode(s)) as JObject).entries.toMutableMap()
        change(fields)
        return StrictJson.encode(JObject(fields))
    }

    @Test fun `every phase survives a deterministic snapshot roundtrip`() {
        var s = roundtrip(state())
        s = roundtrip(s.begin(hash("consent")))
        val input = "Правило.\n".toByteArray()
        val source = ImportSource(id(20), ".agent/правила.md", ImportSourceKind.AGENT_FILE,
            input, listOf(ImportRange(0, input.size)))
        s = roundtrip(s.source(source))
        val target = target()
        s = roundtrip(s.map(ImportMapping(source.id, source.digest, source.ranges.single(), listOf(target)), facts))
        val q = ImportQuestion(id(30), ImportQuestionKind.RULE_SCOPE, importRuleSubject(target),
            "Область правила", listOf("Разработка"))
        s = roundtrip(s.ask(q))
        s = roundtrip(s.answer(q.id, q.subject, "Подтверждаю"))
        s = roundtrip(s.inherit(ImportedRuleOrigin(s.importId, source.id, source.digest, source.ranges.single(), target, q.id)))
        s = roundtrip(s.history(ImportedHistoricalTask(id(40), "OLD-1", source.id, source.digest,
            "Исходная задача", "done", listOf(target)), facts))
        s = roundtrip(s.survey(hash("survey")))
        s = roundtrip(s.reconcile(hash("self-check"), facts))
        s = roundtrip(s.prepareCleanup(mapOf(source.id to id(50)), facts))
        s = roundtrip(s.confirmCleanup(source.id, hash("receipt"), facts))
        s = roundtrip(s.finishCleanup())
        s = roundtrip(s.complete(hash("summary"), facts))
        assertTrue(s.ordinaryWorkAllowed)
        assertEquals("done", s.historicalTasks.getValue(id(40)).reportedStatus)
        assertEquals(1, s.rules.size)
    }

    @Test fun `unknown fields and malformed counters are rejected`() {
        assertFailsWith<CodecFault> { ImportCodec.decode(edit(state()) { it["extra"] = JNull }) }
        listOf("-1", "00", "1.0", "9223372036854775808").forEach { bad ->
            assertFailsWith<CodecFault> { ImportCodec.decode(edit(state()) { it["version"] = str(bad) }) }
        }
        assertFailsWith<CodecFault> { ImportCodec.decode(edit(state()) { it["phase"] = str("READY") }) }
        assertFailsWith<CodecFault> { ImportCodec.decode(edit(state()) { it["formatVersion"] = num(2) }) }
    }

    @Test fun `completed cannot be fabricated by changing phase and summary`() {
        assertFailsWith<CodecFault> {
            ImportCodec.decode(edit(state()) { it["phase"] = str("COMPLETED"); it["summary"] = digest(hash("fake")) })
        }
    }

    @Test fun `source body tampering and duplicate source identity are rejected`() {
        val bytes = "abc".toByteArray()
        val source = ImportSource(id(20), "AGENTS.md", ImportSourceKind.AGENT_FILE, bytes, listOf(ImportRange(0, 3)))
        val s = state().begin(hash("consent")).source(source)
        assertFailsWith<CodecFault> {
            ImportCodec.decode(edit(s) {
                val original = (it.getValue("sources") as JArray).values.single() as JObject
                it["sources"] = JArray(listOf(original, original))
            })
        }
        assertFailsWith<CodecFault> {
            ImportCodec.decode(edit(s) {
                val fields = ((it.getValue("sources") as JArray).values.single() as JObject).entries.toMutableMap()
                fields["content"] = str("ZGVm")
                it["sources"] = JArray(listOf(JObject(fields)))
            })
        }
    }

    @Test fun `question scope is tied to the exact clause not only its containing document`() {
        val s = state().begin(hash("consent"))
        val ref = target()
        val other = ref.copy(clauseId = ClauseId("OTHER"))
        assertNotEquals(importRuleSubject(ref), importRuleSubject(other))
        assertFalse(s.ordinaryWorkAllowed)
    }
}
