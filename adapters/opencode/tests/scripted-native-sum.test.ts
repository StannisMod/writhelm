// SPDX-License-Identifier: AGPL-3.0-only
// MOCK provider requests only. Installed native execution/result admission is tested separately.
import test from "node:test"
import assert from "node:assert/strict"
import {nativeRequestObjects,scriptedNativeSumAuthor,scriptedNativeSumController,scriptedNativeSumReviewer,scriptedNativeReportHandoff,withNativeReadAdmissionRetry} from "./scripted-native-sum.js"

test("MOCK reviewer handoff waits for actual acknowledgement and reuses the exact admitted report",()=>{
  const id=(n:number)=>`00000000-0000-0000-0000-${n.toString().padStart(12,"0")}`
  const projectId=id(1),task={key:{projectId,taskId:id(2),revision:0}}
  const binding={key:{assignmentId:id(3)},payload:{manifest:{family:"input-manifests",key:{projectId,id:id(4)},digest:"a".repeat(64)}}}
  const outcome={family:"verification-reports",key:{projectId,id:id(5)},digest:"b".repeat(64)}
  const handoff=scriptedNativeReportHandoff(binding,task,{payload:{criteria:[{id:id(6)}]}},outcome,"MOCK admitted finite report")
  const request=(value:unknown)=>({model:"offline",messages:[{role:"tool",content:JSON.stringify(value)}]})
  let input:unknown="begin",memory:any,observations=0,checkpoint:any,complete=false
  const operations:string[]=[],calls=new Set<string>()
  for(let turns=0;turns<32;turns++){
    const reply=handoff(request(input))
    if("text" in reply){assert.equal(reply.complete,true);complete=true;break}
    assert.ok(!calls.has(reply.callId));calls.add(reply.callId)
    assert.notEqual(reply.tool,"shell")
    const payload=(reply.input as any).payload
    if(reply.tool==="writhelm_work_contract"){input="MOCK schema admitted";continue}
    if(reply.tool==="writhelm_work_read"){
      observations++
      input={kind:"native-context-observation",recordGeneration:"4",handoffDeliveries:memory&&observations>2?[{
        sourceCutId:memory.data.sourceCutId,contentDigest:memory.data.entries[0].content.digest,
        keyJSON:JSON.stringify({projectId,id:id(9)})}]:[],
        sourceCutData:{task:task.key,assignment:{assignmentId:id(3),generation:0},nativeHostId:id(10),nativeSessionId:"ses_MOCK",
          profile:{projectId,profileId:id(11),revision:0},sourceFormatVersion:1,renderedRequestDigest:"c".repeat(64),
          packetDigest:"d".repeat(64),retainedLocatorId:id(12),nativeMessages:[],retainedFragments:[],pending:[]}}
      continue
    }
    const operation=(reply.input as any).operation;operations.push(operation)
    if(operation==="record_memory"){memory=payload;assert.deepEqual(payload.bodies,[])}
    if(operation==="record_checkpoint"){
      checkpoint=payload;assert.ok(observations>=3);assert.equal(payload.data.notification.id,id(9))
      assert.deepEqual(payload.data.result,outcome);assert.deepEqual(payload.bodies,[])
      assert.deepEqual(payload.data.report,memory.data.entries[0].content)
    }
    input={kind:"settled",outcome:{kind:"success",result:{key:payload.key,generation:operation==="update_plan"?"0":null,digest:"e".repeat(64)}}}
  }
  assert.equal(complete,true);assert.equal(checkpoint.data.handoff,"finished")
  assert.deepEqual(operations,["update_plan","record_loaded_view","record_source_cut","record_memory","record_retrospective","record_checkpoint"])
})

