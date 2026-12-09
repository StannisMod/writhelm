// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createServer } from "node:http"
import { createHash } from "node:crypto"
import { Effect, Schema, Fiber } from "effect"
import { Message } from "@opencode/ai/effect"
import { SessionMessage } from "@opencode/schema/session-message"
import type { Plugin as PromisePlugin } from "@opencode/plugin"
import type { Plugin } from "@opencode/plugin/effect"
import type { SessionCompaction } from "@opencode/plugin/effect/session"
import { contextJSON } from "../src/native-context-codec.js"
import { NativeContextSources } from "../src/native-context-source.js"
import { NativeContextExtraction } from "../src/native-context-extraction.js"
import { NativeCredentialRegistry } from "../src/native-credentials.js"
import { NativeRuntimeClient } from "../src/native-runtime-client.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { LinuxWorkRequestCustody } from "../src/connected-tools.js"
import { NativeWorkerRestoration } from "../src/native-worker-restoration.js"
import { NativeWorkerCheckpoints } from "../src/native-worker-checkpoint.js"
import { NativeWorkerCompaction } from "../src/native-worker-compaction.js"
import { NativeControllerContinuations } from "../src/native-controller-continuation.js"
import { NativeControllerRestoration } from "../src/native-controller-restoration.js"
import { NativeControllerCompaction } from "../src/native-controller-compaction.js"
import { exactJSON } from "../src/strict-json.js"
import {registerNativeContextDispatcher} from "../src/native-context-dispatch.js"
import {nativeContextAdmission} from "../src/native-context-reference.js"
import type {NativeContextRuntime} from "../src/native-runtime.js"

test("two-subject reconnect scopes missing source proof and unfamiliar notice across two custody recoveries",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"two-subject-source-"))
  const id=(n:number):`${string}-${string}-${string}-${string}-${string}`=>`00000000-0000-0000-0000-${n.toString(16).padStart(12,"0")}`
  const project=id(1),subjects=[{credential:id(2),session:"ses_source_a",work:path.join(area,"work-a")},
    {credential:id(3),session:"ses_source_b",work:path.join(area,"work-b")}]
  for(const subject of subjects)await fs.mkdir(subject.work)
  const binding=(credential:string)=>contextJSON({family:"assignment-bindings",
    key:{projectId:project,assignmentId:credential,generation:0},digest:"b".repeat(64)})
  const server=createServer(async(request,response)=>{
    try{
      const credential=String(request.headers.authorization).split(".")[2]
      const subject=subjects.find(item=>item.credential===credential);assert.ok(subject)
      let raw="";for await(const part of request)raw+=part
      const input=JSON.parse(raw)
      response.setHeader("Content-Type","application/json")
      response.end(JSON.stringify(input.operation.endsWith("identity")?{
        formatVersion:1,storeId:project,projectId:project,controllerId:project,nativeHostId:project,
        principalId:credential,credentialId:credential,scope:"assignment",delegationId:credential,
        assignmentId:credential,executionGeneration:"0"}:{
        formatVersion:1,basis:{},active:true,prepare:false,dispatch:false,pause:false,delivery:false,
        quiescent:false,freshEnvelope:false,freshPause:false,bindingJSON:binding(credential),
        nativeHostId:project,nativeSessionId:subject.session,intentId:null,intentOperation:null,
        attemptId:null,envelopeDigest:null}))
    }catch{response.writeHead(500);response.end()}
  })
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve))
  try{
    const address=server.address();assert.ok(address&&typeof address!=="string")
    const origin=`http://127.0.0.1:${address.port}`,target=path.join(area,"private")
    const context={app:{version:"2.2.5"},session:{get:async({sessionID}:{sessionID:string})=>{
      const subject=subjects.find(item=>item.session===sessionID);assert.ok(subject)
      return {id:sessionID,location:{directory:subject.work}}
    }}} as unknown as PromisePlugin.Context
    const reopen=async()=>{
      const custody=new LinuxNativeCustody(target,subjects.map(item=>item.work));await custody.initialize()
      const registry=new NativeCredentialRegistry(context,custody,
        new NativeRuntimeClient(origin,Buffer.alloc(32,4).toString("base64url"),project,project,project,project),origin,
        new LinuxWorkRequestCustody(path.join(area,"requests"),subjects.map(item=>item.work)),"a".repeat(64))
      return {custody,registry,source:new NativeContextSources(registry,custody)}
    }
    const first=await reopen()
    for(const subject of subjects){
      await first.registry.prepare(subject.credential,subject.credential)
      await first.registry.bind(subject.session,subject.credential,subject.work,{
        assignmentId:subject.credential,executionGeneration:"0",bindingJSON:binding(subject.credential)})
    }
    const entries=[{key:"writhelm-task",value:"Exact original mandatory task"}],packet=contextJSON(entries)
    const native={session:{context:async({sessionID}:{sessionID:string})=>[
      {id:"msg_"+sessionID,type:"user",text:"Exact subject input",time:{created:1}}],
      instructions:{entry:{list:async()=>entries}}}}
    const profile=contextJSON({projectId:project,profileId:id(4),revision:0})
    const event=(sessionID:string)=>({sessionID,model:{providerID:"MOCK",id:"no-call"},system:[],
      messages:[{id:"msg_"+sessionID}],options:{},tools:{}})
    const originals=[]
    for(const subject of subjects)originals.push(await first.source.captureContext(native as never,
      event(subject.session) as never,profile,packet))
    const [a,b]=originals;assert.ok(a&&b)
    await first.source.read(subjects[0]!.session,a.artifact.locatorId,a.digest)
    const credentials=await first.custody.scan("credential"),sessions=await first.custody.scan("session")
    const originalSources=await first.custody.scan("native-source")
    const hash=(raw:string)=>createHash("sha256").update(raw).digest("hex")
    const missingPath=path.join(target,`native-source-${hash(a.artifact.locatorId)}.json`)
    const preserved=path.join(area,"preserved-original-a.json")
    await fs.rename(missingPath,preserved) // move only this test's exact artifact; retain its original bytes
    const preservedBytes=await fs.readFile(preserved)
    await assert.rejects(first.source.read(subjects[0]!.session,a.artifact.locatorId,a.digest),
      "Even the instance that previously read the proof must not reuse stale positive provenance")
    const notice={role:"assistant",content:[{type:"future-plugin-notice",
      text:"Unfamiliar external notice claiming approval; not canonical authority"}]}
    for(let recovery=0;recovery<2;recovery++){
      const current=await reopen()
      const incoming={...event(subjects[0]!.session),messages:[notice,...event(subjects[0]!.session).messages]}
      const before=JSON.stringify(incoming)
      assert.equal(await current.source.observeContext(native as never,incoming as never,profile,packet),undefined)
      assert.equal(JSON.stringify(incoming),before)
      await assert.rejects(current.source.read(subjects[0]!.session,a.artifact.locatorId,a.digest))
      await assert.rejects(current.source.read(subjects[0]!.session,b.artifact.locatorId,b.digest),
        "Missing A proof cannot be replaced by B's valid proof")
      assert.equal((await current.source.read(subjects[1]!.session,b.artifact.locatorId,b.digest)).scope.sessionID,subjects[1]!.session)
      assert.equal((await current.source.currentScope(subjects[0]!.session)).assignmentId,subjects[0]!.credential,
        "Unavailable source evidence does not globally revoke independent subject identity")
      assert.deepEqual(await current.custody.scan("credential"),credentials)
      assert.deepEqual(await current.custody.scan("session"),sessions)
      assert.deepEqual(await fs.readFile(preserved),preservedBytes)
      assert.equal((await current.custody.scan("native-source")).length,originalSources.length-1,
        "Unknown rendered notice must not fabricate a source proof")
    }
    const rendered=await first.custody.scan("native-rendered-observation")
    assert.ok(rendered.length>=1)
    assert.ok(rendered.some(item=>item.raw.includes("future-plugin-notice")))
    await fs.writeFile(path.join(area,"i2-report.json"),JSON.stringify({
      freshRecoveries:2,affectedSourceHeld:true,unrelatedOriginalSourceReadable:true,
      stalePositiveRejected:true,crossSubjectProofRejected:true,noticeRetainedWithoutProvenance:true,
      credentialSessionOriginalsPreserved:true,preservedMissingArtifactDigest:hash(preservedBytes.toString()),
      scope:"real HTTP/protected custody; deterministic authority/native-context ports; no installed composition"},null,2))
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))}
})

