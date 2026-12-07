// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.store.*
import dev.writhelm.core.work.*
import dev.writhelm.core.workflow.*
import dev.writhelm.service.*
import io.ktor.server.cio.*
import io.ktor.server.engine.*
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.file.*
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.test.*

/** Real canonical Git, approvals, typed HTTP/Node preparation and restored reads. Native settings
 * and owner decisions are explicitly synthetic fixtures; no real model, dispatch or acceptance. */
internal fun contractVerificationPreparationJourney(independentProducers:Boolean=false){
    val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_TEST_ROOT"))),"contract-verification-")
    val source=root.resolve("source");LinuxConnectedCustody(source)
    val worktrees=root.resolve("worktrees");LinuxConnectedCustody(worktrees)
    val controller=root.resolve("controller");LinuxConnectedCustody(controller)
    val store=root.resolve("store");LinuxConnectedCustody(store)
    fun git(vararg args:String){
        val child=ProcessBuilder("/usr/bin/git","-c","core.hooksPath=/dev/null","-c","commit.gpgSign=false","-C",source.toString(),*args)
            .redirectErrorStream(true).redirectOutput(root.resolve("git.log").toFile()).apply{
                environment().clear();environment().putAll(mapOf("PATH" to "/usr/bin:/bin","GIT_CONFIG_GLOBAL" to "/dev/null",
                    "GIT_CONFIG_NOSYSTEM" to "1","GIT_AUTHOR_NAME" to "Verification fixture","GIT_AUTHOR_EMAIL" to "fixture@writhelm.invalid",
                    "GIT_COMMITTER_NAME" to "Verification fixture","GIT_COMMITTER_EMAIL" to "fixture@writhelm.invalid"))
            }.start()
        assertTrue(child.waitFor(10,TimeUnit.SECONDS));assertEquals(0,child.exitValue())
    }
    git("init","--template=","-b","main");git("commit","--allow-empty","-m","Synthetic clean base")
    val f=JointFixture()
    val revision=DocumentRevision(RevisionKey(DocumentKey(project,id(92000)),id(92001)),Utf8Content.fromText("A\nB\n"),
        StructureIndex(listOf(ClauseSpan(ClauseId("A"),ByteSpan(0,2)),ClauseSpan(ClauseId("B"),ByteSpan(2,4))),emptyList()))
    var core=value(f.base.core.propose(Actor(planner),revision)).state
    val packet=packet(listOf(ReviewItem(id(92002),revision.clauseReference(ClauseId("A"))),
        ReviewItem(id(92003),revision.clauseReference(ClauseId("B")))),emptyList())
    val request=value(core.request(Actor(planner),project,id(92004),packet));core=request.state
    core=value(core.resolve(Actor(owner),project,request.value.id,request.value.digest,packet.digest,StructuredAnswer.Approve)).state
    val work=mapOf(project to WorkState.restore(project,emptyList(),emptyList(),modelVersion=4))
    var captured:H1BoundState?=null
    var composedCommands:List<ByteArray> = emptyList()
    val options=H1Options(CanonicalTaskDecisionFacts(H1RuntimeFacts {state,_->
        captured=state;H1ObservedFacts(state.basis,f.observations.facts,emptySet())
    }),workModelVersion=4)
    H1Application.initialize(store,storeId,H1Genesis(core,f.base.authority.records(),work),options).use { app->
        val port=ServerSocket(0,1,InetAddress.getByName("127.0.0.1")).use {it.localPort}
        val origin="http://127.0.0.1:$port"
        val server=embeddedServer(CIO,host="127.0.0.1",port=port){HttpAdapter(WrithelmService(app),HttpProfile(origin)).install(this)}.start()
        try{
            val input=obj("root" to str(controller.toString()),"work" to str(source.toString()),"worktreeParent" to str(worktrees.toString()),
                "storeId" to uuid(storeId),"projectId" to uuid(project),"controllerId" to uuid(f.controller),
                "sessionID" to str("ses_verification_preparation"),"repositoryId" to uuid(UUID.randomUUID()),
                "origin" to str(origin),"token" to str(plannerToken),"requestId" to uuid(request.value.id),
                "clauseIds" to JArray(listOf(str("A"),str("B"))),"independentProducers" to JBoolean(independentProducers))
            val script=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_JS"))).resolve("tests/project-preparation-client.js")
            val child=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),script.toString())
                .redirectOutput(root.resolve("driver.log").toFile()).redirectError(root.resolve("driver-error.log").toFile()).start()
            child.outputStream.use {it.write(StrictJson.encode(input))}
            assertTrue(child.waitFor(75,TimeUnit.SECONDS));assertEquals(0,child.exitValue(),"Inspect $root/driver-error.log")
            assertTrue(Files.readString(root.resolve("driver.log")).contains("PASS connected verification preparation"))
            val actual=app.coordinationCapture(plannerToken,project).work
            val tasks=actual.records.values.mapNotNull {(it.payload as? WTaskRevisionsPayload)?.value}
                .filter {ContractVerificationProcedure.marker in it.constraints}
            assertEquals(if(independentProducers)2 else 1,tasks.size)
            tasks.forEach {task->
                assertEquals(listOf(1,1),task.criteria.map {it.clauses.size})
                assertTrue(task.criteria[0].statement.contains("future:test:A"))
            }
            if(independentProducers){
                assertEquals(1,tasks.map {it.approvedDesign}.distinct().size)
                assertEquals(1,tasks.map {requireNotNull(it.base).code}.distinct().size)
                assertEquals(1,tasks.map {it.executionProfile}.distinct().size)
                // Actual constructor outputs fail the existing builder's line-35 equality precondition.
                // This deliberately does NOT pretend to execute results/review or certify semantics.
                assertEquals(2,tasks.map {requireNotNull(it.base).copy(code=emptyList())}.distinct().size)
                val manifests=actual.records.values.mapNotNull {(it.payload as? WInputManifestsPayload)?.value}
                    .filter {m->tasks.any {it.base==m.base}}
                assertEquals(2,manifests.size)
                assertEquals(2,manifests.map {it.applicability}.distinct().size)
                assertEquals(2,manifests.map {it.declaredClosureAssessment}.distinct().size)
                assertEquals(1,manifests.map {it.items}.distinct().size)
                assertTrue(Files.isRegularFile(controller.resolve("independent-preparation-probe.json")))
                println("REPRODUCED: two canonical fresh preparations share approved inputs/code/profile but violate automatic review common-base/applicability equality; review not executed")
                val observed=requireNotNull(captured)
                val state=H1BoundState.checked(storeId,app.inspectAccess(plannerToken).basis,observed.core,
                    observed.authority.records(),mapOf(project to actual),expectedWorkModel=4)
                val producerInputs=tasks.map {task->
                    val manifest=actual.records.values.single {row->
                        (row.payload as? WInputManifestsPayload)?.value?.task?.let {key->
                            actual.task(key)==task
                        }==true
                    }
                    (manifest.payload as WInputManifestsPayload).value.task to
                        WorkReference(manifest.identity,WorkCodec().digest(manifest))
                }
                val review=WorkKey.TaskRevision(project,id(92050),0)
                val composed=composeCandidateReviewInputs(state,project,review,producerInputs,
                    "Test planner judgment: both independently prepared tasks retain the exact approved A/B obligations; review must assess both without replacing either provenance.")
                val commands=listOf(CommandCodec().encode(composed.assessment),
                    CommandCodec().encode(composed.knowledgeManifest),WorkCodec().encodeCommand(composed.applicability))
                composedCommands=commands
                commands.forEach {raw->
                    val result=assertIs<CommandResult.Settled>(app.execute(plannerToken,raw))
                    assertIs<dev.writhelm.core.store.LogicalOutcome.Success>(result.receipt.outcome)
                }
                val after=app.coordinationCapture(plannerToken,project).work
                val applicability=(after.record(WorkFamily.APPLICABILITY,composed.applicabilityKey).payload as WApplicabilityPayload).value
                producerInputs.forEach {(_,input)->
                    assertTrue(applicability.entries.any {entry->
                        (entry.source as? WSourceVariant2Value)?.value?.reference==input
                    },"Every actual independently prepared producer manifest is retained")
                }
                val beforeReplay=app.inspectAccess(plannerToken).basis
                commands.forEach {raw->
                    assertTrue(assertIs<CommandResult.Settled>(app.execute(plannerToken,raw)).commandReplayed)
                }
                assertEquals(beforeReplay,app.inspectAccess(plannerToken).basis)
                println("PASS actual independent preparation -> attributed all-producer composition -> ordinary canonical publication and exact replay; no result/reviewer execution claim")
            }
            assertTrue(actual.records.values.none {it.payload is WAcceptancesPayload},"Preparation must not fabricate acceptance")
            assertTrue(actual.records.values.none {it.payload is WAssignmentsPayload},"Preparation must not dispatch a worker")
            println("PASS real HTTP/Node verification preparation: distinct clause/case plans, canonical review gates, original legacy command recovery; no model calls")
        }finally{server.stop(100,2000)}
    }
    H1Application.open(store,storeId,options).use { reopened->
        val work=reopened.coordinationCapture(plannerToken,project).work
        val tasks=work.records.values.mapNotNull {(it.payload as? WTaskRevisionsPayload)?.value}
            .filter {ContractVerificationProcedure.marker in it.constraints}
        assertEquals(if(independentProducers)2 else 1,tasks.size)
        tasks.forEach {task->assertEquals(listOf(1,1),task.criteria.map {it.clauses.size},"Canonical mapping survives actual store reopening")}
        val before=reopened.inspectAccess(plannerToken).basis
        composedCommands.forEach {raw->
            assertTrue(assertIs<CommandResult.Settled>(reopened.execute(plannerToken,raw)).commandReplayed,
                "Composed commands retain original identities after store reopen")
        }
        assertEquals(before,reopened.inspectAccess(plannerToken).basis)
    }
}
