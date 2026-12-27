// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.auth2

import dev.writhelm.core.auth.Enrollment
import dev.writhelm.core.codec.*
import org.junit.jupiter.api.Test
import kotlin.test.*

/**
 * Независимые поведенческие пины WA-01 (docs/contracts/work-authority.md:10-21):
 * ровно четыре явных права работы, закрытый перечень на wire- и типизированном слоях.
 */
class WorkAuthorityClosedSetPinTest {
    /** Литерал из WA-01, независимый от порядка enum WorkPermission. */
    private val closedNames = setOf("TASK_PLAN", "TASK_DISPATCH", "RESULT_ACCEPT", "TARGET_INTEGRATE")

    // WA-01: владелец выдаёт ровно четыре отдельные операции работы.
    @Test fun `work permission enum is exactly the four contracted names`() {
        assertEquals(closedNames, WorkPermission.entries.map { it.name }.toSet())
        assertEquals(4, WorkPermission.entries.size)
    }

    // WA-01 (+CD-02: фиксированные теги, без псевдонимов): декодирование permissions закрыто.
    @Test fun `permissions json decoding is closed to the four names`() {
        // Позитивный контроль: все четыре реальных права декодируются в то же множество.
        val four = permissions(JArray(WorkPermission.entries.map { str(it.name) }))
        assertEquals(4, four.size)
        assertEquals(WorkPermission.entries.toSet(), four)
        // Явно пустой набор прав легален (WA-01: права могут быть выборочно/полностью отозваны).
        assertEquals(emptySet<WorkPermission>(), permissions(JArray(emptyList<JsonValue>())))
        // Неизвестное имя среди валидных: размер укладывается в лимит 4, поэтому отказ
        // возникает именно из-за предиката закрытости перечня, а не из-за размера набора.
        assertEquals(CodecProblem.INVALID_SHAPE, assertFailsWith<CodecFault> {
            permissions(JArray(listOf(str("TASK_PLAN"), str("TASK_DISPATCH"), str("TASK_FOO"))))
        }.problem)
        // Все четыре валидных имени + подменённое пятое также отказывает.
        assertFailsWith<CodecFault> {
            permissions(JArray(WorkPermission.entries.map { str(it.name) } + str("TASK_FOO")))
        }
        // Регистровые псевдонимы не допускаются: enum-ы используют фиксированные теги.
        assertFailsWith<CodecFault> { permissions(JArray(listOf(str("task_plan")))) }
    }

    // WA-01: wire-декодирование записи work-grants с неизвестным именем права отказывает.
    @Test fun `work grants record wire decoding refuses unknown permission name`() {
        val codec = Auth2RecordCodec()
        val record = Auth2Record.WorkGrants(WorkGrant(Enrollment(planner, project), 0, WorkPermission.entries.toSet()))
        val bytes = codec.encode(record); val path = codec.path(record)
        // Позитивный контроль: каноническая запись декодируется и кодируется в те же байты.
        assertContentEquals(bytes, codec.encode(codec.decode(bytes, path)))
        val mutated = bytes.toString(Charsets.UTF_8).replace("\"TASK_PLAN\"", "\"TASK_FOO\"").toByteArray()
        assertEquals(CodecProblem.INVALID_SHAPE, assertFailsWith<CodecFault> { codec.decode(mutated, path) }.problem)
    }

    // WA-01: подменённое строковое имя права невозможно на типизированном слое и отвергается
    // кодеком на wire-слое до применения команды (состояние не вызывается и не меняется).
    @Test fun `replace work grants wire command with unknown permission is refused before state`() {
        val f = Fixture(); val s = f.state(); val codec = Auth3CommandCodec()
        val before = Auth2SnapshotCodec().export(s).toList()
        // Типизированный слой: Auth3Payload.ReplaceWorkGrants принимает только
        // Collection<WorkPermission> — строковая подмена имени права не компилируется.
        // Наблюдаемое следствие: любое типизированное множество остаётся внутри закрытого перечня.
        val typed = Auth3Payload.ReplaceWorkGrants(planner, 0, zero, listOf(WorkPermission.TASK_PLAN, WorkPermission.RESULT_ACCEPT))
        val bytes = codec.encode(f.command(typed))
        val decoded = codec.decode(bytes)
        val decodedPermissions = (decoded.payload as Auth3Payload.ReplaceWorkGrants).permissions
        assertEquals(setOf("TASK_PLAN", "RESULT_ACCEPT"), decodedPermissions.map { it.name }.toSet())
        assertTrue(decodedPermissions.all { it.name in closedNames })
        // Позитивный контроль: валидная типизированная замена проходит переход целиком.
        val enrollment = Enrollment(planner, project)
        token(ownerKey) { presented ->
            assertIs<Auth3Transition.Success>(s.execute(presented, f.command(Auth3Payload.ReplaceWorkGrants(planner, 0,
                workGrantDigest(project, planner, s.workGrants.getValue(enrollment).permissions), setOf(WorkPermission.TASK_PLAN))), f.work()))
        }
        // Негатив: на wire-слое (поле permissions команды replace_work_grants — точное имя поля
        // из Auth3Commands.kt) неизвестное имя TASK_FOO отвергается кодеком до применения.
        val bad = bytes.toString(Charsets.UTF_8).replace("\"TASK_PLAN\"", "\"TASK_PLAN\",\"TASK_FOO\"").toByteArray()
        assertEquals(CodecProblem.INVALID_SHAPE, assertFailsWith<CodecFault> { codec.decode(bad) }.problem)
        // Состояние не вызывалось и не изменилось.
        val after = Auth2SnapshotCodec().export(s).toList()
        assertEquals(before.map { it.first }, after.map { it.first })
        before.zip(after).forEach { (l, r) -> assertContentEquals(l.second, r.second) }
    }
}
