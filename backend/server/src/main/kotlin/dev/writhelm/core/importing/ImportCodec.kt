// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import java.util.Base64
import java.util.UUID

/** Candidate import1 snapshot codec. Not registered in the service/store until joint admission exists. */
internal object ImportCodec {
    private val limits = JsonLimits(bytes = 16 * 1024 * 1024, stringBytes = 2 * 1024 * 1024,
        collection = 16384, tokens = 500000)
    private fun optional(d: Digest?) = d?.let(::digest) ?: JNull
    private fun optional(v: JsonValue): Digest? = if (v == JNull) null else digest(v)
    private fun range(r: ImportRange) = obj("start" to num(r.start), "end" to num(r.end))
    private fun range(v: JsonValue): ImportRange {
        val f = v.fields("start", "end")
        return ImportRange(f.getValue("start").int(), f.getValue("end").int())
    }
    private fun <T> array(values: Collection<T>, encode: (T) -> JsonValue) = JArray(values.map(encode))
    private inline fun <reified T : Enum<T>> enumeration(v: JsonValue): T =
        enumValues<T>().singleOrNull { it.name == v.string() } ?: refuse(CodecProblem.INVALID_SHAPE)
    private fun counter(v: JsonValue): Long {
        val s = v.string()
        shape(s.matches(Regex("0|[1-9][0-9]*")))
        return s.toLongOrNull()?.takeIf { it >= 0 } ?: refuse(CodecProblem.INVALID_SHAPE)
    }
    internal fun actor(v:ImportActor)=obj("controllerId" to uuid(v.controllerId),"sessionId" to str(v.sessionId),
        "generation" to str(v.generation.toString()))
    internal fun actor(v:JsonValue):ImportActor {
        val f=v.fields("controllerId","sessionId","generation")
        return ImportActor(uuid(f.getValue("controllerId")),f.getValue("sessionId").string(),counter(f.getValue("generation")))
    }
    private fun transfer(v:ImportOwnershipTransfer)=obj("id" to uuid(v.id),"from" to actor(v.from),
        "target" to actor(v.target),"host" to uuid(v.host),"fence" to optional(v.fence))
    private fun transfer(v:JsonValue):ImportOwnershipTransfer {
        val f=v.fields("id","from","target","host","fence")
        return ImportOwnershipTransfer(uuid(f.getValue("id")),actor(f.getValue("from")),actor(f.getValue("target")),
            uuid(f.getValue("host")),optional(f.getValue("fence")))
    }
    internal fun source(s: ImportSource) = obj(
        "id" to uuid(s.id), "path" to str(s.path), "kind" to str(s.kind.name),
        "content" to str(Base64.getEncoder().encodeToString(s.bytes())), "digest" to digest(s.digest),
        "ranges" to array(s.ranges, ::range), "boundaryDecision" to (s.boundaryDecision?.let(::uuid) ?: JNull))
    internal fun source(v: JsonValue): ImportSource {
        val f = v.fields("id", "path", "kind", "content", "digest", "ranges", "boundaryDecision")
        val raw = f.getValue("content").string()
        val bytes = try { Base64.getDecoder().decode(raw) } catch (_: IllegalArgumentException) {
            refuse(CodecProblem.INVALID_SHAPE)
        }
        shape(Base64.getEncoder().encodeToString(bytes) == raw)
        val result = ImportSource(uuid(f.getValue("id")), f.getValue("path").string(),
            enumeration(f.getValue("kind")), bytes, f.getValue("ranges").list().map(::range),
            f.getValue("boundaryDecision").let { if (it == JNull) null else uuid(it) })
        shape(result.digest == digest(f.getValue("digest")))
        return result
    }
    internal fun question(q: ImportQuestion) = obj(
        "id" to uuid(q.id), "kind" to str(q.kind.name), "subject" to digest(q.subject),
        "evidence" to str(q.evidence), "alternatives" to array(q.alternatives, ::str),
        "answer" to (q.answer?.let(::str) ?: JNull))
    internal fun question(v: JsonValue): ImportQuestion {
        val f = v.fields("id", "kind", "subject", "evidence", "alternatives", "answer")
        return ImportQuestion(uuid(f.getValue("id")), enumeration(f.getValue("kind")), digest(f.getValue("subject")),
            f.getValue("evidence").string(), f.getValue("alternatives").list().map { it.string() },
            f.getValue("answer").let { if (it == JNull) null else it.string() })
    }
    internal fun mapping(m: ImportMapping) = obj("sourceId" to uuid(m.sourceId), "sourceDigest" to digest(m.sourceDigest),
        "range" to range(m.range), "targets" to array(m.targets, ::reference))
    internal fun mapping(v: JsonValue): ImportMapping {
        val f = v.fields("sourceId", "sourceDigest", "range", "targets")
        return ImportMapping(uuid(f.getValue("sourceId")), digest(f.getValue("sourceDigest")),
            range(f.getValue("range")), f.getValue("targets").list().map(::reference))
    }
    internal fun rule(r: ImportedRuleOrigin) = obj("importId" to uuid(r.importId), "sourceId" to uuid(r.sourceId),
        "sourceDigest" to digest(r.sourceDigest), "range" to range(r.range), "target" to reference(r.target),
        "scopeDecisionId" to uuid(r.scopeDecisionId))
    internal fun rule(v: JsonValue): ImportedRuleOrigin {
        val f = v.fields("importId", "sourceId", "sourceDigest", "range", "target", "scopeDecisionId")
        return ImportedRuleOrigin(uuid(f.getValue("importId")), uuid(f.getValue("sourceId")),
            digest(f.getValue("sourceDigest")), range(f.getValue("range")), reference(f.getValue("target")),
            uuid(f.getValue("scopeDecisionId")))
    }
    internal fun task(t: ImportedHistoricalTask) = obj("taskId" to uuid(t.taskId), "externalId" to str(t.externalId),
        "sourceId" to uuid(t.sourceId), "sourceDigest" to digest(t.sourceDigest), "originalText" to str(t.originalText),
        "reportedStatus" to str(t.reportedStatus), "links" to array(t.links, ::reference))
    internal fun task(v: JsonValue): ImportedHistoricalTask {
        val f = v.fields("taskId", "externalId", "sourceId", "sourceDigest", "originalText", "reportedStatus", "links")
        return ImportedHistoricalTask(uuid(f.getValue("taskId")), f.getValue("externalId").string(),
            uuid(f.getValue("sourceId")), digest(f.getValue("sourceDigest")), f.getValue("originalText").string(),
            f.getValue("reportedStatus").string(), f.getValue("links").list().map(::reference))
    }
    private fun cleanup(c: ImportCleanup) = obj("sourceId" to uuid(c.sourceId), "before" to digest(c.before),
        "after" to optional(c.after), "intentId" to uuid(c.intentId), "confirmedEvidence" to optional(c.confirmedEvidence))
    private fun cleanup(v: JsonValue): ImportCleanup {
        val f = v.fields("sourceId", "before", "after", "intentId", "confirmedEvidence")
        return ImportCleanup(uuid(f.getValue("sourceId")), digest(f.getValue("before")), optional(f.getValue("after")),
            uuid(f.getValue("intentId")), optional(f.getValue("confirmedEvidence")))
    }
    fun encode(s: ImportState): ByteArray {
        s.validateGraph()
        val legacy=obj("formatVersion" to num(1), "projectId" to uuid(s.projectId),
            "importId" to uuid(s.importId), "owner" to obj("controllerId" to uuid(s.owner.controllerId),
                "sessionId" to str(s.owner.sessionId), "generation" to str(s.owner.generation.toString())),
            "version" to str(s.version.toString()), "phase" to str(s.phase.name), "consent" to optional(s.consent),
            "sources" to array(s.sources.values.sortedBy { it.id.toString() }, ::source),
            "questions" to array(s.questions.values.sortedBy { it.id.toString() }, ::question),
            "mappings" to array(s.mappings.sortedWith(compareBy({ it.sourceId.toString() }, { it.range.start })), ::mapping),
            "rules" to array(s.rules.sortedBy { StrictJson.encode(reference(it.target)).decodeToString() }, ::rule),
            "historicalTasks" to array(s.historicalTasks.values.sortedBy { it.taskId.toString() }, ::task),
            "cleanup" to array(s.cleanup.values.sortedBy { it.sourceId.toString() }, ::cleanup),
            "archivedSources" to array(s.archivedSources.sortedWith(compareBy({ it.id.toString() }, { it.boundarySubject.hex })), ::source),
            "surveyManifest" to (s.surveyManifest?.json() ?: JNull), "progress" to (s.progress?.json() ?: JNull),
            "survey" to optional(s.survey), "reconciliation" to optional(s.reconciliation), "summary" to optional(s.summary))
        var extended=legacy
        if(s.ownership.isNotEmpty())extended=JObject(extended.entries+("ownership" to array(s.ownership,::transfer)))
        if(s.declined!=null)extended=JObject(extended.entries+("declined" to digest(s.declined)))
        return StrictJson.encode(extended,limits.bytes)
    }
    private fun <T> unique(values: List<T>, key: (T) -> UUID): Map<UUID, T> {
        shape(values.map(key).distinct().size == values.size)
        return values.associateBy(key)
    }
    fun decode(bytes: ByteArray): ImportState {
        val decoded=StrictJson.decode(bytes,limits) as? JObject ?: refuse(CodecProblem.INVALID_SHAPE)
        val ownership=decoded.entries["ownership"]?.let {
            val values=it.list();shape(values.isNotEmpty() && values.size<=64);values.map(::transfer)
        } ?: emptyList()
        val declined=decoded.entries["declined"]?.let(::digest)
        val f = JObject(decoded.entries-"ownership"-"declined").fields("formatVersion", "projectId", "importId", "owner", "version",
            "phase", "consent", "sources", "questions", "mappings", "rules", "historicalTasks", "cleanup",
            "survey", "reconciliation", "summary", "archivedSources", "surveyManifest", "progress")
        shape(f.getValue("formatVersion") == JNumber(1))
        val owner = f.getValue("owner").fields("controllerId", "sessionId", "generation")
        return try {
            ImportState(uuid(f.getValue("projectId")), uuid(f.getValue("importId")),
                ImportActor(uuid(owner.getValue("controllerId")), owner.getValue("sessionId").string(),
                    counter(owner.getValue("generation"))), counter(f.getValue("version")),
                enumeration(f.getValue("phase")), optional(f.getValue("consent")),
                unique(f.getValue("sources").list().map(::source)) { it.id },
                unique(f.getValue("questions").list().map(::question)) { it.id },
                f.getValue("mappings").list().map(::mapping), f.getValue("rules").list().map(::rule),
                unique(f.getValue("historicalTasks").list().map(::task)) { it.taskId },
                unique(f.getValue("cleanup").list().map(::cleanup)) { it.sourceId },
                optional(f.getValue("survey")), optional(f.getValue("reconciliation")), optional(f.getValue("summary")),
                f.getValue("archivedSources").list().map(::source),
                f.getValue("surveyManifest").let { if (it == JNull) null else ImportSurvey.decode(it) },
                f.getValue("progress").let { if (it == JNull) null else ImportProgress.decode(it) },ownership,declined)
                .also { it.validateGraph() }
        } catch (_: ImportFault) {
            refuse(CodecProblem.INVALID_GRAPH)
        }
    }
}
