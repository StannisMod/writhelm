// SPDX-License-Identifier: AGPL-3.0-only
// Test-only deterministic author. No service keys, direct tool invocation or seeded runtime facts.
import assert from "node:assert/strict"
import {randomUUID,createHash} from "node:crypto"
import type {ScriptedRequest,ScriptedReply} from "./scripted-native-provider.js"
import {workOperationSchema} from "../src/model-work.js"
import {validateModelContract} from "../src/model-contracts.js"

/** Read only records that actually reached this native request. Do not reconstruct a source
 * snapshot or silently substitute test configuration for an absent mandatory instruction. */
export function nativeRequestObjects(value:unknown):any[]{
  const found:any[]=[];let nodes=0
  const visit=(v:any,depth=0)=>{
    assert.ok(++nodes<200000&&depth<48)
    if(v&&typeof v==="object"){
      found.push(v);for(const child of Object.values(v))visit(child,depth+1)
    }else if(typeof v==="string"){
      try{const parsed=JSON.parse(v);if(parsed&&typeof parsed==="object")visit(parsed,depth+1)}catch{}
      // Instruction values are exact compact service JSON embedded in native system parts.
       for(const marker of ['{"family":','{"ticket":','{"obligations":','{"kind":"worker-memory-available"'])for(let at=v.indexOf(marker);at>=0;at=v.indexOf(marker,at+1)){
        let depth=0,quoted=false,escaped=false
        for(let end=at;end<v.length;end++){
          const ch=v[end]!
          if(quoted){if(escaped)escaped=false;else if(ch==="\\")escaped=true;else if(ch==='"')quoted=false}
          else if(ch==='"')quoted=true
          else if(ch==="{")depth++
          else if(ch==="}"&&--depth===0){try{visit(JSON.parse(v.slice(at,end+1)),depth+1)}catch{};break}
        }
      }
    }
  }
  visit(value);return found
}
function typed(operation:string,value:any){
  const schema=workOperationSchema("commands",operation)
  const convert=(s:any,v:any):any=>{
    if(s.$ref)return convert(schema.$defs[s.$ref.slice(8)],v)
    if(s.oneOf||s.anyOf){
      for(const branch of s.oneOf??s.anyOf){
        try{const result=convert(branch,v);validateModelContract({...branch,$defs:schema.$defs},result);return result}catch{}
      }
      throw Error("No exact typed union branch in the actual work contract")
    }
    if(s.type==="string"&&typeof v==="number"){assert.ok(Number.isSafeInteger(v));return String(v)}
    if(Array.isArray(v))return v.map(item=>convert(s.items,item))
    if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).map(([key,item])=>
      [key,s.properties?.[key]?convert(s.properties[key],item):item]))
    return v
  }
  const result=convert(schema,value);validateModelContract(schema,result);return result
}

function finiteClauseCases(criteria:any[]){
  const prefix="\n\nPlanned verification specification (not executed evidence):\n"
  return criteria.flatMap(criterion=>{
    const at=criterion.statement.indexOf(prefix);assert.ok(at>=0)
    const planned=JSON.parse(criterion.statement.slice(at+prefix.length))
    assert.equal(planned.verificationProfile,"contract-coverage-v1")
    assert.equal(planned.cases.length,1)
    const c=planned.cases[0]
    assert.equal(c.testId,"node:test:positive,signed,zero")
    assert.equal(c.expected,"sum(2,3)=5; sum(-2,1)=-1; sum(0,0)=0")
    return criterion.clauses.map((clause:any)=>({clause,caseId:c.id,testId:c.testId}))
  })
}
const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'"

/** Retry only explicit pre-dispatch availability/admission refusals, preserving every canonical
 * request/operation ID. Native tool-call IDs remain unique in the actual message ledger. Never
 * repeat shell effects or any already canonical command. A FORBIDDEN tool response is retried only
 * as the same original command; it is not treated as evidence of a completed or unknown effect. */
/** Paced 429 retry. The service's bounded HTTP admission (fixed per-second message window plus a
 * single stateful lane) makes an immediate re-send self-sustaining under burst load, so a held
 * read is re-sent only after a growing delay. Retry bounds, exact-bytes discipline and every
 * finite-wait contract are unchanged; this is standard rate-limit client behavior, not a
 * relaxation. Immediate re-send was a fixture defect surfaced when read-path latency work
 * (H1-OWNER-GATE-LATENCY-001 S1) removed the accidental per-request pacing floor. */
export function withNativeReadAdmissionRetry(turn:(request:ScriptedRequest)=>ScriptedReply){
  let original:ScriptedReply|undefined,retries=0
  return async (request:ScriptedRequest):Promise<ScriptedReply>=>{
    const rows=nativeRequestObjects(request.messages.filter(message=>message.role==="tool").at(-1))
    const held=rows.some(row=>row.error?.message==="native runtime read held (429)"||
      ["native-tool-admission-held","candidate-delivery-held","native-service-read-held"].includes(row.phase)&&row.httpStatus===429||
      row.kind==="error"&&row.code==="RATE_LIMIT")
    if(held&&original&&"tool" in original&&original.tool.startsWith("writhelm_")){
      assert.ok(++retries<=4,"Finite original-operation read-admission retry bound exhausted")
      await new Promise(resolve=>setTimeout(resolve,250*Math.min(retries,4)))
      return {...original,callId:original.callId+"_ingress_"+retries}
    }
    const unavailable=rows.some(row=>row.kind==="error"&&row.code==="WORK_UNAVAILABLE_OR_FORBIDDEN")
    if(unavailable&&original&&"tool" in original&&original.tool.startsWith("writhelm_")){
      assert.ok(++retries<=8,"Finite original-operation availability retry bound exhausted")
      return {...original,callId:original.callId+"_availability_"+retries}
    }
    const forbidden=rows.some(row=>row.kind==="error"&&row.code==="FORBIDDEN")
    if(forbidden&&original&&"tool" in original&&original.tool.startsWith("writhelm_")){
      assert.ok(++retries<=8,"Finite original-operation admission retry bound exhausted")
      return {...original,callId:original.callId+"_forbidden_"+retries}
    }
    original=turn(request);retries=0;return original
  }
}

