// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import dev.writhelm.core.knowledge.*
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

class ImportModelTest {
    private fun id(n: Int) = UUID(0, n.toLong())
    private fun digest(s: String) = Digest.of(s.toByteArray())
    private val owner = ImportActor(id(3), "ses_import", 0)
    private fun fresh() = ImportState.open(id(1), id(2), owner)
    private fun begun() = fresh().begin(digest("owner consent"))
    private fun ImportState.survey(label: Digest) =
        survey(ImportSurvey(listOf(label.hex), sources.mapValues { it.value.digest }, emptyMap(), emptyList()))
    private fun target(project: UUID = id(1)): ClauseReference {
        val content = Utf8Content.fromText("Keep exact text.\n")
        return DocumentRevision(RevisionKey(DocumentKey(project, id(10)), id(11)), content,
            StructureIndex(listOf(ClauseSpan(ClauseId("RULE-1"), ByteSpan(0, content.sizeBytes))), emptyList()))
            .clauseReference(ClauseId("RULE-1"))
    }
    private class Facts : ImportFacts {
        var available = true
        var unchanged = true
        var effect = true
        var git = true
        var quiescent = true
        var fenced = false
        override fun ownershipFenced(transfer:ImportOwnershipTransfer,evidence:Digest)=fenced
        override fun knowledgeAvailable(reference: KnowledgeReference) = available
        override fun sourceUnchanged(source: ImportSource) = unchanged
        override fun cleanupConfirmed(item: ImportCleanup, evidence: Digest) = effect
        override fun gitCheckpointReady(importId: UUID) = git
        override fun cleanupQuiescent(importId: UUID) = quiescent
    }
    private fun fault(expected: ImportProblem, run: () -> Unit) {
        assertEquals(expected, assertFailsWith<ImportFault>(block = run).problem)
    }
    private fun source() = ImportSource(id(20), ".agent/sops/rule.md", ImportSourceKind.AGENT_FILE,
        "Keep exact text.\n".toByteArray(), listOf(ImportRange(0, 17)))

    @Test fun `ownership freezes durably and activation requires current fence`() {
        val facts=Facts()
        val initial=begun().source(source())
        val target=ImportActor(id(90),"ses_replacement",1)
        val frozen=initial.freezeOwnership(id(91),target,id(92))
        assertTrue(frozen.ownershipFrozen)
        assertEquals(owner,frozen.owner)
        assertEquals(initial.sources.keys,frozen.sources.keys)
        val encoded=ImportCodec.encode(frozen)
        val restored=ImportCodec.decode(encoded)
        assertContentEquals(encoded,ImportCodec.encode(restored))
        assertTrue(restored.ownershipFrozen)
        fault(ImportProblem.INCOMPLETE){restored.activateOwnership(id(91),digest("fence"),facts)}
        facts.fenced=true
        val activated=restored.activateOwnership(id(91),digest("fence"),facts)
        assertEquals(target,activated.owner)
        assertFalse(activated.ownershipFrozen)
        assertContentEquals(ImportCodec.encode(activated),ImportCodec.encode(ImportCodec.decode(ImportCodec.encode(activated))))
        fault(ImportProblem.FORBIDDEN){activated.authorize(owner,activated.version)}
    }
    @Test fun `declining before consent permits planning without completing or changing sources`() {
        val declined=fresh().decline(digest("explicit owner decline"))
        assertTrue(declined.ordinaryWorkAllowed)
        assertEquals(ImportPhase.AWAITING_CONSENT,declined.phase)
        assertNull(declined.consent);assertNull(declined.summary)
        assertTrue(declined.sources.isEmpty())
        val restored=ImportCodec.decode(ImportCodec.encode(declined))
        assertEquals(declined.declined,restored.declined)
        fault(ImportProblem.INVALID_PHASE){declined.begin(digest("consent"))}
        val reopened=restored.reopenDeclined()
        assertFalse(reopened.ordinaryWorkAllowed);assertNull(reopened.declined)
        assertEquals(ImportPhase.RECONSTRUCTING,reopened.begin(digest("new explicit consent")).phase)
        fault(ImportProblem.INVALID_PHASE){begun().decline(digest("too late"))}
    }

    @Test fun `warning consent is required and source input is immutable`() {
        val source = source()
        fault(ImportProblem.INVALID_PHASE) { fresh().source(source) }
        val state = begun().source(source)
        val bytes = source.bytes()
        bytes[0] = 0
        assertEquals('K'.code.toByte(), state.sources.getValue(source.id).bytes()[0])
        assertFalse(state.ordinaryWorkAllowed)
        fault(ImportProblem.CONFLICT) { state.source(source) }
    }

