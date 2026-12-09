// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import java.util.UUID

internal sealed interface ImportPayload {
    data class Begin(val consentReceipt: Digest) : ImportPayload
    data class Source(val source: ImportSource) : ImportPayload
    data class ReplaceSource(val source: ImportSource) : ImportPayload
    data object Reopen : ImportPayload
    data class Mapping(val mapping: ImportMapping) : ImportPayload
    data class Question(val question: ImportQuestion) : ImportPayload
    data class Answer(val id: UUID, val subject: Digest, val answer: String) : ImportPayload
    data class Rule(val rule: ImportedRuleOrigin) : ImportPayload
    data class History(val task: ImportedHistoricalTask) : ImportPayload
    data class Survey(val survey: ImportSurvey) : ImportPayload
    data class Checkpoint(val progress: ImportProgress) : ImportPayload
    data class Reconcile(val selfCheck: Digest) : ImportPayload
    class PrepareCleanup(intents: Map<UUID, UUID>) : ImportPayload {
        val intents: Map<UUID, UUID> = java.util.Map.copyOf(intents)
    }
    data class ConfirmCleanup(val source: UUID, val evidence: Digest) : ImportPayload
    data object FinishCleanup : ImportPayload
    data class Complete(val summary: Digest) : ImportPayload
    data class FreezeOwnership(val id:UUID,val target:ImportActor,val host:UUID):ImportPayload
    data class ActivateOwnership(val id:UUID,val evidence:Digest):ImportPayload
    data class Decline(val receipt:Digest):ImportPayload
    data object ReopenDeclined:ImportPayload
}
internal data class ImportCommand(
    val projectId: UUID,
    val importId: UUID,
    val requestKey: UUID,
    val expectedVersion: Long,
    val expectedOwnershipGeneration: Long,
    val payload: ImportPayload,
)

/** Supplied by service authentication, not decoded from a caller's command body. */
internal enum class ImportCallerRole { IMPORTER, OWNER_CHANNEL, EFFECT_ADAPTER }
internal data class ImportAdmission(val projectId: UUID, val importId: UUID, val owner: ImportActor,
    val role: ImportCallerRole)