test("embedded service ticket wrapper is decoded only from actually received native text",()=>{
  const ticket={reviewId:"MOCK-issued",contextId:"MOCK-context"}
  const text="Native instruction:\n"+JSON.stringify({ticket,obligations:"Read-only"})+"\nEnd"
  assert.ok(nativeRequestObjects(text).some(row=>row.reviewId===ticket.reviewId))
  const sorted="Native instruction:\n"+JSON.stringify({obligations:"Read-only",ticket})+"\nEnd"
  assert.ok(nativeRequestObjects(sorted).some(row=>row.reviewId===ticket.reviewId))
  assert.ok(!nativeRequestObjects("No ticket delivered").some(row=>row.reviewId))
})

test("known read admission retries exact governed tool input, not unknown errors or shell effects",async()=>{
  let turns=0
  const original={tool:"writhelm_work_command",input:{operation:"MOCK",requestKey:"original-key",payload:{}},callId:"call_original"}
  const turn=withNativeReadAdmissionRetry(()=>{turns++;return original})
  const request=(value:unknown)=>({model:"offline",messages:[{role:"tool",content:JSON.stringify(value)}]})
  await turn(request(null))
  const retry=await turn(request({error:{message:"native runtime read held (429)"}})) as any
  assert.equal(turns,1);assert.deepEqual(retry.input,original.input);assert.notEqual(retry.callId,original.callId)
  await turn(request({error:{message:"Unknown effect"}}));assert.equal(turns,2)
  let shells=0
  const shell=withNativeReadAdmissionRetry(()=>{
    if(shells++===0)return {tool:"shell",input:{command:"MOCK"},callId:"call_shell"}
    return {text:"Held; do not repeat the shell effect"}
  })
  await shell(request(null));const held=await shell(request({error:{message:"native runtime read held (429)"}}))
  assert.equal(shells,2);assert.ok("text" in held,"Wrapper must not repeat its prior shell effect")
})