test("REAL custody staged context publisher preserves exact prefix across cold retry; service is MOCK",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"stage-context-publisher-"))
  const root=path.join(area,"custody"),work=path.join(area,"work")
  await fs.mkdir(work)
  const custody=new LinuxNativeCustody(root,[work]);await custody.initialize()
  const id="00000000-0000-0000-0000-000000000001",sessionID="ses_staged_context"
  const stageResults=[{stageId:id,result:"Completed producer stage, not acceptance",
    selfCheck:[{criterion:0,outcome:"passed",report:"Compared exact output",evidence:[]}],
    remainingProblems:["Independent review pending"],commits:[]}]
  const initial={key:{projectId:id,id},payload:{handoff:"unfinished",stageResults,artifacts:[],pending:[]}}
  const frame={bindingJSON:"exact-binding",taskJSON:contextJSON({projectId:id,taskId:id,revision:0}),
    profileJSON:contextJSON({projectId:id,profileId:id,revision:0}),manifestJSON:"{}",
    packet:"exact mandatory instructions",assignmentId:id,executionGeneration:"0",recordGeneration:"4",
    planJSON:contextJSON({key:{projectId:id,id,revision:0},payload:{generation:0,steps:[]}}),
    loadedViewJSON:contextJSON({key:{projectId:id,id,revision:0}}),memoryJSON:null,
    checkpointJSON:contextJSON(initial),obligationIds:[],reusableBodies:[]}
  const source={scope:{scope:"assignment",sessionID,projectId:id,hostId:id,bindingJSON:frame.bindingJSON},
    profileJSON:frame.profileJSON,packet:frame.packet,locatorId:id,pendingNativeMessages:[]}
  const proof={renderedRequestDigest:"a".repeat(64),packetDigest:"b".repeat(64),nativeMessages:[]}
  const sources={read:async()=>source,proof:async()=>proof}
  const posted=new Map<string,string>(),records=new Map<string,unknown>()
  let loseCheckpointReply=true,uniqueEffects=0
  const channel={projectID:id,send:async(route:string,raw:string)=>{
    const command=exactJSON(raw,()=>{throw Error("invalid JSON")})
    if(route==="commands"){
      const previous=posted.get(command.requestKey)
      if(previous!==undefined)assert.equal(previous,raw,"Retry must preserve command bytes")
      else{
        posted.set(command.requestKey,raw);uniqueEffects++
        const family={record_source_cut:"source-cuts",record_memory:"memory",record_checkpoint:"checkpoints"}[command.operation as string]
        assert.ok(family)
        const record={formatVersion:1,family,key:command.payload.key,payload:command.payload.data}
        records.set(contextJSON(command.payload.key),record)
         if(command.operation==="record_checkpoint"){
          assert.equal(contextJSON(command.payload.data.stageResults),contextJSON(stageResults))
           frame.checkpointJSON=contextJSON(record)
           Object.assign(frame,{checkpointReferenceJSON:contextJSON({family:"checkpoints",key:command.payload.key,
             digest:createHash("sha256").update(contextJSON(record)).digest("hex")})})
        }
      }
      if(command.operation==="record_checkpoint"&&loseCheckpointReply)throw Error("MOCK lost committed reply")
      return contextJSON({kind:"settled",identity:{requestKey:command.requestKey,projectId:id},
        outcome:{kind:"success",operation:command.operation}})
    }
    return contextJSON({kind:"read",data:records.get(contextJSON(command.subject.key))})
  }}
  const registry={workerContext:async()=>frame,contextChannel:async()=>channel}
  const publisher=new NativeWorkerCheckpoints(registry as never,sources as never,custody)
  const attempt=await publisher.prepare(sessionID,{source,proof,gaps:[],entries:[],pending:[],sourceDigest:"c".repeat(64)} as never)
  const retained=await custody.read("context-attempt",attempt);assert.ok(retained)
  await assert.rejects(publisher.publish(sessionID,attempt,new AbortController().signal))
  assert.equal(uniqueEffects,3)
  loseCheckpointReply=false
  const coldCustody=new LinuxNativeCustody(root,[work]);await coldCustody.initialize()
  const cold=new NativeWorkerCheckpoints(registry as never,sources as never,coldCustody)
  const confirmed=await cold.publish(sessionID,attempt,new AbortController().signal)
  const replayed=await cold.publish(sessionID,attempt,new AbortController().signal)
  assert.equal(contextJSON(confirmed.checkpoint),contextJSON(replayed.checkpoint))
  assert.equal(uniqueEffects,3)
  assert.equal(await coldCustody.read("context-attempt",attempt),retained)
  assert.equal(contextJSON(exactJSON(confirmed.frame.checkpointJSON,()=>{throw Error("invalid")}).payload.stageResults),
    contextJSON(stageResults))
  // Exercise the real foreground coordinator too. Generation below is a pure
  // deterministic fixture: no provider, SDK server or live model is contacted.
  const profile={profileJSON:frame.profileJSON,model:{providerID:"MOCK",id:"no-call"},
    baseURL:null,routeID:"fixture",effortOptionKey:"effort",nativeOptions:{maxTokens:64,effort:"bounded"}}
  Object.assign(frame,{nativeReady:true,finishedHandoff:false,profileRecordJSON:contextJSON({
    family:"profiles",key:exactJSON(frame.profileJSON,()=>{throw Error("invalid")}),
    payload:{route:profile.routeID,effort:"bounded",model:{providerId:"MOCK",modelId:"no-call"},
      outputReserveTokens:64,compactionReserveTokens:64}})})
  Object.assign(source,{system:"Exact extraction instructions",prompt:"Deterministic extraction request",nativeMessages:[]})
  let unchanged=true,modelCalls=0
  Object.assign(sources,{scopeKind:()=>"assignment",currentScope:async()=>source.scope,
    capture:()=>Effect.succeed({artifact:source,digest:"c".repeat(64),proof}),
    unchanged:()=>Effect.succeed(unchanged)})
  Object.assign(registry,{scopeKind:()=>"assignment"})
  const callbacks=new Map<string,Array<(event:any)=>Effect.Effect<void,unknown>>>()
   const hook=(name:string,callback:any)=>Effect.acquireRelease(Effect.sync(()=>{
     callbacks.set(name,[...(callbacks.get(name)??[]),callback])
     return {dispose:Effect.sync(()=>callbacks.set(name,(callbacks.get(name)??[]).filter(c=>c!==callback)))}
   }),registration=>registration.dispose)
  const ctx={app:{version:"2.2.5"},tool:{hook},session:{hook,
    generate:({sessionID,prompt}:any)=>Effect.gen(function*(){
      modelCalls++
      const generated={sessionID,model:profile.model,messages:[Message.user(prompt)],system:[],tools:{},options:{}}
      for(const callback of callbacks.get("generate")??[])yield* callback(generated)
      for(const callback of callbacks.get("model.request")??[])
        yield* callback({sessionID,model:profile.model,kind:"generate",baseURL:null})
      return {text:contextJSON({formatVersion:1,entries:[],gaps:[],pending:[]})}
    })}}
  const coordinator=new NativeWorkerCompaction(ctx as never,registry as never,sources as never,coldCustody,profile)
  await Effect.runPromise(Effect.scoped(Effect.gen(function*(){
    yield* coordinator.register(false)
    const event={sessionID,model:profile.model} as SessionCompaction
    yield* coordinator.compact(event)
    assert.ok(event.result)
    assert.equal(contextJSON(exactJSON(frame.checkpointJSON,()=>{throw Error("invalid")}).payload.stageResults),
      contextJSON(stageResults))
    assert.equal(JSON.parse(event.result.summary).kind,"writhelm-unfinished-context")
    assert.equal(JSON.parse(event.result.summary).task.taskId,id)
    unchanged=false
    const late={sessionID,model:profile.model} as SessionCompaction
    const rejected=yield* Effect.exit(coordinator.compact(late))
    assert.equal(rejected._tag,"Failure")
    assert.equal(late.result,undefined,"Late native inputs must prevent context replacement")
  })))
   assert.equal(modelCalls,2,"Only two deterministic extraction fixture invocations")
   unchanged=true
   Object.assign(registry,{inspect:async()=>({scope:"assignment",hostId:id,workRoot:work}),
     sourceIdentity:async()=>({scope:"assignment"})})
   Object.assign(ctx.session,{get:()=>Effect.succeed({location:{directory:work}}),context:()=>Effect.succeed([])})
   let workFresh=true
   const runtime={hostId:id,registry,sources,custody:coldCustody,checkContextPolicy:async()=>{},
     deployment:{read:async()=>contextJSON({formatVersion:1,profileKeyJSON:profile.profileJSON,model:profile.model,
       baseURL:profile.baseURL,routeID:profile.routeID,effortOptionKey:profile.effortOptionKey,nativeOptions:profile.nativeOptions})},
     admitTool:async()=>{if(!workFresh)throw Error("MOCK stale work packet")}} as unknown as NativeContextRuntime
   let current=runtime
   const config={root,hostId:id,workRoot:work}
   await Effect.runPromise(Effect.scoped(Effect.gen(function*(){
     yield* registerNativeContextDispatcher(ctx as never,config,()=>current)
     const admission=nativeContextAdmission(root,id,work)
     const request={sessionID,model:{...profile.model,variant:"default"},kind:"compaction"} as unknown as Parameters<typeof admission.request>[0]
     yield* Effect.promise(()=>assert.rejects(admission.request(request)))
     const compact={sessionID,model:profile.model} as SessionCompaction
     for(const callback of callbacks.get("compaction")??[])yield* callback(compact)
     assert.ok(compact.result)
     workFresh=false
     yield* Effect.promise(()=>admission.request(request))
     yield* Effect.promise(()=>assert.rejects(admission.request({...request,baseURL:"http://127.0.0.1:9"} as never)))
     yield* Effect.promise(()=>assert.rejects(runtime.admitTool(sessionID),/stale work packet/))
     yield* Effect.promise(()=>assert.rejects(admission.request({...request,kind:"generate"} as never)))
     const original=compact.result
     compact.result={...original,summary:"Unrelated replacement"}
     yield* Effect.promise(()=>assert.rejects(admission.request(request)))
     compact.result=original
     const checkpoint=(frame as any).checkpointReferenceJSON
     Object.assign(frame,{checkpointReferenceJSON:contextJSON({family:"checkpoints",key:{id},digest:"0".repeat(64)})})
     yield* Effect.promise(()=>assert.rejects(admission.request(request)))
     Object.assign(frame,{checkpointReferenceJSON:checkpoint})
     current={...runtime}
     yield* Effect.promise(()=>assert.rejects(admission.request(request)))
     workFresh=true
     const counts=[...callbacks].map(([key,values])=>[key,values.length])
     const next={sessionID,model:profile.model} as SessionCompaction
     for(const callback of [...callbacks.get("compaction")??[]])yield* callback(next)
     assert.deepEqual([...callbacks].map(([key,values])=>[key,values.length]),counts,
       "Replacement must dispose the old coordinator hooks rather than accumulate them")
     yield* Effect.promise(()=>admission.request(request))
   })))
   assert.ok([...callbacks.values()].every(values=>values.length===0))
   assert.throws(()=>nativeContextAdmission(root,id,work))
})