export function scriptedNativeSumAuthor(node:string,options:Readonly<{handoff?:boolean;terminal?:boolean;recordEvidence?:boolean;moduleName?:string;expectRevocation?:boolean}>={}){
  const moduleName=options.moduleName??"sum"
  assert.match(moduleName,/^[a-z][a-z0-9-]{0,31}$/)
  const sourceFile=moduleName+".cjs",testFile=moduleName+".test.cjs"
  let step=0,scope:any,result:any,retro:any,resultRef:any,planRef:any,viewRef:any,cutRef:any,memoryRef:any,observed:any
  let stopped=false
  const requestKeys=Array.from({length:24},()=>randomUUID()),retroId=randomUUID(),resultId=randomUUID(),locator=randomUUID()
  const planId=randomUUID(),viewId=randomUUID(),cutId=randomUUID(),memoryId=randomUUID(),checkpointId=randomUUID()
  const runId=randomUUID(),evidenceId=randomUUID()
  let evidencePhase=0,runOutput="",deliveryWaits=0
  let steps:any[]
  // Per-producer body content: an independent producer must never reuse another producer's
  // already-published body bytes, which canonical disclosure rules rightly refuse to bind.
  const note="Actual native producer tests and result publication finished for module "+moduleName+". Independent contract/test-adequacy review and controller acceptance remain pending; neither is asserted here."
  const noteDigest=createHash("sha256").update(note).digest("hex"),noteBody={digest:noteDigest,byteLength:Buffer.byteLength(note)}
  const last=(request:ScriptedRequest)=>request.messages.filter(message=>message.role==="tool").at(-1)
  const settled=(request:ScriptedRequest)=>{
    const values=nativeRequestObjects(last(request))
    const reply=values.find(value=>value.kind==="settled"&&value.outcome?.kind==="success")
    assert.ok(reply,"The actual canonical command must succeed, not merely return a tool acknowledgement")
    return reply.outcome.result
  }
  const command=(operation:string,payload:any):ScriptedReply=>({tool:"writhelm_work_command",
    input:{operation,requestKey:requestKeys[step]!,payload:typed(operation,payload)},callId:"call_sum_command_"+step})
  return (request:ScriptedRequest):ScriptedReply=>{
    if(stopped)return {text:"Authority withdrawn before this producer's evidence; no further effects asserted."}
    const rows=nativeRequestObjects(request.messages)
    if(!scope){
      const bindings=rows.filter(row=>row.family==="assignment-bindings"&&row.payload?.intendedExecution?.template==="executor-v1")
      const unique=new Map(bindings.map(row=>[JSON.stringify(row.key),row]));assert.equal(unique.size,1,"Exact service binding must be in the native context")
      const binding=[...unique.values()][0]!
      const task=rows.find(row=>row.family==="task-revisions"&&JSON.stringify(row.key)===JSON.stringify(binding.payload.task))
      assert.ok(task)
      scope={task:binding.payload.task,manifest:binding.payload.manifest,
        assignment:{assignmentId:binding.key.assignmentId,generation:"0"},base:task.payload.base.code[0],
        criteria:task.payload.criteria.map((criterion:any)=>criterion.id),criterionDetails:task.payload.criteria}
      steps=scope.criteria.map((criterion:string)=>({id:randomUUID(),description:"Implement, locally test and publish the producer result for criterion "+criterion,
        state:"complete",obligations:["Producer delivery for criterion "+criterion],blockers:[]}))
    }
    if(options.recordEvidence&&resultRef&&step===6&&evidencePhase<3){
      // Evidence publication must not wait for a later plan record: the exact admitted result and
      // native run output are already the complete evidence inputs at this point.
      const phase=evidencePhase++
      if(phase===0)return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"record_evidence"},callId:"call_sum_evidence_contract"}
      if(phase===1){
        const environment="Actual native Node invocation on Linux for module "+moduleName+"; finite positive/signed/zero examples, not semantic model-quality qualification."
        const report=JSON.stringify({runId,result:resultRef,output:runOutput})
        const body=(text:string)=>({digest:createHash("sha256").update(text).digest("hex"),byteLength:Buffer.byteLength(text)})
        const environmentBody=body(environment),reportBody=body(report)
        return {tool:"writhelm_work_command",input:{operation:"record_evidence",requestKey:requestKeys[20],
          payload:typed("record_evidence",{key:{projectId:scope.task.projectId,id:evidenceId},data:{
            subjects:[{kind:"work",reference:resultRef}],significantInputs:[{source:{kind:"work",reference:resultRef},scope:"Exact tested producer result"}],
            method:"Actual native Node positive/signed/zero function tests",boundary:"pure",environment:environmentBody,
            runId,outcome:"passed",artifacts:[reportBody],clauseCases:finiteClauseCases(scope.criterionDetails),
            limits:["Only the declared finite examples"],report:reportBody},bodies:[
              {digest:environmentBody.digest,body:environment},{digest:reportBody.digest,body:report}]})},callId:"call_sum_evidence"}
      }
      if(options.expectRevocation){
        // Authority-withdrawal variant: the explicit pre-receipt refusal is the expected terminal
        // observation. Stop without asserting success and without issuing any further command.
        const denied=nativeRequestObjects(last(request)).find((value:any)=>value.kind==="error"&&value.code==="FORBIDDEN")
        if(denied){stopped=true;return {text:"Authority withdrawn before this producer's evidence; the refusal was observed and no effect was applied."}}
      }
      settled(request)
      return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"update_plan"},callId:"call_sum_plan_contract_after_evidence"}
    }
    const selected=step++
    if(selected===0){
      const code=[
        'const fs=require("node:fs"),cp=require("node:child_process"),crypto=require("node:crypto");',
        'const git=(...args)=>cp.execFileSync("/usr/bin/git",["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false",...args],{encoding:"utf8",env:{PATH:"/usr/bin:/bin",LC_ALL:"C",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_TERMINAL_PROMPT:"0"}});',
        'const base=git("rev-parse","HEAD").trim();',
        'fs.writeFileSync('+JSON.stringify(sourceFile)+',"exports.sum = (a, b) => a + b;\\n",{flag:"wx"});',
        'fs.writeFileSync('+JSON.stringify(testFile)+','+JSON.stringify(
          'const test = require("node:test");\nconst assert = require("node:assert/strict");\nconst {sum} = require('+JSON.stringify("./"+sourceFile)+');\n'+
          'test("positive", () => assert.equal(sum(2,3),5));\n'+
          'test("signed", () => assert.equal(sum(-2,1),-1));\n'+
          'test("zero", () => assert.equal(sum(0,0),0));\n')+',{flag:"wx"});',
        'cp.execFileSync(process.execPath,["--test",'+JSON.stringify(testFile)+'],{stdio:"inherit"});',
        'git("add",'+JSON.stringify(sourceFile)+','+JSON.stringify(testFile)+');',
        'git("-c","user.name=Scripted native author","-c","user.email=scripted-author@example.invalid","commit","--no-gpg-sign","-m","Bounded sum and independent examples");',
        'const commit=git("rev-parse","HEAD").trim(),tree=git("rev-parse","HEAD^{tree}").trim();',
        'const body=git("diff","--no-ext-diff","--no-textconv","--no-color","--binary","--full-index",base,commit,"--");',
        'console.log("BOUNDED_SUM_CHECKS_PASSED");',
        'console.log("WRITHELM_SCRIPTED_RESULT="+Buffer.from(JSON.stringify({runId:'+JSON.stringify(runId)+',base,commit,tree,body,digest:crypto.createHash("sha256").update(body).digest("hex"),byteLength:Buffer.byteLength(body)})).toString("base64"));'
      ].join("")
      return {tool:"shell",input:{command:quote(node)+" -e "+quote(code),timeout:10000},callId:"call_sum_real_produce_test_and_commit"}
    }
    if(selected===1){
      const text=JSON.stringify(last(request))
      assert.match(text,/BOUNDED_SUM_CHECKS_PASSED/)
      const encoded=/WRITHELM_SCRIPTED_RESULT=([A-Za-z0-9+/=]+)/.exec(text)?.[1];assert.ok(encoded)
      result=JSON.parse(Buffer.from(encoded,"base64").toString("utf8"))
      runOutput=text
      if(options.recordEvidence){
        assert.equal(result.runId,runId)
        for(const name of ["positive","signed","zero"])assert.ok(text.includes(name))
      }
      assert.equal(result.base,scope.base.commit.hex)
      return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"record_retrospective"},callId:"call_sum_retrospective_contract"}
    }
    if(selected===2)return command("record_retrospective",{key:{projectId:scope.task.projectId,id:retroId},data:{
      task:scope.task,assignment:scope.assignment,result:null,outcome:"no-significant-new-findings",observations:[]},bodies:[]})
    if(selected===3){
      const ref=settled(request);retro={family:"retrospectives",key:ref.key,digest:ref.digest}
      return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"submit_result"},callId:"call_sum_result_contract"}
    }
    if(selected===4)return command("submit_result",{key:{projectId:scope.task.projectId,id:resultId},data:{
      task:scope.task,assignment:scope.assignment,manifest:scope.manifest,
      artifacts:[{...scope.base,commit:{algorithm:"sha1",hex:result.commit},tree:{algorithm:"sha1",hex:result.tree},retainedLocatorId:locator}],
      changes:{digest:result.digest,byteLength:result.byteLength},claimedCriteria:scope.criteria,evidence:[],retrospective:retro,pending:[]},
      bodies:[{digest:result.digest,body:result.body}]})
    if(selected===5){
      const ref=settled(request);resultRef={family:"results",key:ref.key,digest:ref.digest}
      if(!options.handoff)return {text:"Real native files, tests, commit and canonical result published. Independent review and acceptance are still required.",complete:true}
      return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"update_plan"},callId:"call_sum_plan_contract"}
    }
    if(selected===6)return command("update_plan",{key:{projectId:scope.task.projectId,id:planId,revision:0},task:scope.task,
      expectedGeneration:null,steps:steps!,reason:note,previousCheckpoint:null,assignment:scope.assignment,bodies:[]})
    if(selected===7){planRef=settled(request);return {tool:"writhelm_work_contract",
      input:{kind:"commands",operation:"record_loaded_view"},callId:"call_sum_view_contract"}}
    if(selected===8)return command("record_loaded_view",{key:{projectId:scope.task.projectId,id:viewId,revision:0},
      data:{task:scope.task,assignment:scope.assignment,manifest:scope.manifest,previous:null,additions:[],discoveredGaps:[]},bodies:[]})
    if(selected===9){viewRef=settled(request);return {tool:"writhelm_work_read",input:{nativeContext:"current"},callId:"call_sum_actual_context_observation"}}
    if(selected===10){
      observed=nativeRequestObjects(last(request)).find(value=>value.kind==="native-context-observation")
      assert.ok(observed,"Only the actual native hook observation may supply the source-cut descriptor")
      assert.equal(observed.sourceCutData.assignment.assignmentId,scope.assignment.assignmentId)
      return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"record_source_cut"},callId:"call_sum_cut_contract"}
    }
    if(selected===11)return command("record_source_cut",{key:{projectId:scope.task.projectId,id:cutId},data:observed.sourceCutData,bodies:[]})
    if(selected===12){const ref=settled(request);cutRef={family:"source-cuts",key:ref.key,digest:ref.digest}
      return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"record_memory"},callId:"call_sum_memory_contract"}}
    if(selected===13)return command("record_memory",{key:{projectId:scope.task.projectId,id:memoryId,revision:0},data:{
      task:scope.task,assignment:scope.assignment,previous:null,sourceCutId:cutId,
       entries:[{id:randomUUID(),status:"observed",content:noteBody,sources:[{kind:"work",reference:cutRef},{kind:"work",reference:resultRef}],
        remainingObligationIds:[],uncertainty:"Finite scripted protocol evidence, not semantic model qualification",exactRequiredFragments:[]}],
      gaps:[],pending:[]},bodies:[{digest:noteDigest,body:note}]})
    if(selected===14){memoryRef=settled(request);return {tool:"writhelm_work_contract",
      input:{kind:"commands",operation:"record_checkpoint"},callId:"call_sum_checkpoint_contract"}}
    if(selected===15)return {tool:"writhelm_work_read",input:{nativeContext:"current"},callId:"call_sum_current_assignment"}
    if(selected===16){
      const current=nativeRequestObjects(last(request)).find(value=>value.kind==="native-context-observation")
      assert.ok(current?.recordGeneration!==undefined,"Actual service worker-context must provide current generation")
      const delivery=options.recordEvidence?current.handoffDeliveries?.find((d:any)=>d.sourceCutId===cutId&&d.contentDigest===noteDigest):undefined
      if(options.recordEvidence&&!delivery){
        assert.ok(++deliveryWaits<=8,"Finite wait for actual controller delivery exhausted; no finished checkpoint asserted")
        step--
        return {tool:"writhelm_work_read",input:{nativeContext:"current"},callId:"call_sum_wait_delivery_"+deliveryWaits}
      }
      observed.recordGeneration=current.recordGeneration
      return command("record_checkpoint",{key:{projectId:scope.task.projectId,id:checkpointId},expectedAssignmentGeneration:observed.recordGeneration,data:{
      task:scope.task,assignment:scope.assignment,manifest:scope.manifest,loadedView:viewRef.key,sourceCutId:cutId,
      plan:planRef.key,planGeneration:planRef.generation,memory:memoryRef.key,planSteps:steps!,
      artifacts:[{...scope.base,commit:{algorithm:"sha1",hex:result.commit},tree:{algorithm:"sha1",hex:result.tree},retainedLocatorId:locator}],
       pending:[],report:noteBody,handoff:"finished",retrospective:retro,result:resultRef,
        notification:delivery?JSON.parse(delivery.keyJSON):{projectId:scope.task.projectId,id:cutId}},
       bodies:[]})
    }
    if(selected===17){settled(request);return {text:note,...(options.terminal===false?{}:{complete:true})}}
    throw Error("No unbounded author turn or invented completion is permitted")
  }
}

