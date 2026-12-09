// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.auth2.*
import dev.writhelm.core.codec.*
import dev.writhelm.core.work.*
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.workflow.*
import dev.writhelm.core.store.*
import dev.writhelm.service.*
import java.nio.file.*
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.test.*

/** Genuine ordinary native prompt -> scripted response -> actual Writhelm tools/context -> canonical
 * project/task preparation. Approval is an explicit separate test-owner action, never a model reply.
 * No seeded tasks or synthetic tool context. Optional execution/report/service-acceptance stages
 * retain their distinct evidence and never claim autonomous notification or semantic qualification. */
internal fun installedScriptedPreparationJourney(launchAfterOwner:Boolean=false,contextOnly:Boolean=false,publishResult:Boolean=false,handoff:Boolean=false,candidate:Boolean=false,reviewReport:Boolean=false,acceptResult:Boolean=false,grouped:Boolean=false,revokeProducer:Boolean=false,replayDelivery:Boolean=false,restartService:Boolean=false,recoverService:Boolean=false,sourceReconnect:Boolean=false){
    require(!grouped||acceptResult||sourceReconnect)
    require(!revokeProducer||grouped)
    require(!replayDelivery||grouped)
    require(!restartService||grouped&&acceptResult)
    require(!recoverService||restartService)
    val producerCount=if(grouped)2 else 1
    require(!contextOnly||launchAfterOwner)
    require(!publishResult||launchAfterOwner&&!contextOnly)
    require(!handoff||publishResult)
    require(!candidate||handoff)
    require(!reviewReport||candidate)
    require(!acceptResult||reviewReport)
    val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_TEST_ROOT"))),"scripted-preparation-")
    val lifecycle=JourneyLifecycleTrace(root.resolve("lifecycle.jsonl"))
    val workspace=root.resolve("source");LinuxConnectedCustody(workspace)
    val git=Path.of("/usr/bin/git").toRealPath()
    // This composition fixture needs a retained Git base. Import-aware production enrollment
    // deliberately does not initialize user Git; create the test-owned empty base explicitly.
    for(args in listOf(listOf("init","--quiet"),listOf("-c","user.name=Composition fixture",
        "-c","user.email=fixture@invalid","commit","--allow-empty","--quiet","-m","Test-owned composition base"))) {
        val child=ProcessBuilder(listOf(git.toString(),"-C",workspace.toString())+args).redirectErrorStream(true).start()
        val output=child.inputStream.readAllBytes().decodeToString()
        assertTrue(child.waitFor(10,TimeUnit.SECONDS));assertEquals(0,child.exitValue(),output)
    }
    val providerRoot=root.resolve("provider");LinuxConnectedCustody(providerRoot)
    val script=providerRoot.resolve("provider.mjs")
    val build=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_ADAPTER")))
    val helper=StrictJson.encode(str(build.resolve("tests/scripted-native-provider.js").toUri().toString())).decodeToString()
    val authorHelper=StrictJson.encode(str(build.resolve("tests/scripted-native-sum.js").toUri().toString())).decodeToString()
    Files.writeString(script,"""
        import assert from 'node:assert/strict';import {createInterface} from 'node:readline';import {existsSync,appendFileSync} from 'node:fs';
        import {scriptedNativeProvider,scriptedNativeCompletion} from $helper;
        import {scriptedNativeSumAuthor,scriptedNativeSumController,scriptedNativeSumReviewer,nativeRequestObjects,withNativeReadAdmissionRetry} from $authorHelper;
        const reviewer=withNativeReadAdmissionRetry(scriptedNativeSumReviewer({recordEvidence:$acceptResult,handoff:$acceptResult,moduleNames:${if(grouped)"['sum','sum-b']" else "['sum']"}}));
        const reconcileController=withNativeReadAdmissionRetry(scriptedNativeSumController({candidate:$candidate,expectedProducers:$producerCount,replayDelivery:$replayDelivery,
          expectActivationHold:${restartService&&!recoverService},pauseForRestart:$recoverService,inspectRecovery:$recoverService,
          ${if(recoverService)"restartReady:()=>existsSync("+StrictJson.encode(str(root.resolve("service-reopened").toString())).decodeToString()+")," else ""}
        }));
        const author=withNativeReadAdmissionRetry(scriptedNativeSumAuthor(${StrictJson.encode(str(requireNotNull(System.getenv("WRITHELM_NODE")))).decodeToString()},{handoff:$handoff,terminal:${!candidate},recordEvidence:$acceptResult}));
        const authors=new Map();
        const input=createInterface({input:process.stdin}),lines=input[Symbol.asyncIterator]();
        const findPlan=value=>{
          if(typeof value==='string'){try{return findPlan(JSON.parse(value))}catch{return undefined}}
          if(!value||typeof value!=='object')return undefined;
          if(typeof value.planId==='string')return value.planId;
          for(const nested of Object.values(value)){const found=findPlan(nested);if(found)return found;}
        };
        let planId,workerStep=0;const workerFaultRound=new Map();
        const provider=await scriptedNativeProvider([
          request=>({tool:'writhelm_prepare_project',input:{intentId:'scripted-ordinary-project'},callId:'call_actual_writhelm_prepare'}),
          async request=>{
            const result=request.messages.find(m=>m.role==='tool');assert.ok(result);
            assert.match(JSON.stringify(result.content),/launchAuthorized/);
            assert.match(JSON.stringify(result.content),/false/);
            const line=await lines.next();assert.equal(line.done,false);
            return {tool:'writhelm_prepare_task',input:JSON.parse(line.value),callId:'call_actual_writhelm_task'};
          },
           ${if(grouped)"""
           async request=>{
             const line=await lines.next();assert.equal(line.done,false);
             return {tool:'writhelm_prepare_task',input:JSON.parse(line.value),callId:'call_actual_writhelm_task_b'};
           },
           """ else ""}
           request=>{
             const results=request.messages.filter(m=>m.role==='tool');assert.equal(results.length,${1+producerCount});
            assert.match(JSON.stringify(results.at(-1).content),/launchAuthorized/);
            assert.match(JSON.stringify(results.at(-1).content),/false/);
            return {tool:'writhelm_prepare_checks',input:{intentId:'scripted-checks',recipes:['node-test']},
              callId:'call_actual_writhelm_checks'};
          },
          request=>{
             const results=request.messages.filter(m=>m.role==='tool');assert.equal(results.length,${2+producerCount});
            assert.match(JSON.stringify(results.at(-1).content),/executed/);
             return {tool:'writhelm_prepare_dispatch',input:{intentId:'scripted-dispatch',taskIntentIds:${if(grouped)"['scripted-task','scripted-task-b']" else "['scripted-task']"},
              checks:[{id:'node-test',safeRepeat:true,after:[]}]},callId:'call_actual_writhelm_dispatch'};
          },
          request=>{
             const results=request.messages.filter(m=>m.role==='tool');assert.equal(results.length,${3+producerCount});
            assert.match(JSON.stringify(results.at(-1).content),/launchAuthorized/);
            planId=findPlan(results.at(-1).content);assert.ok(planId);
            return {tool:'writhelm_request_launch_order',input:{planId,edges:[]},callId:'call_actual_writhelm_launch_proposal'};
          },
          request=>{
            const result=request.messages.filter(m=>m.role==='tool').at(-1);
            assert.match(JSON.stringify(result.content),/awaits explicit native owner selection/);
            return {tool:'writhelm_activate_dispatch',input:{planId},callId:'call_without_owner_selection'};
          },
          request=>{
            const result=request.messages.filter(m=>m.role==='tool').at(-1);
            assert.match(JSON.stringify(result.content),/OWNER_ORDER_REQUIRED/);
            ${if(launchAfterOwner)"console.log('OWNER_GATE_READY');" else ""}
            return {text:'Preparation complete; actual launch refused without the separate owner selection. No execution or acceptance asserted.'};
          },
          ${if(launchAfterOwner)"""
           ...Array.from({length:${if(grouped)180 else if(acceptResult)89 else if(handoff)54 else 16}},()=>request=>{
            assert.ok(request.messages.some(m=>m.role==='user'));
            if(!request.tools?.length){
              // Native auxiliary generation (for example a title) is not worker execution evidence.
              console.error('AUXILIARY_SCRIPTED_REQUEST');
              return {text:'Bounded integer-sum fixture'};
            }
             if(request.tools?.some(t=>t.function.name==='writhelm_prepare_project')){
                if(${handoff}&&nativeRequestObjects(request.messages).some(row=>['reconcile-native-worker-memory','worker-memory-available'].includes(row.kind)))
                 return reconcileController(request);
              console.error('PLANNER_CONTINUATION '+JSON.stringify(request.messages.filter(m=>m.role==='user').slice(-1)).slice(0,4096));
              return {text:'Await the owner-selected qualified automatic dispatch; do not assert completion or acceptance.'};
            }
              ${if(restartService)"""
              if(!request.tools?.some(t=>t.function.name==='writhelm_work_command')){
                // Ordinary-restart race: the CLI auto-drains the interrupted planner session before
                // the plugin runtime reconnects, so the request is built without the plugin tools.
                // A plain text reply ends that turn with no effects; every tooled request is still
                // governed by the strict contracts below. Only enabled for the restart variant.
                console.error('RUNTIME_NOT_READY_DRAIN');
                return {text:'Session runtime is not ready after the ordinary service restart; no action taken.'};
              }
              """ else ""}
               assert.ok(request.tools?.some(t=>t.function.name==='writhelm_work_command'),
                 'Only the actual bounded worker tool context can complete this finite protocol');
               ${if(sourceReconnect)"""
               const lastUser=[...request.messages].reverse().find(m=>m.role==='user');
               const lastText=typeof lastUser?.content==='string'?lastUser.content:
                 Array.isArray(lastUser?.content)?lastUser.content.filter(p=>p?.type==='text').map(p=>p.text).join(' '):'';
               appendFileSync(${StrictJson.encode(str(root.resolve("provider/worker-requests.jsonl").toString())).decodeToString()},
                 JSON.stringify({time:Date.now(),marker:lastText.slice(0,90),
                   tools:request.tools?.map(t=>t.function.name)??[]})+'\n');
               if(/Finite reconnect|Finite unrelated/.test(lastText)){
                 const key=lastText.slice(0,24),seen=workerFaultRound.get(key)??0;workerFaultRound.set(key,seen+1);
                 assert.ok(request.tools?.some(t=>t.function.name==='writhelm_work_read'),
                   'the bound worker request must expose its scoped work-read tool');
                 if(seen===0)return {tool:'writhelm_work_read',input:{nativeContext:'current'},
                   callId:key.includes('reconnect')?'call_i3_source_hold_a':'call_i3_source_hold_b'};
                 const toolResult=request.messages.filter(m=>m.role==='tool').at(-1);
                 const raw=JSON.stringify(toolResult?.content);
                 if(key.includes('reconnect')){
                   assert.match(raw,/WORK_UNAVAILABLE_OR_FORBIDDEN/,
                     'affected subject work-tool admission must be held; actual: '+raw.slice(0,240));
                   return {text:'Affected subject source-dependent work operation held; no effect.'};
                 }
                 assert.match(raw,/native-context-observation|sourceCutData/,
                   'unaffected subject must retain its current native context observation; actual: '+raw.slice(0,240));
                 // The finite worker protocol terminates on the unaffected subject's retained-source
                 // reply: two clean initial dispatches plus this pair. ANY further worker model
                 // request (blind retry, post-restart re-execution, drain race) is refused by the
                 // finite contract and fails the provider child.
                 return {text:'Unaffected subject retained its independently valid source observation.',complete:true};
               }
               return {text:'Finite worker source observation only; no effect, result or acceptance.'};
               """ else ""}
              if(${candidate}&&nativeRequestObjects(request.messages).some(row=>row.family==='assignment-bindings'&&
                row.payload?.intendedExecution?.template==='reviewer-v1')){
                assert.ok(!request.tools.some(t=>t.function.name==='shell'),'Independent reviewer must not inherit producer execution tools');
                if(${reviewReport})return reviewer(request);
                return {text:'Actual independent reviewer context reached; report and acceptance remain pending.',complete:true};
              }
              ${if(grouped)"""
              const rows=nativeRequestObjects(request.messages);
              const binding=rows.find(row=>row.family==='assignment-bindings'&&row.payload?.intendedExecution?.template==='executor-v1');
              assert.ok(binding);
              if(!authors.has(binding.key.assignmentId)){
                const task=rows.find(row=>row.family==='task-revisions'&&row.payload&&JSON.stringify(row.key)===JSON.stringify(binding.payload.task));
                assert.ok(task);
                const moduleName=task.payload.objective.includes('sum-b.cjs')?'sum-b':'sum';
                authors.set(binding.key.assignmentId,withNativeReadAdmissionRetry(scriptedNativeSumAuthor(
                  ${StrictJson.encode(str(requireNotNull(System.getenv("WRITHELM_NODE")))).decodeToString()},
                  {handoff:true,terminal:false,recordEvidence:true,moduleName,expectRevocation:$revokeProducer})));
              }
              return authors.get(binding.key.assignmentId)(request);
              """ else if(publishResult)"return author(request);" else ""}
            console.error('WORKER_TOOL_SCHEMAS '+JSON.stringify(request.tools.filter(t=>
              ['shell','writhelm_work_command','writhelm_work_contract'].includes(t.function.name))));
            if(workerStep++===0){
              assert.ok(request.tools.some(t=>t.function.name==='shell'));
              return {tool:'shell',input:{command:${StrictJson.encode(str(
                  "'"+requireNotNull(System.getenv("WRITHELM_NODE")).replace("'","'\\''")+"' -e "+
                  "'const fs=require(\"node:fs\");fs.writeFileSync(\"sum.cjs\",\"exports.sum = (a, b) => a + b;\\n\",{flag:\"wx\"});"+
                  "const assert=require(\"node:assert/strict\"),{sum}=require(\"./sum.cjs\");"+
                  "assert.equal(sum(2,3),5);assert.equal(sum(-2,1),-1);assert.equal(sum(0,0),0);"+
                  "console.log(\"BOUNDED_SUM_CHECKS_PASSED\");'"
              )).decodeToString()},timeout:10000},callId:'call_worker_produce_and_check'};
            }
            const toolResult=request.messages.filter(m=>m.role==='tool').at(-1);
            assert.match(JSON.stringify(toolResult),/BOUNDED_SUM_CHECKS_PASSED/,
              'Real native shell must produce the file and execute the independent examples');
            return {text:'Actual bounded integer-sum file and three Node examples executed. Result publication, review and acceptance remain pending.',complete:true};
          }),
          """.trimIndent() else ""}
         ],{allowEarlyCompletion:${launchAfterOwner},maximumTurns:${if(grouped)192 else if(acceptResult)96 else 64}});
        console.log(provider.url);
        try{
          // The parent reads the final line only after process exit. Keep that pipe message bounded;
          // a grouped journey's complete tool inventory can otherwise fill stdout and block exit.
          console.log(JSON.stringify(await scriptedNativeCompletion(provider,new URL('./observed-turns.json',import.meta.url))));}
        catch(error){console.error(JSON.stringify({failures:provider.failures,turns:provider.observed}));process.exitCode=1;}
        finally{input.close();process.stdin.destroy();await provider.close();}
    """.trimIndent())
    val child=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),script.toString())
        .redirectError(root.resolve("provider.log").toFile()).apply{
            environment().clear();environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LANG" to "C.UTF-8"))
        }.start()
    val output=child.inputStream.bufferedReader()
    try{
        val url=assertNotNull(output.readLine(),"Scripted loopback provider did not become ready")
        var observed:H1RuntimeFacts=UnavailableH1RuntimeFacts
        var actualOptions:H1Options?=null
        val facts=H1RuntimeFacts {state,command->
            val observation=observed.capture(state,command)
            val reservation=(command.operation as? CReserveAssignmentOperation)?.value
            val transition=(command.operation as? CRequestNativeTransitionOperation)?.value
            if(reservation!=null||transition!=null){
                val work=state.work.getValue(command.projectId)
                val assignment=transition?.let {work.assignment(it.assignmentId)}
                val task=work.task(reservation?.task ?: requireNotNull(assignment).task)
                val manifestRef=reservation?.manifest ?: requireNotNull(assignment).manifest
                val manifest=(work.resolve(manifestRef).payload as WInputManifestsPayload).value
                val missing=manifest.items.mapNotNull {(it.source as? WSourceVariant0Value)?.value?.reference}
                    .filter {it !in observation.facts.knowledgeSources}
                val diagnostics=obj("operation" to str(command.operation.name),
                    "executionAdmission" to JBoolean(observation.executionAdmission!=null),
                    "verifiedPacket" to JBoolean(manifestRef in observation.facts.verifiedPackets),
                    "missingKnowledgeKinds" to JArray(missing.map {str(it.javaClass.simpleName)}),
                    "missingApprovedDecisions" to num(task.approvedDesign.count {it !in observation.facts.approvedDecisions}),
                    "missingSnapshots" to num(requireNotNull(task.base).code.count {it !in observation.facts.retainedSnapshots}))
                Files.writeString(root.resolve("reservation-observations.jsonl"),StrictJson.encode(diagnostics).decodeToString()+"\n",
                    StandardOpenOption.CREATE,StandardOpenOption.APPEND)
            }
            observation
        }
        val options=H1Options(facts,workModelVersion=4,
            nativeSafety=NativeRuntimeSafety {state,subject->actualOptions?.nativeSafety?.safeAccess(state,subject)==true},
            controllerSafety=NativeControllerRuntimeSafety {state,controller->actualOptions?.controllerSafety?.safeAccess(state,controller)==true},
            retentionEffectQualification=RetentionEffectQualification {state,project,subject,execution,result->
                actualOptions?.retentionEffectQualification?.qualified(state,project,subject,execution,result)==true},
            candidateAssemblyProofByController={operation,controller->actualOptions?.candidateAssemblyProofByController?.invoke(operation,controller)},
            candidateReviewTickets={controller->actualOptions?.candidateReviewTickets?.invoke(controller)})
        LinuxTestClientInstance.open(root.resolve("instance"),options).use {first->
        var instance=first
        try {
            val checks=AutomaticProjectCheckDeployment(root.resolve("installation"))
            InstalledCompositionHarness(root.resolve("harness"),workspace,instance,checks,url,sourceReconnectProbe=sourceReconnect).use {native->
                // Runtime observation is actual; no fabricated current-command/profile facts.
                observed=native.trustedFacts
                actualOptions=native.trustedOptions
                val session=native.start()
                val enrolled=native.broker.session(session)
                native.awaitConnected(enrolled.controllerId)
                run {
                    assertFailsWith<IllegalArgumentException> {
                        native.prepareWorkerHostProfile(LinuxTestClientEnrollment.Controller(workspace.resolve("foreign"),
                            enrolled.projectId,enrolled.controllerId,enrolled.principalId,enrolled.credentialId,enrolled.token))
                    }
                    assertFalse(Files.exists(root.resolve("harness/private/controllers/worker-host-profiles")),
                        "Foreign work-root refusal must precede any worker profile retention")
                    val worker=native.prepareWorkerHostProfile(enrolled)
                    assertContentEquals(StrictJson.encode(worker),StrictJson.encode(native.prepareWorkerHostProfile(enrolled)),
                        "Worker profile preparation must retain its exact original host and proofs")
                    assertContentEquals(StrictJson.encode(worker),StrictJson.encode(native.readWorkerHostProfile(enrolled)),
                        "Authenticated private bootstrap route must return the same original profile")
                    val p=(worker as JObject).entries
                    assertEquals(session,p.getValue("originSessionID").string())
                    assertEquals(enrolled.controllerId,uuid(p.getValue("controllerId")))
                    assertNotEquals(uuid(p.getValue("originHostId")),uuid(p.getValue("hostId")))
                    assertTrue(Files.isDirectory(Path.of(p.getValue("root").string())))
                    assertFalse(Files.exists(Path.of(p.getValue("root").string()).resolve("engine")),
                        "Profile metadata cannot start a worker reconciliation engine")
                    val startup=native.startUnassignedWorkerHost(enrolled,worker) as JObject
                    assertEquals(JBoolean(false),startup.entries.getValue("assignmentReady"))
                    assertEquals(session,startup.entries.getValue("originSessionID").string())
                    assertEquals(p.getValue("hostId"),startup.entries.getValue("hostId"))
                    val passive=native.connectWorkerPreparation(enrolled,worker) as JObject
                    assertEquals(str("passive-preparation-connected"),passive.entries.getValue("kind"))
                    assertEquals(setOf(enrolled.controllerId),native.connectedControllers(),"Worker connection cannot enroll a second planner")
                    assertFalse(Files.exists(Path.of(p.getValue("root").string()).resolve("engine")))
                }
                // Explicit test-owner decision boundary: only the test process holds this owner
                // credential. Neither provider responses nor the native planner can approve.
                val prototype=revision(92100,
                    x="Export sum(a,b) from sum.cjs using CommonJS. For bounded integers it returns a+b without side effects. Add Node built-in tests with independent exact examples sum(2,3)=5, sum(-2,1)=-1 and sum(0,0)=0.",
                    y=if(grouped)"Export sum(a,b) from sum-b.cjs using CommonJS. For bounded integers it returns a+b without side effects. Add Node built-in tests with independent exact examples sum(2,3)=5, sum(-2,1)=-1 and sum(0,0)=0."
                        else "Unselected unrelated fixture clause; not an approval or task obligation.")
                val revision=DocumentRevision(RevisionKey(DocumentKey(enrolled.projectId,UUID.randomUUID()),UUID.randomUUID()),
                    prototype.content,prototype.structure)
                fun publish(payload:CommandPayload,token:String=enrolled.token){
                    val result=assertIs<CommandResult.Settled>(instance.app.execute(token,
                        CommandCodec().encode(CoreCommand(UUID.randomUUID(),enrolled.projectId,payload))))
                    assertIs<LogicalOutcome.Success>(result.receipt.outcome)
                }
                publish(CommandPayload.Propose(revision))
                val packet=packet(listOf(ReviewItem(UUID.randomUUID(),revision.x()))+
                    (if(grouped)listOf(ReviewItem(UUID.randomUUID(),revision.y()))else emptyList())+
                    listOf(ReviewItem(UUID.randomUUID(),revision.contextReference())),listOf(revision.contextReference()))
                val approval=UUID.randomUUID()
                publish(CommandPayload.Request(approval,packet))
                val request=ApprovalRequest(approval,enrolled.projectId,enrolled.principalId,packet,
                    packet.items.associate {it.target.subject() to 0L})
                publish(CommandPayload.Resolve(approval,request.digest,packet.digest,StructuredAnswer.Approve),
                    native.broker.project(workspace).ownerToken)
                val terms=obj("intentId" to str("scripted-task"),"projectIntentId" to str("scripted-ordinary-project"),
                    "taskId" to uuid(UUID.randomUUID()),"revision" to str("0"),"title" to str("Finite scripted approved task"),
                    "approvalRequestIds" to JArray(listOf(uuid(approval))),"objective" to str("Implement the approved CommonJS integer sum and its independent finite tests"),
                    "scope" to obj("read" to str("Approved clause and own source"),"write" to str("Assigned worktree"),
                        "decision" to str("Implementation within approved meaning"),"exclusions" to JArray(listOf(str("Owner decisions")))),
                    "constraints" to JArray(listOf(str("Never infer approval or acceptance"))),
                    "verificationProfile" to str("contract-coverage-v1"),"criteria" to JArray(listOf(
                        obj("id" to str("approved-clause"),"statement" to str("Implement sum.cjs and independent bounded-integer examples"),
                            "clauses" to JArray(listOf(obj("approvalRequestId" to uuid(approval),"clauseId" to str(revision.x().clauseId.value)))),
                            "cases" to JArray(listOf(obj("id" to str("exact-case"),"scenario" to str("Positive, signed and zero integer addition"),
                                "expected" to str("sum(2,3)=5; sum(-2,1)=-1; sum(0,0)=0"),"testId" to str("node:test:positive,signed,zero"),
                                "method" to str("automated"),"boundary" to str("pure"),"stage" to str("acceptance"),"laterStageReason" to JNull)))))),
                    "contextualClauses" to JArray(emptyList()),"reviewScope" to str("Whole result and baseline/changed test adequacy"),
                    "acceptanceRationale" to str("Exact candidate, linked cases and independent review before acceptance"),
                    "escalation" to JArray(listOf(str("Hold on missing or ambiguous input"))),
                    "expectedOutput" to str("Exact candidate with linked verification"),"dependencies" to JArray(emptyList()),
                    "assessmentRationale" to str("Exact approved test-owned clause and its normative context apply"))
                fun contextClause(clause:String)=JArray(listOf(obj(
                    "clause" to obj("approvalRequestId" to uuid(approval),"clauseId" to str(clause)),
                    "reason" to str("The other separately prepared producer discharges this approved clause; required context here, not claimed coverage"))))
                val firstTerms=if(grouped)JObject(terms.entries+
                    ("contextualClauses" to contextClause(revision.y().clauseId.value)))else terms
                child.outputStream.write(StrictJson.encode(firstTerms));child.outputStream.write(10);child.outputStream.flush()
                if(grouped){
                    // A second ordinary preparation, with its own task and provenance, not a
                    // copied canonical manifest. Only the common owner-approved input is shared.
                    val second=StrictJson.decode(StrictJson.encode(terms).decodeToString()
                        .replace("scripted-task","scripted-task-b")
                        .replace("sum.cjs","sum-b.cjs")
                        .replace("Implement the approved CommonJS integer sum and its independent finite tests",
                            "Implement sum-b.cjs and its independent finite tests")
                        .replace(StrictJson.encode(str(revision.x().clauseId.value)).decodeToString(),
                            StrictJson.encode(str(revision.y().clauseId.value)).decodeToString()).toByteArray()) as JObject
                    child.outputStream.write(StrictJson.encode(JObject(second.entries+
                        ("taskId" to uuid(UUID.randomUUID()))+
                        ("contextualClauses" to contextClause(revision.x().clauseId.value)))))
                    child.outputStream.write(10);child.outputStream.flush()
                }
                native.prompt(session,"Prepare the project and the exact test-owner-approved task; do not implement or launch work.")
                if(launchAfterOwner){
                    assertEquals("OWNER_GATE_READY",output.readLine(),"The actual unselected-owner refusal must precede selection")
                    val moduleRoot=build.resolve("src")
                    val orderRoot=root.resolve("harness/private/owner-orders")
                    val scope=obj("storeId" to uuid(instance.storeId),"projectId" to uuid(enrolled.projectId),
                        "controllerId" to uuid(enrolled.controllerId),"sessionID" to str(session))
                    val code="""
                        const {LinuxNativeCustody}=await import(process.argv[1]);
                        const {NativeOwnerOrder}=await import(process.argv[2]);
                        const custody=new LinuxNativeCustody(process.argv[3],[process.argv[4]]);await custody.initialize();
                        const order=new NativeOwnerOrder(custody,JSON.parse(process.argv[5]));
                        const pending=await order.pending();if(!pending||pending.selected)throw Error('Original unselected owner proposal required');
                        const selected=await order.select(pending.selection.proposalId,pending.proposalDigest,pending.expectedDecision);
                        console.log(JSON.stringify(selected));
                    """.trimIndent()
                    val actor=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),"--input-type=module","-e",code,
                        moduleRoot.resolve("native-runtime-custody.js").toUri().toString(),moduleRoot.resolve("native-owner-order.js").toUri().toString(),
                        orderRoot.toString(),workspace.toString(),StrictJson.encode(scope).decodeToString())
                        .redirectOutput(root.resolve("owner-selection.json").toFile()).redirectError(root.resolve("owner-selection.log").toFile())
                        .apply{environment().clear();environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LANG" to "C.UTF-8"))}.start()
                    assertTrue(actor.waitFor(15,TimeUnit.SECONDS));assertEquals(0,actor.exitValue(),"Test-owner selection held; inspect $root")
                }
                if(sourceReconnect){
                    val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(240)
                    var workers=emptyList<WAssignments>()
                    while(System.nanoTime()<deadline){
                        workers=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work.records.values
                            .mapNotNull{(it.payload as? WAssignmentsPayload)?.value}.filter{it.state=="active"&&it.binding!=null}
                        if(workers.size==2)break
                        Thread.sleep(100)
                    }
                    assertEquals(2,workers.size,"Two real service-bound workers required: $root")
                    val sessions=workers.map{it.intendedExecution.nativeSessionId}
                    // Both initial held dispatches must COMPLETE before any fault or restart. The
                    // finite provider refuses every worker request without the bounded work tools,
                    // so a recorded succeeded outcome for both subjects also measures that both
                    // initial model requests carried the work-tool surface (measured counterexample
                    // for the earlier drain race is retained in evidence run 7628bb96).
                    for(session in sessions)native.awaitWorkerOutcomeValue(session,TimeUnit.SECONDS.toNanos(240),"succeeded",
                        "Initial bound-worker dispatch must complete through the finite provider: $root")
                    fun workerRequests():List<String> {
                        val file=root.resolve("provider/worker-requests.jsonl")
                        if(!Files.exists(file))return emptyList()
                        return Files.readAllLines(file).filter {it.isNotBlank()}
                    }
                    val initialRequests=workerRequests()
                    assertEquals(2,initialRequests.size,"Exactly the two initial worker requests must reach the finite provider: $root")
                    for(line in initialRequests)assertTrue(line.contains("writhelm_work_command")&&line.contains("writhelm_work_read"),
                        "Every initial worker model request must carry the bounded work tools: $line")
                    val first=sessions.map{native.awaitSourceProbe(it,0).entries}
                    for(observation in first)assertEquals(JBoolean(true),observation.getValue("positive"),
                        "Actual worker mandatory packet must yield original provenance: $root")
                    val source=(first[0].getValue("source") as JObject).entries
                    val locator=source.getValue("locatorId").string()
                    val digest=java.security.MessageDigest.getInstance("SHA-256").digest(locator.toByteArray()).joinToString(""){"%02x".format(it)}
                    val paths=Files.walk(root.resolve("harness/private")).use {all->all.filter{it.fileName.toString()=="native-source-$digest.json"}.toList()}
                    assertEquals(1,paths.size)
                    val preserved=root.resolve("preserved-source-a.json");Files.move(paths.single(),preserved)
                    val bytes=Files.readAllBytes(preserved)
                    val digestB=java.security.MessageDigest.getInstance("SHA-256")
                        .digest((first[1].getValue("source") as JObject).entries.getValue("locatorId").string().toByteArray())
                        .joinToString(""){"%02x".format(it)}
                    val retainedB=Files.walk(root.resolve("harness/private")).use {all->
                        all.filter{it.fileName.toString()=="native-source-$digestB.json"}.toList()}.single()
                    val bytesB=Files.readAllBytes(retainedB)
                    // Fault round WITHOUT any restart, measured on the actual native hooks.
                    // AFFECTED subject A (unfamiliar notice): the provenance-hold path runs
                    // safeNative(event.messages) over the in-memory context DTO, whose completed
                    // assistant text part carries an undefined providerMetadata key; safeNative
                    // refuses unsupported structured metadata by design, so the designed
                    // swallowed provenance hold surfaces as nativeUnavailable: the context hook
                    // fails, the turn records outcome "failed" and NO provider request occurs —
                    // fail-closed, no re-execution, no duplicated effect. The source faults
                    // (moved-away proof, cross-subject config) stay armed behind that boundary.
                    // UNAFFECTED subject B: captureContext succeeds (no notice), a fresh positive
                    // source observation is retained, the model request reaches the finite
                    // provider with the work-tool surface, the scoped work read serves B's
                    // retained observation and the turn completes "succeeded".
                    native.sourceProbeConfig(obj("round" to num(1),"affected" to str(sessions[0]),
                        "originals" to obj(sessions[0] to first[0].getValue("source"),sessions[1] to first[1].getValue("source")),
                        "foreign" to obj(sessions[0] to first[1].getValue("source"))))
                    val beforeA=native.workerIdleMarker(sessions[0])
                    native.promptSourceWorker(sessions[0],"Finite reconnect A: source-dependent work must remain held.")
                    native.awaitWorkerOutcome(sessions[0],beforeA,TimeUnit.SECONDS.toNanos(120),"failed",
                        "Affected second turn must fail closed at the source-observation boundary: $root")
                    assertTrue(Files.exists(root.resolve("harness/source-probe/${sessions[0]}-observe-error.json")),
                        "The measured refusal evidence must be retained: $root")
                    val beforeB=native.workerIdleMarker(sessions[1])
                    native.promptSourceWorker(sessions[1],"Finite unrelated B: retain the independently valid source.")
                    native.awaitWorkerOutcome(sessions[1],beforeB,TimeUnit.SECONDS.toNanos(120),"succeeded",
                        "Unaffected second turn must complete through its retained source: $root")
                    val b1=native.awaitSourceProbe(sessions[1],1).entries
                    assertEquals(JBoolean(true),b1.getValue("positive"),"Unaffected fresh observation must stay positive: $root")
                    assertEquals(JBoolean(true),b1.getValue("originalReadable"),"Unaffected original proof must stay readable: $root")
                    assertContentEquals(bytes,Files.readAllBytes(preserved))
                    assertEquals(2,workerRequests().size-initialRequests.size,
                        "Fault round must produce exactly the unaffected subject's request pair: ${workerRequests()}")
                    for(line in workerRequests().drop(initialRequests.size))assertTrue(line.contains("writhelm_work_command"),
                        "Every fault-round worker request must carry the bounded work tools: $line")
                    // Recovery rounds. The worker runtime binding is per-incarnation (measured
                    // design; boundary diagnostics and hook-error evidence in run 7628bb96), so
                    // prompts after a service restart are held fail-closed: no model request may
                    // reach the finite provider, no turn may record a new succeeded outcome (a
                    // recorded terminal outcome may only be a fail-closed "failed"), and the
                    // retained source custody stays byte-identical with no resurrection of the
                    // moved-away affected proof.
                    // The service reattaches each receiver's admission gate asynchronously after the
                    // restart (sequential per subject). Measured runs 1ac4f97f…/bf635c16… raced a
                    // recovery prompt against subject B's still-closed gate and were refused at the
                    // prompt boundary; the v2 baseline passed the same race only by timing margin
                    // (prompt-hook behavior is unchanged). Wait for each receiver's successful gate
                    // release (test-instrumented boundary) before prompting. A genuine hold keeps
                    // the bounded deadline and surfaces at the measured prompt assertion instead.
                    fun awaitReleasedGates(since:Long){
                        val diagnostics=root.resolve("harness/native-boundary-diagnostics.jsonl")
                        for(session in sessions){
                            val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(30)
                            while(System.nanoTime()<deadline){
                                val released=Files.exists(diagnostics)&&Files.readAllLines(diagnostics).any{line->
                                    line.contains("\"boundary\":\"NativeInitialAdapter.release\"")&&
                                    line.contains("\"phase\":\"returned:")&&line.contains("\"target\":\"$session\"")&&
                                    (line.substringAfter("\"time\":","").takeWhile{it.isDigit()}.toLongOrNull()?.let{it>=since}==true)}
                                if(released)break
                                Thread.sleep(100)
                            }
                        }
                    }
                    for(round in 2..3){
                        native.sourceProbeConfig(obj("round" to num(round),"affected" to str(sessions[0]),
                            "originals" to obj(sessions[0] to first[0].getValue("source"),sessions[1] to first[1].getValue("source")),
                            "foreign" to obj(sessions[0] to first[1].getValue("source"))))
                        val restartAt=System.currentTimeMillis()
                        native.suspendService()
                        instance.close()
                        instance=LinuxTestClientInstance.open(root.resolve("instance"),options)
                        native.resumeService(instance,restartWorkers=true)
                        awaitReleasedGates(restartAt)
                        val beforeRequests=workerRequests().size
                        val markersBefore=sessions.associateWith {native.workerIdleMarker(it)}
                        native.promptSourceWorker(sessions[0],"Finite reconnect A (recovery $round): source-dependent work must remain held.")
                        native.promptSourceWorker(sessions[1],"Finite unrelated B (recovery $round): retain the independently valid source.")
                        val holdDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(25)
                        while(System.nanoTime()<holdDeadline){
                            for(session in sessions){
                                if(native.workerIdleMarker(session)!=markersBefore[session])
                                    assertNotEquals("succeeded",native.workerOutcome(session),
                                        "Post-restart worker prompt must never complete a new execution: $root round $round")
                            }
                            Thread.sleep(500)
                        }
                        assertEquals(beforeRequests,workerRequests().size,
                            "Recovery round must not produce any provider request: $root round $round")
                        assertContentEquals(bytes,Files.readAllBytes(preserved))
                        assertTrue(Files.exists(retainedB),"Unaffected retained proof must stay in custody: $root round $round")
                        assertContentEquals(bytesB,Files.readAllBytes(retainedB))
                        assertTrue(Files.walk(root.resolve("harness/private")).use {all->
                            all.filter{it.fileName.toString()=="native-source-$digest.json"}.count()==0L},
                            "Moved-away affected proof must not be resurrected by recovery: $root round $round")
                    }
                    assertTrue(child.waitFor(60,TimeUnit.SECONDS),"Finite provider child must complete: $root")
                    assertEquals(0,child.exitValue(),"Provider completion must be clean; inspect $root/provider.log")
                    assertTrue(requireNotNull(output.readLine()).contains("\"passed\":true"))
                    Files.writeString(root.resolve("installed-source-worker-result.json"),"""{"workers":2,"initialDispatchClean":true,"secondTurnFailClosed":true,"recoveries":2,"failClosedRecovery":true,"custodyIntact":true,"realPackets":true}""")
                    println("INSTALLED_WORKER_SOURCE_EVIDENCE $root")
                    return
                }
                if(contextOnly){
                    val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(30)
                    var bound:WAssignments?=null
                    while(System.nanoTime()<deadline){
                        bound=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work.records.values
                            .mapNotNull {(it.payload as? WAssignmentsPayload)?.value}.singleOrNull {it.state in setOf("bound","active")&&it.binding!=null}
                        if(bound!=null)break
                        Thread.sleep(100)
                    }
                    val assignment=assertNotNull(bound,"Real split assignment did not bind: $root")
                    val observed=native.awaitWorkerFixedContext(enrolled,assignment.intendedExecution.nativeSessionId,
                        assignment.intendedExecution.template)
                    val facts=(observed as JObject).entries
                    assertEquals(JBoolean(true),facts.getValue("passed"))
                    assertEquals(JBoolean(false),facts.getValue("executionGranted"))
                    assertEquals(uuid(assignment.intendedExecution.nativeHostId),facts.getValue("hostId"))
                    val work=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work
                    assertTrue(work.records.values.none {it.payload is WAcceptancesPayload})
                    assertTrue(work.records.values.mapNotNull {(it.payload as? WAssignmentsPayload)?.value}.single().state in setOf("bound","active"))
                    Files.write(root.resolve("fixed-context-only-qualification.json"),StrictJson.encode(observed))
                    println("PASS actual split worker retained full packet-delivery observation with its governed create-time permission set, cost zero, no prompt; later start does not erase it; no acceptance: $root")
                    return
                }
                if(revokeProducer){
                    // Authority-withdrawal qualification on the live chain: the second producer's
                    // delegation is revoked after its genuine result publication. Every later
                    // command of that credential must be refused before any receipt; its prior
                    // work is retained and the first producer is unaffected. No acceptance here.
                    val revokeDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(1500)
                    var victim:Pair<UUID,WAssignments>?=null
                    while(System.nanoTime()<revokeDeadline&&child.isAlive){
                        val work=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work
                        victim=work.records.values.mapNotNull {r->(r.payload as? WAssignmentsPayload)?.value?.let {(r.identity.key as WorkKey.Id).id to it}}
                            .singleOrNull {(assignmentId,a)->a.intendedExecution.template=="executor-v1"&&
                                work.task(a.task).objective.contains("sum-b")&&
                                work.records.values.any {r->(r.payload as? WResultsPayload)?.value?.assignment?.assignmentId==assignmentId}}
                        if(victim!=null)break
                        Thread.sleep(100)
                    }
                    val (victimId,target)=assertNotNull(victim,"Second producer result did not publish before the revocation deadline: $root")
                    val revoked=assertIs<CommandResult.Settled>(instance.app.execute(enrolled.token,
                        Auth3CommandCodec().encode(Auth3Command(UUID.randomUUID(),enrolled.projectId,
                            Auth3Payload.RevokeDelegation(target.delegationId!!,0)))))
                    assertIs<LogicalOutcome.Success>(revoked.receipt.outcome,
                        "Controller must retain authority to revoke its own delegation")
                    // The revoked credential is refused at every later boundary, so its session
                    // stops without new canonical effects. The first producer is unaffected and
                    // completes its own genuine chain; its canonical memory is the bounded,
                    // deterministic witness that the withdrawal was targeted, not a general failure.
                    val unaffectedDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(1500)
                    var unaffectedMemory:WorkRecord?=null
                    while(System.nanoTime()<unaffectedDeadline&&child.isAlive){
                        val work=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work
                        unaffectedMemory=work.records.values.firstOrNull {r->(r.payload as? WMemoryPayload)?.value?.assignment?.assignmentId!=victimId&&
                            r.payload is WMemoryPayload}
                        if(unaffectedMemory!=null)break
                        Thread.sleep(100)
                    }
                    assertNotNull(unaffectedMemory,"The unaffected producer did not complete its own chain after the targeted revocation: $root")
                    val work=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work
                    val victimSubject=WAssignmentSubject(victimId,target.executionGeneration)
                    fun victimRecord(p:WorkPayload):Boolean=when(p){
                        is WEvidencePayload->p.value.subjects.filterIsInstance<WSourceVariant2Value>().any {
                            (work.records[it.value.reference.identity]?.payload as? WResultsPayload)?.value?.assignment==victimSubject}
                        is WPlansPayload->p.value.assignment==victimSubject
                        is WLoadedViewsPayload->p.value.assignment==victimSubject
                        is WSourceCutsPayload->p.value.assignment==victimSubject
                        is WMemoryPayload->p.value.assignment==victimSubject
                        is WCheckpointsPayload->p.value.assignment==victimSubject
                        else->false
                    }
                    assertTrue(work.records.values.none {victimRecord(it.payload)},
                        "No post-revocation evidence/plan/view/cut/memory/checkpoint of the revoked producer may exist")
                    assertTrue(work.records.values.any {(it.payload as? WResultsPayload)?.value?.assignment==victimSubject},
                        "The revoked producer's already-published result must be retained")
                    assertTrue(work.records.values.any {(it.payload as? WRetrospectivesPayload)?.value?.assignment==victimSubject},
                        "The revoked producer's already-published retrospective must be retained")
                    assertTrue(work.records.values.none {it.payload is WAcceptancesPayload},
                        "A revoked chain must never reach acceptance")
                    Files.write(root.resolve("revocation-witness.json"),StrictJson.encode(obj(
                        "revokedAssignment" to uuid(victimId),
                        "delegationId" to uuid(target.delegationId!!),
                        "revocationOutcome" to str("success"),
                        "postRevocationVictimRecords" to num(0),
                        "retainedVictimResult" to JBoolean(true),
                        "acceptances" to num(0))))
                    println("PASS actual grouped chain: revoked producer refused before any receipt, prior work retained, no acceptance: $root")
                    return
                }
                if(handoff){
                    // First canonical memory can only follow each producer's own evidence/plan/view/
                    // source-cut chain. Waiting for memory earlier would truncate that chain.
                    // Grouped: two producer sessions advance one finite turn each per serialized
                    // provider round (~30s measured); the first memory needs ~16 turns of the
                    // leading producer, so the wait must cover both interleaved chains.
                    val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(if(grouped)1500 else 220)
                    var memory:WorkRecord?=null
                    while(System.nanoTime()<deadline&&child.isAlive){
                        memory=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work.records.values
                            .filter {it.payload is WMemoryPayload}.minByOrNull {it.identity.key.toString()}
                        if(memory!=null)break
                        Thread.sleep(100)
                    }
                    val retained=assertNotNull(memory,"No canonical worker memory available for ordinary controller reconciliation: $root")
                    if(!acceptResult)native.prompt(session,StrictJson.encode(obj("kind" to str("reconcile-native-worker-memory"),
                        "reference" to obj("family" to str("memory"),
                            "key" to StrictJson.decode(WorkIdentityCodec().encodeKey(retained.identity.key)),
                            "digest" to digest(WorkCodec().digest(retained))))).decodeToString())
                }
                if(restartService){
                    // Ordinary service restart on the live chain (RUN acceptance: no process
                    // rebinding, reconnect cannot duplicate execution). The restart waits until both
                    // producer outcomes are fully canonical — memory, delivery AND the producer's
                    // finished checkpoint, which each author records only after observing its actual
                    // controller delivery. The controller then pauses voluntarily before candidate
                    // activation (expectActivationHold), so the rebind never races an in-flight
                    // activation and no post-restart notification delivery is required
                    // (admitted-but-undispatched continuation fronts are never resent by design —
                    // measured hold).
                    val bothDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(1500)
                    var finished=0
                    while(System.nanoTime()<bothDeadline&&child.isAlive){
                        finished=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work.records.values.count {it.payload is WCheckpointsPayload}
                        if(finished>=2)break
                        Thread.sleep(100)
                    }
                    assertEquals(2,finished,"Both producer finished checkpoints must be canonical before the service restart: $root")
                    native.suspendService()
                    instance.close()
                    instance=LinuxTestClientInstance.open(root.resolve("instance"),options)
                    // Finite-model fixture barrier only: no prompt, permission or Writhelm
                    // readiness fact is supplied by this file. Native/service admission still
                    // has to reconstruct and validate actual worker/runtime state.
                    if(recoverService)Files.writeString(root.resolve("service-reopened"),"ordinary service reopened")
                    native.resumeService(instance,restartWorkers=recoverService)
                    val retained=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work.records.values
                    assertEquals(2,retained.count {it.payload is WMemoryPayload},"Canonical producer memories must survive the ordinary service restart")
                    assertEquals(2,retained.count {it.payload is WDeliveriesPayload},"Canonical producer deliveries must survive the ordinary service restart")
                    assertEquals(2,retained.count {it.payload is WCheckpointsPayload},"Canonical producer checkpoints must survive the ordinary service restart")
                    // Measured holds (documented, not masked): mid-session worker native state is
                    // per-incarnation, so producer sessions do not drain after the rebind, and the
                    // planner's autonomous continuation does not self-resume. The test issues
                    // explicit continuation nudges with the same contract as the automatic one;
                    // no new IDs, no duplicated effects, current authority only.
                    native.awaitConnected(enrolled.controllerId)
                    if(!recoverService){
                    var nudged=false
                    val nudgeDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(600)
                    while(child.isAlive&&System.nanoTime()<nudgeDeadline){
                        try {
                            native.prompt(session,"Your chat-bound planner outcome remains unfinished. Continue the known authorized planning/coordination steps after the ordinary service restart: reconcile retained records under current authority, never invent new IDs or duplicate effects, and stop for a real pause/failure/unknown effect.")
                            nudged=true
                        } catch(refused:AssertionError){ }
                        if(!child.isAlive)break
                        Thread.sleep(30000)
                    }
                    assertTrue(nudged,"Planner continuation nudge was not admitted after the restart: $root")
                    }
                    Files.write(root.resolve("restart-witness.json"),StrictJson.encode(obj(
                        "restartedAfterProducerCheckpoints" to num(2),"storeId" to uuid(instance.storeId),
                        "canonicalMemoriesRetained" to JBoolean(true),"canonicalDeliveriesRetained" to JBoolean(true),
                        "canonicalCheckpointsRetained" to JBoolean(true),
                        "testContinuationNudges" to num(if(recoverService)0 else 1),
                        "recoveryRequired" to JBoolean(recoverService),
                        "qualification" to str("canonical-continuity-only"),
                        "holds" to JArray(if(recoverService)emptyList()else listOf(str("mid-session-worker-native-recovery"),str("autonomous-planner-continuation-resume"))))))
                }
                lifecycle.record("provider-process-join","entered")
                val finished=if(candidate){
                    val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(if(grouped)2700 else if(acceptResult)420 else 240)
                    while(System.nanoTime()<deadline&&!child.waitFor(200,TimeUnit.MILLISECONDS)){
                        val holdRoot=root.resolve("harness/private/controllers/controller-${enrolled.controllerId}/native")
                        val held=Files.newDirectoryStream(holdRoot).use {paths->paths.firstOrNull {
                            val name=it.fileName.toString()
                            name.startsWith("project-check-hold-")||name.startsWith("candidate-review-start-hold-")
                        }}
                        if(held!=null){println("Actual project-check hold: "+Files.readString(held));break}
                    }
                    !child.isAlive
                }else child.waitFor(if(handoff)240 else if(publishResult)90 else 45,TimeUnit.SECONDS)
                lifecycle.record("provider-process-join",if(finished)"returned" else "incomplete")
                Files.write(root.resolve("configuration-observation.json"),StrictJson.encode(native.qualificationObserverEvidence(enrolled.controllerId)))
                val progress=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work
                Files.write(root.resolve("canonical-native-progress.json"),StrictJson.encode(obj(
                    "assignments" to JArray(progress.records.values.mapNotNull {(it.payload as? WAssignmentsPayload)?.value}.map {a->
                        obj("state" to str(a.state),"generation" to str(a.generation.toString()),
                            "executionGeneration" to str(a.executionGeneration.toString()),
                            "hostId" to uuid(a.intendedExecution.nativeHostId),"sessionID" to str(a.intendedExecution.nativeSessionId),
                            "bound" to JBoolean(a.binding!=null))
                    }),"acceptances" to num(progress.records.values.count {it.payload is WAcceptancesPayload}))))
                assertTrue(finished,"Native scripted preparation did not reach its actual tool result: $root")
                assertEquals(0,child.exitValue(),"Inspect $root/provider.log")
                val receipt=assertNotNull(output.readLine())
                assertTrue(receipt.contains("\"passed\":true"),receipt)
                lifecycle.record("provider-completion-receipt","returned")
                val work=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work
                // The ordinary-restart variant witnesses fail-closed recovery (RUN-04): the chain
                // stops at the activation hold because worker retention observation is
                // per-incarnation. All producer-side effects through the due deliveries must be
                // canonical exactly once; reviewer/acceptance effects must be absent.
                val completedChain=acceptResult&&(!restartService||recoverService)
                assertEquals(1,work.records.values.count {it.payload is WProfilesPayload})
                // The candidate task/assignment exist only after a successful activation; the
                // restart variant stops at the fail-closed activation hold, so they are absent.
                assertEquals(producerCount+(if(candidate&&(!restartService||recoverService))1 else 0),work.records.values.count {it.payload is WTaskRevisionsPayload})
                assertEquals(1,work.records.values.count {it.payload is WDispatchPlanPayload})
                if(launchAfterOwner){
                    assertEquals(producerCount+(if(candidate&&(!restartService||recoverService))1 else 0),work.records.values.count {it.payload is WAssignmentsPayload})
                    assertTrue(work.records.values.any {(it.payload as? WAssignmentsPayload)?.value?.state=="active"},
                        "Actual worker inference must only follow canonical ACTIVE admission")
                    val producers=work.records.values.mapNotNull {(it.payload as? WAssignmentsPayload)?.value}
                        .filter {it.intendedExecution.template=="executor-v1"}
                    assertEquals(producerCount,producers.size)
                    if(grouped){
                        assertEquals(2,producers.map {it.task.taskId}.distinct().size)
                        assertEquals(2,producers.map {it.manifest}.distinct().size)
                        val manifests=producers.map {(work.resolve(it.manifest).payload as WInputManifestsPayload).value}
                        assertEquals(2,manifests.map {it.applicability}.distinct().size)
                        assertEquals(2,manifests.map {it.declaredClosureAssessment}.distinct().size)
                        assertEquals(1,manifests.map {it.base.code}.distinct().size)
                    }
                    producers.forEach {producer->
                    val moduleName=if(work.task(producer.task).objective.contains("sum-b.cjs"))"sum-b"else "sum"
                    val produced=Files.walk(root).use { paths->
                        paths.filter {it.fileName.toString()=="$moduleName.cjs"&&Files.isRegularFile(it)&&
                            it.parent.fileName.toString()==producer.workspaceId.toString()}.toList()
                    }
                    assertEquals(1,produced.size,"Exactly one actual native worker output is required")
                    assertEquals("exports.sum = (a, b) => a + b;\n",Files.readString(produced.single()))
                    if(publishResult){
                        assertEquals(producerCount,work.records.values.count {it.payload is WResultsPayload},
                            "Only a real ordinary worker command with actual retained snapshot/diff can publish this result")
                        assertEquals(producerCount+(if(completedChain)1 else 0),work.records.values.count {it.payload is WRetrospectivesPayload})
                        val tests=produced.single().parent.resolve("$moduleName.test.cjs")
                        assertTrue(Files.isRegularFile(tests))
                        assertTrue(Files.readString(tests).contains("node:test"))
                        if(handoff){
                            assertEquals(producerCount+(if(completedChain)2 else if(reviewReport&&!restartService)1 else 0),work.records.values.count {it.payload is WSourceCutsPayload})
                            assertEquals(producerCount+(if(completedChain)1 else 0),work.records.values.count {it.payload is WMemoryPayload})
                            assertEquals(producerCount+(if(completedChain)1 else 0),work.records.values.count {it.payload is WDeliveriesPayload})
                            val checkpoints=work.records.values.mapNotNull {(it.payload as? WCheckpointsPayload)?.value}
                            assertEquals(producerCount+(if(completedChain)1 else 0),checkpoints.size)
                            val checkpoint=checkpoints.single {it.task==producer.task}
                            assertEquals("finished",checkpoint.handoff)
                            assertNotNull(checkpoint.result);assertNotNull(checkpoint.notification)
                            if(reviewReport&&completedChain)assertEquals(1,work.records.values.count {it.payload is WVerificationReportsPayload})
                            if(completedChain){
                                val reviewer=checkpoints.single {c->producers.none {it.task==c.task}}
                                assertEquals("finished",reviewer.handoff)
                                assertEquals(WorkFamily.VERIFICATION_REPORTS,assertNotNull(reviewer.result).identity.family)
                                assertNotNull(reviewer.notification)
                            }
                        }
                    }
                    }
                }else assertTrue(work.records.values.none {it.payload is WAssignmentsPayload})
                assertTrue(work.records.values.none {it.payload is WAcceptancesPayload})
                if(completedChain)acceptActualScriptedCandidate(instance,enrolled.token,enrolled.projectId,root)
                if(recoverService){
                    val accepted=instance.app.coordinationCapture(enrolled.token,enrolled.projectId).work.records.values
                        .count {it.payload is WAcceptancesPayload}
                    assertEquals(producerCount,accepted)
                    Files.write(root.resolve("restart-acceptance-witness.json"),StrictJson.encode(obj(
                        "qualification" to str("restart-through-exact-acceptance"),
                        "acceptances" to num(accepted),"testContinuationNudges" to num(0))))
                }
                assertFalse(Files.exists(root.resolve("harness/tool-request.json")),"No synthetic handler invocation is permitted in this journey")
                Files.writeString(root.resolve("qualification.json"),receipt)
                println("PASS actual scripted-native journey: launched=$launchAfterOwner result=$publishResult handoff=$handoff candidate=$candidate report=$reviewReport explicitTestPlannerServiceAcceptance=$acceptResult; separate test-owner decision; no semantic/autonomous-notification qualification")
            }
        } finally { if(instance!==first)lifecycle.measure("reopened-store-close"){instance.close()} }
        }
    }finally{
        lifecycle.measure("provider-final-cleanup"){
            output.close()
            if(child.isAlive){
                child.destroy()
                if(!child.waitFor(5,TimeUnit.SECONDS)){
                    child.destroyForcibly()
                    assertTrue(child.waitFor(5,TimeUnit.SECONDS),"Provider child did not join after direct-handle termination")
                }
            }
            assertFalse(child.isAlive)
        }
    }
    lifecycle.record("journey-completed","returned")
}
