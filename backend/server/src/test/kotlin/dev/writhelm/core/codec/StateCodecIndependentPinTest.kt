// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.codec

import dev.writhelm.core.knowledge.*
import dev.writhelm.core.workflow.*
import java.util.UUID
import org.junit.jupiter.api.Test
import kotlin.test.*

/**
 * Независимые поведенческие пины контракта K-CODEC (docs/contracts/state-codec.md).
 * Ожидаемые множества полей, порядки элементов и коды отказов — ЛИТЕРАЛЫ, сверенные
 * с текстом контракта, а не значения, вычисленные проверяемым кодеком в рантайме.
 */
class StateCodecIndependentPinTest {
    private val secretMarker = "SECRET_MARKER_ZQJ91"
    private val bodyMarker = "PRIVATE_BODY_MARKER_7788"

    /** CD-04, state-codec.md:157-170: исчерпывающая инвентаризация 12 семейств записей. */
    private val expectedPayloadFields: Map<String, Set<String>> = mapOf(
        "revisions" to setOf("bodyDigest", "bodyBytes", "structure", "structureDigest", "revisionDigest", "contextDigest"),
        "proposals" to setOf("principalId"),
        "grants" to setOf("capabilities"),
        "requests" to setOf("projectId", "proposedBy", "packet", "generations", "packetDigest", "requestDigest"),
        "resolutions" to setOf("actorId", "answer", "approved"),
        "approvals" to setOf("origin", "requestId", "approvedBy", "assessmentIds"),
        "continuity" to setOf("source", "assessmentId"),
        "assessments" to setOf("projectId", "actorId", "references", "rationale", "links", "blocked"),
        "manifests" to setOf("consumerId", "projectId", "createdBy", "clauses", "contexts", "dependencies", "assessmentId", "provenance"),
        "heads" to setOf("reference"),
        "generations" to setOf("generation"),
        "blocked" to setOf<String>(),
    )

    /** CD-06, state-codec.md:266-273: ровно поля таблицы шести операций. */
    private val expectedCommandPayloadFields: Map<String, Set<String>> = mapOf(
        "propose_revision" to setOf("revisionKey", "body", "structure"),
        "request_approval" to setOf("requestId", "packet"),
        "resolve_approval" to setOf("requestId", "requestDigest", "packetDigest", "answer"),
        "record_assessment" to setOf("assessmentId", "references", "rationale", "links", "blocked"),
        "pin_consumer" to setOf("manifestId", "consumerId", "clauses", "contexts", "dependencies", "assessmentId"),
        "revoke_access" to setOf("principalId"),
    )

    /** По одному валидному полю каждого семейства для негатива с переименованием. */
    private val renameOneField: Map<String, String> = mapOf(
        "revisions" to "bodyBytes", "proposals" to "principalId", "grants" to "capabilities",
        "requests" to "packetDigest", "resolutions" to "actorId", "approvals" to "requestId",
        "continuity" to "assessmentId", "assessments" to "rationale", "manifests" to "consumerId",
        "heads" to "reference", "generations" to "generation",
    )

    /** Снимок со записями всех 12 семейств CD-04, включая субъекты с не-ASCII clauseId. */
    private fun unicodeState(): WorkflowFixture {
        val f = WorkflowFixture().baseline()
        val (b, baselineAssessment) = f.prepareB()
        f.pin(listOf(b.y()), listOf(b.contextReference()), baselineAssessment)
        f.assessment(refs(f.a), blocked = listOf(f.a.y()))
        val d = unicodeClauseDoc(41, "é-clause", "z-clause")
        f.add(d)
        val e = d.clauseReference(ClauseId("é-clause"))
        val z = d.clauseReference(ClauseId("z-clause"))
        // items идут в порядке [é, z]: карта generations получает пары в порядке вставки é→z.
        f.answer(f.pending(packet(listOf(ReviewItem(f.id(), e), ReviewItem(f.id(), z)), emptyList())))
        // selections-список манифеста тоже идёт в порядке [é, z].
        f.pin(listOf(e, z), emptyList(), f.assessment(listOf(e, z)))
        return f
    }

