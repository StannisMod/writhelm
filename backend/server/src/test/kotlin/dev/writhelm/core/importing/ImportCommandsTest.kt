// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

class ImportCommandsTest {
    private fun id(n: Int) = UUID(0, n.toLong())
    private fun hash(s: String) = Digest.of(s.toByteArray())
    private val actor = ImportActor(id(3), "ses_import", 0)
    private fun fresh() = ImportState.open(id(1), id(2), actor)
    private val facts = object : ImportFacts {
        override fun knowledgeAvailable(reference: KnowledgeReference) = true
        override fun sourceUnchanged(source: ImportSource) = true
        override fun cleanupConfirmed(item: ImportCleanup, evidence: Digest) = true
        override fun gitCheckpointReady(importId: UUID) = true
        override fun cleanupQuiescent(importId: UUID) = true
    }
    private fun command(state: ImportState, p: ImportPayload) =
        ImportCommand(state.projectId, state.importId, id(50), state.version, state.owner.generation, p)
    private fun admission(role: ImportCallerRole) = ImportAdmission(id(1), id(2), actor, role)

    @Test fun `only owner channel may consent or answer and only adapter confirms cleanup`() {
        val state = fresh()
        val begin = command(state, ImportPayload.Begin(hash("consent")))
        ImportCallerRole.entries.filter { it != ImportCallerRole.OWNER_CHANNEL }.forEach { role ->
            assertEquals(ImportProblem.FORBIDDEN, assertFailsWith<ImportFault> {
                ImportReduction.evaluate(state, begin, admission(role), facts)
            }.problem)
        }
        val begun = ImportReduction.evaluate(state, begin, admission(ImportCallerRole.OWNER_CHANNEL), facts)
        val question = ImportQuestion(id(40), ImportQuestionKind.RULE_SCOPE, hash("subject"), "scope?", listOf("implementation"))
        val asking = ImportReduction.evaluate(begun, command(begun, ImportPayload.Question(question)),
            admission(ImportCallerRole.IMPORTER), facts)
        val answer = command(asking, ImportPayload.Answer(question.id, question.subject, "yes"))
        assertEquals(ImportProblem.FORBIDDEN, assertFailsWith<ImportFault> {
            ImportReduction.evaluate(asking, answer, admission(ImportCallerRole.IMPORTER), facts)
        }.problem)
        assertEquals("yes", ImportReduction.evaluate(asking, answer, admission(ImportCallerRole.OWNER_CHANNEL), facts)
            .questions.getValue(question.id).answer)
        val effect = command(asking, ImportPayload.ConfirmCleanup(id(20), hash("receipt")))
        assertEquals(ImportProblem.FORBIDDEN, assertFailsWith<ImportFault> {
            ImportReduction.evaluate(asking, effect, admission(ImportCallerRole.IMPORTER), facts)
        }.problem)
    }

    @Test fun `foreign project stale generation version and session cannot mutate state`() {
        val state = fresh()
        val c = command(state, ImportPayload.Begin(hash("consent")))
        val owner = admission(ImportCallerRole.OWNER_CHANNEL)
        listOf(c.copy(projectId = id(90)), c.copy(importId = id(91)),
            c.copy(expectedVersion = 1), c.copy(expectedOwnershipGeneration = 1)).forEach { invalid ->
            assertFailsWith<ImportFault> { ImportReduction.evaluate(state, invalid, owner, facts) }
        }
        assertFailsWith<ImportFault> {
            ImportReduction.evaluate(state, c, owner.copy(owner = actor.copy(sessionId = "ses_other")), facts)
        }
        assertEquals(0, state.version)
        assertNull(state.consent)
    }

