// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.knowledge

import dev.writhelm.core.codec.*
import dev.writhelm.core.workflow.*
import java.util.UUID
import kotlin.test.*
import org.junit.jupiter.api.Test

/**
 * Independent pins for WF-09 (exact follow-up review), WF-08 (evidence/trust and excluded
 * mechanisms) and K-APP-05 (clause-local change) at the pure workflow boundary. Self-contained
 * synthetic fixture: no persistence, credentials, wire transport or store access.
 */
class KnowledgeWorkflowDispositionPinTest {
    private val project=UUID(0,10)
    private val owner=Actor(UUID(0,1))
    private val planner=Actor(UUID(0,2))
    private val reader=Actor(UUID(0,4))
    private val document=DocumentKey(project,UUID(0,20))
    private var sequence=100L
    private fun nid()=UUID(0,sequence++)
    private fun doc(id: Long,x: String="X0",y: String="Y0"): DocumentRevision {
        val text="$x\n$y\n"; val first="$x\n".toByteArray().size; val second="$y\n".toByteArray().size
        return DocumentRevision(RevisionKey(document,UUID(0,id)),Utf8Content.fromText(text),
            StructureIndex(listOf(ClauseSpan(ClauseId("X"),ByteSpan(0,first)),ClauseSpan(ClauseId("Y"),ByteSpan(first,first+second))),emptyList()))
    }
    private fun DocumentRevision.x()=clauseReference(ClauseId("X"))
    private fun DocumentRevision.y()=clauseReference(ClauseId("Y"))
    private fun refs(vararg revisions: DocumentRevision): List<KnowledgeReference> = revisions.flatMap { listOf(it.x(),it.y()) }
    private fun packet(items: List<ReviewItem>)=ReviewPacket(items,
        "Принять точное синтетическое изменение?","Только названные пункты, не другие правки черновика","Синтетический пример контракта",
        listOf("Выбранное правило меняется; посторонние утверждения не переносятся"),listOf("Сохранить прежнее правило"),
        listOf("Стоимость выполнения не измеряется"),emptyList())
    private fun linked(base: ReviewPacket,link: ReviewFollowup)=ReviewPacket(base.items,base.question,base.scope,
        base.rationale,base.consequences,base.alternatives,base.uncertainties,base.contexts,
        base.dependencies,base.informationGaps,link)
    private fun <T> good(result: WorkflowResult<T>): T=when(result) {
        is WorkflowResult.Success->result.value
        is WorkflowResult.Failure->error("Unexpected workflow rejection: ${result.problem}")
    }
    private fun bad(problem: WorkflowProblem,result: WorkflowResult<*>)=assertEquals(WorkflowResult.Failure(problem),result)
    private inner class PinFixture {
        var state=ApprovalWorkflow.start(AccessPolicy(listOf(
            Grant(owner.principalId,project,Capability.entries.toSet()),
            Grant(planner.principalId,project,setOf(Capability.READ,Capability.PLAN,Capability.PROPOSE)),
            Grant(reader.principalId,project,setOf(Capability.READ)))))
        fun add(revision: DocumentRevision) { state=good(state.propose(planner,revision)).state }
        fun pending(packet: ReviewPacket): ApprovalRequest {
            val result=good(state.request(planner,project,nid(),packet)); state=result.state; return result.value
        }
        fun answer(request: ApprovalRequest): ApprovalResolution {
            val result=good(state.resolve(owner,project,request.id,request.digest,request.packet.digest,StructuredAnswer.Approve)); state=result.state; return result.value
        }
        fun changes(request: ApprovalRequest,comments: Map<UUID,String>): ApprovalResolution {
            val result=good(state.resolve(owner,project,request.id,request.digest,request.packet.digest,StructuredAnswer.ChangesRequired(comments))); state=result.state; return result.value
        }
        fun assessment(references: List<KnowledgeReference>,links: List<ContinuityLink> = emptyList(),blocked: List<KnowledgeReference> = emptyList()): ConsistencyAssessment {
            val value=ConsistencyAssessment(nid(),project,references,"Заявление планировщика о точной согласованности объёма",links,blocked)
            state=good(state.assess(planner,value)).state; return value
        }
    }