    /** Снимок, чей материал содержит маркеры: тело блоба и текст решения. */
    private fun markerState(): WorkflowFixture {
        val f = WorkflowFixture().baseline()
        val (b, baselineAssessment) = f.prepareB()
        f.pin(listOf(b.y()), listOf(b.contextReference()), baselineAssessment)
        f.add(doc(35, bodyMarker))
        val pending = f.pendingX(b)
        f.answer(pending, StructuredAnswer.ChangesRequired(mapOf(pending.packet.items.single().id to "Retain $secretMarker exact decision text")))
        return f
    }

    /** Документ с двумя клаузами с заданными ID (в т.ч. не-ASCII), без контекста. */
    private fun unicodeClauseDoc(id: Long, first: String, second: String): DocumentRevision {
        val content = Utf8Content.fromText("$first\n$second\n")
        val a = "$first\n".toByteArray().size
        val b = "$second\n".toByteArray().size
        return DocumentRevision(
            RevisionKey(document, UUID(0, id)), content,
            StructureIndex(
                listOf(ClauseSpan(ClauseId(first), ByteSpan(0, a)), ClauseSpan(ClauseId(second), ByteSpan(a, a + b))),
                emptyList(),
            ),
        )
    }

    private fun JsonValue.at(name: String): JsonValue = (this as JObject).entries.getValue(name)

    /** Заменить одну запись списка той же позицией с изменённым payload. */
    private fun withPayload(entry: CoreEntry, change: (JObject) -> JObject): CoreEntry {
        val root = StrictJson.decode(entry.bytes()) as JObject
        val payload = root.entries.getValue("payload") as JObject
        return CoreEntry(entry.path, StrictJson.encode(JObject(root.entries + ("payload" to change(payload)))))
    }

    /** Заменить одну запись списка той же позицией с изменённым конвертом. */
    private fun withEnvelope(entry: CoreEntry, change: (JObject) -> JObject): CoreEntry =
        CoreEntry(entry.path, StrictJson.encode(change(StrictJson.decode(entry.bytes()) as JObject)))

    private fun List<CoreEntry>.replacing(entry: CoreEntry, replacement: CoreEntry): List<CoreEntry> =
        map { if (it === entry) replacement else it }

    /** Переименовать первое поле payload первой записи семейства (payload → renamedX → значение). */
    private fun renameFirstPayloadField(all: List<CoreEntry>, family: String, field: String, replacement: String = "renamedX"): List<CoreEntry> {
        var changed = false
        return all.map {
            if (!changed && it.path.contains("/records/$family/")) {
                changed = true
                withPayload(it) { p -> JObject(p.entries - field + (replacement to p.entries.getValue(field))) }
            } else it
        }
    }

    /** Добавить неизвестное поле в пустой payload первой записи семейства. */
    private fun addFirstPayloadField(all: List<CoreEntry>, family: String): List<CoreEntry> {
        var changed = false
        return all.map {
            if (!changed && it.path.contains("/records/$family/")) {
                changed = true
                withPayload(it) { p -> JObject(p.entries + ("renamedX" to JBoolean(false))) }
            } else it
        }
    }

    private fun sixCommands(f: WorkflowFixture): List<CommandPayload> {
        val id = UUID(0, 999)
        return listOf(
            CommandPayload.Propose(f.a),
            CommandPayload.Request(id, f.initial.packet),
            CommandPayload.Resolve(f.initial.id, f.initial.digest, f.initial.packet.digest, StructuredAnswer.Approve),
            CommandPayload.Assess(f.baselineAssessment),
            CommandPayload.Pin(id, id, listOf(f.a.x()), listOf(f.a.contextReference()), emptyList(), f.baselineAssessment.id),
            CommandPayload.Revoke(id),
        )
    }