/** Controller receives only a reference to a canonical memory record, never worker transcript or
 * provider closure state. Its own native credential performs the dispatch-authorized delivery. */
export function scriptedNativeSumController(options:Readonly<{candidate?:boolean;expectedProducers?:1|2;replayDelivery?:boolean;
  expectActivationHold?:boolean;pauseForRestart?:boolean;restartReady?:()=>boolean;inspectRecovery?:boolean}>={}){
  const expectedProducers=options.expectedProducers??1
  assert.ok(expectedProducers===1||expectedProducers===2)
  const deliveredProducers=new Set<string>()
  let memory:any,phase=0,admissionRetries=0,selectedMemory="",candidateActivated=false,deliveries=0
  let candidatePlanRef="",statusPolls=0,reviewInputsRequested=false
  let deliveryReplayed=false,awaitingReplayAck=false,originalDeliveryResult:any
  let awaitingActivationNudge=false
  let awaitingRecoveryStatus=false
  let requestKey=randomUUID()
  return (request:ScriptedRequest):ScriptedReply=>{
    const rows=nativeRequestObjects(request.messages)
    if(awaitingRecoveryStatus){
      awaitingRecoveryStatus=false
      const report=nativeRequestObjects(request.messages.filter(message=>message.role==="tool").at(-1))
        .find(row=>row.continuation&&row.selectedWorkerObservation)
      assert.ok(report,"Recovery status must come from the actual native read tool")
      assert.equal(report.selectedWorkerObservation,"observed")
      assert.equal(report.continuation.effectsAsserted,false)
      assert.equal(report.continuation.permissionsGranted,false)
      return {tool:"writhelm_activate_candidate",input:{planRefJSON:candidatePlanRef},callId:"call_controller_candidate"}
    }
    if(awaitingActivationNudge){
      // The controller paused voluntarily before candidate activation so the test can rebind the
      // service with no activation in flight. Only the explicit post-restart owner nudge (its text
      // names the restart) may drive the one activation attempt; an autonomous continuation during
      // the pause must NOT activate (the workers are still connected then, so it would succeed and
      // defeat the fail-closed witness). The attempt must fail closed without current worker
      // retention observation.
      const lastUser=request.messages.filter(message=>message.role==="user").at(-1)
      const nudgeText=typeof lastUser?.content==="string"?lastUser.content:JSON.stringify(lastUser?.content??"")
      if(options.restartReady?!options.restartReady():!nudgeText.includes("after the ordinary service restart"))
        return {text:"Candidate activation remains held for the ordinary service restart boundary; no activation asserted."}
      awaitingActivationNudge=false
      phase=4
      if(options.inspectRecovery){
        awaitingRecoveryStatus=true
        return {tool:"writhelm_recovery_status",input:{},callId:"call_controller_recovery_status"}
      }
      return {tool:"writhelm_activate_candidate",input:{planRefJSON:candidatePlanRef},callId:"call_controller_candidate"}
    }
    const marker=rows.filter(row=>["reconcile-native-worker-memory","worker-memory-available"].includes(row.kind)&&row.reference).at(-1)
    if(marker&&phase>=3&&JSON.stringify(marker.reference)!==selectedMemory){
      phase=0;requestKey=randomUUID()
    }
    if(phase===0){
       assert.ok(marker,"Controller reconciliation needs an explicit retained-record reference")
       selectedMemory=JSON.stringify(marker.reference)
       deliveries++
       phase++
      return {tool:"writhelm_work_read",input:{json:JSON.stringify({formatVersion:2,
        projectId:marker.reference.key.projectId,operation:"read_memory",
        subject:{key:marker.reference.key,digest:marker.reference.digest}}),format:"canonical"},callId:"call_controller_memory_"+deliveries}
    }
    if(phase===1){
      memory=nativeRequestObjects(request.messages.filter(message=>message.role==="tool").at(-1))
        .find(row=>row.family==="memory"&&row.payload)
      assert.ok(memory,"Only an actual canonical memory read may supply delivery inputs")
      phase++
      return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"record_delivery"},callId:"call_controller_delivery_contract_"+deliveries}
    }
    if(phase===2){
      const data=memory.payload
      assert.equal(data.entries.length,1)
      const payload={key:{projectId:memory.key.projectId,id:data.sourceCutId},assignment:data.assignment,
        sourceCutId:data.sourceCutId,destinationTask:data.task,content:data.entries[0].content,
        expectedGeneration:null,state:"durable-delivered",basis:data.entries[0].sources,bodies:[]}
      phase++
      return {tool:"writhelm_work_command",input:{operation:"record_delivery",requestKey,
        payload:typed("record_delivery",payload)},callId:"call_controller_delivery_"+deliveries}
    }
    const receipt=nativeRequestObjects(request.messages.filter(message=>message.role==="tool").at(-1))
      .find(row=>row.kind==="settled"&&row.outcome?.kind==="success")
    if(awaitingReplayAck){
      // The re-sent original bytes must reconcile to the retained receipt, never a second effect.
      awaitingReplayAck=false
      assert.ok(receipt&&receipt.commandReplayed===true,
        "Same-key delivery replay must return the retained original receipt: "+
        JSON.stringify(request.messages.filter(message=>message.role==="tool").at(-1)).slice(0,1024))
      assert.deepEqual(receipt.outcome.result,originalDeliveryResult,
        "Replay must reconcile to the exact original delivery result, not a new effect")
    }
    if(phase===3&&options.replayDelivery&&!deliveryReplayed){
      // Lost-response class witness: the original delivery settled, but the acknowledgement is
      // treated as lost and the EXACT same canonical bytes (same request key) are re-sent once.
      deliveryReplayed=true;awaitingReplayAck=true
      originalDeliveryResult=receipt?.outcome?.result
      assert.ok(originalDeliveryResult,"The original delivery must have settled before its replay")
      const data=memory.payload
      const payload={key:{projectId:memory.key.projectId,id:data.sourceCutId},assignment:data.assignment,
        sourceCutId:data.sourceCutId,destinationTask:data.task,content:data.entries[0].content,
        expectedGeneration:null,state:"durable-delivered",basis:data.entries[0].sources,bodies:[]}
      return {tool:"writhelm_work_command",input:{operation:"record_delivery",requestKey,
        payload:typed("record_delivery",payload)},callId:"call_controller_delivery_replay_"+deliveries}
    }
    if(phase===4){
      const results=nativeRequestObjects(request.messages.filter(message=>message.role==="tool").at(-1))
      if(options.expectActivationHold){
        // Ordinary-restart qualification: worker retention observation is per-incarnation, so after
        // the service rebind the service must refuse candidate assembly fail-closed instead of
        // assembling from stale facts. Accept exactly that refusal, never a success or another error.
        const refused=results.find(row=>typeof row.error?.message==="string"&&
          /^candidate-activation-read-held:(check-plan|result-selection)$/.test(row.error.message))
        assert.ok(refused,"Restart qualification requires the exact fail-closed activation hold: "+
          JSON.stringify(request.messages.filter(message=>message.role==="tool").at(-1)).slice(0,1024))
        return {text:"Candidate activation refused fail-closed without current worker retention observation after the ordinary service restart; no candidate effects or acceptance asserted.",complete:true}
      }
      const held=results.find(row=>(["candidate-delivery-held","native-tool-admission-held"].includes(row.phase)&&row.httpStatus===429)||
        row.error?.message==="native runtime read held (429)")
      if(held){
        assert.ok(++admissionRetries<=3,"Finite original-plan admission retry budget exhausted")
        const prepared=rows.find(row=>row.kind==="dispatch-prepared"&&row.planReference)
        assert.ok(prepared)
        return {tool:"writhelm_activate_candidate",input:{planRefJSON:JSON.stringify(prepared.planReference)},
          callId:"call_controller_candidate_admission_"+admissionRetries}
      }
      const activation=results.find(row=>row.phase==="candidate-delivery-activated")
      assert.ok(activation,"Only actual native candidate activation may start the candidate/check journey: "+
       JSON.stringify(request.messages.filter(message=>message.role==="tool").at(-1)))
      phase++
      candidateActivated=true
      return {text:"Candidate delivery activated. Await actual checks and independent reviewer; no acceptance asserted."}
    }
    if(phase>4&&!(options.candidate&&expectedProducers===2&&candidateActivated))
      return {text:"Await actual candidate checks and reviewer; no acceptance asserted."}
    if(phase>4&&options.candidate&&expectedProducers===2&&candidateActivated){
      // Grouped producers have distinct tasks/inputs, so the service rightly holds automatic
      // review dispatch until the planner publishes an attributed composed-inputs assessment.
      const lastTool=nativeRequestObjects(request.messages.filter(message=>message.role==="tool").at(-1))
      const inputs=lastTool.find(row=>["review-inputs-recorded","review-inputs-held"].includes(row.phase))
      if(inputs){
        assert.equal(inputs.phase,"review-inputs-recorded","Composed review inputs must be canonically recorded")
        return {tool:"writhelm_activate_candidate",input:{planRefJSON:candidatePlanRef},callId:"call_controller_candidate_status_"+(++statusPolls)}
      }
      const status=lastTool.find(row=>row.phase==="candidate-delivery-activated")
      const delivery=status?.deliveryStatus
      if(delivery?.phase==="review-inputs-required"&&reviewInputsRequested)
        // The delivery loop publishes its status per tick; a tick that is already preparing the
        // reviewer still exposes the previous phase. The original inputs are retained, so this
        // is a stale observation to poll through, never a reason to reauthor or republish.
        return {tool:"writhelm_activate_candidate",input:{planRefJSON:candidatePlanRef},callId:"call_controller_candidate_status_"+(++statusPolls)}
      if(delivery?.phase==="review-inputs-required"){
        reviewInputsRequested=true
        return {tool:"writhelm_prepare_review_inputs",input:{planRefJSON:delivery.planRefJSON,assemblyId:delivery.assemblyId,
          checkPlanId:delivery.checkPlanId,
          rationale:"Finite planner judgment for this exact candidate: both independently bound producers implement disjoint modules of the same approved task family; every producer's exact inputs, criteria and provenance are preserved unchanged in the composed review basis. Distinct IDs are not a conflict and equal hashes are not claimed as semantic proof."},
          callId:"call_controller_review_inputs"}
      }
      if(delivery&&["review-pending","review-start-requested","review-start-held","review-recorded","review-limited","review-blocked"].includes(delivery.phase))
        return {text:"Candidate review is "+delivery.phase+"; awaiting the independent reviewer outcome. No acceptance asserted."}
      return {tool:"writhelm_activate_candidate",input:{planRefJSON:candidatePlanRef},callId:"call_controller_candidate_status_"+(++statusPolls)}
    }
    assert.ok(receipt,"Actual controller delivery must succeed")
    if(expectedProducers===2&&!candidateActivated){
      const hasResult=memory.payload.entries.some((entry:any)=>entry.sources?.some((source:any)=>
        source.kind==="work"&&source.reference?.family==="results"))
      if(hasResult)deliveredProducers.add(JSON.stringify(memory.payload.assignment))
      if(deliveredProducers.size<expectedProducers){
        phase=5
        return {text:"Actual memory delivery retained; awaiting the other independently bound producer outcome before candidate activation."}
      }
    }
    if(options.candidate&&!candidateActivated){
      const prepared=rows.find(row=>row.kind==="dispatch-prepared"&&row.planReference)
      assert.ok(prepared,"Use only the source controller's actual dispatch preparation reference")
      if(options.expectActivationHold||options.pauseForRestart){
        // Ordinary-restart qualification: pause voluntarily BEFORE the one activation attempt so
        // the test can rebind the service while no activation is in flight. The nudge resumes.
        candidatePlanRef=JSON.stringify(prepared.planReference)
        awaitingActivationNudge=true
        return {text:"Both producer outcomes delivered exactly once; candidate activation is held for the ordinary service restart boundary, not asserted."}
      }
      candidatePlanRef=JSON.stringify(prepared.planReference)
      phase=4
      return {tool:"writhelm_activate_candidate",input:{planRefJSON:candidatePlanRef},callId:"call_controller_candidate"}
    }
    return {text:"Canonical worker notification durably delivered; review and acceptance remain separate."}
  }
}