internal object ImportCommandCodec {
    private fun count(s: JsonValue): Long {
        val v = s.string()
        shape(v.matches(Regex("0|[1-9][0-9]*")))
        return v.toLongOrNull()?.takeIf { it >= 0 } ?: refuse(CodecProblem.INVALID_SHAPE)
    }
    fun tag(p: ImportPayload): String = when (p) {
        is ImportPayload.Begin -> "begin_import"
        is ImportPayload.Source -> "record_source"
        is ImportPayload.ReplaceSource -> "replace_source"
        ImportPayload.Reopen -> "reopen_import"
        is ImportPayload.Mapping -> "record_mapping"
        is ImportPayload.Question -> "ask_import_question"
        is ImportPayload.Answer -> "resolve_import_question"
        is ImportPayload.Rule -> "inherit_rule"
        is ImportPayload.History -> "import_historical_task"
        is ImportPayload.Survey -> "record_survey"
        is ImportPayload.Checkpoint -> "record_import_continuation"
        is ImportPayload.Reconcile -> "record_reconciliation"
        is ImportPayload.PrepareCleanup -> "prepare_cleanup"
        is ImportPayload.ConfirmCleanup -> "observe_cleanup_effect"
        ImportPayload.FinishCleanup -> "finish_cleanup"
        is ImportPayload.Complete -> "finalize_import"
        is ImportPayload.FreezeOwnership -> "freeze_ownership"
        is ImportPayload.ActivateOwnership -> "activate_ownership"
        is ImportPayload.Decline -> "decline_import"
        ImportPayload.ReopenDeclined -> "reopen_declined_import"
    }
    private fun payload(p: ImportPayload): JsonValue = when (p) {
        is ImportPayload.Begin -> obj("consentReceipt" to digest(p.consentReceipt))
        is ImportPayload.Source -> ImportCodec.source(p.source)
        is ImportPayload.ReplaceSource -> ImportCodec.source(p.source)
        ImportPayload.Reopen -> obj()
        is ImportPayload.Mapping -> ImportCodec.mapping(p.mapping)
        is ImportPayload.Question -> ImportCodec.question(p.question)
        is ImportPayload.Answer -> obj("id" to uuid(p.id), "subject" to digest(p.subject), "answer" to str(p.answer))
        is ImportPayload.Rule -> ImportCodec.rule(p.rule)
        is ImportPayload.History -> ImportCodec.task(p.task)
        is ImportPayload.Survey -> p.survey.json()
        is ImportPayload.Checkpoint -> p.progress.json()
        is ImportPayload.Reconcile -> obj("selfCheck" to digest(p.selfCheck))
        is ImportPayload.PrepareCleanup -> obj("intents" to JArray(p.intents.entries.sortedBy { it.key.toString() }
            .map { obj("sourceId" to uuid(it.key), "intentId" to uuid(it.value)) }))
        is ImportPayload.ConfirmCleanup -> obj("sourceId" to uuid(p.source), "evidence" to digest(p.evidence))
        ImportPayload.FinishCleanup -> obj()
        is ImportPayload.Complete -> obj("summary" to digest(p.summary))
        is ImportPayload.FreezeOwnership -> obj("id" to uuid(p.id),"target" to ImportCodec.actor(p.target),"host" to uuid(p.host))
        is ImportPayload.ActivateOwnership -> obj("id" to uuid(p.id),"evidence" to digest(p.evidence))
        is ImportPayload.Decline -> obj("receipt" to digest(p.receipt))
        ImportPayload.ReopenDeclined -> obj()
    }
    fun encode(c: ImportCommand): ByteArray {
        shape(c.expectedVersion >= 0 && c.expectedOwnershipGeneration >= 0)
        return StrictJson.encode(obj("formatVersion" to num(1), "projectId" to uuid(c.projectId),
            "importId" to uuid(c.importId), "requestKey" to uuid(c.requestKey),
            "expectedVersion" to str(c.expectedVersion.toString()),
            "expectedOwnershipGeneration" to str(c.expectedOwnershipGeneration.toString()),
            "operation" to str(tag(c.payload)), "payload" to payload(c.payload)), 2 * 1024 * 1024)
    }
    fun fingerprint(c: ImportCommand): Digest = Digest.of(encode(c))
    fun decode(bytes: ByteArray): ImportCommand {
        val f = StrictJson.decode(bytes, JsonLimits(bytes = 2 * 1024 * 1024, stringBytes = 1536 * 1024)).fields(
            "formatVersion", "projectId", "importId", "requestKey", "expectedVersion",
            "expectedOwnershipGeneration", "operation", "payload")
        shape(f.getValue("formatVersion") == JNumber(1))
        val raw = f.getValue("payload")
        fun field(name: String) = raw.fields(name).getValue(name)
        val p = try {
            when (f.getValue("operation").string()) {
                "begin_import" -> ImportPayload.Begin(digest(field("consentReceipt")))
                "record_source" -> ImportPayload.Source(ImportCodec.source(raw))
                "replace_source" -> ImportPayload.ReplaceSource(ImportCodec.source(raw))
                "reopen_import" -> { raw.fields(); ImportPayload.Reopen }
                "record_mapping" -> ImportPayload.Mapping(ImportCodec.mapping(raw))
                "ask_import_question" -> ImportPayload.Question(ImportCodec.question(raw))
                "resolve_import_question" -> {
                    val v = raw.fields("id", "subject", "answer")
                    ImportPayload.Answer(uuid(v.getValue("id")), digest(v.getValue("subject")), v.getValue("answer").string())
                }
                "inherit_rule" -> ImportPayload.Rule(ImportCodec.rule(raw))
                "import_historical_task" -> ImportPayload.History(ImportCodec.task(raw))
                "record_survey" -> ImportPayload.Survey(ImportSurvey.decode(raw))
                "record_import_continuation" -> ImportPayload.Checkpoint(ImportProgress.decode(raw))
                "record_reconciliation" -> ImportPayload.Reconcile(digest(field("selfCheck")))
                "prepare_cleanup" -> {
                    val pairs = field("intents").list().map {
                        val v = it.fields("sourceId", "intentId")
                        uuid(v.getValue("sourceId")) to uuid(v.getValue("intentId"))
                    }
                    shape(pairs.map { it.first }.distinct().size == pairs.size)
                    ImportPayload.PrepareCleanup(pairs.toMap())
                }
                "observe_cleanup_effect" -> {
                    val v = raw.fields("sourceId", "evidence")
                    ImportPayload.ConfirmCleanup(uuid(v.getValue("sourceId")), digest(v.getValue("evidence")))
                }
                "finish_cleanup" -> { raw.fields(); ImportPayload.FinishCleanup }
                "finalize_import" -> ImportPayload.Complete(digest(field("summary")))
                "freeze_ownership" -> {
                    val v=raw.fields("id","target","host")
                    ImportPayload.FreezeOwnership(uuid(v.getValue("id")),ImportCodec.actor(v.getValue("target")),uuid(v.getValue("host")))
                }
                "activate_ownership" -> {
                    val v=raw.fields("id","evidence")
                    ImportPayload.ActivateOwnership(uuid(v.getValue("id")),digest(v.getValue("evidence")))
                }
                "decline_import" -> ImportPayload.Decline(digest(field("receipt")))
                "reopen_declined_import" -> {raw.fields();ImportPayload.ReopenDeclined}
                else -> refuse(CodecProblem.INVALID_SHAPE)
            }
        } catch (_: ImportFault) { refuse(CodecProblem.INVALID_SHAPE) }
        return ImportCommand(uuid(f.getValue("projectId")), uuid(f.getValue("importId")), uuid(f.getValue("requestKey")),
            count(f.getValue("expectedVersion")), count(f.getValue("expectedOwnershipGeneration")), p)
    }
}