    // CD-01: неизвестный тип вложенной KnowledgeReference отказывает закрыто.
    @Test fun `unknown nested reference kind in a stored heads record refuses with invalid shape`() {
        val f = unicodeState(); val all = entries(f.state)
        assertTrue(sameEntries(f.state, restored(f.state))) // позитивный контроль всего снимка
        // Семейство heads: ключ записи — SubjectKey, payload — ровно одна KnowledgeReference,
        // поэтому "kind" встречается в байтах записи ровно один раз, а правка payload не меняет
        // путь записи (путь считается от family+ключа, CoreRecordCodec.path / CD-01a), т.е.
        // отказ доходит именно до диспетчера kind в reference(v: JsonValue), а не до digest пути.
        val target = all.first { it.path.startsWith("core/records/heads/") && it.bytes().decodeToString().contains("\"kind\":\"clause\"") }
        val raw = target.bytes().decodeToString()
        assertEquals(1, Regex("\"kind\":\"clause\"").findAll(raw).count())
        // Позитивный контроль: та же запись, пересобранная из декодированного JSON, восстанавливается.
        CoreSnapshotCodec().restore(all.map { if (it === target) CoreEntry(target.path, StrictJson.encode(StrictJson.decode(target.bytes()))) else it }.asSequence())
        // Негатив: неизвестный kind вложенной ссылки → INVALID_SHAPE, без normalize/частичного результата.
        val banana = CoreEntry(target.path, raw.replace("\"kind\":\"clause\"", "\"kind\":\"banana\"").toByteArray())
        val fault = assertFailsWith<CodecFault> { CoreSnapshotCodec().restore(all.map { if (it === target) banana else it }.asSequence()) }
        assertEquals(CodecProblem.INVALID_SHAPE, fault.problem)
    }

    // CD-01/CD-01a: в core/format.json допустимы только formatVersion и modelVersion.
    @Test fun `format header with an extra field refuses instead of restoring`() {
        val f = unicodeState(); val all = entries(f.state)
        val header = all.first { it.path == "core/format.json" }
        CoreSnapshotCodec().restore(all.asSequence()) // позитивный контроль
        val extra = CoreEntry(header.path, StrictJson.encode(JObject((StrictJson.decode(header.bytes()) as JObject).entries + ("counter" to num(1)))))
        val fault = assertFailsWith<CodecFault> { CoreSnapshotCodec().restore(all.map { if (it === header) extra else it }.asSequence()) }
        assertEquals(CodecProblem.INVALID_SHAPE, fault.problem)
    }

    // CD-03: сортировка карты generations по беззнаковым байтам canonical JSON ключа SubjectKey.
    @Test fun `generations guard map canonicalizes by unsigned key bytes for non-ascii clause ids`() {
        val f = unicodeState(); val all = entries(f.state)
        val entry = all.first { it.path.contains("/records/requests/") && it.bytes().decodeToString().contains("é-clause") }
        val raw = entry.bytes().decodeToString()
        // Ключ SubjectKey кодируется как {"clauseId":"...","document":{...}} — общий префикс
        // {"clauseId":" , первый различающийся байт: 'é' = 0xC3 против 'z' = 0x7A. Беззнаково
        // 0x7A < 0xC3, поэтому 'z-clause' обязан идти раньше 'é-clause', хотя пары вставлены
        // в модель в обратном порядке. Если unsignedCompare заменить знаковым (a[i].toInt()
        // без and 255), то 0xC3 как Int равен -61 < 122 и 'é-clause' встанет первым —
        // литеральные ассерты индексов ниже обязаны упасть.
        val payload = (StrictJson.decode(entry.bytes()) as JObject).entries.getValue("payload") as JObject
        val generations = (payload.entries.getValue("generations") as JArray).values
        assertEquals(2, generations.size)
        assertEquals("z-clause", generations[0].at("subject").at("clauseId").string())
        assertEquals("é-clause", generations[1].at("subject").at("clauseId").string())
        assertEquals(0L, generations[0].at("generation").long())
        assertEquals(0L, generations[1].at("generation").long())
        // Позиционная проверка по самим байтам: canonical порядок ключей payload кладёт
        // generations раньше packet, поэтому первые вхождения ключей лежат в массиве generations.
        val fromGenerations = raw.substring(raw.indexOf("\"generations\":["))
        assertTrue(raw.indexOf("\"generations\":[") < raw.indexOf("\"items\":["))
        assertTrue(fromGenerations.indexOf("\"z-clause\"") < fromGenerations.indexOf("\"é-clause\""))
        // Упорядоченный список items НЕ сортируется (CD-03: списки остаются последовательностями).
        val fromItems = raw.substring(raw.indexOf("\"items\":["))
        assertTrue(fromItems.indexOf("\"é-clause\"") < fromItems.indexOf("\"z-clause\""))
        // Те же пары, вставленные в обратном порядке (перевёрнутый массив в сыром JSON),
        // восстанавливаются и переэкспортируются в тех же байтах.
        val reversed = withPayload(entry) { p -> JObject(p.entries + ("generations" to JArray(generations.reversed()))) }
        assertTrue(sameEntries(f.state, CoreSnapshotCodec().restore(all.replacing(entry, reversed).asSequence())))
    }