    @Test fun `happy path has exact mapping and cleanup evidence before ordinary work`() {
        val facts = Facts()
        val s = source()
        val mapped = begun().source(s).map(ImportMapping(s.id, s.digest, s.ranges.single(), listOf(target())), facts)
        val reconciled = mapped.survey(digest("survey")).reconcile(digest("self-check"), facts)
        val cleaning = reconciled.prepareCleanup(mapOf(s.id to id(30)), facts)
        assertEquals(null, cleaning.cleanup.getValue(s.id).after)
        fault(ImportProblem.INVALID_INPUT) {
            cleaning.checkpoint(ImportProgress(cleaning.version, "continue", emptyList(), emptyList(), emptyList(), emptyList()))
        }
        assertEquals(listOf(id(30)), cleaning.checkpoint(ImportProgress(cleaning.version, "reconcile effect",
            emptyList(), emptyList(), listOf(id(30)), emptyList())).progress?.pendingEffects)
        fault(ImportProblem.INCOMPLETE) { cleaning.finishCleanup() }
        val finalizing = cleaning.confirmCleanup(s.id, digest("adapter receipt"), facts).finishCleanup()
        facts.git = false
        fault(ImportProblem.INCOMPLETE) { finalizing.complete(digest("summary"), facts) }
        facts.git = true
        val completed = finalizing.complete(digest("summary"), facts)
        assertTrue(completed.ordinaryWorkAllowed)
        assertEquals(ImportPhase.COMPLETED, completed.phase)
        assertEquals(digest("summary"), completed.summary)
        fault(ImportProblem.INVALID_PHASE) { completed.authorize(owner, completed.version) }
    }

    @Test fun `missing mapping question and changed source each block cleanup`() {
        val facts = Facts()
        val s = source()
        val state = begun().source(s).survey(digest("survey"))
        fault(ImportProblem.INCOMPLETE) { state.reconcile(digest("check"), facts) }
        val mapped = state.map(ImportMapping(s.id, s.digest, s.ranges.single(), listOf(target())), facts)
        val q = ImportQuestion(id(40), ImportQuestionKind.CONTRADICTION, s.digest,
            "File A requires X; file B forbids X.", listOf("A", "B"))
        val asking = mapped.ask(q)
        fault(ImportProblem.INCOMPLETE) { asking.reconcile(digest("check"), facts) }
        fault(ImportProblem.STALE) { asking.answer(q.id, digest("other subject"), "A") }
        val answered = asking.answer(q.id, q.subject, "A")
        facts.unchanged = false
        fault(ImportProblem.SOURCE_CHANGED) { answered.reconcile(digest("check"), facts) }
        facts.unchanged = true
        val reconciled = answered.reconcile(digest("check"), facts)
        facts.unchanged = false
        fault(ImportProblem.SOURCE_CHANGED) { reconciled.prepareCleanup(mapOf(s.id to id(30)), facts) }
    }

    @Test fun `mixed source needs exact owner boundary and preserves all other bytes`() {
        val bytes = "User docs\r\nAGENT: obey.\r\nTail".toByteArray()
        val range = ImportRange(11, 25)
        val s = ImportSource(id(20), "README.md", ImportSourceKind.MIXED_FILE, bytes, listOf(range), id(40))
        assertContentEquals("User docs\r\nTail".toByteArray(), s.cleaned())
        fault(ImportProblem.INCOMPLETE) { begun().source(s) }
        val q = ImportQuestion(id(40), ImportQuestionKind.SOURCE_BOUNDARY, s.boundarySubject,
            "README contains user documentation and an agent instruction.", listOf("Bytes 11..25"))
        val ready = begun().ask(q).answer(q.id, s.boundarySubject, "Those exact bytes are instructions").source(s)
        assertEquals(s.digest, ready.sources.getValue(s.id).digest)
        val changed = ImportSource(id(21), "OTHER.md", ImportSourceKind.MIXED_FILE,
            "Different".toByteArray(), listOf(ImportRange(0, 9)), q.id)
        fault(ImportProblem.INCOMPLETE) { ready.source(changed) }
        val broadened = ImportSource(id(20), "README.md", ImportSourceKind.MIXED_FILE,
            bytes, listOf(ImportRange(0, bytes.size)), q.id)
        fault(ImportProblem.INCOMPLETE) {
            begun().ask(q).answer(q.id, q.subject, "only confirmed range").source(broadened)
        }
    }