    @Test fun `commands roundtrip with canonical stable fingerprints`() {
        val state = fresh()
        val input = ImportSource(id(20), "AGENTS.md", ImportSourceKind.AGENT_FILE,
            "abc".toByteArray(), listOf(ImportRange(0, 3)))
        val ref = ClauseReference(RevisionKey(DocumentKey(id(1), id(10)), id(11)),
            ClauseId("R"), hash("revision"), hash("clause"))
        val question = ImportQuestion(id(40), ImportQuestionKind.RULE_SCOPE, importRuleSubject(ref),
            "scope?", listOf("implementation"))
        val all = listOf(
            ImportPayload.Begin(hash("consent")), ImportPayload.Source(input), ImportPayload.ReplaceSource(input), ImportPayload.Reopen,
            ImportPayload.Mapping(ImportMapping(input.id, input.digest, input.ranges.single(), listOf(ref))),
            ImportPayload.Question(question), ImportPayload.Answer(question.id, question.subject, "yes"),
            ImportPayload.Rule(ImportedRuleOrigin(state.importId, input.id, input.digest, input.ranges.single(), ref, question.id)),
            ImportPayload.History(ImportedHistoricalTask(id(60), "TASK-1", input.id, input.digest, "original", "done", listOf(ref))),
            ImportPayload.Survey(ImportSurvey(listOf(""), emptyMap(), emptyMap(), emptyList())),
            ImportPayload.Checkpoint(ImportProgress(0, "continue", emptyList(), emptyList(), emptyList(), emptyList())),
            ImportPayload.Reconcile(hash("self")),
            ImportPayload.PrepareCleanup(mapOf(input.id to id(70))),
            ImportPayload.ConfirmCleanup(input.id, hash("receipt")), ImportPayload.FinishCleanup,
            ImportPayload.Complete(hash("summary")))
        all.forEach { p ->
            val c = command(state, p)
            val encoded = ImportCommandCodec.encode(c)
            val decoded = ImportCommandCodec.decode(encoded)
            assertContentEquals(encoded, ImportCommandCodec.encode(decoded))
            assertEquals(ImportCommandCodec.fingerprint(c), ImportCommandCodec.fingerprint(decoded))
            val wire=obj("formatVersion" to num(3),"requestKey" to uuid(c.requestKey),"projectId" to uuid(c.projectId),
                "operation" to str("import_"+ImportCommandCodec.tag(p)),
                "payload" to obj("command" to StrictJson.decode(encoded)))
            assertEquals(p !is ImportPayload.Begin && p !is ImportPayload.Answer && p !is ImportPayload.ConfirmCleanup,
                ImportProtocol.acceptsCommand(wire),"Model-facing projection for ${ImportCommandCodec.tag(p)}")
        }
        StrictJson.encode(ImportProtocol.commandToolSchema(),262144)
        StrictJson.encode(ImportProtocol.readToolSchema(),262144)
    }

    @Test fun `closed shapes reject privilege assertions unknown operations and duplicate intents`() {
        val original = command(fresh(), ImportPayload.Begin(hash("consent")))
        fun modified(change: (MutableMap<String, JsonValue>) -> Unit): ByteArray {
            val map = (StrictJson.decode(ImportCommandCodec.encode(original)) as JObject).entries.toMutableMap()
            change(map)
            return StrictJson.encode(JObject(map))
        }
        assertFailsWith<CodecFault> { ImportCommandCodec.decode(modified { it["actor"] = uuid(id(99)) }) }
        assertFailsWith<CodecFault> { ImportCommandCodec.decode(modified { it["operation"] = str("approve_anything") }) }
        assertFailsWith<CodecFault> {
            ImportCommandCodec.decode(modified {
                it["operation"] = str("prepare_cleanup")
                val intent = obj("sourceId" to uuid(id(20)), "intentId" to uuid(id(70)))
                it["payload"] = obj("intents" to JArray(listOf(intent, intent)))
            })
        }
        assertFailsWith<CodecFault> {
            ImportCommandCodec.decode(modified { it["payload"] = obj("consentReceipt" to digest(hash("yes")), "owner" to JBoolean(true)) })
        }
    }
}
