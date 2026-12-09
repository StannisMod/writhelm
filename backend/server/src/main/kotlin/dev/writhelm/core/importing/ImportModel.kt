// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import dev.writhelm.core.knowledge.*
import dev.writhelm.core.codec.*
import java.util.UUID

internal enum class ImportProblem {
    FORBIDDEN, STALE, CONFLICT, INVALID_INPUT, INCOMPLETE, INVALID_PHASE, SOURCE_CHANGED, LIMIT
}
internal class ImportFault(val problem: ImportProblem) : RuntimeException(problem.name)
internal fun importRequire(value: Boolean, problem: ImportProblem = ImportProblem.INVALID_INPUT) {
    if (!value) throw ImportFault(problem)
}
internal enum class ImportPhase { AWAITING_CONSENT, RECONSTRUCTING, RECONCILING, CLEANING, FINALIZING, COMPLETED }
internal enum class ImportQuestionKind { AMBIGUITY, CONTRADICTION, SOURCE_BOUNDARY, RULE_SCOPE }
internal enum class ImportSourceKind { AGENT_FILE, MIXED_FILE }
internal fun importRuleSubject(reference: KnowledgeReference): Digest =
    Digest.of(StrictJson.encode(reference(reference)))

/** Canonical byte ranges, never character indexes or an instruction to match approximate text. */
internal data class ImportRange(val start: Int, val end: Int) {
    init { importRequire(start >= 0 && end > start) }
}

/** Retained input, NOT a document automatically eligible for ordinary knowledge consumption. */
internal class ImportSource(
    val id: UUID,
    val path: String,
    val kind: ImportSourceKind,
    content: ByteArray,
    ranges: List<ImportRange>,
    val boundaryDecision: UUID? = null,
) {
    private val original = content.copyOf()
    val digest: Digest = Digest.of(original)
    val byteLength get() = original.size
    val ranges: List<ImportRange> = java.util.List.copyOf(ranges)
    val boundarySubject: Digest get() = Digest.of(StrictJson.encode(obj(
        "sourceId" to uuid(id), "path" to str(path), "digest" to digest(digest),
        "ranges" to JArray(ranges.map { obj("start" to num(it.start), "end" to num(it.end)) }))))
    fun bytes(): ByteArray = original.copyOf()
    init {
        importRequire(path.isNotBlank() && path.length <= 4096 && !path.startsWith("/") &&
            !path.contains('\\') && !path.contains(':') && path.split('/').all { it.isNotEmpty() && it !in setOf(".", "..") } &&
            path.none { it.isISOControl() })
        importRequire(original.isNotEmpty() && original.size <= 1024 * 1024)
        val text = try { Utf8Content.fromText(original.toString(Charsets.UTF_8)) } catch (_: IllegalArgumentException) {
            throw ImportFault(ImportProblem.INVALID_INPUT)
        }
        importRequire(text.bytes().contentEquals(original))
        importRequire(this.ranges.isNotEmpty() && this.ranges.size <= 1024 &&
            this.ranges.zipWithNext().all { (a,b) -> a.end <= b.start })
        this.ranges.forEach {
            importRequire(it.end <= original.size && text.isBoundary(it.start) && text.isBoundary(it.end))
        }
        importRequire(kind != ImportSourceKind.AGENT_FILE ||
            this.ranges == listOf(ImportRange(0, original.size)))
        importRequire(kind != ImportSourceKind.MIXED_FILE || boundaryDecision != null)
    }
    fun cleaned(): ByteArray? {
        if (kind == ImportSourceKind.AGENT_FILE) return null
        val out = java.io.ByteArrayOutputStream()
        var offset = 0
        ranges.forEach { out.write(original, offset, it.start - offset); offset = it.end }
        out.write(original, offset, original.size - offset)
        return out.toByteArray()
    }
}