test("finite independent reviewer refuses absent binding/ticket before any file read or report claim",()=>{
  const reviewer=scriptedNativeSumReviewer()
  assert.throws(()=>reviewer({model:"offline",messages:[]}))
})
test("MOCK independent reviewer reads its candidate and requires actual successive source/report receipts",()=>{
  const id=(n:number)=>`00000000-0000-0000-0000-${n.toString().padStart(12,"0")}`
  const task={projectId:id(1),taskId:id(2),revision:0},producerTask={...task,taskId:id(3)}
  const assignment={assignmentId:id(4),generation:0},plan={projectId:id(1),id:id(5),revision:0}
  const candidate={repositoryId:id(6),commit:{algorithm:"sha1",hex:"1".repeat(40)},tree:{algorithm:"sha1",hex:"2".repeat(40)},
    dirtyContentDigest:null,retainedLocatorId:id(7)}
  const selected=[{family:"results",key:{projectId:id(1),id:id(8)},digest:"a".repeat(64)}]
  const ticket={reviewId:id(9),contextId:id(10),assignment,candidate,selected,excludedPrincipals:[id(11)],
    checks:[{checkId:"node-test",runId:id(12),receiptDigest:"b".repeat(64)}]}
  const rows=[{family:"assignment-bindings",key:{assignmentId:id(4)},payload:{task,
    intendedExecution:{template:"reviewer-v1"},execution:{principalId:id(13)}}},
    {family:"task-revisions",key:task,payload:{verificationPlan:plan}},
    {family:"verification-plans",key:plan,payload:{gates:[{id:id(14),deferred:false}]}},
    {family:"results",key:selected[0]!.key,payload:{task:producerTask}},
    {family:"task-revisions",key:producerTask,payload:{base:{code:[{tree:{hex:"4b825dc642cb6eb9a060e54bf8d69288fbee4904"}}]}}},
    ticket]
  const request=(value:unknown)=>({model:"offline",tools:[{function:{name:"read",parameters:{properties:{filePath:{type:"string"}}}}}],
    messages:[{role:"system",content:JSON.stringify(rows)},{role:"tool",content:JSON.stringify(value)}]})
  const reviewer=scriptedNativeSumReviewer()
  assert.deepEqual((reviewer(request(null)) as any).input,{filePath:"sum.cjs"})
  assert.deepEqual((reviewer(request("exports.sum = (a, b) => a + b;")) as any).input,{filePath:"sum.test.cjs"})
  assert.deepEqual((reviewer(request('node:test node:assert/strict sum(2,3),5 sum(-2,1),-1 sum(0,0),0')) as any).input,{nativeContext:"current"})
  const sourceCutData={task,assignment,nativeHostId:id(15),nativeSessionId:"ses_mock_review",
    profile:{projectId:id(1),profileId:id(16),revision:0},sourceFormatVersion:1,
    renderedRequestDigest:"c".repeat(64),packetDigest:"d".repeat(64),retainedLocatorId:id(17),
    nativeMessages:[{messageId:"msg_mock",digest:"e".repeat(64)}],retainedFragments:[],pending:[]}
  reviewer(request({kind:"native-context-observation",sourceCutData}))
  const cut=reviewer(request("MOCK cut contract")) as any
  assert.equal(cut.input.payload.key.id,ticket.contextId)
  reviewer(request({kind:"settled",outcome:{kind:"success",result:{key:cut.input.payload.key,digest:"f".repeat(64)}}}))
  const report=reviewer(request("MOCK report contract")) as any
  assert.equal(report.input.operation,"submit_verification_report")
  assert.deepEqual(report.input.payload.data.gateIds,[id(14)])
  assert.equal(report.input.payload.data.assignment.generation,"0")
  assert.throws(()=>reviewer(request({kind:"error",code:"FORBIDDEN"})),/Actual reviewer command/)
  const secondTask={...producerTask,taskId:id(20)}
  selected.push({family:"results",key:{projectId:id(1),id:id(21)},digest:"c".repeat(64)})
  rows.push({family:"results",key:selected[1]!.key,payload:{task:secondTask}} as any,
    {family:"task-revisions",key:secondTask,payload:{base:{code:[{tree:{hex:"4b825dc642cb6eb9a060e54bf8d69288fbee4904"}}]},criteria:[]}} as any)
  const grouped=scriptedNativeSumReviewer({moduleNames:["sum-a","sum-b"]})
  const seen=new Set<string>()
  for(const [input,path]of [[null,"sum-a.cjs"],["exports.sum = (a, b) => a + b;","sum-a.test.cjs"],
    ["node:test node:assert/strict sum(2,3),5 sum(-2,1),-1 sum(0,0),0","sum-b.cjs"],
    ["exports.sum = (a, b) => a + b;","sum-b.test.cjs"]] as const){
    const reply=grouped(request(input)) as any
    assert.deepEqual(reply.input,{filePath:path});assert.ok(!seen.has(reply.callId));seen.add(reply.callId)
  }
  assert.deepEqual((grouped(request("node:test node:assert/strict sum(2,3),5 sum(-2,1),-1 sum(0,0),0")) as any).input,
    {nativeContext:"current"})
  grouped(request({kind:"native-context-observation",sourceCutData}))
  const groupedCut=grouped(request("MOCK cut contract")) as any
  grouped(request({kind:"settled",outcome:{kind:"success",result:{key:groupedCut.input.payload.key,digest:"f".repeat(64)}}}))
  const groupedReport=grouped(request("MOCK report contract")) as any
  assert.deepEqual(groupedReport.input.payload.data.subjects,selected)
  assert.deepEqual(JSON.parse(groupedReport.input.payload.bodies[0].body).assessedFiles,
    ["sum-a.cjs","sum-a.test.cjs","sum-b.cjs","sum-b.test.cjs"])
  assert.throws(()=>scriptedNativeSumReviewer()(request(null)),/every selected producer/)
})