    // CD-03: карта provenance манифеста сортируется по байтам ключа-ссылки, список selections — нет.
    @Test fun `manifest provenance canonicalizes by unsigned key bytes while selections keep list order`() {
        val f = unicodeState(); val all = entries(f.state)
        val entry = all.first { it.path.contains("/records/manifests/") && it.bytes().decodeToString().contains("é-clause") }
        val raw = entry.bytes().decodeToString()
        val payload = (StrictJson.decode(entry.bytes()) as JObject).entries.getValue("payload") as JObject
        // Список clauses сохраняет порядок вставки [é, z] (CD-03: канонизируются только
        // реальные множества/отображения). Канонический порядок ключей payload: ...clauses...
        // раньше ...provenance..., поэтому первые вхождения clauseId лежат в clauses.
        val clauses = (payload.entries.getValue("clauses") as JArray).values
        assertEquals("é-clause", clauses[0].at("clauseId").string())
        assertEquals("z-clause", clauses[1].at("clauseId").string())
        assertTrue(raw.substring(raw.indexOf("\"clauses\":[")).indexOf("\"é-clause\"") < raw.substring(raw.indexOf("\"clauses\":[")).indexOf("\"z-clause\""))
        // Отображение provenance сортируется по закодированному canonical JSON ключа-ссылки:
        // ключ-ссылка начинается с {"clauseId":" — первый различающийся байт снова 0x7A против 0xC3.
        val provenance = (payload.entries.getValue("provenance") as JArray).values
        assertEquals(2, provenance.size)
        assertEquals("z-clause", provenance[0].at("reference").at("clauseId").string())
        assertEquals("é-clause", provenance[1].at("reference").at("clauseId").string())
        val fromProvenance = raw.substring(raw.indexOf("\"provenance\":["))
        assertTrue(fromProvenance.indexOf("\"z-clause\"") < fromProvenance.indexOf("\"é-clause\""))
        // Перевёрнутый массив provenance в сыром JSON даёт те же байты после restore+export.
        val reversed = withPayload(entry) { p -> JObject(p.entries + ("provenance" to JArray(provenance.reversed()))) }
        assertTrue(sameEntries(f.state, CoreSnapshotCodec().restore(all.replacing(entry, reversed).asSequence())))
    }

    // CD-04: литеральные наборы полей payload всех 12 семейств.
    @Test fun `all twelve record family payload key sets equal literal contract sets`() {
        val f = unicodeState(); val all = entries(f.state)
        assertTrue(sameEntries(f.state, restored(f.state)))
        val byFamily = all.filter { "/records/" in it.path }.groupBy { it.path.split('/')[2] }
        assertEquals(expectedPayloadFields.keys, byFamily.keys)
        for ((family, records) in byFamily) for (entry in records) {
            val payload = (StrictJson.decode(entry.bytes()) as JObject).entries.getValue("payload") as JObject
            assertEquals(expectedPayloadFields.getValue(family), payload.entries.keys, family)
        }
    }

    // CD-04: переименование поля payload любого семейства отказывает в закрытой проверке fields(...).
    @Test fun `renamed payload field in every family refuses restore with invalid shape`() {
        val f = unicodeState(); val all = entries(f.state)
        CoreSnapshotCodec().restore(all.asSequence()) // позитивный контроль на тех же входах
        // Путь записи считается только от family+ключа (CD-01a), поэтому переименование поля
        // payload не меняет дайджест пути: отказ возникает именно на имени поля, а не на digest.
        for ((family, field) in renameOneField) {
            val mutated = renameFirstPayloadField(all, family, field)
            val fault = assertFailsWith<CodecFault>(family) { CoreSnapshotCodec().restore(mutated.asSequence()) }
            assertEquals(CodecProblem.INVALID_SHAPE, fault.problem, family)
        }
        // blocked: литеральный набор полей payload пуст — переименовывать нечего; закрытость
        // пустого payload пиним добавлением неизвестного поля.
        val blocked = addFirstPayloadField(all, "blocked")
        assertEquals(CodecProblem.INVALID_SHAPE, assertFailsWith<CodecFault> { CoreSnapshotCodec().restore(blocked.asSequence()) }.problem)
        // Отказы не изменили исходное состояние.
        assertTrue(sameEntries(f.state, restored(f.state)))
    }

