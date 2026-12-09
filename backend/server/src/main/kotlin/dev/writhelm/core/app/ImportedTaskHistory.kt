// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.importing.*
import dev.writhelm.core.store.*
import dev.writhelm.core.work.*
import java.util.UUID

/** A projection of retained import records, not fabricated executable contracts or work results.
 * Revision zero is the historical revision within the stable task identity; importId is provenance.
 * External labels are never global task keys. */
internal class ImportedTaskHistory private constructor(
    val key: WorkKey.TaskRevision,
    val importId: UUID,
    val task: ImportedHistoricalTask,
) {
    fun json(work:WorkState?): JsonValue = obj(
        "key" to StrictJson.decode(identityCodec.encodeKey(key)),
        "kind" to str("imported-history"),
        "externalId" to str(task.externalId),
        "reportedStatus" to str(task.reportedStatus),
        "originalText" to str(task.originalText),
        "links" to JArray(task.links.map(::reference)),
        "origin" to obj("importId" to uuid(importId),"sourceId" to uuid(task.sourceId),
            "sourceDigest" to digest(task.sourceDigest)),
        "executable" to JBoolean(false),
        "verifiedByImport" to JBoolean(false),
        "continuations" to JArray(work?.records?.keys.orEmpty().mapNotNull { identity ->
            (identity.key as? WorkKey.TaskRevision)?.takeIf {
                identity.family==WorkFamily.TASK_REVISIONS && it.taskId==key.taskId && it.revision>0
            }
        }.sortedBy { it.revision }.map { StrictJson.decode(identityCodec.encodeKey(it)) }),
    )

    companion object {
        fun permitsRevision(rows:List<ImportedTaskHistory>,key:WorkKey.TaskRevision,data:WTaskRevisions):Boolean =
            rows.none { it.key.taskId==key.taskId } ||
                key.revision>0 && (data.state!="executable" || data.stages.isNotEmpty())
        fun validateWork(rows:List<ImportedTaskHistory>,work:WorkState?) {
            rows.forEach { row ->
                integrity(work?.records?.containsKey(WorkRecordIdentity(WorkFamily.TASK_REVISIONS,row.key))!=true)
            }
            work?.records?.values?.filter { it.identity.family==WorkFamily.TASK_REVISIONS }?.forEach {
                integrity(permitsRevision(rows,it.identity.key as WorkKey.TaskRevision,(it.payload as WTaskRevisionsPayload).value))
            }
        }
        fun derive(records: Collection<ImportStoreRecord>,project: UUID): List<ImportedTaskHistory> {
            val rows=records.filter { it.state.projectId==project && it.state.phase==ImportPhase.COMPLETED }
                .flatMap { record -> record.state.historicalTasks.values.map { task ->
                    ImportedTaskHistory(WorkKey.TaskRevision(project,task.taskId,0),
                        record.state.importId,task)
                } }
            integrity(rows.map { it.key.taskId }.distinct().size==rows.size)
            return rows.sortedWith(compareBy({ it.task.externalId },{ it.key.taskId.toString() }))
        }
    }
}
