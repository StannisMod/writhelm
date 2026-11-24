// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

import dev.writhelm.core.app.JointFixture
import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.Digest
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

class TaskStagesTest {
    private fun id(n:Int)=UUID(0,n.toLong())
    private val fixture=JointFixture()
    private val legacy=fixture.base.work.getValue(fixture.task.projectId).task(fixture.task)
    private val stage=WTaskStage(id(3000),"Exact contract is reconstructed",listOf("implementation","module-A"),
        listOf("Preserve every condition and exception."),emptyList(),listOf("Compare source and target bytes."))
    private val task=legacy.copy(stages=listOf(stage))
    private fun record(value:WTaskRevisions)=WorkRecord(WorkRecordIdentity(WorkFamily.TASK_REVISIONS,fixture.task),
        WTaskRevisionsPayload(value))

    @Test fun `stages belong to immutable task revision and preserve task-wide authority and legacy bytes`() {
        val codec=WorkCodec()
        val before=codec.encodeRecord(record(legacy))
        assertFalse((encodeWTaskRevisions(legacy) as JObject).entries.containsKey("stages"))
        assertContentEquals(before,codec.encodeRecord(codec.decodeRecord(before)))
        val bytes=codec.encodeRecord(record(task))
        val restored=(codec.decodeRecord(bytes).payload as WTaskRevisionsPayload).value
        assertEquals(task,restored)
        assertEquals(legacy,restored.copy(stages=emptyList()))
        assertContentEquals(bytes,codec.encodeRecord(codec.decodeRecord(bytes)))
        val command=WorkCommand(id(3001),fixture.task.projectId,
            CCreateTaskRevisionOperation(CCreateTaskRevision(fixture.task,task,null,emptyList())))
        assertEquals(task,(codec.decodeCommand(codec.encodeCommand(command)).operation as CCreateTaskRevisionOperation).value.data)
    }

    @Test fun `empty extension duplicate stage identities and dirty stage bases are refused`() {
        val encoded=encodeWTaskRevisions(legacy) as JObject
        assertFailsWith<CodecFault> { decodeWTaskRevisions(JObject(encoded.entries+("stages" to JArray(emptyList())))) }
        assertFailsWith<CodecFault> { WorkCodec().encodeRecord(record(task.copy(stages=listOf(stage,stage)))) }
        val dirty=legacy.base!!.code.map { it.copy(dirtyContentDigest=Digest.of("dirty".toByteArray())) }
        assertFailsWith<CodecFault> { WorkCodec().encodeRecord(record(task.copy(base=legacy.base!!.copy(code=dirty)))) }
        val noCommit=legacy.base!!.code.map { it.copy(commit=null) }
        assertFailsWith<CodecFault> { WorkCodec().encodeRecord(record(task.copy(base=legacy.base!!.copy(code=noCommit)))) }
    }

    @Test fun `completed stages require exact criterion coverage passing reports and clean repository commits`() {
        val result=WStageResult(stage.id,"Exact content reconstructed",
            listOf(WStageSelfCheck(0,"passed","Exact comparison reported by producer",emptyList())),
            emptyList(),legacy.base!!.code)
        validateStageResults(task,listOf(result))
        assertEquals(result,decodeWStageResult(encodeWStageResult(result)))
        listOf(result.copy(stageId=id(3999)),result.copy(commits=emptyList()),
            result.copy(selfCheck=listOf(result.selfCheck.single().copy(criterion=1))),
            result.copy(selfCheck=listOf(result.selfCheck.single().copy(outcome="failed")))).forEach {
            assertFailsWith<CodecFault> { validateStageResults(task,listOf(it)) }
        }
        assertFailsWith<CodecFault> { validateStageResults(legacy,listOf(result)) }
        assertFailsWith<CodecFault> { encodeWStageResult(result.copy(commits=result.commits.map {
            it.copy(dirtyContentDigest=Digest.of("dirty".toByteArray()))
        })) }
    }
}