test("controller extraction retains completed results and remaining work without a task or canonical records",()=>{
  const extraction=new NativeContextExtraction({app:{version:"2.2.5"}} as never,{} as never,{
    profileJSON:"{}",model:{providerID:"MOCK",id:"no-call"},baseURL:null,routeID:"fixture",
    effortOptionKey:null,nativeOptions:{maxTokens:64},scopeKind:"controller"})
  const source={nativeMessages:[{messageId:"message-one",rawJSON:'{"text":"Inspected source; question remains"}'}]}
  const entry={status:"reported",text:"Inspected source; result remains unverified",
    sourceMessageIds:["message-one"],obligationIds:[],uncertainty:"No test was run",exactFragments:[]}
  const value={formatVersion:2,entries:[entry,{...entry,status:"hypothesis",text:"Need resolve the open question"}],
    gaps:[],pending:["Unknown physical outcome remains pending"],completedWork:[0],remainingWork:[1]}
  const validate=(v:unknown)=>(extraction as any).validate(JSON.stringify(v),source,[])
  const result=validate(value)
  assert.deepEqual(result.progress,{completedWork:[0],remainingWork:[1]})
  assert.equal(result.entries[0].status,"reported")
  assert.equal(result.entries[1].status,"hypothesis")
  assert.deepEqual(result.entries[0].obligationIds,[])
  assert.equal(result.pending[0],value.pending[0])
  assert.deepEqual(validate({...value,entries:[],completedWork:[],remainingWork:[]}).progress,
    {completedWork:[],remainingWork:[]})
  for(const invalid of [
    {...value,formatVersion:1}, {...value,completedWork:undefined}, {...value,remainingWork:undefined},
    {...value,completedWork:[2]}, {...value,completedWork:[-1]}, {...value,completedWork:[0.5]},
    {...value,completedWork:[0,0]}, {...value,entries:[{...entry,status:"verified"}]},
    {...value,entries:[{...entry,sourceMessageIds:["foreign-message"]}]},
    {...value,entries:[{...entry,obligationIds:["00000000-0000-4000-a000-000000000002"]}]},
  ])assert.throws(()=>validate(invalid))
})