internal class ImportQuestion(
    val id: UUID,
    val kind: ImportQuestionKind,
    val subject: Digest,
    val evidence: String,
    alternatives: List<String>,
    val answer: String? = null,
) {
    val alternatives: List<String> = java.util.List.copyOf(alternatives)
    init {
        importRequire(evidence.isNotBlank() && evidence.toByteArray().size <= 65536)
        importRequire(this.alternatives.size in 1..32 && this.alternatives.all { it.isNotBlank() && it.length <= 8192 })
        importRequire(answer == null || answer.isNotBlank() && answer.length <= 65536)
        importRequire(kind !in setOf(ImportQuestionKind.AMBIGUITY, ImportQuestionKind.CONTRADICTION) ||
            this.alternatives.size >= 2)
    }
    fun answered(value: String) = ImportQuestion(id, kind, subject, evidence, alternatives, value)
}

internal class ImportMapping(
    val sourceId: UUID,
    val sourceDigest: Digest,
    val range: ImportRange,
    targets: List<KnowledgeReference>,
) {
    val targets: List<KnowledgeReference> = java.util.List.copyOf(targets)
    init { importRequire(this.targets.isNotEmpty() && this.targets.size <= 256 && this.targets.distinct().size == this.targets.size) }
}

/** Distinct origin: never fabricate an owner review request or APPROVE capability. */
internal data class ImportedRuleOrigin(
    val importId: UUID,
    val sourceId: UUID,
    val sourceDigest: Digest,
    val range: ImportRange,
    val target: KnowledgeReference,
    val scopeDecisionId: UUID,
)

/** Original reported status is data, not a Writhelm acceptance/verification event. */
internal class ImportedHistoricalTask(
    val taskId: UUID,
    val externalId: String,
    val sourceId: UUID,
    val sourceDigest: Digest,
    val originalText: String,
    val reportedStatus: String,
    links: List<KnowledgeReference>,
) {
    val links: List<KnowledgeReference> = java.util.List.copyOf(links)
    init {
        importRequire(externalId.isNotBlank() && externalId.length <= 1024 &&
            originalText.isNotBlank() && originalText.toByteArray().size <= 1024 * 1024 &&
            reportedStatus.isNotBlank() && reportedStatus.length <= 1024 && this.links.size <= 256)
    }
}

internal data class ImportActor(val controllerId: UUID, val sessionId: String, val generation: Long)
internal data class ImportOwnershipTransfer(val id:UUID,val from:ImportActor,val target:ImportActor,
    val host:UUID,val fence:Digest?=null)
internal data class ImportCleanup(
    val sourceId: UUID,
    val before: Digest,
    val after: Digest?,
    val intentId: UUID,
    val confirmedEvidence: Digest? = null,
)

/** Facts must be produced by authenticated service/adapter paths, never model-supplied booleans. */
internal interface ImportFacts {
    fun knowledgeAvailable(reference: KnowledgeReference): Boolean
    fun sourceUnchanged(source: ImportSource): Boolean
    fun cleanupConfirmed(item: ImportCleanup, evidence: Digest): Boolean
    fun gitCheckpointReady(importId: UUID): Boolean
    /** All old cleanup writers stopped/fenced; no unresolved destructive intent may still execute. */
    fun cleanupQuiescent(importId: UUID): Boolean
    fun ownershipFenced(transfer:ImportOwnershipTransfer,evidence:Digest):Boolean=false
}