    // CD-06: литеральные наборы полей payload шести операций и закрытый конверт.
    @Test fun `six command payload key sets equal the literal contract table`() {
        val f = WorkflowFixture().baseline(); val codec = CommandCodec()
        for (payload in sixCommands(f)) {
            val encoded = codec.encode(CoreCommand(UUID(0, 999), project, payload))
            val root = StrictJson.decode(encoded) as JObject
            assertEquals(setOf("formatVersion", "requestKey", "projectId", "operation", "payload"), root.entries.keys, payload.operation)
            assertEquals(expectedCommandPayloadFields.getValue(payload.operation), (root.entries.getValue("payload") as JObject).entries.keys, payload.operation)
        }
    }

    // CD-06: актёр приходит только из аутентифицированного барьера, никогда из payload.
    @Test fun `command payloads never carry actor identity and actor injection refuses`() {
        val f = WorkflowFixture().baseline(); val codec = CommandCodec()
        for (payload in sixCommands(f)) {
            val encoded = codec.encode(CoreCommand(UUID(0, 999), project, payload))
            val root = StrictJson.decode(encoded) as JObject
            val fields = (root.entries.getValue("payload") as JObject).entries
            for (forbidden in listOf("actor", "actorId", "caller")) assertFalse(forbidden in fields, "${payload.operation}.$forbidden")
            // principalId — субъект ревокации, разрешён таблицей только в revoke_access.
            if (payload.operation != "revoke_access") assertFalse("principalId" in fields, payload.operation)
            // Инъекция actorId в payload любой из шести операций отклоняется до исполнения.
            val injected = StrictJson.encode(JObject(root.entries + ("payload" to JObject(fields + ("actorId" to uuid(UUID(0, 777)))))))
            val fault = assertFailsWith<CodecFault>(payload.operation) { codec.decode(injected) }
            assertEquals(CodecProblem.INVALID_SHAPE, fault.problem, payload.operation)
        }
    }

    // CD-06: отпечаток — SHA-256 от независимо вычисленного length-framed canonical JSON.
    @Test fun `command fingerprint is independently framed sha256 over literal canonical json`() {
        val codec = CommandCodec()
        // Литера команды, собранная по правилам конверта CD-06, независимо от кодека.
        val literal = """{"formatVersion":1,"requestKey":"00000000-0000-0000-0000-000000000023","projectId":"00000000-0000-0000-0000-000000000021","operation":"revoke_access","payload":{"principalId":"00000000-0000-0000-0000-000000000022"}}"""
        val command = codec.decode(literal.toByteArray())
        // Канонический JSON ровно {formatVersion,projectId,operation,payload} с сортировкой ключей.
        val canonical = """{"formatVersion":1,"operation":"revoke_access","payload":{"principalId":"00000000-0000-0000-0000-000000000022"},"projectId":"00000000-0000-0000-0000-000000000021"}"""
        val framed = java.io.ByteArrayOutputStream()
        java.io.DataOutputStream(framed).use { out ->
            out.writeFramed("writhelm.command.v1".toByteArray())
            out.writeFramed(canonical.toByteArray())
        }
        val expected = java.security.MessageDigest.getInstance("SHA-256").digest(framed.toByteArray()).joinToString("") { "%02x".format(it) }
        assertEquals(expected, codec.fingerprint(command).hex)
        // requestKey — только идентичность поиска, не payload: смена ключа не меняет отпечаток.
        assertEquals(codec.fingerprint(command), codec.fingerprint(codec.decode(literal.replace("000000000023", "000000000024").toByteArray())))
        // Смена субъекта ревокации меняет отпечаток.
        assertNotEquals(codec.fingerprint(command), codec.fingerprint(codec.decode(literal.replace("000000000022", "000000000025").toByteArray())))
    }