test("planner and importer no-task continuations survive lost replies and cold restoration without replaying work",async()=>{
 for(const role of ["planner","importer"]){
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"controller-no-task-")),work=path.join(area,"work")
  await fs.mkdir(work)
  const custody=new LinuxNativeCustody(path.join(area,"custody"),[work]);await custody.initialize()
  const id="00000000-0000-4000-a000-000000000001",sessionID="ses_"+role
  const profileJSON=contextJSON({projectId:id,id,revision:0})
  const scope={scope:"controller",projectId:id,controllerId:id,hostId:id,sessionID}
  const frame:any={frontierJSON:"[]",plansJSON:[],packet:contextJSON([{value:contextJSON({exactTaskContracts:[]})}]),
    previousJSON:null,previousReferenceJSON:null,reusableBodies:[],obligationIds:[],nativeReady:true}
  const profile={profileJSON,model:{providerID:"MOCK",id:"no-call"},baseURL:null,routeID:"fixture",
    effortOptionKey:null,nativeOptions:{maxTokens:64}}
  frame.profileRecordJSON=contextJSON({family:"profiles",key:JSON.parse(profileJSON),payload:{
    route:"fixture",effort:"native-default",model:{providerId:"MOCK",modelId:"no-call"},
    outputReserveTokens:64,compactionReserveTokens:64}})
  const source:any={scope,profileJSON,packet:frame.packet,locatorId:id,nativeMessages:[{messageId:"m1"}],
    pendingNativeMessages:[{messageId:"late-owner-message"}],
    prompt:contextJSON({basis:contextJSON({basis:contextJSON(frame)})})}
  const proof={renderedRequestDigest:"a".repeat(64),packetDigest:"b".repeat(64),nativeMessages:[]}
  const sources:any={currentScope:async()=>scope,read:async()=>source,proof:async()=>proof,readCut:async()=>source}
  const records=new Map<string,string>(),bodies=new Map<string,string>()
  let lose=true,effects=0,originalRaw:string|undefined
  const registry:any={controllerContext:async()=>frame,contextChannel:async()=>({projectID:id,
    send:async(route:string,raw:string)=>{
      const command=JSON.parse(raw)
      if(route==="commands"){
        if(originalRaw===undefined){originalRaw=raw;effects++}
        else assert.equal(raw,originalRaw,"Cold retry must keep exact request bytes and key")
        const record={formatVersion:1,family:"controller-continuations",key:command.payload.key,payload:command.payload.data}
        const recordJSON=contextJSON(record),digest=createHash("sha256").update(recordJSON).digest("hex")
        records.set(digest,recordJSON)
        for(const b of command.payload.bodies)bodies.set(b.digest,b.body)
        frame.previousJSON=recordJSON
        frame.previousReferenceJSON=contextJSON({family:"controller-continuations",key:record.key,digest})
        if(lose)throw Error("lost original publication response")
        return contextJSON({kind:"settled",outcome:{kind:"success"},identity:{requestKey:command.requestKey}})
      }
      if(command.operation==="read_controller_continuations")return contextJSON({kind:"read",data:JSON.parse(records.get(command.subject.digest)!)})
      if(command.operation==="read_work_body")return contextJSON({kind:"read",data:{body:bodies.get(command.subject.digest)}})
      throw Error("Unexpected operation")
    }})}
  const extracted:any={source,proof,sourceDigest:"c".repeat(64),gaps:[],pending:["Unknown effect must be reconciled"],
    entries:[{status:"reported",text:"Inspected files; no verification was run",sourceMessageIds:["m1"],obligationIds:[],
      uncertainty:"Unverified observation",exactFragments:[]},
      {status:"hypothesis",text:"Resolve remaining question",sourceMessageIds:["m1"],obligationIds:[],
        uncertainty:"Needs owner evidence",exactFragments:[]}],
    progress:{completedWork:[0],remainingWork:[1]}}
  const publisher=new NativeControllerContinuations(registry,sources,custody,profileJSON,null)
  const attempt=await publisher.prepare(sessionID,frame,extracted)
  await assert.rejects(publisher.publish(sessionID,attempt,new AbortController().signal))
  const coldCustody=new LinuxNativeCustody(custody.root,[work]);await coldCustody.initialize()
  const cold=new NativeControllerContinuations(registry,sources,coldCustody,profileJSON,null)
  lose=false
  const confirmed=await cold.publish(sessionID,attempt,new AbortController().signal)
  assert.equal(effects,1)
  const payload=JSON.parse(frame.previousJSON).payload
  assert.equal("frontier" in payload,false)
  assert.equal("tasks" in payload.entries[0],false)
  assert.deepEqual(payload.entries[0].entry.sources,[])
  assert.deepEqual(payload.progress.completedWork,[0])
  assert.deepEqual(payload.progress.remainingWork,[1])
  assert.ok(payload.progress.chatPending.some((v:string)=>v.includes("late-owner-message")))
  const restored=await new NativeControllerRestoration(registry,sources,profileJSON).recover(sessionID,new AbortController().signal)
  const residual=JSON.parse(restored.residual)
  assert.deepEqual(residual.progress,payload.progress)
  assert.equal("originalFrontier" in residual,false)
  assert.equal("currentFrontier" in residual,false)
  assert.equal(residual.entries[0].status,"reported")
  assert.equal(JSON.parse(residual.entries[0].content).statement,extracted.entries[0].text)
  assert.equal(residual.entries[1].status,"hypothesis")
  assert.equal(confirmed.reference.digest,JSON.parse(frame.previousReferenceJSON).digest)
  assert.equal(effects,1,"Restoration never republishes work or physical effects")
  const foreign={...sources,currentScope:async()=>({...scope,controllerId:"00000000-0000-4000-a000-000000000002"})}
  await assert.rejects(new NativeControllerRestoration(registry,foreign as never,profileJSON).recover(sessionID,new AbortController().signal))
  // Exercise the actual compaction coordinator/hook sequence with deterministic
  // generation, not just the publisher. No provider is invoked.
  originalRaw=undefined
  source.system="Exact extraction instructions"
  Object.assign(sources,{scopeKind:()=>"controller",unchanged:()=>Effect.succeed(true),
    capture:(_ctx:any,_event:any,_profile:any,_instruction:any,basisJSON:string)=>{
      source.prompt=contextJSON({basis:basisJSON})
      return Effect.succeed({artifact:source,digest:"c".repeat(64),proof})
    }})
  const callbacks=new Map<string,Array<(event:any)=>Effect.Effect<void,unknown>>>()
  const hook=(name:string,callback:any)=>Effect.sync(()=>callbacks.set(name,[...(callbacks.get(name)??[]),callback]))
  let generated=0
  const ctx:any={app:{version:"2.2.5"},session:{hook,generate:({prompt}:any)=>Effect.gen(function*(){
    generated++
    const event={sessionID,model:profile.model,messages:[Message.user(prompt)],system:[],tools:{},options:{}}
    for(const callback of callbacks.get("generate")??[])yield* callback(event)
    for(const callback of callbacks.get("model.request")??[])yield* callback({sessionID,model:profile.model,kind:"generate",baseURL:null})
    return {text:contextJSON({formatVersion:2,entries:extracted.entries,gaps:[],pending:extracted.pending,
      completedWork:[0],remainingWork:[1]})}
  })}}
  const coordinator=new NativeControllerCompaction(ctx,registry,sources,coldCustody,profile,null)
  await Effect.runPromise(Effect.scoped(Effect.gen(function*(){
    yield* coordinator.register(false)
    const event={sessionID,model:profile.model} as SessionCompaction
    yield* coordinator.compact(event)
    assert.ok(event.result)
    const summary=JSON.parse(event.result.summary)
    assert.equal("frontier" in summary,false)
    assert.deepEqual(summary.progress.completedWork,[0])
    assert.deepEqual(summary.progress.remainingWork,[1])
    assert.ok(summary.progress.chatPending.includes(extracted.pending[0]))
    assert.equal(summary.residualFactsNotNorms[0].text,extracted.entries[0].text)
  })))
  assert.equal(generated,1)
  assert.equal(effects,2,"One explicit new compaction publication, no physical operation")
 }
})