    @Test fun `removed is a declared removal from the new proposal not a revocation of historical approval`() {
        val f=PinFixture(); val a=doc(30); f.add(a)
        val oldX=ReviewItem(nid(),a.x()); val oldY=ReviewItem(nid(),a.y())
        val old=f.pending(packet(listOf(oldX,oldY))); f.answer(old)
        val b=doc(31,x="X1"); f.add(b)
        val nextX=ReviewItem(nid(),b.x(),a.x())
        val link=ReviewFollowup(old.id,old.digest,old.packet.digest,listOf(
            ReviewFollowupItem(oldX.id,nextX.id,"revised","Ограничение X уточнено."),
            ReviewFollowupItem(oldY.id,null,"removed","Пункт Y объявлен исключённым из нового предложения.")))
        val request=f.pending(linked(packet(listOf(nextX)),link))
        assertEquals(listOf(b.x()),f.answer(request).approved)
        val historical=good(f.state.approvalTrace(reader,a.y()))
        assertEquals(old.id,historical.requestId); assertEquals(owner.principalId,historical.approvedBy)
        assertTrue(historical.assessmentIds.isEmpty())
        bad(WorkflowProblem.UNAPPROVED_INPUT,f.state.approvalTrace(reader,b.y()))
        assertContentEquals("Y0\n".toByteArray(),good(f.state.readClause(reader,a.y())).located.content.bytes())
    }

    @Test fun `added correspondence enumerates a new decision point without implicit approval`() {
        val f=PinFixture(); val a=doc(30); f.add(a)
        val oldX=ReviewItem(nid(),a.x())
        val old=f.pending(packet(listOf(oldX)))
        val resolution=f.changes(old,mapOf(oldX.id to "Уточнить ограничение X."))
        assertTrue(resolution.approved.isEmpty())
        val nextX=ReviewItem(nid(),a.x()); val addedY=ReviewItem(nid(),a.y())
        val link=ReviewFollowup(old.id,old.digest,old.packet.digest,listOf(
            ReviewFollowupItem(oldX.id,nextX.id,"unchanged","Смысл пункта X не менялся."),
            ReviewFollowupItem(null,addedY.id,"added","Новый пункт Y требует отдельного решения.")))
        val request=f.pending(linked(packet(listOf(nextX,addedY)),link))
        bad(WorkflowProblem.UNAPPROVED_INPUT,f.state.approvalTrace(reader,a.y()))
        assertEquals(listOf(a.x(),a.y()),f.answer(request).approved)
    }

    @Test fun `broken correspondence and wrong digests refuse without any state change`() {
        val f=PinFixture(); val a=doc(30); f.add(a)
        val oldX=ReviewItem(nid(),a.x()); val oldY=ReviewItem(nid(),a.y())
        val old=f.pending(packet(listOf(oldX,oldY)))
        f.changes(old,mapOf(oldX.id to "Уточнить ограничение X."))
        val revision=doc(31,x="X1"); f.add(revision)
        val nextX=ReviewItem(nid(),revision.x()); val nextY=ReviewItem(nid(),a.y())
        val base=packet(listOf(nextX,nextY))
        fun link(items: List<ReviewFollowupItem>)=ReviewFollowup(old.id,old.digest,old.packet.digest,items)
        val valid=link(listOf(ReviewFollowupItem(oldX.id,nextX.id,"revised","Ограничение X уточнено."),
            ReviewFollowupItem(oldY.id,nextY.id,"unchanged","Смысл пункта Y не менялся.")))
        val before=f.state.snapshot()
        bad(WorkflowProblem.INVALID_REFERENCE,f.state.request(planner,project,nid(),
            linked(base,link(listOf(ReviewFollowupItem(oldX.id,nextX.id,"revised","Соответствие пункта Y пропущено."))))))
        // Non-redundant previousItemId coverage pin: presenting prior item oldY as a fresh "added" item
        // (previousItemId=null, same itemId) keeps the itemId set and target!=null checks intact and is
        // refused ONLY by the previousItemId set completeness check (ReviewPacket.kt:152).
        bad(WorkflowProblem.INVALID_REFERENCE,f.state.request(planner,project,nid(),
            linked(base,link(listOf(ReviewFollowupItem(oldX.id,nextX.id,"revised","Изменено."),
                ReviewFollowupItem(null,nextY.id,"added","Прежний пункт выдан за новый."))))))
        bad(WorkflowProblem.INVALID_REFERENCE,f.state.request(planner,project,nid(),
            linked(base,ReviewFollowup(old.id,Digest.of("wrong".toByteArray()),old.packet.digest,valid.items))))
        bad(WorkflowProblem.INVALID_REFERENCE,f.state.request(planner,project,nid(),linked(base,link(listOf(
            ReviewFollowupItem(oldX.id,nextX.id,"unchanged","Неверное утверждение равенства."),
            ReviewFollowupItem(oldY.id,nextY.id,"unchanged","Тот же пункт."))))))
        bad(WorkflowProblem.INVALID_REFERENCE,f.state.request(planner,project,nid(),linked(base,link(listOf(
            ReviewFollowupItem(oldX.id,nextX.id,"revised","Изменён."),
            ReviewFollowupItem(nid(),null,"removed","Пункт отсутствовал в прежнем пакете."))))))
        val pendingF=PinFixture(); val a2=doc(40); pendingF.add(a2)
        val pendingItem=ReviewItem(nid(),a2.x()); val previous=pendingF.pending(packet(listOf(pendingItem)))
        val newItem=ReviewItem(nid(),a2.x())
        bad(WorkflowProblem.INVALID_REFERENCE,pendingF.state.request(planner,project,nid(),
            linked(packet(listOf(newItem)),ReviewFollowup(previous.id,previous.digest,previous.packet.digest,
                listOf(ReviewFollowupItem(pendingItem.id,newItem.id,"unchanged","Решения по прежнему запросу ещё нет."))))))
        val after=f.state.snapshot()
        assertEquals(before.requests,after.requests)
        assertEquals(before.resolutions,after.resolutions)
        assertEquals(before.approvals,after.approvals)
        assertEquals(before.heads,after.heads)
        assertEquals(before.continuity,after.continuity)
        assertEquals(before.assessments,after.assessments)
        val request=f.pending(linked(base,valid))
        assertEquals(listOf(revision.x(),a.y()),f.answer(request).approved)
    }