/** Independent finite reviewer protocol. Reads actual candidate files with its own native tools;
 * it never executes producer code, borrows producer credentials or manufactures a service ticket. */
export function scriptedNativeSumReviewer(options:Readonly<{recordEvidence?:boolean;handoff?:boolean;moduleNames?:readonly string[]}>={}){
  const modules=options.moduleNames??["sum"]
  assert.ok(modules.length>0&&modules.length<=2&&new Set(modules).size===modules.length)
  modules.forEach(name=>assert.match(name,/^[a-z][a-z0-9-]{0,31}$/))
  let moduleIndex=0
  let phase=0,binding:any,ticket:any,task:any,verification:any,cut:any,sourceRef:any,reportRef:any,producerCriteria:any[],reportText=""
  const reportId=randomUUID(),keys=Array.from({length:8},()=>randomUUID())
  let finish:((request:ScriptedRequest)=>ScriptedReply)|undefined
  const last=(request:ScriptedRequest)=>request.messages.filter(message=>message.role==="tool").at(-1)
  const success=(request:ScriptedRequest)=>{
    const receipt=nativeRequestObjects(last(request)).find(row=>row.kind==="settled"&&row.outcome?.kind==="success")
    assert.ok(receipt,"Actual reviewer command must be canonically successful")
    return receipt.outcome.result
  }
  const read=(request:ScriptedRequest,file:string):ScriptedReply=>{
    const schema=(request.tools?.find(tool=>tool.function.name==="read")?.function as any)?.parameters
    const field=schema?.properties?.path?"path":schema?.properties?.filePath?"filePath":undefined
    assert.ok(field,"Use the actual native read schema, not an invented tool input")
    return {tool:"read",input:{[field]:file},callId:"call_independent_read_"+moduleIndex+"_"+phase}
  }
  return (request:ScriptedRequest):ScriptedReply=>{
    if(finish)return finish(request)
    if(!binding){
      const rows=nativeRequestObjects(request.messages)
      const bindings=rows.filter(row=>row.family==="assignment-bindings"&&row.payload?.intendedExecution?.template==="reviewer-v1")
      const unique=new Map(bindings.map(row=>[JSON.stringify(row.key),row]));assert.equal(unique.size,1)
      binding=[...unique.values()][0]!
      ticket=rows.find(row=>row.reviewId&&row.contextId&&row.checks?.length&&row.candidate&&
        row.assignment?.assignmentId===binding.key.assignmentId)
      assert.ok(ticket,"Full genuine issued candidate-review ticket is mandatory before review")
      task=rows.find(row=>row.family==="task-revisions"&&row.payload&&JSON.stringify(row.key)===JSON.stringify(binding.payload.task))
      assert.ok(task)
      verification=rows.find(row=>row.family==="verification-plans"&&row.payload&&JSON.stringify(row.key)===JSON.stringify(task.payload.verificationPlan))
      assert.ok(verification)
       assert.equal(ticket.selected.length,modules.length,"Assess every selected producer, never a first-result shortcut")
       producerCriteria=ticket.selected.flatMap((selected:any)=>{
         const producer=rows.find(row=>row.family==="results"&&row.payload&&JSON.stringify(row.key)===JSON.stringify(selected.key))
         assert.ok(producer)
         const producerTask=rows.find(row=>row.family==="task-revisions"&&row.payload&&JSON.stringify(row.key)===JSON.stringify(producer.payload.task))
         assert.ok(producerTask)
         assert.equal(producerTask.payload.base.code[0].tree.hex,"4b825dc642cb6eb9a060e54bf8d69288fbee4904",
           "The finite baseline-adequacy assertion is valid only for the actually declared empty Git tree")
         return producerTask.payload.criteria
       })
      assert.ok(!ticket.excludedPrincipals.includes(binding.payload.execution.principalId))
      assert.ok(!request.tools?.some(tool=>tool.function.name==="shell"))
    }
    const step=phase++
    if(step===0)return read(request,modules[moduleIndex]+".cjs")
    if(step===1){
      assert.match(JSON.stringify(last(request)),/exports\.sum\s*=\s*\(a,\s*b\)\s*=>\s*a\s*\+\s*b/)
      return read(request,modules[moduleIndex]+".test.cjs")
    }
    if(step===2){
      const actual=JSON.stringify(last(request))
      assert.match(actual,/node:test/);assert.match(actual,/node:assert\/strict/)
      for(const example of [/sum\(2,\s*3\),\s*5/,/sum\(-2,\s*1\),\s*-1/,/sum\(0,\s*0\),\s*0/])assert.match(actual,example)
      if(++moduleIndex<modules.length){
        phase=1
        return read(request,modules[moduleIndex]+".cjs")
      }
      return {tool:"writhelm_work_read",input:{nativeContext:"current"},callId:"call_review_actual_source"}
    }
    if(step===3){
      cut=nativeRequestObjects(last(request)).find(row=>row.kind==="native-context-observation")?.sourceCutData
      assert.ok(cut);assert.equal(cut.assignment.assignmentId,ticket.assignment.assignmentId)
      return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"record_source_cut"},callId:"call_review_cut_contract"}
    }
    if(step===4)return {tool:"writhelm_work_command",input:{operation:"record_source_cut",requestKey:keys[0],
      payload:typed("record_source_cut",{key:{projectId:task.key.projectId,id:ticket.contextId},data:cut,bodies:[]})},callId:"call_review_cut"}
    if(step===5){
      const ref=success(request);sourceRef={family:"source-cuts",key:ref.key,digest:ref.digest}
      return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"submit_verification_report"},callId:"call_review_report_contract"}
    }
    if(step===6){
      const body=reportText=JSON.stringify({kind:"finite-independent-candidate-review",candidate:ticket.candidate,subjects:ticket.selected,
         implementation:"Each actual selected module contains addition of its two parameters.",
         assessedFiles:modules.flatMap(name=>[name+".cjs",name+".test.cjs"]),
         testAdequacy:"Each actual selected module test uses node:test and node:assert/strict with explicit positive, signed and zero expected outcomes, matching the approved finite scenario.",
        baseline:"The exact declared producer base is the empty Git tree, so it contains no unchanged baseline tests. No coverage is inferred from a green summary.",
        actualRunReceipts:ticket.checks,findings:[],limits:["Finite deterministic protocol experiment, not semantic model-quality or cross-platform qualification."]})
      const digest=createHash("sha256").update(body).digest("hex")
      return {tool:"writhelm_work_command",input:{operation:"submit_verification_report",requestKey:keys[1],
        payload:typed("submit_verification_report",{key:{projectId:task.key.projectId,id:reportId},data:{
          task:task.key,assignment:ticket.assignment,subjects:ticket.selected,plan:verification.key,
          gateIds:verification.payload.gates.filter((gate:any)=>!gate.deferred).map((gate:any)=>gate.id),
          freshContextBasis:{kind:"work",reference:sourceRef},readOnlySnapshotBasis:[{kind:"artifact",artifact:ticket.candidate}],
          findings:[],evidence:[],report:{digest,byteLength:Buffer.byteLength(body)},
          limits:["Only the declared finite integer examples were assessed; no general semantic model qualification."]},
          bodies:[{digest,body}]})},callId:"call_review_report"}
    }
    if(step===7){
      const admitted=success(request)
      reportRef={family:"verification-reports",key:admitted.key,digest:admitted.digest}
      if(options.recordEvidence)return {tool:"writhelm_work_contract",input:{kind:"commands",operation:"record_evidence"},callId:"call_review_evidence_contract"}
      return {text:"Independent finite candidate report published. Controller acceptance remains separate.",complete:true}
    }
    if(step===8&&options.recordEvidence){
      const environment="Actual Linux native read-only independent reviewer on the declared finite candidate; no semantic model-quality qualification."
      const body=(text:string)=>({digest:createHash("sha256").update(text).digest("hex"),byteLength:Buffer.byteLength(text)})
      return {tool:"writhelm_work_command",input:{operation:"record_evidence",requestKey:keys[2],
        payload:typed("record_evidence",{key:{projectId:task.key.projectId,id:keys[3]},data:{
          subjects:ticket.selected.map((reference:any)=>({kind:"work",reference})),
          significantInputs:[{source:{kind:"work",reference:sourceRef},scope:"Genuine fresh native review source"},
            {source:{kind:"work",reference:reportRef},scope:"Exact admitted report retaining the immutable assessed candidate and run receipts"}],
          method:"Actual native independent finite implementation and test-adequacy assessment",boundary:"native",
          environment:body(environment),runId:binding.payload.execution.executionId,outcome:"passed",artifacts:[body(reportText)],
          clauseCases:finiteClauseCases(producerCriteria!),limits:["Only the declared finite examples"],report:body(reportText)},
          bodies:[{digest:body(environment).digest,body:environment}]})},callId:"call_review_evidence"}
    }
    if(step===9&&options.recordEvidence){
      success(request)
      if(options.handoff){
        finish=scriptedNativeReportHandoff(binding,task,verification,reportRef,reportText)
        return finish(request)
      }
      return {text:"Independent finite report and native assessment evidence retained; controller acceptance remains separate.",complete:true}
    }
    throw Error("No unbounded reviewer turn or fabricated acceptance")
  }
}