test("finite author uses only received mandatory records and actual subsequent command receipts",()=>{
  const id=(n:number)=>`00000000-0000-0000-0000-${n.toString().padStart(12,"0")}`
  const binding={family:"assignment-bindings",key:{assignmentId:id(2)},payload:{
    intendedExecution:{template:"executor-v1"},task:{projectId:id(1),taskId:id(3),revision:0},
    manifest:{family:"input-manifests",key:{projectId:id(1),id:id(7)},digest:"a".repeat(64)}}}
  const task={family:"task-revisions",key:binding.payload.task,payload:{
    base:{code:[{repositoryId:id(4),commit:{algorithm:"sha1",hex:"1".repeat(40)},tree:{algorithm:"sha1",hex:"2".repeat(40)},
      dirtyContentDigest:null,retainedLocatorId:id(5)}]},criteria:[{id:id(6)}]}}
  const system="Actual MOCK packet\n"+JSON.stringify(binding)+"\n"+JSON.stringify(task)
  const requests=(tool?:unknown)=>({model:"offline",messages:[{role:"system",content:system},
    ...(tool===undefined?[]:[{role:"tool",content:typeof tool==="string"?tool:JSON.stringify(tool)}])]})
  assert.ok(nativeRequestObjects(system).some(row=>row.family==="assignment-bindings"))
  const absent=scriptedNativeSumAuthor("/explicit/mock-node")
  assert.throws(()=>absent({model:"offline",messages:[]}),/Exact service binding/)
  const author=scriptedNativeSumAuthor("/explicit/mock-node")
  const shell=author(requests());assert.ok("tool" in shell);assert.equal(shell.tool,"shell")
  assert.match(JSON.stringify(shell.input),/node:test/);assert.match(JSON.stringify(shell.input),/sum.test.cjs/)
  const namespaced=scriptedNativeSumAuthor("/explicit/mock-node",{moduleName:"sum-b"})(requests()) as any
  assert.match(namespaced.input.command,/sum-b\.cjs/)
  assert.match(namespaced.input.command,/sum-b\.test\.cjs/)
  assert.doesNotMatch(namespaced.input.command,/"sum\.cjs"/)
  assert.throws(()=>scriptedNativeSumAuthor("/explicit/mock-node",{moduleName:"../outside"}))
  const produced=Buffer.from(JSON.stringify({base:"1".repeat(40),commit:"3".repeat(40),tree:"4".repeat(40),body:"MOCK real-diff placeholder",
    digest:"d".repeat(64),byteLength:26})).toString("base64")
  assert.equal((author(requests("BOUNDED_SUM_CHECKS_PASSED WRITHELM_SCRIPTED_RESULT="+produced)) as any).input.operation,"record_retrospective")
  const retro=author(requests("MOCK selected typed contract")) as any
  assert.equal(retro.input.operation,"record_retrospective")
  assert.equal(retro.input.payload.data.assignment.generation,"0")
  author(requests({kind:"settled",outcome:{kind:"success",result:{key:{projectId:id(1),id:id(8)},digest:"b".repeat(64)}}}))
  const submit=author(requests("MOCK selected typed submit_result contract")) as any
  assert.equal(submit.input.operation,"submit_result")
  assert.equal(submit.input.payload.data.artifacts[0].commit.hex,"3".repeat(40))
  assert.equal(submit.input.payload.data.changes.byteLength,26)
  assert.throws(()=>author(requests({kind:"settled",outcome:{kind:"rejected",code:"MOCK_NOT_READY"}})),
    /actual canonical command must succeed/)
})