internal class ImportState internal constructor(
    val projectId: UUID,
    val importId: UUID,
    val owner: ImportActor,
    val version: Long,
    val phase: ImportPhase,
    val consent: Digest?,
    sources: Map<UUID, ImportSource>,
    questions: Map<UUID, ImportQuestion>,
    mappings: List<ImportMapping>,
    rules: List<ImportedRuleOrigin>,
    historicalTasks: Map<UUID, ImportedHistoricalTask>,
    cleanup: Map<UUID, ImportCleanup>,
    val survey: Digest?,
    val reconciliation: Digest?,
    val summary: Digest?,
    archivedSources: List<ImportSource> = emptyList(),
    val surveyManifest: ImportSurvey? = null,
    val progress: ImportProgress? = null,
    ownership:List<ImportOwnershipTransfer> = emptyList(),
    val declined:Digest?=null,
) {
    val ownership:List<ImportOwnershipTransfer> = java.util.List.copyOf(ownership)
    val ownershipFrozen get()=ownership.lastOrNull()?.fence==null && ownership.isNotEmpty()
    val sources: Map<UUID, ImportSource> = java.util.Map.copyOf(sources)
    val questions: Map<UUID, ImportQuestion> = java.util.Map.copyOf(questions)
    val mappings: List<ImportMapping> = java.util.List.copyOf(mappings)
    val rules: List<ImportedRuleOrigin> = java.util.List.copyOf(rules)
    val historicalTasks: Map<UUID, ImportedHistoricalTask> = java.util.Map.copyOf(historicalTasks)
    val cleanup: Map<UUID, ImportCleanup> = java.util.Map.copyOf(cleanup)
    val archivedSources: List<ImportSource> = java.util.List.copyOf(archivedSources)
    val ordinaryWorkAllowed get() = (phase == ImportPhase.COMPLETED || declined!=null) && !ownershipFrozen

    /** Structural restore validation. Authentication and historical effect verification are separate. */
    fun validateGraph() {
        importRequire(declined==null || phase==ImportPhase.AWAITING_CONSENT && consent==null)
        importRequire(ownership.size<=64 && ownership.map {it.id}.distinct().size==ownership.size)
        if(ownership.isNotEmpty()) {
            var actor=ownership.first().from
            ownership.forEachIndexed { i,t ->
                importRequire(t.from==actor && actor.generation>=0 && actor.generation<Long.MAX_VALUE &&
                    actor.sessionId.startsWith("ses") && actor.sessionId.length<=256 && t.target.generation==actor.generation+1 &&
                    t.target.sessionId.startsWith("ses") && t.target.sessionId.length<=256)
                if(t.fence!=null)actor=t.target else importRequire(i==ownership.lastIndex)
            }
            importRequire(owner==actor && (!ownershipFrozen || phase!=ImportPhase.COMPLETED))
        }
        importRequire(version >= 0 && owner.generation >= 0 && owner.sessionId.startsWith("ses") &&
            owner.sessionId.length <= 256)
        importRequire(sources.size <= 4096 && questions.size <= 4096 && mappings.size <= 16384 &&
            rules.size <= 16384 && historicalTasks.size <= 4096, ImportProblem.LIMIT)
        importRequire(archivedSources.size <= 4096 &&
            (sources.values + archivedSources).sumOf { it.byteLength.toLong() } <= 8L * 1024 * 1024, ImportProblem.LIMIT)
        importRequire(archivedSources.map { it.id to it.boundarySubject }.distinct().size == archivedSources.size)
        importRequire(sources.all { it.key == it.value.id } && questions.all { it.key == it.value.id } &&
            historicalTasks.all { it.key == it.value.taskId } && cleanup.all { it.key == it.value.sourceId })
        importRequire(sources.values.map { it.path }.distinct().size == sources.size)
        (sources.values + archivedSources).filter { it.kind == ImportSourceKind.MIXED_FILE }.forEach { s ->
            val q = questions[s.boundaryDecision]
            importRequire(q?.kind == ImportQuestionKind.SOURCE_BOUNDARY && q.subject == s.boundarySubject && q.answer != null)
        }
        importRequire(mappings.map { it.sourceId to it.range }.distinct().size == mappings.size)
        mappings.forEach { m ->
            val s = sources[m.sourceId]
            importRequire(s != null && s.digest == m.sourceDigest && m.range in s.ranges &&
                m.targets.all { it.revision.document.projectId == projectId })
        }
        importRequire(rules.map { it.target }.distinct().size == rules.size)
        rules.forEach { r ->
            val q = questions[r.scopeDecisionId]
            importRequire(r.importId == importId && q?.kind == ImportQuestionKind.RULE_SCOPE &&
                q.answer != null && q.subject == importRuleSubject(r.target) &&
                mappings.any { it.sourceId == r.sourceId && it.sourceDigest == r.sourceDigest &&
                    it.range == r.range && r.target in it.targets })
        }
        historicalTasks.values.forEach { t ->
            importRequire((sources[t.sourceId]?.digest == t.sourceDigest ||
                archivedSources.any { it.id == t.sourceId && it.digest == t.sourceDigest }) &&
                t.links.all { it.revision.document.projectId == projectId })
        }
        importRequire(historicalTasks.values.map { Triple(it.sourceId,it.sourceDigest,it.externalId) }.distinct().size==historicalTasks.size)
        cleanup.values.forEach { c ->
            val s = sources[c.sourceId]
            importRequire(s != null && c.before == s.digest && c.after == s.cleaned()?.let(Digest::of))
        }
        importRequire(cleanup.values.map { it.intentId }.distinct().size == cleanup.size)
        if (phase == ImportPhase.AWAITING_CONSENT) {
            importRequire(consent == null && sources.isEmpty() && questions.isEmpty() && mappings.isEmpty() &&
                rules.isEmpty() && historicalTasks.isEmpty() && cleanup.isEmpty() &&
                survey == null && reconciliation == null && summary == null && archivedSources.isEmpty())
        } else importRequire(consent != null)
        if (phase >= ImportPhase.RECONCILING) {
            importRequire(survey != null && reconciliation != null && questions.values.all { it.answer != null } &&
                sources.values.all { s -> s.ranges.all { r -> mappings.any { it.sourceId == s.id && it.range == r } } })
        } else importRequire(reconciliation == null)
        if (phase >= ImportPhase.CLEANING) importRequire(cleanup.keys == sources.keys)
        else importRequire(cleanup.values.all { it.confirmedEvidence != null })
        if (phase >= ImportPhase.FINALIZING) importRequire(cleanup.values.all { it.confirmedEvidence != null })
        importRequire((summary != null) == (phase == ImportPhase.COMPLETED))
        importRequire(survey == surveyManifest?.digest)
        surveyManifest?.let { manifest ->
            importRequire(manifest.candidates == sources.mapValues { it.value.digest })
            if (phase >= ImportPhase.RECONCILING) importRequire(manifest.unresolved.isEmpty())
        }
        progress?.let { p ->
            importRequire(version > 0 && p.basisVersion == version - 1 &&
                p.questions.toSet() == questions.values.filter { it.answer == null }.map { it.id }.toSet() &&
                p.pendingEffects.toSet() == cleanup.values.filter { it.confirmedEvidence == null }.map { it.intentId }.toSet())
        }
    }

    companion object {
        fun open(project: UUID, operation: UUID, owner: ImportActor): ImportState {
            importRequire(owner.generation >= 0 && owner.sessionId.startsWith("ses") && owner.sessionId.length <= 256)
            return ImportState(project, operation, owner, 0, ImportPhase.AWAITING_CONSENT, null,
                emptyMap(), emptyMap(), emptyList(), emptyList(), emptyMap(), emptyMap(), null, null, null)
        }
    }

    private fun copy(
        owner:ImportActor=this.owner,ownership:List<ImportOwnershipTransfer> = this.ownership,
        phase: ImportPhase = this.phase, consent: Digest? = this.consent,
        sources: Map<UUID, ImportSource> = this.sources, questions: Map<UUID, ImportQuestion> = this.questions,
        mappings: List<ImportMapping> = this.mappings, rules: List<ImportedRuleOrigin> = this.rules,
        historicalTasks: Map<UUID, ImportedHistoricalTask> = this.historicalTasks,
        cleanup: Map<UUID, ImportCleanup> = this.cleanup, survey: Digest? = this.survey,
        reconciliation: Digest? = this.reconciliation, summary: Digest? = this.summary,
        archivedSources: List<ImportSource> = this.archivedSources,
        surveyManifest: ImportSurvey? = if (survey == null) null else this.surveyManifest,
        progress: ImportProgress? = null,
        declined:Digest?=this.declined,
    ): ImportState {
        importRequire(version < Long.MAX_VALUE, ImportProblem.LIMIT)
        importRequire(sources.size <= 4096 && questions.size <= 4096 && mappings.size <= 16384 &&
            rules.size <= 16384 && historicalTasks.size <= 4096, ImportProblem.LIMIT)
        return ImportState(projectId, importId, owner, version + 1, phase, consent, sources, questions,
            mappings, rules, historicalTasks, cleanup, survey, reconciliation, summary, archivedSources,
            surveyManifest, progress,ownership,declined)
            .also { it.validateGraph() }
    }
    private fun editable() = importRequire(phase == ImportPhase.RECONSTRUCTING, ImportProblem.INVALID_PHASE)
    private fun ownershipProgress()=progress?.let {
        ImportProgress(version,it.nextStep,it.remaining,it.pendingRequests,it.pendingEffects,it.questions)
    }
    fun freezeOwnership(id:UUID,target:ImportActor,host:UUID):ImportState {
        importRequire(!ordinaryWorkAllowed && !ownershipFrozen,ImportProblem.INVALID_PHASE)
        importRequire(owner.generation<Long.MAX_VALUE && target.generation==owner.generation+1 &&
            target.sessionId.startsWith("ses") && target.sessionId.length<=256 && ownership.none {it.id==id})
        return copy(ownership=ownership+ImportOwnershipTransfer(id,owner,target,host),progress=ownershipProgress())
    }
    fun activateOwnership(id:UUID,evidence:Digest,facts:ImportFacts):ImportState {
        val transfer=ownership.lastOrNull()
        importRequire(ownershipFrozen && transfer?.id==id,ImportProblem.INVALID_PHASE)
        val pending=checkNotNull(transfer)
        importRequire(facts.ownershipFenced(pending,evidence),ImportProblem.INCOMPLETE)
        return copy(owner=pending.target,ownership=ownership.dropLast(1)+pending.copy(fence=evidence),progress=ownershipProgress())
    }
    fun authorize(actor: ImportActor, expectedVersion: Long,allowDeclined:Boolean=false) {
        importRequire(actor == owner, ImportProblem.FORBIDDEN)
        importRequire(expectedVersion == version, ImportProblem.STALE)
        importRequire(!ordinaryWorkAllowed || allowDeclined && declined!=null, ImportProblem.INVALID_PHASE)
    }
    /** Called ONLY after the owner-channel exact warning/consent receipt is authenticated. */
    fun begin(consentReceipt: Digest): ImportState {
        importRequire(phase == ImportPhase.AWAITING_CONSENT && declined==null, ImportProblem.INVALID_PHASE)
        return copy(phase = ImportPhase.RECONSTRUCTING, consent = consentReceipt)
    }
    fun decline(receipt:Digest):ImportState {
        importRequire(phase==ImportPhase.AWAITING_CONSENT && declined==null && !ownershipFrozen,ImportProblem.INVALID_PHASE)
        return copy(declined=receipt)
    }
    fun reopenDeclined():ImportState {
        importRequire(declined!=null && !ownershipFrozen,ImportProblem.INVALID_PHASE)
        return copy(declined=null)
    }
    fun ask(question: ImportQuestion): ImportState {
        editable()
        importRequire(question.answer == null && question.id !in questions, ImportProblem.CONFLICT)
        return copy(questions = questions + (question.id to question))
    }
    /** Not exposed to the importer credential: service authenticates the actual user channel. */
    fun answer(id: UUID, exactSubject: Digest, answer: String): ImportState {
        editable()
        val question = questions[id] ?: throw ImportFault(ImportProblem.INVALID_INPUT)
        importRequire(question.subject == exactSubject, ImportProblem.STALE)
        importRequire(question.answer == null, ImportProblem.CONFLICT)
        return copy(questions = questions + (id to question.answered(answer)))
    }
    fun source(source: ImportSource): ImportState {
        editable()
        importRequire(source.id !in sources && sources.values.none { it.path == source.path }, ImportProblem.CONFLICT)
        if (source.kind == ImportSourceKind.MIXED_FILE) {
            val q = questions[source.boundaryDecision] ?: throw ImportFault(ImportProblem.INCOMPLETE)
            importRequire(q.kind == ImportQuestionKind.SOURCE_BOUNDARY && q.subject == source.boundarySubject && q.answer != null,
                ImportProblem.INCOMPLETE)
        }
        return copy(sources = sources + (source.id to source), survey = null)
    }
    fun replaceSource(source: ImportSource): ImportState {
        editable()
        val previous = sources[source.id] ?: throw ImportFault(ImportProblem.INVALID_INPUT)
        importRequire(previous.path == source.path && previous.boundarySubject != source.boundarySubject)
        // A recreated file at an already cleaned path is NOT a retry of the old deletion.
        importRequire(source.id !in cleanup, ImportProblem.CONFLICT)
        if (source.kind == ImportSourceKind.MIXED_FILE) {
            val q = questions[source.boundaryDecision]
            importRequire(q?.kind == ImportQuestionKind.SOURCE_BOUNDARY &&
                q.subject == source.boundarySubject && q.answer != null, ImportProblem.INCOMPLETE)
        }
        return copy(sources = sources + (source.id to source),
            archivedSources = (archivedSources + previous).distinctBy { it.boundarySubject },
            mappings = mappings.filterNot { it.sourceId == source.id },
            rules = rules.filterNot { it.sourceId == source.id }, survey = null, reconciliation = null)
    }
    fun reopen(facts: ImportFacts): ImportState {
        importRequire(phase in setOf(ImportPhase.RECONCILING, ImportPhase.CLEANING, ImportPhase.FINALIZING),
            ImportProblem.INVALID_PHASE)
        importRequire(facts.cleanupQuiescent(importId), ImportProblem.INCOMPLETE)
        return copy(phase = ImportPhase.RECONSTRUCTING, survey = null, reconciliation = null,
            cleanup = cleanup.filterValues { it.confirmedEvidence != null })
    }
    fun map(mapping: ImportMapping, facts: ImportFacts): ImportState {
        editable()
        val s = sources[mapping.sourceId] ?: throw ImportFault(ImportProblem.INVALID_INPUT)
        importRequire(s.digest == mapping.sourceDigest && mapping.range in s.ranges)
        importRequire(mappings.none { it.sourceId == s.id && it.range == mapping.range }, ImportProblem.CONFLICT)
        importRequire(mapping.targets.all { it.revision.document.projectId == projectId && facts.knowledgeAvailable(it) },
            ImportProblem.INCOMPLETE)
        return copy(mappings = mappings + mapping)
    }
    fun inherit(rule: ImportedRuleOrigin): ImportState {
        editable()
        importRequire(rule.importId == importId && rules.none { it.target == rule.target }, ImportProblem.CONFLICT)
        importRequire(mappings.any { it.sourceId == rule.sourceId && it.sourceDigest == rule.sourceDigest &&
            it.range == rule.range && rule.target in it.targets }, ImportProblem.INCOMPLETE)
        val q = questions[rule.scopeDecisionId] ?: throw ImportFault(ImportProblem.INCOMPLETE)
        importRequire(q.kind == ImportQuestionKind.RULE_SCOPE && q.answer != null &&
            q.subject == importRuleSubject(rule.target), ImportProblem.INCOMPLETE)
        return copy(rules = rules + rule)
    }
    fun history(task: ImportedHistoricalTask, facts: ImportFacts): ImportState {
        editable()
        val source = sources[task.sourceId] ?: throw ImportFault(ImportProblem.INVALID_INPUT)
        importRequire(source.digest == task.sourceDigest && task.taskId !in historicalTasks, ImportProblem.CONFLICT)
        importRequire(task.links.all { it.revision.document.projectId == projectId && facts.knowledgeAvailable(it) },
            ImportProblem.INCOMPLETE)
        return copy(historicalTasks = historicalTasks + (task.taskId to task))
    }
    /** Declared discovery closure; semantic completeness remains the importer's responsibility. */
    fun survey(manifest: ImportSurvey): ImportState {
        editable()
        importRequire(manifest.candidates == sources.mapValues { it.value.digest })
        return copy(survey = manifest.digest, surveyManifest = manifest)
    }
    fun checkpoint(progress: ImportProgress): ImportState {
        importRequire(!ordinaryWorkAllowed && phase != ImportPhase.AWAITING_CONSENT, ImportProblem.INVALID_PHASE)
        importRequire(progress.basisVersion == version, ImportProblem.STALE)
        return copy(progress = progress)
    }
    fun reconcile(selfCheck: Digest, facts: ImportFacts): ImportState {
        editable()
        importRequire(survey != null && surveyManifest?.unresolved?.isEmpty() == true &&
            questions.values.all { it.answer != null }, ImportProblem.INCOMPLETE)
        importRequire(sources.values.all { s -> s.ranges.all { r ->
            mappings.any { it.sourceId == s.id && it.sourceDigest == s.digest && it.range == r }
        } }, ImportProblem.INCOMPLETE)
        importRequire(mappings.flatMap { it.targets }.all(facts::knowledgeAvailable), ImportProblem.INCOMPLETE)
        importRequire(sources.values.all { source ->
            val effect = cleanup[source.id]
            if (effect?.confirmedEvidence != null) facts.cleanupConfirmed(effect, effect.confirmedEvidence)
            else facts.sourceUnchanged(source)
        }, ImportProblem.SOURCE_CHANGED)
        return copy(phase = ImportPhase.RECONCILING, reconciliation = selfCheck)
    }
    fun prepareCleanup(intents: Map<UUID, UUID>, facts: ImportFacts): ImportState {
        importRequire(phase == ImportPhase.RECONCILING, ImportProblem.INVALID_PHASE)
        importRequire(intents.keys == sources.keys - cleanup.keys && intents.values.distinct().size == intents.size)
        importRequire(intents.values.none { next -> cleanup.values.any { it.intentId == next } })
        importRequire(sources.values.filter { it.id !in cleanup }.all(facts::sourceUnchanged), ImportProblem.SOURCE_CHANGED)
        return copy(phase = ImportPhase.CLEANING, cleanup = cleanup + sources.filterKeys { it !in cleanup }.mapValues { (id, s) ->
            ImportCleanup(id, s.digest, s.cleaned()?.let(Digest::of), intents.getValue(id))
        })
    }
    fun confirmCleanup(source: UUID, evidence: Digest, facts: ImportFacts): ImportState {
        importRequire(phase == ImportPhase.CLEANING, ImportProblem.INVALID_PHASE)
        val item = cleanup[source] ?: throw ImportFault(ImportProblem.INVALID_INPUT)
        importRequire(item.confirmedEvidence == null, ImportProblem.CONFLICT)
        importRequire(facts.cleanupConfirmed(item, evidence), ImportProblem.INCOMPLETE)
        return copy(cleanup = cleanup + (source to item.copy(confirmedEvidence = evidence)))
    }
    fun finishCleanup(): ImportState {
        importRequire(phase == ImportPhase.CLEANING, ImportProblem.INVALID_PHASE)
        importRequire(cleanup.values.all { it.confirmedEvidence != null }, ImportProblem.INCOMPLETE)
        return copy(phase = ImportPhase.FINALIZING)
    }
    fun complete(summary: Digest, facts: ImportFacts): ImportState {
        importRequire(phase == ImportPhase.FINALIZING, ImportProblem.INVALID_PHASE)
        importRequire(facts.gitCheckpointReady(importId), ImportProblem.INCOMPLETE)
        importRequire(mappings.flatMap { it.targets }.all(facts::knowledgeAvailable), ImportProblem.INCOMPLETE)
        return copy(phase = ImportPhase.COMPLETED, summary = summary)
    }
}
