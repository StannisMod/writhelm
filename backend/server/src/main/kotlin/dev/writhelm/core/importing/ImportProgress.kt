// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.importing

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import java.util.UUID

/** Declared inventory closure, not a mechanical proof of semantic discovery. */
internal class ImportSurvey(
    visitedAreas: List<String>,
    candidates: Map<UUID, Digest>,
    excluded: Map<String, String>,
    unresolved: List<String>,
) {
    val visitedAreas: List<String> = java.util.List.copyOf(visitedAreas)
    val candidates: Map<UUID, Digest> = java.util.Map.copyOf(candidates)
    val excluded: Map<String, String> = java.util.Map.copyOf(excluded)
    val unresolved: List<String> = java.util.List.copyOf(unresolved)
    init {
        importRequire(this.visitedAreas.isNotEmpty() && this.visitedAreas.size <= 4096 &&
            this.candidates.size <= 4096 && this.excluded.size <= 4096 && this.unresolved.size <= 4096)
        importRequire(this.visitedAreas.distinct().size == this.visitedAreas.size &&
            (this.visitedAreas + this.excluded.keys + this.unresolved).all { it.length <= 4096 })
        importRequire(this.excluded.values.all { it.isNotBlank() && it.length <= 8192 })
    }
    fun json() = obj("visitedAreas" to JArray(visitedAreas.sorted().map(::str)),
        "candidates" to JArray(candidates.entries.sortedBy { it.key.toString() }.map {
            obj("sourceId" to uuid(it.key), "digest" to digest(it.value))
        }), "excluded" to JArray(excluded.entries.sortedBy { it.key }.map {
            obj("path" to str(it.key), "reason" to str(it.value))
        }), "unresolved" to JArray(unresolved.sorted().map(::str)))
    val digest: Digest get() = Digest.of(StrictJson.encode(json()))
    companion object {
        fun decode(v: JsonValue): ImportSurvey {
            val f = v.fields("visitedAreas", "candidates", "excluded", "unresolved")
            val candidates = f.getValue("candidates").list().map {
                val a = it.fields("sourceId", "digest")
                uuid(a.getValue("sourceId")) to digest(a.getValue("digest"))
            }
            val excluded = f.getValue("excluded").list().map {
                val a = it.fields("path", "reason")
                a.getValue("path").string() to a.getValue("reason").string()
            }
            shape(candidates.map { it.first }.distinct().size == candidates.size &&
                excluded.map { it.first }.distinct().size == excluded.size)
            return ImportSurvey(f.getValue("visitedAreas").list().map { it.string() }, candidates.toMap(),
                excluded.toMap(), f.getValue("unresolved").list().map { it.string() })
        }
    }
}

internal class ImportProgress(
    val basisVersion: Long,
    val nextStep: String,
    remaining: List<String>,
    pendingRequests: List<UUID>,
    pendingEffects: List<UUID>,
    questions: List<UUID>,
) {
    val remaining: List<String> = java.util.List.copyOf(remaining)
    val pendingRequests: List<UUID> = java.util.List.copyOf(pendingRequests)
    val pendingEffects: List<UUID> = java.util.List.copyOf(pendingEffects)
    val questions: List<UUID> = java.util.List.copyOf(questions)
    init {
        importRequire(basisVersion >= 0 && nextStep.isNotBlank() && nextStep.length <= 8192 &&
            this.remaining.size <= 4096 && this.remaining.all { it.isNotBlank() && it.length <= 8192 })
        listOf(this.pendingRequests, this.pendingEffects, this.questions).forEach {
            importRequire(it.size <= 4096 && it.distinct().size == it.size)
        }
    }
    fun json() = obj("basisVersion" to str(basisVersion.toString()), "nextStep" to str(nextStep),
        "remaining" to JArray(remaining.map(::str)),
        "pendingRequests" to JArray(pendingRequests.sortedBy { it.toString() }.map(::uuid)),
        "pendingEffects" to JArray(pendingEffects.sortedBy { it.toString() }.map(::uuid)),
        "questions" to JArray(questions.sortedBy { it.toString() }.map(::uuid)))
    companion object {
        fun decode(v: JsonValue): ImportProgress {
            val f = v.fields("basisVersion", "nextStep", "remaining", "pendingRequests", "pendingEffects", "questions")
            val raw = f.getValue("basisVersion").string()
            shape(raw.matches(Regex("0|[1-9][0-9]*")))
            val version = raw.toLongOrNull() ?: refuse(CodecProblem.INVALID_SHAPE)
            return ImportProgress(version, f.getValue("nextStep").string(),
                f.getValue("remaining").list().map { it.string() },
                f.getValue("pendingRequests").list().map(::uuid),
                f.getValue("pendingEffects").list().map(::uuid), f.getValue("questions").list().map(::uuid))
        }
    }
}
