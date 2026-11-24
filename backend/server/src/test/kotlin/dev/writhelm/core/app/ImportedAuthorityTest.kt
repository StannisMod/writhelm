// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.workflow.*
import kotlin.test.*
import org.junit.jupiter.api.Test

class ImportedAuthorityTest {
    private fun revision(number:Int,text:String="Use contracts.\n"):DocumentRevision {
        val body=Utf8Content.fromText(text)
        return DocumentRevision(RevisionKey(DocumentKey(project,id(900)),id(number)),body,
            StructureIndex(listOf(ClauseSpan(ClauseId("RULE"),ByteSpan(0,body.sizeBytes))),emptyList()))
    }
    private fun origin(ref:KnowledgeReference)=ImportedAuthorityOrigin(id(910),id(911),ref.addressedDigest,0,15,id(912))
    private fun proposed(r:DocumentRevision)=value(genesis().workflow.propose(Actor(planner),r)).state
    private fun entries(core:ApprovalWorkflow):List<CoreEntry> {
        val output=ArrayList<CoreEntry>();CoreSnapshotCodec().export(core) { output.add(it) };return output
    }
    private fun restore(core:ApprovalWorkflow)=CoreSnapshotCodec().restore(entries(core).asSequence(),core.snapshot().imported)
    private fun assertSameBytes(a:ApprovalWorkflow,b:ApprovalWorkflow) {
        val first=entries(a);val second=entries(b)
        assertEquals(first.map { it.path },second.map { it.path })
        first.zip(second).forEach { (x,y)->assertContentEquals(x.bytes(),y.bytes()) }
    }
    private fun pin(core:ApprovalWorkflow,ref:ClauseReference):Pair<ApprovalWorkflow,InputManifest> {
        val assessed=value(core.assess(Actor(planner),ConsistencyAssessment(id(920),project,listOf(ref),"exact imported input"))).state
        val pinned=value(assessed.pin(Actor(planner),project,id(921),id(922),listOf(ref),emptyList(),emptyList(),id(920)))
        return pinned.state to pinned.value
    }

    @Test fun `inherited root pins without inventing an owner request resolution or actor`() {
        val r=revision(901);val ref=r.clauseReference(ClauseId("RULE"))
        val imported=value(proposed(r).inherit(mapOf(ref to origin(ref))))
        val trace=value(imported.approvalTrace(Actor(reader),ref))
        assertEquals(origin(ref),trace.imported);assertNull(trace.requestId);assertNull(trace.approvedBy)
        assertTrue(imported.snapshot().approvals.isEmpty());assertTrue(imported.snapshot().resolutions.isEmpty())
        assertTrue(imported.snapshot().requests.isEmpty())
        assertTrue(ref in historicalCoreApprovals(imported.snapshot()))
        val (core,manifest)=pin(imported,ref)
        assertEquals(origin(ref),manifest.provenance.getValue(ref).imported)
        val json=(trace(trace) as JObject).entries
        assertEquals("imported",json.getValue("kind").string())
        assertFalse("requestId" in json);assertFalse("approvedBy" in json)
        assertSameBytes(core,restore(core))
        assertFailsWith<CodecFault> { CoreSnapshotCodec().restore(entries(core).asSequence()) }
    }

    @Test fun `legacy owner trace encoding remains exact and imported trace rejects fake owner fields`() {
        val ref=revision(901).clauseReference(ClauseId("RULE"))
        val legacy=ApprovalTrace(ref,id(930),owner,listOf(id(931)))
        val expected=obj("origin" to reference(ref),"requestId" to uuid(id(930)),
            "approvedBy" to uuid(owner),"assessmentIds" to JArray(listOf(uuid(id(931)))))
        assertContentEquals(StrictJson.encode(expected),StrictJson.encode(trace(legacy)))
        assertContentEquals(StrictJson.encode(expected),StrictJson.encode(trace(trace(expected))))
        val inherited=trace(ApprovalTrace.inherited(ref,origin(ref))) as JObject
        assertFailsWith<CodecFault> { trace(JObject(inherited.entries+("requestId" to uuid(id(999))))) }
    }

    @Test fun `withdrawal blocks new consumption but preserves frozen imported provenance`() {
        val r=revision(901);val ref=r.clauseReference(ClauseId("RULE"))
        val (pinned,manifest)=pin(value(proposed(r).inherit(mapOf(ref to origin(ref)))),ref)
        val withdrawn=value(pinned.assess(Actor(planner),ConsistencyAssessment(id(940),project,listOf(ref),
            "withdraw imported rule",blocked=listOf(ref)))).state
        assertEquals(WorkflowResult.Failure(WorkflowProblem.BLOCKED_INPUT),withdrawn.approvalTrace(Actor(reader),ref))
        assertFalse(withdrawn.validationSourceAvailable(ref));assertFalse(withdrawn.validationDecisionApproved(ref))
        assertEquals(WorkflowResult.Failure(WorkflowProblem.BLOCKED_INPUT),
            withdrawn.pin(Actor(planner),project,id(941),id(942),listOf(ref),emptyList(),emptyList(),id(920)))
        assertEquals(origin(ref),value(withdrawn.readManifest(Actor(reader),project,manifest.id)).provenance.getValue(ref).imported)
        assertSameBytes(withdrawn,restore(withdrawn))
    }