    @Test fun `scope confirmation is separate from inherited rule origin`() {
        val s = source()
        val ref = target()
        val state = begun().source(s).map(ImportMapping(s.id, s.digest, s.ranges.single(), listOf(ref)), Facts())
        val rule = ImportedRuleOrigin(state.importId, s.id, s.digest, s.ranges.single(), ref, id(40))
        fault(ImportProblem.INCOMPLETE) { state.inherit(rule) }
        val q = ImportQuestion(id(40), ImportQuestionKind.RULE_SCOPE, importRuleSubject(ref),
            "Apply this rule during implementation in module A?", listOf("implementation/module A"))
        val ready = state.ask(q).answer(q.id, q.subject, "confirmed").inherit(rule)
        assertEquals(rule, ready.rules.single())
        assertFalse(ready.ordinaryWorkAllowed)
    }

    @Test fun `historical completed report does not create execution or acceptance`() {
        val s = source()
        val task = ImportedHistoricalTask(id(70), "TASK-1", s.id, s.digest, "Old task text", "completed", listOf(target()))
        val state = begun().source(s).history(task, Facts())
        assertEquals("completed", state.historicalTasks.getValue(task.taskId).reportedStatus)
        assertEquals(ImportPhase.RECONSTRUCTING, state.phase)
        assertFalse(state.ordinaryWorkAllowed)
        fault(ImportProblem.CONFLICT) { state.history(task, Facts()) }
    }

    @Test fun `foreign unavailable references and stale authority are refused`() {
        val s = source()
        val state = begun().source(s)
        fault(ImportProblem.INCOMPLETE) {
            state.map(ImportMapping(s.id, s.digest, s.ranges.single(), listOf(target(id(90)))), Facts())
        }
        val facts = Facts().apply { available = false }
        fault(ImportProblem.INCOMPLETE) { state.map(ImportMapping(s.id, s.digest, s.ranges.single(), listOf(target())), facts) }
        fault(ImportProblem.FORBIDDEN) { state.authorize(owner.copy(generation = 1), state.version) }
        fault(ImportProblem.FORBIDDEN) { state.authorize(owner.copy(sessionId = "ses_other"), state.version) }
        fault(ImportProblem.STALE) { state.authorize(owner, state.version - 1) }
    }

    @Test fun `malformed text paths and UTF8 ranges are refused`() {
        listOf("../rule.md", "/root/rule.md", "a//b", "C:/file", "a\\b", "./rule").forEach { path ->
            fault(ImportProblem.INVALID_INPUT) {
                ImportSource(id(20), path, ImportSourceKind.AGENT_FILE, byteArrayOf(65), listOf(ImportRange(0, 1)))
            }
        }
        fault(ImportProblem.INVALID_INPUT) {
            ImportSource(id(20), "invalid.md", ImportSourceKind.AGENT_FILE, byteArrayOf(0xc0.toByte()), listOf(ImportRange(0, 1)))
        }
        fault(ImportProblem.INVALID_INPUT) {
            ImportSource(id(20), "utf8.md", ImportSourceKind.MIXED_FILE, "я".toByteArray(), listOf(ImportRange(0, 1)), id(40))
        }
    }

    @Test fun `cleanup cannot be confirmed by a claimed evidence digest alone`() {
        val facts = Facts()
        val s = source()
        val cleaning = begun().source(s).map(ImportMapping(s.id, s.digest, s.ranges.single(), listOf(target())), facts)
            .survey(digest("survey")).reconcile(digest("check"), facts).prepareCleanup(mapOf(s.id to id(30)), facts)
        facts.effect = false
        fault(ImportProblem.INCOMPLETE) { cleaning.confirmCleanup(s.id, digest("model claim"), facts) }
    }