test("controller delivery uses a canonical memory read, not author closure state or worker dispatch authority",()=>{
  const id=(n:number)=>`00000000-0000-0000-0000-${n.toString().padStart(12,"0")}`
  const request=(role:string,value:unknown)=>({model:"offline",messages:[{role,content:JSON.stringify(value)}]})
  assert.throws(()=>scriptedNativeSumController()(request("user",{kind:"reconcile-native-worker-memory"})),
    /retained-record reference/)
  const controller=scriptedNativeSumController()
  const reference={family:"memory",key:{projectId:id(1),id:id(2),revision:0},digest:"a".repeat(64)}
  const read=controller(request("user",{kind:"reconcile-native-worker-memory",reference})) as any
  const selector=JSON.parse(read.input.json)
  assert.equal(selector.operation,"read_memory");assert.deepEqual(selector.subject,{key:reference.key,digest:reference.digest})
  const memory={family:"memory",key:reference.key,payload:{sourceCutId:id(3),assignment:{assignmentId:id(4),generation:0},
    task:{projectId:id(1),taskId:id(5),revision:0},entries:[{content:{digest:"b".repeat(64),byteLength:12},
      sources:[{kind:"work",reference:{family:"source-cuts",key:{projectId:id(1),id:id(3)},digest:"c".repeat(64)}}]}]}}
  assert.equal((controller(request("tool",memory)) as any).input.operation,"record_delivery")
  const delivery=(controller(request("tool","MOCK actual selected contract")) as any).input
  assert.equal(delivery.operation,"record_delivery")
  assert.equal(delivery.payload.key.id,memory.payload.sourceCutId)
  assert.equal(delivery.payload.assignment.generation,"0")
  assert.deepEqual(delivery.payload.bodies,[])
  assert.throws(()=>controller(request("tool",{kind:"error",code:"FORBIDDEN"})),/Actual controller delivery must succeed/)
  const candidate=scriptedNativeSumController({candidate:true})
  const planReference={family:"dispatch-plans",key:{projectId:id(1),id:id(9)},digest:"d".repeat(64)}
  const withPlan=(role:string,value:unknown)=>({model:"offline",messages:[
    {role:"tool",content:JSON.stringify({kind:"dispatch-prepared",planReference})},...request(role,value).messages]})
  candidate(withPlan("user",{kind:"reconcile-native-worker-memory",reference}))
  candidate(withPlan("tool",memory));candidate(withPlan("tool","MOCK selected delivery contract"))
  const activated=candidate(withPlan("tool",{kind:"settled",outcome:{kind:"success",result:{}}})) as any
  const retried=candidate(withPlan("tool",{phase:"candidate-delivery-held",httpStatus:429})) as any
  assert.deepEqual(retried.input,activated.input,"Known ingress refusal retries the same exact plan, never new candidate IDs")
  assert.throws(()=>candidate(withPlan("tool",{phase:"candidate-delivery-held",httpStatus:503})),
    /Only actual native candidate activation/)
  const grouped=scriptedNativeSumController({candidate:true,expectedProducers:2})
  const resultSource={kind:"work",reference:{family:"results",key:{projectId:id(1),id:id(10)},digest:"e".repeat(64)}}
  const firstMemory=structuredClone(memory)
  firstMemory.payload.entries[0]!.sources.push(resultSource)
  const deliver=(reference:any,value:any)=>{
    grouped(withPlan("user",{kind:"worker-memory-available",reference}))
    grouped(withPlan("tool",value));grouped(withPlan("tool","MOCK delivery contract"))
    return grouped(withPlan("tool",{kind:"settled",outcome:{kind:"success",result:{}}})) as any
  }
  assert.match(deliver(reference,firstMemory).text,/awaiting the other/)
  const duplicate=structuredClone(firstMemory)
  duplicate.key.id=id(11);duplicate.payload.sourceCutId=id(12)
  assert.match(deliver({...reference,key:duplicate.key},duplicate).text,/awaiting the other/,
    "Another memory revision from the same assignment is not a second producer")
  const second=structuredClone(firstMemory)
  second.key.id=id(13);second.payload.sourceCutId=id(14);second.payload.assignment.assignmentId=id(15)
  second.payload.task.taskId=id(16)
  second.payload.entries[0]!.sources[1]!.reference.key.id=id(17)
  assert.equal(deliver({...reference,key:second.key},second).tool,"writhelm_activate_candidate")
})

