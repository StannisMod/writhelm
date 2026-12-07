// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.work.*
import dev.writhelm.core.workflow.*
import dev.writhelm.core.store.*
import dev.writhelm.service.*
import java.nio.file.*
import java.util.UUID
import kotlin.test.*

/** Explicit finite test-planner reconciliation through ordinary authenticated service commands.
 * Native execution/review are real; this is NOT autonomous planner-notification qualification. */
internal fun acceptActualScriptedCandidate(instance:LinuxTestClientInstance,token:String,project:UUID,root:Path) {
    val codec=WorkCodec(modelVersion=4)
    fun work()=instance.app.coordinationCapture(token,project).work
    val initial=work()
    val resultRecords=initial.records.values.filter {it.payload is WResultsPayload}
    assertTrue(resultRecords.size in 1..2)
    val results=resultRecords.map {initial.reference(WorkFamily.RESULTS,it.identity.key)}
    val reportRecord=initial.records.values.single {it.payload is WVerificationReportsPayload}
    val report=(reportRecord.payload as WVerificationReportsPayload).value
    val reportRef=initial.reference(WorkFamily.VERIFICATION_REPORTS,reportRecord.identity.key)
    val reviewPlan=(initial.record(WorkFamily.VERIFICATION_PLANS,report.plan).payload as WVerificationPlansPayload).value
    val lineage=assertNotNull(reviewPlan.lineage)
    assertEquals(results.toSet(),lineage.selected.toSet())
    assertEquals(results.size,lineage.selected.size)
    assertEquals(results.toSet(),report.subjects.toSet())
    initial.validateReviewGateLineage(reviewPlan)
    assertTrue(report.findings.none {it.blocking})
    val receipts=Files.walk(root.resolve("harness/private/controllers")).use {paths->
        paths.filter {it.fileName.toString().startsWith("candidate-test-result-")&&it.fileName.toString().endsWith(".json")}.toList()
    }
    assertEquals(1,receipts.size)
    val raw=Files.readAllBytes(receipts.single())
    val receipt=StrictJson.decode(raw).fields("original","result")
    val original=StrictJson.decode(receipt.getValue("original").string().toByteArray()) as JObject
    val candidate=original.entries.getValue("candidate").fields("commit","tree")
    assertContentEquals(StrictJson.encode(workOid(requireNotNull(lineage.candidate.commit))),StrictJson.encode(candidate.getValue("commit")))
    assertContentEquals(StrictJson.encode(workOid(lineage.candidate.tree)),StrictJson.encode(candidate.getValue("tree")))
    val outcome=receipt.getValue("result").fields("outcome","output")
    assertEquals("passed",outcome.getValue("outcome").string())
    val output=outcome.getValue("output").string()
    assertTrue(output.startsWith("Native project check exit=0;"))
    for(name in listOf("positive","signed","zero"))assertTrue(output.contains("✔ $name"))
    assertTrue(output.contains("tests ${3*results.size}")&&output.contains("fail 0"))
    assertEquals("node-test",original.entries.getValue("checkId").string())
    val runId=uuid(original.entries.getValue("runId"))
    fun publish(op:dev.writhelm.core.work.WorkOperation):WorkReference {
        val command=WorkCommand(UUID.randomUUID(),project,op)
        val settled=assertIs<CommandResult.Settled>(instance.app.execute(token,codec.encodeCommand(command)))
        val success=assertIs<LogicalOutcome.Success>(settled.receipt.outcome,
            "${op.name}: ${(settled.receipt.outcome as? LogicalOutcome.Rejected)?.code}")
        val row=H1Catalog.result(success.operation,success.result)
        val family=H1Catalog.family(row.family)
        return work().reference(family,WorkIdentityCodec().decodeKey(family,StrictJson.encode(row.key)))
    }
    val acceptedResults=mutableListOf<WorkReference>()
    resultRecords.forEach {resultRecord->
    val result=initial.reference(WorkFamily.RESULTS,resultRecord.identity.key)
    val produced=(resultRecord.payload as WResultsPayload).value
    val task=initial.task(produced.task)
    val planKey=requireNotNull(task.verificationPlan)
    val plan=(initial.record(WorkFamily.VERIFICATION_PLANS,planKey).payload as WVerificationPlansPayload).value
    assertTrue(plan.gates.filter {it.independent}.all {initial.inheritedGateCovered(result,planKey,it,report)})
    assertNotEquals(produced.producer.principalId,report.reviewer.principalId)
    // Actual receipt bytes and report bytes, not synthetic statuses or test-count-only coverage.
    val clauses=task.criteria.flatMap {it.clauses}.distinct()
    val planned=task.criteria.flatMap {criterion->contractCriterionCases(criterion).orEmpty()}
    assertEquals(1,planned.size)
    assertEquals("node:test:positive,signed,zero",planned.single().testId)
    // RECORD_EVIDENCE is assignment-only. Consume the workers' actual canonical evidence;
    // never borrow their credentials or weaken that boundary for the test planner.
    val evidenceRows=initial.records.values.filter {row->(row.payload as? WEvidencePayload)?.value?.subjects?.any {
        it is WSourceVariant2Value && it.value.reference==result
    }==true}
    assertEquals(2,evidenceRows.size)
    assertEquals(setOf("pure","native"),evidenceRows.map {(it.payload as WEvidencePayload).value.boundary}.toSet())
    evidenceRows.forEach {row->
        val e=(row.payload as WEvidencePayload).value
        assertEquals("passed",e.outcome)
        assertTrue(clauses.all {clause->e.clauseCases.any {it.clause==clause&&it.caseId==planned.single().id&&it.testId==planned.single().testId}})
        val body=assertNotNull(initial.bodies[e.report.digest])
        if(e.boundary=="native"){
            assertEquals(report.reviewer.executionId,e.runId)
            assertEquals(report.report.digest,body.digest)
        }else{
            val claimed=StrictJson.decode(body.bytes()).fields("runId","result","output")
            assertEquals(e.runId,uuid(claimed.getValue("runId")))
            assertTrue(claimed.getValue("output").string().contains("BOUNDED_SUM_CHECKS_PASSED"))
        }
    }
    val evidence=evidenceRows.map {initial.reference(WorkFamily.EVIDENCE,it.identity.key)}
    val applicability=publish(CRecordEvidenceApplicabilityOperation(CRecordEvidenceApplicability(WorkKey.Id(project,UUID.randomUUID()),
        CRecordEvidenceApplicabilityData(result,evidence.map {
            CRecordEvidenceApplicabilityDataEvidenceItem(it,"retained",
                listOf(WSignificantInput(WSourceVariant2Value(WSourceVariant2("work",reportRef)),
                    "Exact admitted report preserves the unchanged assessed candidate and actual run receipts")),"Explicit finite planner comparison")
        },emptyList(),listOf(WSourceVariant2Value(WSourceVariant2("work",reportRef)))),emptyList())))
    // Per-result body content: re-uploading retained bytes is rightly rejected (REF-01), so each
    // result's acceptance basis names its exact subject instead of sharing one identical body.
    val basis=Utf8Content.fromText("Finite test-planner accepts the exact selected result ${result.identity.key} after inspecting actual positive/signed/zero run receipt, independent report, complete gate lineage and empty blocking findings. No autonomous-notification, integration, semantic model-quality or platform claim.")
    val acceptance=CAcceptResult(WorkKey.Id(project,UUID.randomUUID()),
        CAcceptResultData(result,produced.task,planKey,evidence,listOf(reportRef),emptyList(),applicability,
            task.criteria.map {it.id},emptyList(),WorkBodyReference(basis.digest,basis.sizeBytes)),
        listOf(CAcceptResultBodiesItem(basis.digest,basis.text())))
    val rejected=assertIs<CommandResult.Settled>(instance.app.execute(token,codec.encodeCommand(WorkCommand(UUID.randomUUID(),project,
        CAcceptResultOperation(acceptance.copy(data=acceptance.data.copy(reports=emptyList())))))))
    assertEquals("BLOCKED_INPUT",assertIs<LogicalOutcome.Rejected>(rejected.receipt.outcome).code)
    assertTrue(rejected.receipt.writes.isEmpty())
    assertEquals(acceptedResults.size,work().records.values.count {it.payload is WAcceptancesPayload})
    val accepted=publish(CAcceptResultOperation(acceptance))
    val after=work()
    acceptedResults.add(accepted)
    assertEquals(acceptedResults.size,after.records.values.count {it.payload is WAcceptancesPayload})
    assertEquals(result,(after.resolve(accepted).payload as WAcceptancesPayload).value.result)
    WorkState.restore(project,after.records.values,after.bodies.values,modelVersion=after.modelVersion)
    }
    Files.write(root.resolve("exact-service-acceptance.json"),StrictJson.encode(obj(
        "acceptances" to JArray(acceptedResults.map {StrictJson.decode(WorkIdentityCodec().encodeReference(it))}),
        "nativeRunId" to uuid(runId),"runReceiptDigest" to digest(Digest.of(raw)),
        "qualification" to str("actual-native-execution-and-report; explicit-test-planner-service-acceptance; no-autonomous-notification-claim"))))
}