    @Test fun `changed source reopens reconciliation and preserves its historical input`() {
        val facts = Facts()
        val s = source()
        val ready = begun().source(s).history(ImportedHistoricalTask(id(70), "TASK-1",
            s.id, s.digest, "original task", "done", emptyList()), facts)
            .map(ImportMapping(s.id, s.digest, s.ranges.single(), listOf(target())), facts)
            .survey(digest("survey")).reconcile(digest("check"), facts)
        facts.quiescent = false
        fault(ImportProblem.INCOMPLETE) { ready.reopen(facts) }
        facts.quiescent = true
        val changed = ImportSource(s.id, s.path, s.kind, "New".toByteArray(), listOf(ImportRange(0, 3)))
        val reopened = ready.reopen(facts).replaceSource(changed)
        assertNull(reopened.survey)
        assertNull(reopened.reconciliation)
        assertTrue(reopened.mappings.isEmpty())
        assertEquals(s.digest, reopened.archivedSources.single().digest)
        assertEquals(s.digest, reopened.historicalTasks.getValue(id(70)).sourceDigest)
        assertContentEquals(ImportCodec.encode(reopened), ImportCodec.encode(ImportCodec.decode(ImportCodec.encode(reopened))))
        fault(ImportProblem.INCOMPLETE) { reopened.survey(digest("new survey")).reconcile(digest("check"), facts) }
    }

    @Test fun `partial cleanup recovery retains confirmed effects and does not repeat them`() {
        val facts = Facts()
        val a = source()
        val b = ImportSource(id(21), "other.md", ImportSourceKind.AGENT_FILE,
            "Other".toByteArray(), listOf(ImportRange(0, 5)))
        var s = begun().source(a).source(b)
        for (input in listOf(a, b)) {
            s = s.map(ImportMapping(input.id, input.digest, input.ranges.single(), listOf(target())), facts)
        }
        s = s.survey(digest("survey")).reconcile(digest("check"), facts)
            .prepareCleanup(mapOf(a.id to id(30), b.id to id(31)), facts)
            .confirmCleanup(a.id, digest("effect A"), facts)
        val changed = ImportSource(b.id, b.path, b.kind, "Changed".toByteArray(), listOf(ImportRange(0, 7)))
        s = s.reopen(facts).replaceSource(changed)
            .map(ImportMapping(changed.id, changed.digest, changed.ranges.single(), listOf(target())), facts)
            .survey(digest("survey 2")).reconcile(digest("check 2"), facts)
            .prepareCleanup(mapOf(b.id to id(32)), facts)
        assertEquals(id(30), s.cleanup.getValue(a.id).intentId)
        assertEquals(digest("effect A"), s.cleanup.getValue(a.id).confirmedEvidence)
        assertEquals(id(32), s.cleanup.getValue(b.id).intentId)
        fault(ImportProblem.CONFLICT) { s.confirmCleanup(a.id, digest("duplicate"), facts) }
        s = s.confirmCleanup(b.id, digest("effect B"), facts).finishCleanup().complete(digest("summary"), facts)
        assertTrue(s.ordinaryWorkAllowed)
    }

    @Test fun `declared unresolved candidates block reconciliation and source versions bind survey`() {
        val input = source()
        val s = begun().source(input).map(ImportMapping(input.id, input.digest, input.ranges.single(), listOf(target())), Facts())
        fault(ImportProblem.INVALID_INPUT) {
            s.survey(ImportSurvey(listOf(""), mapOf(input.id to digest("wrong")), emptyMap(), emptyList()))
        }
        val unresolved = s.survey(ImportSurvey(listOf(""), mapOf(input.id to input.digest),
            mapOf("manual.txt" to "user documentation"), listOf("unknown.md")))
        fault(ImportProblem.INCOMPLETE) { unresolved.reconcile(digest("check"), Facts()) }
        assertContentEquals(ImportCodec.encode(unresolved), ImportCodec.encode(ImportCodec.decode(ImportCodec.encode(unresolved))))
    }

    @Test fun `continuation retains all unanswered questions and cannot silently omit a pending effect`() {
        val q = ImportQuestion(id(40), ImportQuestionKind.RULE_SCOPE, digest("subject"), "scope?", listOf("development"))
        val s = begun().ask(q)
        val p = ImportProgress(s.version, "Wait for owner", listOf("resolve scope"), emptyList(), emptyList(), listOf(q.id))
        val checkpointed = s.checkpoint(p)
        val restored = ImportCodec.decode(ImportCodec.encode(checkpointed))
        assertEquals("Wait for owner", restored.progress?.nextStep)
        assertEquals(listOf(q.id), restored.progress?.questions)
        fault(ImportProblem.STALE) { checkpointed.checkpoint(p) }
        fault(ImportProblem.INVALID_INPUT) {
            s.checkpoint(ImportProgress(s.version, "skip", emptyList(), emptyList(), emptyList(), emptyList()))
        }
        assertNull(checkpointed.answer(q.id, q.subject, "yes").progress)
    }
}