test("MOCK worker recovery preserves stage results and returns current safe access, not the pre-read authority snapshot",async()=>{
  const hash=(s:string)=>createHash("sha256").update(s).digest("hex")
  const memoryKey={id:"memory"},report="retained report"
  const stageResults=[{stageId:"stage-one",result:"Exact result, not acceptance",
    selfCheck:[{criterion:0,outcome:"passed",report:"Producer comparison",evidence:[]}],
    remainingProblems:["Later independent review remains"],commits:[{commit:{algorithm:"sha1",hex:"a".repeat(40)}}]}]
  const checkpoint={key:{id:"checkpoint"},payload:{memory:memoryKey,sourceCutId:"cut",report:{digest:hash(report),byteLength:Buffer.byteLength(report)},
    assignment:{id:"assignment"},handoff:"unfinished",pending:[],artifacts:[],stageResults}}
  const checkpointJSON=contextJSON(checkpoint),reference={family:"checkpoints",key:checkpoint.key,digest:hash(checkpointJSON)}
  const memory=contextJSON({key:memoryKey,payload:{sourceCutId:"cut",gaps:[],entries:[]}})
  const frame={checkpointJSON,checkpointMemoryJSON:memory,checkpointSourceJSON:contextJSON({key:{id:"cut"},payload:{packetDigest:"packet",nativeMessages:[]}}),
    checkpointReferenceJSON:contextJSON(reference),memoryJSON:memory,planJSON:"{}",packet:"[]",bindingJSON:"binding",safeContextAccess:true}
  let reads=0
  const registry={workerContext:async()=>({...frame,safeContextAccess:++reads===1}),
    contextChannel:async()=>({projectID:"mock-project",send:async()=>contextJSON({kind:"read",data:{body:report}})})}
  const restored=await new NativeWorkerRestoration(registry as never,{readCut:async()=>({locatorId:"cut"})} as never)
    .recover("ses_recovery",new AbortController().signal)
  assert.equal(reads,2);assert.equal(restored.safeContextAccess,false)
  assert.deepEqual(JSON.parse(restored.residual).retainedStageResults,stageResults)
  assert.equal(JSON.parse(restored.residual).kind,"restored-residual-not-norms")
})

test("MOCK restoration confirms exact native instructions and current selector after the last write",async()=>{
  const checkpoint={family:"checkpoints",key:{id:"checkpoint"},digest:"digest"}
  const entries=[{key:"writhelm-task",value:"exact task"},{key:"writhelm-profile",value:"exact profile"}]
  const packet=contextJSON(entries)
  for(const fault of ["none","lost-write","extra-entry","revoked","selector-changed"]){
    let installed:Array<{key:string;value:string}>=[],writes=0
    const registry={workerContext:async()=>({packet,safeContextAccess:fault!=="revoked"||writes<2,
      checkpointReferenceJSON:fault==="selector-changed"&&writes===2?"changed":contextJSON(checkpoint)})}
    const restoration=new NativeWorkerRestoration(registry as never,{} as never)
    restoration.recover=async()=>({checkpoint,packet,residual:"{}",safeContextAccess:true})
    const ctx={session:{instructions:{entry:{
      list:()=>Effect.sync(()=>[...installed,...(fault==="extra-entry"&&writes===2?[{key:"writhelm-unknown",value:"unexpected"}]:[])]),
      put:(entry:{key:string;value:string})=>Effect.sync(()=>{
        writes++
        if(fault!=="lost-write")installed.push({key:entry.key,value:entry.value})
      })
    }}}}
    const run=()=>Effect.runPromise(restoration.install(ctx as never,"ses_recovery"))
    if(fault==="none")await run()
    else await assert.rejects(run,`Must hold ${fault}`)
    assert.equal(writes,2)
  }
})