/** Same ordinary outcome/memory/delivery/checkpoint contract as the producer, for a reviewer
 * report. Never writes candidate files or invents a delivery acknowledgement. */
export function scriptedNativeReportHandoff(binding:any,task:any,verification:any,outcome:any,report:string){
  let phase=0,waits=0,plan:any,view:any,cut:any,memory:any,retro:any,current:any,delivery:any
  const ids=Array.from({length:24},()=>randomUUID())
  const requests=Array.from({length:24},()=>randomUUID())
  const subject={assignmentId:binding.key.assignmentId,generation:"0"},projectId=task.key.projectId
  const body={digest:createHash("sha256").update(report).digest("hex"),byteLength:Buffer.byteLength(report)}
  const steps=verification.payload.criteria.map((c:any)=>({id:randomUUID(),description:"Retain exact finite reviewer outcome for "+c.id,
    state:"complete",obligations:["Exact finite review criterion "+c.id],blockers:[]}))
  const last=(r:ScriptedRequest)=>nativeRequestObjects(r.messages.filter(m=>m.role==="tool").at(-1))
  const success=(r:ScriptedRequest)=>{
    const v=last(r).find(row=>row.kind==="settled"&&row.outcome?.kind==="success")
    assert.ok(v,"Actual reviewer handoff command must succeed");return v.outcome.result
  }
  const contract=(operation:string):ScriptedReply=>({tool:"writhelm_work_contract",input:{kind:"commands",operation},
    callId:"call_review_handoff_contract_"+phase})
  const command=(operation:string,payload:any):ScriptedReply=>({tool:"writhelm_work_command",
    input:{operation,requestKey:requests[phase]!,payload:typed(operation,payload)},callId:"call_review_handoff_"+phase})
  const observe=():ScriptedReply=>({tool:"writhelm_work_read",input:{nativeContext:"current"},
    callId:"call_review_handoff_observe_"+phase+"_"+waits})
  return (request:ScriptedRequest):ScriptedReply=>{
    const step=phase++
    if(step===0)return contract("update_plan")
    if(step===1)return command("update_plan",{key:{projectId,id:ids[0],revision:0},task:task.key,expectedGeneration:null,
      steps,reason:"Actual independent finite report and evidence published; retain durable handoff",previousCheckpoint:null,assignment:subject,bodies:[]})
    if(step===2){plan=success(request);return contract("record_loaded_view")}
    if(step===3)return command("record_loaded_view",{key:{projectId,id:ids[1],revision:0},
      data:{task:task.key,assignment:subject,manifest:binding.payload.manifest,previous:null,additions:[],discoveredGaps:[]},bodies:[]})
    if(step===4){view=success(request);return observe()}
    if(step===5){
      current=last(request).find(row=>row.kind==="native-context-observation");assert.ok(current)
      assert.equal(current.sourceCutData.assignment.assignmentId,subject.assignmentId)
      return contract("record_source_cut")
    }
    if(step===6)return command("record_source_cut",{key:{projectId,id:ids[2]},data:current.sourceCutData,bodies:[]})
    if(step===7){const r=success(request);cut={family:"source-cuts",key:r.key,digest:r.digest};return contract("record_memory")}
    if(step===8)return command("record_memory",{key:{projectId,id:ids[3],revision:0},data:{
      task:task.key,assignment:subject,previous:null,sourceCutId:cut.key.id,
      entries:[{id:ids[4],status:"observed",content:body,sources:[{kind:"work",reference:cut},{kind:"work",reference:outcome}],
        remainingObligationIds:[],uncertainty:"Finite protocol only; no semantic model-quality qualification",exactRequiredFragments:[]}],
      gaps:[],pending:[]},bodies:[]})
    if(step===9){memory=success(request);return contract("record_retrospective")}
    if(step===10)return command("record_retrospective",{key:{projectId,id:ids[5]},data:{
      task:task.key,assignment:subject,result:outcome,outcome:"no-significant-new-findings",observations:[]},bodies:[]})
    if(step===11){const r=success(request);retro={family:"retrospectives",key:r.key,digest:r.digest};return observe()}
    if(step===12){
      current=last(request).find(row=>row.kind==="native-context-observation")
      assert.ok(current?.recordGeneration!==undefined)
      delivery=current.handoffDeliveries?.find((d:any)=>d.sourceCutId===cut.key.id&&d.contentDigest===body.digest)
      if(!delivery){assert.ok(++waits<=8,"Finite reviewer delivery wait exhausted; no finished handoff asserted");phase--;return observe()}
      return contract("record_checkpoint")
    }
    if(step===13)return command("record_checkpoint",{key:{projectId,id:ids[6]},expectedAssignmentGeneration:current.recordGeneration,
      data:{task:task.key,assignment:subject,manifest:binding.payload.manifest,loadedView:view.key,sourceCutId:cut.key.id,
        plan:plan.key,planGeneration:plan.generation,memory:memory.key,planSteps:steps,artifacts:[],pending:[],report:body,
        handoff:"finished",retrospective:retro,result:outcome,notification:JSON.parse(delivery.keyJSON)},bodies:[]})
    if(step===14){success(request);return {text:"Independent reviewer report, evidence and acknowledged finished handoff retained; controller acceptance is separate.",complete:true}}
    throw Error("No unbounded reviewer handoff or fabricated completion")
  }
}