    // CD-07: точные классы отказов на конкретных негативах; отказы не эхомят материал.
    @Test fun `codec faults are exact typed refusals that never echo rejected material`() {
        val f = markerState(); val all = entries(f.state)
        assertTrue(sameEntries(f.state, restored(f.state))) // позитивный контроль на тех же входах
        fun refusal(case: String, expected: CodecProblem, block: () -> Unit) {
            val fault = assertFailsWith<CodecFault>(case) { block() }
            assertEquals(expected, fault.problem, case)
            // CD-07, state-codec.md:298-299: отказ не эхомит тела, тексты решений и секреты.
            val text = fault.message.orEmpty() + fault.toString()
            assertFalse(secretMarker in text, case)
            assertFalse(bodyMarker in text, case)
        }
        // 1) UNSUPPORTED_FORMAT: неподдерживаемая версия конверта записи решения с маркером.
        val resolutions = all.first { it.path.contains("/records/resolutions/") && it.bytes().decodeToString().contains(secretMarker) }
        refusal("record-format-version", CodecProblem.UNSUPPORTED_FORMAT) {
            CoreSnapshotCodec().restore(all.replacing(resolutions, withEnvelope(resolutions) { JObject(it.entries + ("formatVersion" to num(2))) }).asSequence())
        }
        // 2) MALFORMED: данные после единственного JSON-значения записи решения с маркером.
        refusal("trailing-data", CodecProblem.MALFORMED) {
            CoreSnapshotCodec().restore(all.replacing(resolutions, CoreEntry(resolutions.path, resolutions.bytes() + "x".toByteArray())).asSequence())
        }
        // 3) INVALID_SHAPE: переименованное обязательное поле payload записи решения с маркером.
        refusal("renamed-field", CodecProblem.INVALID_SHAPE) {
            val renamed = withPayload(resolutions) { p -> JObject(p.entries - "actorId" + ("renamedX" to p.entries.getValue("actorId"))) }
            CoreSnapshotCodec().restore(all.replacing(resolutions, renamed).asSequence())
        }
        // 4) DUPLICATE_IDENTITY: повторная запись того же ключа входа.
        val body = all.first { "/bodies/" in it.path && it.bytes().decodeToString().contains(bodyMarker) }
        refusal("duplicate-entry", CodecProblem.DUPLICATE_IDENTITY) {
            CoreSnapshotCodec().restore((all + body).asSequence())
        }
        // 5) DIGEST_MISMATCH: подменённое тело блоба (маркер — само отвергнутое тело).
        refusal("body-substitution", CodecProblem.DIGEST_MISMATCH) {
            CoreSnapshotCodec().restore(all.replacing(body, CoreEntry(body.key, "$bodyMarker wrong bytes".toByteArray())).asSequence())
        }
        // 6) INVALID_GRAPH: разорванная цепочка поколений субъекта.
        refusal("guard-chain", CodecProblem.INVALID_GRAPH) {
            CoreSnapshotCodec().restore(mutateRecord(all, "generations") { JObject(it + ("payload" to obj("generation" to JNumber(Long.MAX_VALUE)))) }.asSequence())
        }
        // 7) RESOURCE_UNAVAILABLE: бюджет восстановления ровно на один байт меньше необходимого.
        val total = all.sumOf { it.bytes().size.toLong() }
        refusal("restore-budget", CodecProblem.RESOURCE_UNAVAILABLE) {
            CoreSnapshotCodec(budget = RestoreBudget(bytes = total - 1)).restore(all.asSequence())
        }
        // 8) ADMISSION_LIMIT: бюджет декодирования команды на один байт меньше кодированных
        //    байтов; отвергнутое тело команды содержит маркер.
        val propose = CoreCommand(UUID(0, 998), project, CommandPayload.Propose(doc(35, bodyMarker)))
        val encoded = CommandCodec().encode(propose)
        assertNotNull(CommandCodec().decode(encoded)) // позитивный контроль
        refusal("command-admission", CodecProblem.ADMISSION_LIMIT) {
            CommandCodec(JsonLimits(bytes = encoded.size - 1)).decode(encoded)
        }
        // Частичные значения не покидают границу: исходное состояние не изменилось.
        assertTrue(sameEntries(f.state, restored(f.state)))
    }
}