    @Test fun `split and merge operations are refused at wire and correspondence boundaries`() {
        for(operation in listOf("split_section","merge_clauses")) {
            val wire=StrictJson.encode(obj("formatVersion" to num(1),"requestKey" to uuid(nid()),"projectId" to uuid(project),"operation" to str(operation),"payload" to obj()))
            assertEquals(CodecProblem.INVALID_SHAPE,assertFailsWith<CodecFault> { CommandCodec().decode(wire) }.problem)
        }
        assertFailsWith<IllegalArgumentException> { ReviewFollowupItem(nid(),nid(),"split","Разделение пункта не поддерживается в первом срезе.") }
        assertFailsWith<IllegalArgumentException> { ReviewFollowupItem(nid(),null,"merged","Слияние пунктов не поддерживается в первом срезе.") }
    }

    @Test fun `assessment records a planner claim without creating or advancing approval authority`() {
        val f=PinFixture(); val a=doc(30); f.add(a)
        val assessment=f.assessment(refs(a))
        bad(WorkflowProblem.UNAPPROVED_INPUT,f.state.approvalTrace(reader,a.x()))
        val headsBefore=f.state.snapshot().heads
        val request=f.pending(packet(listOf(ReviewItem(nid(),a.x()))))
        assertEquals(headsBefore,f.state.snapshot().heads)
        f.answer(request)
        assertEquals(request.id,good(f.state.approvalTrace(reader,a.x())).requestId)
        assertTrue(f.state.snapshot().assessments.getValue(assessment.id).assessment.references.contains(a.x()))
    }

    @Test fun `continuity retains the original approval provenance and the assessing identity`() {
        val f=PinFixture(); val a=doc(30); f.add(a)
        val original=f.pending(packet(listOf(ReviewItem(nid(),a.y()))))
        f.answer(original)
        val b=doc(31,x="X1"); f.add(b)
        val assessment=f.assessment(refs(a,b),links=listOf(ContinuityLink(a.y(),b.y())))
        val continued=good(f.state.approvalTrace(reader,b.y()))
        assertEquals(a.y(),continued.origin)
        assertEquals(original.id,continued.requestId)
        assertEquals(owner.principalId,continued.approvedBy)
        assertEquals(listOf(assessment.id),continued.assessmentIds)
        bad(WorkflowProblem.UNAPPROVED_INPUT,f.state.approvalTrace(reader,b.x()))
    }

    @Test fun `blocked consequence is visible and scoped to the declared reference`() {
        val f=PinFixture(); val a=doc(30); f.add(a)
        val request=f.pending(packet(listOf(ReviewItem(nid(),a.x()),ReviewItem(nid(),a.y()))))
        f.answer(request)
        f.assessment(refs(a),blocked=listOf(a.x()))
        bad(WorkflowProblem.BLOCKED_INPUT,f.state.approvalTrace(reader,a.x()))
        assertEquals(request.id,good(f.state.approvalTrace(reader,a.y())).requestId)
        val b=doc(31,x="X1"); f.add(b)
        val next=f.pending(packet(listOf(ReviewItem(nid(),b.x(),a.x()))))
        bad(WorkflowProblem.BLOCKED_INPUT,f.state.resolve(owner,project,next.id,next.digest,next.packet.digest,StructuredAnswer.Approve))
    }
}