/** Pure current-state reducer; publication, receipt replay and native effects remain store responsibilities. */
internal object ImportReduction {
    fun evaluate(state: ImportState, command: ImportCommand, admission: ImportAdmission, facts: ImportFacts): ImportState {
        importRequire(command.projectId == state.projectId && command.importId == state.importId &&
            admission.projectId == state.projectId && admission.importId == state.importId, ImportProblem.FORBIDDEN)
        importRequire(command.expectedOwnershipGeneration == admission.owner.generation, ImportProblem.STALE)
        state.authorize(admission.owner, command.expectedVersion,command.payload is ImportPayload.ReopenDeclined)
        importRequire(!state.ownershipFrozen || command.payload is ImportPayload.ActivateOwnership,ImportProblem.INVALID_PHASE)
        val role = when (command.payload) {
            is ImportPayload.Begin, is ImportPayload.Answer,is ImportPayload.FreezeOwnership,
            is ImportPayload.ActivateOwnership -> ImportCallerRole.OWNER_CHANNEL
            is ImportPayload.Decline,ImportPayload.ReopenDeclined -> ImportCallerRole.OWNER_CHANNEL
            is ImportPayload.ConfirmCleanup -> ImportCallerRole.EFFECT_ADAPTER
            else -> ImportCallerRole.IMPORTER
        }
        importRequire(admission.role == role, ImportProblem.FORBIDDEN)
        return when (val p = command.payload) {
            is ImportPayload.Begin -> state.begin(p.consentReceipt)
            is ImportPayload.Source -> state.source(p.source)
            is ImportPayload.ReplaceSource -> state.replaceSource(p.source)
            ImportPayload.Reopen -> state.reopen(facts)
            is ImportPayload.Mapping -> state.map(p.mapping, facts)
            is ImportPayload.Question -> state.ask(p.question)
            is ImportPayload.Answer -> state.answer(p.id, p.subject, p.answer)
            is ImportPayload.Rule -> state.inherit(p.rule)
            is ImportPayload.History -> state.history(p.task, facts)
            is ImportPayload.Survey -> state.survey(p.survey)
            is ImportPayload.Checkpoint -> state.checkpoint(p.progress)
            is ImportPayload.Reconcile -> state.reconcile(p.selfCheck, facts)
            is ImportPayload.PrepareCleanup -> state.prepareCleanup(p.intents, facts)
            is ImportPayload.ConfirmCleanup -> state.confirmCleanup(p.source, p.evidence, facts)
            ImportPayload.FinishCleanup -> state.finishCleanup()
            is ImportPayload.Complete -> state.complete(p.summary, facts)
            is ImportPayload.FreezeOwnership -> state.freezeOwnership(p.id,p.target,p.host)
            is ImportPayload.ActivateOwnership -> state.activateOwnership(p.id,p.evidence,facts)
            is ImportPayload.Decline -> state.decline(p.receipt)
            ImportPayload.ReopenDeclined -> state.reopenDeclined()
        }
    }
}