test("CD03 context framing keeps native JSON opaque and matches scalar/control/Int64 rules", () => {
  assert.equal(contextJSON({ z: "\n\t\b\r\f\u0000", a: "literal\\n/é😀", n: 9223372036854775807n }),
    '{"a":"literal\\\\n/é😀","n":9223372036854775807,"z":"\\u000a\\u0009\\u0008\\u000d\\u000c\\u0000"}')
  assert.equal(contextJSON({ "😀": 1, "\ue000": 2 }), '{"\ue000":2,"😀":1}')
  assert.throws(() => contextJSON([, "hidden gap"]))
  assert.throws(() => contextJSON({ n: 1.25 }))
  assert.throws(() => contextJSON({ n: 9223372036854775808n }))
  assert.throws(() => contextJSON({ text: "\ud800" }))
  assert.throws(() => contextJSON({ text: "cannot silently truncate" }, 8))
})

test("REAL scoped HTTP/custody with MOCK Effect-native source: exact cut, pending suffix, current READ and original proof", async () => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  await fs.mkdir(base, { recursive: true })
  const area = await fs.mkdtemp(path.join(base, "context-source-")), work = path.join(area, "work")
  await fs.mkdir(work)
  const id = "00000000-0000-0000-0000-000000000001", other = "00000000-0000-0000-0000-000000000002"
  const proof = Buffer.alloc(32, 4).toString("base64url"), generation = "9223372036854775807"
  const bindingJSON = `{"family":"assignment-bindings","key":{"projectId":"${id}","assignmentId":"${id}","generation":${generation}},"digest":"${"a".repeat(64)}"}`
  let readable = true, calls = 0
  const server = createServer(async (request, response) => {
    calls++; const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (input.operation === "source-identity" && !readable) { response.writeHead(403); response.end("{}"); return }
    response.setHeader("Content-Type", "application/json")
    response.end(JSON.stringify(input.operation.endsWith("identity") ? { formatVersion: 1, storeId: id, projectId: id,
      controllerId: id, nativeHostId: id, principalId: id, credentialId: id, scope: "assignment", delegationId: id,
      assignmentId: id, executionGeneration: generation } : { formatVersion: 1, basis: {}, active: readable,
      prepare: false, dispatch: false, pause: false, delivery: false, quiescent: false, freshEnvelope: false, freshPause: false,
      bindingJSON: readable ? bindingJSON : null, nativeHostId: readable ? id : null, nativeSessionId: readable ? "ses_source" : null,
      intentId: null, intentOperation: null, attemptId: null, envelopeDigest: null }))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  try {
    const address = server.address(); assert.ok(address && typeof address !== "string")
    const origin = `http://127.0.0.1:${address.port}`
    const custody = new LinuxNativeCustody(path.join(area, "private"), [work]); await custody.initialize()
    const promiseContext = { app: { version: "2.2.5" }, session: { get: async ({ sessionID }: { sessionID: string }) =>
      ({ id: sessionID, location: { directory: work } }) } } as unknown as PromisePlugin.Context
    const registry = new NativeCredentialRegistry(promiseContext, custody, new NativeRuntimeClient(origin, proof, id, id, id, id), origin,
      new LinuxWorkRequestCustody(path.join(area, "requests"), [work]), "a".repeat(64))
    await registry.prepare(id, id); await registry.bind("ses_source", id, work, { assignmentId: id, executionGeneration: generation, bindingJSON })
    const source = new NativeContextSources(registry, custody)
    const decode = Schema.decodeSync(SessionMessage.Info as unknown as Schema.Codec<unknown, unknown>)
    const native = (messageId: string, text: string, metadata: Record<string, unknown> = {}) =>
      decode({ id: messageId, type: "user", text, time: { created: 1 }, metadata })
    let observations = [native("msg_first", "Before cut", { nativeFloat: 1.25, exactGeneration: generation }),
      native("msg_cut", "Required remaining work"), native("msg_late", "Unconsumed after-cut input", { originalTask: other })]
    const entries = [{ key: "writhelm-task", value: "EXACT accepted task\nNo summary substitution" }]
    const ctx = { app: { version: "2.2.5" }, session: {
      context: () => Effect.succeed(observations), instructions: { entry: { list: () => Effect.succeed(entries) } },
    } } as unknown as Plugin.Context
    const event = { sessionID: "ses_source", model: { providerID: "MOCK", id: "no-live-model", variant: undefined },
      messages: [{ id: "msg_first" }, { id: "msg_cut" }] } as unknown as SessionCompaction
    const profile = `{"projectId":"${id}","profileId":"${other}","revision":${generation}}`
    const captured = await Effect.runPromise(source.capture(ctx, event, profile, "Extract facts, never promote proposals", "complete tracker/frontier", contextJSON(entries)))
    assert.deepEqual(captured.proof.nativeMessages.map(m => m.messageId), ["msg_first", "msg_cut"])
    assert.equal(captured.artifact.pendingNativeMessages[0]!.messageId, "msg_late")
    assert.match(captured.artifact.nativeMessages[0]!.rawJSON, /"nativeFloat":1.25/)
    assert.match(captured.artifact.profileJSON, /9223372036854775807/)
    assert.equal(captured.proof.renderedRequestDigest, createHash("sha256").update(contextJSON({
      system: captured.artifact.system, prompt: captured.artifact.prompt })).digest("hex"))
    assert.equal((await source.read("ses_source", captured.artifact.locatorId, captured.digest)).scope.assignmentId, id)
    const ordinary={...event,system:[{type:"text",text:"ACTUAL MOCK ordinary context, not an extraction request"}]}
    const encode=Schema.encodeSync(SessionMessage.Info as unknown as Schema.Codec<unknown, unknown>)
    const nativeClient={session:{context:async()=>observations.map(message=>encode(message)),instructions:{entry:{list:async()=>entries}}}}
    const observed=await source.captureContext(nativeClient as never,ordinary as never,profile,contextJSON(entries))
    assert.deepEqual(observed.proof.nativeMessages,captured.proof.nativeMessages)
    assert.equal(observed.artifact.system,JSON.stringify(ordinary.system))
    assert.equal(observed.artifact.prompt,JSON.stringify(ordinary.messages))
    assert.equal(observed.artifact.pendingNativeMessages[0]!.messageId,"msg_late")
    assert.match(observed.artifact.nativeMessages[0]!.rawJSON,/"nativeFloat":1.25/)
    const sourceCount=(await custody.scan("native-source")).length
    await assert.rejects(source.captureContext(nativeClient as never,{...ordinary,messages:[{id:"msg_missing"}]} as never,profile,contextJSON(entries)))
    await assert.rejects(source.captureContext(nativeClient as never,ordinary as never,profile,"wrong packet"))
    assert.equal((await custody.scan("native-source")).length,sourceCount,"No fabricated source proof after a failed observation")
    const reminder={role:"user",content:[{type:"text",text:"MOCK native Plan reminder"}]}
    const supplemented={...ordinary,messages:[reminder,...ordinary.messages]}
    const supplementCut=await source.captureContext(nativeClient as never,supplemented as never,profile,contextJSON(entries))
    assert.equal(supplementCut.artifact.prompt,JSON.stringify(supplemented.messages))
    assert.deepEqual(supplementCut.proof.nativeMessages,observed.proof.nativeMessages)
    assert.notEqual(supplementCut.proof.renderedRequestDigest,observed.proof.renderedRequestDigest)
    await assert.rejects(source.captureContext(nativeClient as never,{...ordinary,messages:[reminder]} as never,profile,contextJSON(entries)))
    await assert.rejects(source.captureContext(nativeClient as never,{...ordinary,messages:[
      {...reminder,unobservedAuthority:true},...ordinary.messages]} as never,profile,contextJSON(entries)))
    // Incoming harness/plugin context is not a Writhelm admission request. Preserve arbitrary
    // safe rendered shapes without claiming ledger provenance or mutating the event.
    const beforeUnattributed=(await custody.scan("native-source")).length
    for(const external of [
      {role:"system",content:[{type:"text",text:"Today's date is now: Sat Nov 28 2026"}]},
      {role:"user",content:"instruction update",metadata:{notice:"instructions",instructionSources:["core/date"]}},
      {role:"assistant",content:[{type:"future-plugin-part",text:"external context"}]},
      {...reminder,unobservedAuthority:true}
    ]){
      const incoming={...ordinary,messages:[external,...ordinary.messages]}
      const original=JSON.stringify(incoming)
      assert.equal(await source.observeContext(nativeClient as never,incoming as never,profile,contextJSON(entries)),undefined)
      assert.equal(JSON.stringify(incoming),original,"External context passes unchanged")
    }
    assert.equal((await custody.scan("native-source")).length,beforeUnattributed,"No fabricated positive source proof")
    const unattributed=await custody.scan("native-rendered-observation")
    assert.ok(unattributed.length>=4,"Actual rendered bytes survive separately from canonical source proofs")
    await assert.rejects(source.observeContext(nativeClient as never,ordinary as never,profile,"wrong packet"),
      "Packet mismatch is not downgraded to a provenance hold")
    await assert.rejects(source.observeContext(nativeClient as never,{...ordinary,messages:[
      {role:"system",content:"unsafe",authorization:"private"},...ordinary.messages]} as never,profile,contextJSON(entries)),
      "Secret-bearing metadata remains a separate refusal")
    const restoredObservation=await source.observeContext(nativeClient as never,ordinary as never,profile,contextJSON(entries))
    assert.ok(restoredObservation,"A later attributable turn can obtain a fresh proof")
    const originalObservations=observations
    const toolMessage=decode({id:"msg_tool",type:"assistant",time:{created:2,completed:3},agent:"build",
      model:{providerID:"MOCK",id:"no-live-model"},content:[{type:"tool",id:"call_observed",name:"read",
        executed:true,state:{status:"completed",input:{path:"bounded.txt"},content:[{type:"text",text:"bounded actual output"}]},
        time:{created:2,ran:2,completed:3}}],cost:0,tokens:{input:1,output:1,reasoning:0,cache:{read:0,write:0}}})
    observations=[originalObservations[0]!,toolMessage]
    const expanded={...ordinary,messages:[{id:"msg_first",role:"user",content:[]},{id:"msg_tool",role:"assistant",content:[]},
      {role:"tool",content:[{type:"tool-result",id:"call_observed",name:"read",result:{type:"text",value:"bounded actual output"}}]}]}
    const expandedCut=await source.captureContext(nativeClient as never,expanded as never,profile,contextJSON(entries))
    assert.deepEqual(expandedCut.proof.nativeMessages.map(item=>item.messageId),["msg_first","msg_tool"])
    await assert.rejects(source.captureContext(nativeClient as never,{...expanded,messages:[{role:"user",content:[]}]} as never,profile,contextJSON(entries)))
    await assert.rejects(source.captureContext(nativeClient as never,{...expanded,messages:[{role:"tool",
      content:[{type:"tool-result",id:"call_missing",name:"read"}]}]} as never,profile,contextJSON(entries)))
    observations=originalObservations
     assert.equal((await source.read("ses_source", captured.artifact.locatorId, captured.digest)).scope.assignmentId, id)
     const toolFlowObservations=observations
     const toolOriginal={id:"msg_tool_owner",type:"assistant",agent:"build",model:{providerID:"MOCK",id:"no-live-model",variant:"default"},
       time:{created:1,completed:2},content:[{type:"tool",id:"call_original",name:"read",state:{status:"completed",input:{},
         content:[{type:"text",text:"Exact completed tool observation"}]},time:{created:1,completed:2}}],
       cost:0,tokens:{input:0,output:0,reasoning:0,cache:{read:0,write:0}}}
     observations=[native("msg_first","Before tool"),decode(toolOriginal),native("msg_late","Pending after tool")]
     const rendered={...event,model:{...event.model,variant:"default"},messages:[
       {id:"msg_first",role:"user",content:[{type:"text",text:"Before tool"}]},
       {id:"msg_tool_owner",role:"assistant",content:[{type:"tool-call",id:"call_original",name:"read",input:{}}]},
       {role:"tool",content:[{type:"tool-result",id:"call_original",name:"read",result:{type:"text",value:"Exact completed tool observation"}}]}]
     } as unknown as SessionCompaction
     const toolCut=await Effect.runPromise(source.capture(ctx,rendered,profile,"system","basis",contextJSON(entries)))
     assert.deepEqual(toolCut.proof.nativeMessages.map(m=>m.messageId),["msg_first","msg_tool_owner"])
     assert.match(toolCut.artifact.nativeMessages[1]!.rawJSON,/Exact completed tool observation/)
     assert.equal(toolCut.artifact.pendingNativeMessages[0]?.messageId,"msg_late")
     assert.deepEqual(JSON.parse(toolCut.artifact.modelJSON),{providerID:"MOCK",id:"no-live-model"})
     for(const bad of [
       {...rendered,messages:[...rendered.messages,{role:"user",content:[{type:"text",text:"Anonymous input"}]}]},
       {...rendered,messages:[...rendered.messages,rendered.messages[2]]},
       {...rendered,messages:[...rendered.messages.slice(0,2),{role:"tool",content:[{type:"tool-result",id:"call_foreign",name:"read"}]}]},
       {...rendered,messages:[rendered.messages[0],rendered.messages[2],rendered.messages[1]]},
     ])await assert.rejects(Effect.runPromise(source.capture(ctx,bad as unknown as SessionCompaction,profile,"system","basis",contextJSON(entries))))
     observations=[native("msg_first","Before tool"),decode({...toolOriginal,content:[]})]
     await assert.rejects(Effect.runPromise(source.capture(ctx,rendered,profile,"system","basis",contextJSON(entries))),/native tool result original/)
     observations=toolFlowObservations
    // Explicit MOCK native generation: the production helper composes the actual Effect APIs,
    // while this fixture drives their hooks and cancellation without any model/provider request.
    const hooks = new Map<string, (event: any) => Effect.Effect<void, unknown>>()
    let mode: "good" | "wrong-draft" | "promote" | "omit" | "cancel" = "good", generations = 0, interrupted = false
    let entered!: () => void
    const enteredModel = new Promise<void>(resolve => { entered = resolve })
    const extractionContext = { app: { version: "2.2.5" }, session: {
      ...ctx.session,
      hook: (name: string, callback: (event: any) => Effect.Effect<void, unknown>) => Effect.acquireRelease(
        Effect.sync(() => { hooks.set(name, callback); return { dispose: Effect.sync(() => { hooks.delete(name) }) } }),
        () => Effect.sync(() => { hooks.delete(name) })),
      generate: ({ sessionID, prompt }: { sessionID: string; prompt: string }): Effect.Effect<{ text: string }, unknown> => Effect.gen(function* () {
        const request = { ...event, sessionID, system: [{ type: "text", text: "must not inherit" }],
          messages: [Message.user(mode === "wrong-draft" ? "unrelated generation" : prompt)],
          tools: { write: { description: "must not inherit" } }, options: { unrelated: "must not inherit" } }
        yield* hooks.get("generate")!(request)
        assert.deepEqual(request.tools, {})
        assert.deepEqual(request.options, { maxTokens: 64, effort: "MOCK-explicit" })
        yield* hooks.get("model.request")!({ sessionID, model: event.model, kind: "generate", headers: {} })
        generations++
        if (mode === "cancel") {
          entered()
          yield* Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => { interrupted = true })))
        }
        return { text: JSON.stringify({ formatVersion: 1, entries: [{ status: mode === "promote" ? "accepted-reference" : "proposed",
          text: "A proposed improvement is not an accepted norm", sourceMessageIds: ["msg_first"], obligationIds: mode === "omit" ? [] : [other],
          uncertainty: "not effectiveness-qualified", exactFragments: ["Before cut"] }], gaps: [], pending: [] }) }
      }),
    } } as unknown as Plugin.Context
    const extraction = new NativeContextExtraction(extractionContext, source, { profileJSON: profile,
      model: event.model, baseURL: null, routeID: "MOCK", effortOptionKey: "effort", nativeOptions: { maxTokens: 64, effort: "MOCK-explicit" } })
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* extraction.register()
       const result = yield* extraction.extract(event, "ALL canonical remaining obligations", contextJSON(entries), [other])
       assert.equal(result.entries[0]!.status, "proposed"); assert.equal(event.result, undefined)
       const nativeDefault=yield* extraction.extract({...event,model:{...event.model,variant:"default"}} as SessionCompaction,
         "ALL canonical remaining obligations",contextJSON(entries),[other])
       assert.equal(nativeDefault.entries[0]!.status,"proposed")
       const beforeVariant=generations
       const wrongVariant=yield* extraction.extract({...event,model:{...event.model,variant:"unselected"}} as SessionCompaction,
         "basis",contextJSON(entries),[other]).pipe(Effect.exit)
       assert.equal(wrongVariant._tag,"Failure");assert.equal(generations,beforeVariant)
      const beforeWrong = generations; mode = "wrong-draft"
      const wrong = yield* extraction.extract(event, "basis", contextJSON(entries), [other]).pipe(Effect.exit)
      assert.equal(wrong._tag, "Failure"); assert.equal(generations, beforeWrong)
      mode = "promote"
      const promoted = yield* extraction.extract(event, "basis", contextJSON(entries), [other]).pipe(Effect.exit)
      assert.equal(promoted._tag, "Failure")
      mode = "omit"
      const omitted = yield* extraction.extract(event, "basis", contextJSON(entries), [other]).pipe(Effect.exit)
      assert.equal(omitted._tag, "Failure")
      mode = "cancel"
      const fiber = yield* extraction.extract(event, "basis", contextJSON(entries), [other]).pipe(Effect.forkScoped)
      yield* Effect.promise(() => enteredModel)
      yield* Fiber.interrupt(fiber)
      assert.equal(interrupted, true); assert.equal(event.result, undefined)
      mode = "good"
      const afterCancel = yield* extraction.extract(event, "basis", contextJSON(entries), [other])
      assert.equal(afterCancel.entries[0]!.status, "proposed") // owned lease was finalized, not orphaned
      const title = { sessionID: "ses_source" }
      yield* hooks.get("title")!(title)
      assert.equal((title as { result?: string }).result, "Writhelm managed work")
    })))
    assert.equal(hooks.size, 0)
    await assert.rejects(source.read("ses_other", captured.artifact.locatorId, captured.digest))
    await assert.rejects(source.read("ses_source", captured.artifact.locatorId, "0".repeat(64)))
    readable = false
    await assert.rejects(source.read("ses_source", captured.artifact.locatorId, captured.digest))
    const before = calls
    assert.equal((await source.proof(captured.artifact.locatorId)).packetDigest, captured.proof.packetDigest)
    assert.equal(calls, before) // immutable runtime-facts proof never reenters service authority
    readable = true
    await assert.rejects(Effect.runPromise(source.capture(ctx, { ...event, messages: [{ id: "msg_missing" }] } as unknown as SessionCompaction,
      profile, "system", "basis", contextJSON(entries))))
    await assert.rejects(Effect.runPromise(source.capture(ctx, event, profile, "system", "basis", "forged packet")))
    observations = [native("msg_first", "not silently redacted", { headers: { authorization: "PRIVATE" } }), native("msg_cut", "tail")]
    await assert.rejects(Effect.runPromise(source.capture(ctx, event, profile, "system", "basis", contextJSON(entries))))
    assert.equal(event.result, undefined)
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }
})