test("restart controller pauses before activation and autonomous recovery distinguishes success from fail-closed hold",()=>{
  for(const expectActivationHold of [true,false]){
  const id=(n:number)=>`00000000-0000-0000-0000-${n.toString().padStart(12,"0")}`
  const request=(role:string,value:unknown)=>({model:"offline",messages:[{role,content:JSON.stringify(value)}]})
  const planReference={family:"dispatch-plans",key:{projectId:id(1),id:id(9)},digest:"d".repeat(64)}
  const withPlan=(role:string,value:unknown)=>({model:"offline",messages:[
    {role:"tool",content:JSON.stringify({kind:"dispatch-prepared",planReference})},...request(role,value).messages]})
  let restored=false
  const controller=scriptedNativeSumController({candidate:true,expectedProducers:2,expectActivationHold,pauseForRestart:true,
    restartReady:()=>restored,inspectRecovery:!expectActivationHold})
  const reference={family:"memory",key:{projectId:id(1),id:id(2),revision:0},digest:"a".repeat(64)}
  const resultSource={kind:"work",reference:{family:"results",key:{projectId:id(1),id:id(10)},digest:"e".repeat(64)}}
  const memoryFor=(key:number,cut:number,assignment:number,task:number,result:number)=>{
    const resultRef={kind:"work",reference:{family:"results",key:{projectId:id(1),id:id(result)},digest:"e".repeat(64)}}
    const value={family:"memory",key:{projectId:id(1),id:id(key),revision:0},payload:{sourceCutId:id(cut),
      assignment:{assignmentId:id(assignment),generation:0},task:{projectId:id(1),taskId:id(task),revision:0},
      entries:[{content:{digest:"b".repeat(64),byteLength:12},sources:[
        {kind:"work",reference:{family:"source-cuts",key:{projectId:id(1),id:id(cut)},digest:"c".repeat(64)}},
        resultRef]}]}}
    return value
  }
  const deliver=(ref:any,value:any)=>{
    controller(withPlan("user",{kind:"worker-memory-available",reference:ref}))
    controller(withPlan("tool",value));controller(withPlan("tool","MOCK delivery contract"))
    return controller(withPlan("tool",{kind:"settled",outcome:{kind:"success",result:{}}})) as any
  }
  assert.match(deliver(reference,memoryFor(2,3,4,5,10)).text,/awaiting the other/)
  const paused=deliver({...reference,key:{projectId:id(1),id:id(13)}},memoryFor(13,14,15,16,17))
  assert.match(paused.text,/held for the ordinary service restart boundary/,"Both deliveries pause before activation")
  assert.equal(paused.tool,undefined,"No activation call may be in flight at the restart boundary")
  const autonomous=controller(withPlan("user",{text:"Your chat-bound planner outcome remains unfinished. Continue the known authorized planning/coordination steps without an owner nudge."})) as any
  assert.equal(autonomous.tool,undefined,"An autonomous continuation during the pause must not activate")
  assert.match(autonomous.text,/remains held/)
  restored=true
  let nudged=controller(withPlan("user",{text:"Your chat-bound planner outcome remains unfinished. Continue without an owner nudge."})) as any
  if(!expectActivationHold){
    assert.equal(nudged.tool,"writhelm_recovery_status")
    nudged=controller(withPlan("tool",{selectedWorkerObservation:"observed",
      continuation:{effectsAsserted:false,permissionsGranted:false}})) as any
  }
  assert.equal(nudged.tool,"writhelm_activate_candidate")
  assert.deepEqual(nudged.input,{planRefJSON:JSON.stringify(planReference)},"Post-restart autonomous continuation drives the one retained exact plan")
  if(expectActivationHold){
    const held=controller(withPlan("tool",{error:{type:"unknown",message:"candidate-activation-read-held:result-selection"}})) as any
    assert.equal(held.complete,true);assert.match(held.text,/refused fail-closed/)
  }else{
    const active=controller(withPlan("tool",{phase:"candidate-delivery-activated",deliveryStatus:null,profile:{}})) as any
    assert.match(active.text,/Candidate delivery activated/)
    assert.notEqual(active.complete,true,"Activation is not review or acceptance")
  }
  }
})