    @Test fun `byte-identical continuity preserves imported origin and follows source withdrawal`() {
        val a=revision(901);val x=a.clauseReference(ClauseId("RULE"))
        var core=value(proposed(a).inherit(mapOf(x to origin(x))))
        val b=revision(902);val y=b.clauseReference(ClauseId("RULE"))
        core=value(core.propose(Actor(planner),b)).state
        core=value(core.assess(Actor(planner),ConsistencyAssessment(id(950),project,listOf(x,y),
            "identical imported rule",links=listOf(ContinuityLink(x,y))))).state
        val trace=value(core.approvalTrace(Actor(reader),y))
        assertEquals(x,trace.origin);assertEquals(origin(x),trace.imported)
        assertEquals(listOf(id(950)),trace.assessmentIds);assertNull(trace.requestId)
        assertSameBytes(core,restore(core))
        core=value(core.assess(Actor(planner),ConsistencyAssessment(id(951),project,listOf(x),
            "withdraw source",blocked=listOf(x)))).state
        assertEquals(WorkflowResult.Failure(WorkflowProblem.BLOCKED_INPUT),core.approvalTrace(Actor(reader),y))
        assertTrue(setOf(x,y).all { it in historicalCoreApprovals(core.snapshot()) })
        assertFalse(core.validationDecisionApproved(y))
    }

    @Test fun `normal owner revision uses imported head as predecessor without rewriting earlier provenance`() {
        val a=revision(901);val x=a.clauseReference(ClauseId("RULE"))
        val (initial,manifest)=pin(value(proposed(a).inherit(mapOf(x to origin(x)))),x)
        val b=revision(902,"Use reviewed contracts.\n");val y=b.clauseReference(ClauseId("RULE"))
        var core=value(initial.propose(Actor(planner),b)).state
        val packet=packet(listOf(ReviewItem(id(960),y,x)),emptyList())
        val request=value(core.request(Actor(planner),project,id(961),packet))
        core=value(request.state.resolve(Actor(owner),project,id(961),request.value.digest,packet.digest,StructuredAnswer.Approve)).state
        val ownerTrace=value(core.approvalTrace(Actor(reader),y))
        assertEquals(id(961),ownerTrace.requestId);assertEquals(owner,ownerTrace.approvedBy);assertNull(ownerTrace.imported)
        val back=packet(listOf(ReviewItem(id(962),x,y)),emptyList())
        val revive=value(core.request(Actor(planner),project,id(963),back))
        core=value(revive.state.resolve(Actor(owner),project,id(963),revive.value.digest,back.digest,StructuredAnswer.Approve)).state
        assertEquals(id(963),value(core.approvalTrace(Actor(reader),x)).requestId)
        assertEquals(origin(x),value(core.readManifest(Actor(reader),project,manifest.id)).provenance.getValue(x).imported)
        assertSameBytes(core,restore(core))
    }

    @Test fun `context authority and conflicting subject choices cannot be bypassed by import`() {
        val r=dev.writhelm.core.app.revision(970)
        val proposed=proposed(r)
        assertEquals(WorkflowResult.Failure(WorkflowProblem.UNAPPROVED_INPUT),proposed.inherit(mapOf(r.x() to origin(r.x()))))
        val roots=mapOf<KnowledgeReference,ImportedAuthorityOrigin>(r.x() to origin(r.x()),r.contextReference() to origin(r.contextReference()))
        val inherited=value(proposed.inherit(roots))
        assertTrue(inherited.validationDecisionApproved(r.x()))
        assertSameBytes(inherited,restore(inherited))
        assertEquals(WorkflowResult.Failure(WorkflowProblem.CONFLICTING_SELECTION),inherited.inherit(roots))
    }

    @Test fun `manifest cannot substitute a different import origin while retaining the same knowledge reference`() {
        val r=revision(901);val ref=r.clauseReference(ClauseId("RULE"))
        val (core,_)=pin(value(proposed(r).inherit(mapOf(ref to origin(ref)))),ref)
        val changed=entries(core).map { entry ->
            if(!entry.path.startsWith("core/records/manifests/"))entry else {
                val envelope=(StrictJson.decode(entry.bytes()) as JObject).entries
                val payload=(envelope.getValue("payload") as JObject).entries
                val row=((payload.getValue("provenance") as JArray).values.single() as JObject).entries
                val original=(row.getValue("trace") as JObject).entries
                val forged=JObject(original+("scopeDecisionId" to uuid(id(999))))
                CoreEntry(entry.path,StrictJson.encode(JObject(envelope+("payload" to JObject(payload+
                    ("provenance" to JArray(listOf(JObject(row+("trace" to forged))))))))))
            }
        }
        assertFailsWith<CodecFault> { CoreSnapshotCodec().restore(changed.asSequence(),core.snapshot().imported) }
    }
}