test("MOCK full author handoff reuses the admitted report body and never lists assignments or dispatches delivery",()=>{
  const id=(n:number)=>`00000000-0000-0000-0000-${n.toString().padStart(12,"0")}`
  const task={projectId:id(1),taskId:id(2),revision:0}
  const assignment={assignmentId:id(3),generation:0}
  const manifest={family:"input-manifests",key:{projectId:id(1),id:id(4)},digest:"a".repeat(64)}
  const base={repositoryId:id(5),commit:{algorithm:"sha1",hex:"1".repeat(40)},
    tree:{algorithm:"sha1",hex:"2".repeat(40)},dirtyContentDigest:null,retainedLocatorId:id(6)}
  const system=JSON.stringify({family:"assignment-bindings",key:{assignmentId:assignment.assignmentId},
    payload:{task,manifest,intendedExecution:{template:"executor-v1"}}})+"\n"+
    JSON.stringify({family:"task-revisions",key:task,payload:{base:{code:[base]},criteria:[{id:id(7)}]}})
  const request=(value:unknown)=>({model:"offline",messages:[{role:"system",content:system},{role:"tool",content:JSON.stringify(value)}]})
  const receipt=(n:number,generation:number|null=null)=>({kind:"settled",outcome:{kind:"success",result:{
    key:{projectId:id(1),id:id(n),...(generation===null?{}:{revision:0})},digest:"b".repeat(64),generation}}})
  const author=scriptedNativeSumAuthor("/explicit/mock-node",{handoff:true})
  author(request(null))
  author(request("BOUNDED_SUM_CHECKS_PASSED WRITHELM_SCRIPTED_RESULT="+Buffer.from(JSON.stringify({
    base:"1".repeat(40),commit:"3".repeat(40),tree:"4".repeat(40),digest:"c".repeat(64),body:"MOCK diff",byteLength:9
  })).toString("base64")))
  author(request("MOCK retrospective contract"));author(request(receipt(8)))
  author(request("MOCK result contract"));author(request(receipt(9)))
  const plan=author(request("MOCK plan contract")) as any
  assert.equal(plan.input.operation,"update_plan")
  author(request(receipt(10,0)));author(request("MOCK view contract"))
  assert.deepEqual((author(request(receipt(11,0))) as any).input,{nativeContext:"current"})
  const sourceCutData={task,assignment,nativeHostId:id(12),nativeSessionId:"ses_mock",profile:{projectId:id(1),profileId:id(13),revision:0},
    sourceFormatVersion:1,renderedRequestDigest:"d".repeat(64),packetDigest:"e".repeat(64),retainedLocatorId:id(14),
    nativeMessages:[{messageId:"msg_mock",digest:"f".repeat(64)}],retainedFragments:[],pending:[]}
  author(request({kind:"native-context-observation",sourceCutData}))
  author(request("MOCK source contract"));author(request(receipt(15)))
  const memory=author(request("MOCK memory contract")) as any
  assert.equal(memory.input.payload.bodies.length,1)
  const contract=author(request(receipt(16,0))) as any
  assert.equal(contract.input.operation,"record_checkpoint")
  assert.deepEqual((author(request("MOCK checkpoint contract")) as any).input,{nativeContext:"current"})
  const checkpoint=author(request({kind:"native-context-observation",recordGeneration:"4"})) as any
  assert.equal(checkpoint.input.operation,"record_checkpoint")
  assert.equal(checkpoint.input.payload.expectedAssignmentGeneration,"4")
  assert.equal(checkpoint.input.payload.data.handoff,"finished")
  assert.deepEqual(checkpoint.input.payload.bodies,[],"Report was already admitted with memory; duplicate attachment must not be supplied")
  assert.deepEqual(checkpoint.input.payload.data.report,memory.input.payload.data.entries[0].content)
  assert.equal((author(request(receipt(17))) as any).complete,true)
})
