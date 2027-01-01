// SPDX-License-Identifier: AGPL-3.0-only
// Hook-only fixture: no service, provider, model call or installed-host qualification.
import test from "node:test"
import assert from "node:assert/strict"
import { Deferred,Effect,Fiber } from "effect"
import { Message } from "@opencode/ai/effect"
import type { Plugin } from "@opencode/plugin/effect"
import { NativeContextExtraction } from "../src/native-context-extraction.js"
import type { NativeContextSources } from "../src/native-context-source.js"
import { registerNativeContextDispatcher } from "../src/native-context-dispatch.js"
import { nativeContextAdmission } from "../src/native-context-reference.js"
import type { RuntimeReference } from "../src/native-runtime.js"
import contextServer from "../src/context-server.js"
import {registerAutomaticControllerContext} from "../src/context-server.js"
import * as fs from "node:fs/promises"
import path from "node:path"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {contextJSON} from "../src/native-context-codec.js"
import {NativeControllerRestoration} from "../src/native-controller-restoration.js"
import {nativeTestRoot} from "./native-test-root.js"

test("session-scoped extraction ignores another profile but rejects its own uncorrelated generation",async()=>{
  const hooks=new Map<string,Array<(event:any)=>Effect.Effect<any,any,any>>>()
  const ctx={app:{version:"2.2.5"},session:{hook:(name:string,callback:any)=>Effect.sync(()=>{
    hooks.set(name,[...(hooks.get(name)??[]),callback])
  })}} as unknown as Plugin.Context
  const sources={scopeKind:()=>"assignment"} as unknown as NativeContextSources
  const profile={profileJSON:'{"profile":"fixture"}',model:{providerID:"MOCK",id:"no-call"},baseURL:null,
    nativeOptions:{maxTokens:64,effort:"bounded"},routeID:"fixture",effortOptionKey:"effort"}
  const first=new NativeContextExtraction(ctx,sources,profile,id=>id==="ses_first")
  const second=new NativeContextExtraction(ctx,sources,{...profile,model:{...profile.model,id:"another-no-call"}},id=>id==="ses_second")
  await Effect.runPromise(Effect.scoped(Effect.gen(function*(){
    yield* first.register();yield* second.register()
    const foreign={sessionID:"ses_other",model:profile.model}
    for(const callback of hooks.get("generate")!)yield* callback(foreign) as Effect.Effect<void,unknown>
    const callbacks=hooks.get("generate")!
    const own=yield* Effect.exit(callbacks[0]!({sessionID:"ses_first",model:profile.model}) as Effect.Effect<void,unknown>)
    assert.equal(own._tag,"Failure")
    yield* callbacks[1]!({sessionID:"ses_first",model:profile.model}) as Effect.Effect<void,unknown>
    const title={sessionID:"ses_other",result:undefined}
    for(const callback of hooks.get("title")!)yield* callback(title) as Effect.Effect<void,unknown>
    assert.equal(title.result,undefined)
  })))
})

test("Effect companion refuses absent protected bootstrap without constructing any generation",async()=>{
  const old=process.env.WRITHELM_PRIMARY_ROOT;delete process.env.WRITHELM_PRIMARY_ROOT
  try{
    const outcome=await Effect.runPromise(Effect.scoped(contextServer.effect({app:{version:"2.2.5"}} as Plugin.Context)).pipe(Effect.exit))
    assert.equal(outcome._tag,"Failure")
  }finally{if(old!==undefined)process.env.WRITHELM_PRIMARY_ROOT=old}
})

test("host Effect interruption retires the extraction lease; no auxiliary admission survives cancellation",async()=>{
  const callbacks=new Map<string,(event:any)=>Effect.Effect<void,unknown>>()
  const profile={profileJSON:'{"profile":"fixture"}',model:{providerID:"MOCK",id:"no-call"},baseURL:null,
    nativeOptions:{maxTokens:64,effort:"bounded"},routeID:"fixture",effortOptionKey:"effort"}
  const source={scope:{scope:"assignment"},system:"MOCK exact system",prompt:"MOCK extraction draft"}
  const sources={scopeKind:()=>"assignment",currentScope:async()=>source.scope,capture:()=>Effect.succeed({artifact:source})} as unknown as NativeContextSources
  await Effect.runPromise(Effect.scoped(Effect.gen(function*(){
    const entered=yield* Deferred.make<void>()
    let captured:any
    const ctx={app:{version:"2.2.5"},session:{hook:(name:string,callback:any)=>Effect.sync(()=>{callbacks.set(name,callback)}),
      generate:({sessionID,prompt}:any)=>Effect.gen(function*(){
        captured={sessionID,model:profile.model,messages:[Message.user(prompt)],system:[],options:{inherited:true},tools:{shell:{}}}
        yield* callbacks.get("generate")!(captured)
        yield* callbacks.get("model.request")!({sessionID,model:profile.model,kind:"generate",headers:{}})
        yield* Deferred.succeed(entered,undefined)
        return yield* Effect.never
      })}} as unknown as Plugin.Context
    const extractor=new NativeContextExtraction(ctx,sources,profile,id=>id==="ses_cancel")
    yield* extractor.register()
    const fiber=yield* Effect.forkChild(extractor.extract({sessionID:"ses_cancel",model:profile.model} as never,"MOCK basis","MOCK packet",[]))
    yield* Deferred.await(entered)
    assert.deepEqual(captured.tools,{})
    assert.deepEqual(captured.options,{maxTokens:64,effort:"bounded"})
    extractor.assertGenerate(captured)
    yield* Fiber.interrupt(fiber)
    assert.throws(()=>extractor.assertGenerate(captured))
    assert.throws(()=>extractor.assertRequest({sessionID:"ses_cancel",model:profile.model,kind:"generate"} as never))
  })))
})

test("dispatcher references close with Scope; missing/replaced runtime and uncorrelated generation hold",async()=>{
  const config={root:"/MOCK-context-private",hostId:"MOCK-host",workRoot:"/MOCK-work"}
  const hooks=new Map<string,Array<(event:any)=>Effect.Effect<void,unknown>>>()
  const hook=(name:string,callback:any)=>Effect.acquireRelease(Effect.sync(()=>{
    hooks.set(name,[...(hooks.get(name)??[]),callback]);return {dispose:Effect.void}
  }),()=>Effect.sync(()=>hooks.set(name,(hooks.get(name)??[]).filter(c=>c!==callback))))
  const context=()=>Effect.succeed([{type:"compaction",metadata:{writhelm:{finishedHandoff:true,checkpoint:{id:"MOCK-cp"}}}}])
  const ctx={app:{version:"2.2.5"},session:{get:()=>Effect.succeed({location:{directory:config.workRoot}}),hook,context},
    tool:{hook:(name:string,callback:any)=>hook("tool:"+name,callback)}} as unknown as Plugin.Context
  let readable=true,finished=false,current:RuntimeReference|undefined
  const registry={scopeKind:()=>"assignment",inspect:async()=>({scope:"assignment",hostId:config.hostId,workRoot:config.workRoot}),
    sourceIdentity:async()=>{if(!readable)throw Error("MOCK READ withdrawn");return {scope:"assignment"}},
    workerContext:async()=>({nativeReady:true,finishedHandoff:finished,checkpointReferenceJSON:'{"id":"MOCK-cp"}'})}
  const runtime={hostId:config.hostId,pid:process.pid,registry,admitTool:async()=>{},checkContextPolicy:async()=>{},deployment:{read:async()=>undefined}} as unknown as RuntimeReference
  assert.throws(()=>nativeContextAdmission(config.root,config.hostId,config.workRoot))
  let retained:ReturnType<typeof nativeContextAdmission>|undefined
  await Effect.runPromise(Effect.scoped(Effect.gen(function*(){
    yield* registerNativeContextDispatcher(ctx,config,()=>current)
    retained=nativeContextAdmission(config.root,config.hostId,config.workRoot)
    assert.throws(()=>nativeContextAdmission(config.root,"another-host",config.workRoot))
    assert.throws(()=>nativeContextAdmission(config.root,config.hostId,"/another-work-area"))
    const event={sessionID:"ses_fixture",model:{providerID:"MOCK",id:"no-call"}} as never
    yield* Effect.promise(()=>assert.rejects(retained!.compaction(event)))
    current=runtime
    yield* Effect.promise(()=>retained!.compaction(event))
    yield* Effect.promise(()=>assert.rejects(retained!.generate(event)))
    yield* Effect.promise(()=>assert.rejects(retained!.request({...event as any,kind:"generate"})))
    readable=false;yield* Effect.promise(()=>assert.rejects(retained!.compaction(event)));readable=true
    finished=true
    assert.equal((yield* Effect.exit(hooks.get("context")![0]!({sessionID:"ses_fixture"})))._tag,"Failure")
    assert.equal((yield* Effect.exit(hooks.get("tool:execute.before")![0]!({sessionID:"ses_fixture"})))._tag,"Failure")
    current=undefined;yield* Effect.promise(()=>assert.rejects(retained!.compaction(event)))
  })))
  assert.throws(()=>nativeContextAdmission(config.root,config.hostId,config.workRoot))
  await assert.rejects(retained!.compaction({sessionID:"ses_fixture"} as never))
  assert.ok([...hooks.values()].every(callbacks=>callbacks.length===0))
})

test("automatic controller context is chat-bound, holds absent profiles/foreign identities and closes with its host Scope",async()=>{
  const base=nativeTestRoot()
  const area=await fs.mkdtemp(path.join(base,"automatic-controller-context-"))
  const root=path.join(area,"private"),workRoot=path.join(area,"source")
  await fs.mkdir(workRoot);await fs.mkdir(root,{mode:0o700})
  const id="00000000-0000-0000-0000-000000000001",other="00000000-0000-0000-0000-000000000002"
  const origin="http://127.0.0.1:1",hostId="00000000-0000-0000-0000-000000000003"
  const custody=new LinuxNativeCustody(path.join(root,"bootstrap"),[workRoot]);await custody.initialize()
  await custody.retain("automatic-bootstrap","current",contextJSON({formatVersion:1,storeId:id,serviceOrigin:origin,
    nativeOrigin:origin,nativeRegistrationFile:path.join(area,"native.json"),enrollmentProof:"A".repeat(43),
    clientPolicyFile:path.join(area,"policy.json"),schemas:{}}))
  const runtimes=new Map<string,{root:string;runtime:RuntimeReference}>(),denied=new Set<string>()
  let identityChanged=false,roleHeld=false,profileInstalled=false,writes=0,models=0,policyChecks=0
  let activeRole:"planner"|"importer"="planner"
  let previousInstalled=false,nativeReady=true
  const profileKeyJSON=contextJSON({projectId:id,profileId:other,revision:0})
  for(const [sessionID,controllerId]of [["ses_auto_first",id],["ses_auto_second",other]]){
    const privateRoot=path.join(root,"controller-"+controllerId)
    await fs.mkdir(privateRoot,{mode:0o700})
    const runtime={hostId,controllerSessionID:sessionID,registry:{
      inspect:async()=>({scope:"controller",hostId,workRoot}),
      sourceIdentity:async()=>{if(denied.has(sessionID))throw Error("MOCK READ withdrawn")
        return {scope:"controller",storeId:id,projectId:identityChanged?other:id,controllerId}},
      importMode:async()=>({role:roleHeld?"awaiting-consent":activeRole}),
      controllerContext:async()=>({controllerId,nativeReady,profileRecordJSON:"MOCK-profile-record",
        packet:contextJSON([{key:"writhelm-controller-"+controllerId,value:"Exact MOCK no-task profile"}]),
        previousReferenceJSON:previousInstalled?"MOCK-canonical-previous-selector":null}),
    },checkContextPolicy:async()=>{policyChecks++},
      deployment:{read:async(kind:string)=>profileInstalled&&kind==="controller-context"?
        contextJSON({formatVersion:2,profileKeyJSON,governingTaskJSON:null}):undefined}} as unknown as RuntimeReference
    runtimes.set(sessionID,{root:privateRoot,runtime})
    await custody.retain("automatic-worker-runtime",controllerId,contextJSON({formatVersion:1,storeId:id,projectId:id,controllerId,
      hostId,root:privateRoot,controllerSessionID:sessionID,sourceRoot:workRoot,nativeOrigin:origin,
      serviceOrigin:origin,serviceProof:"A".repeat(43),ownerOrderRoot:root}))
  }
  const hooks=new Map<string,Array<(e:any)=>Effect.Effect<void,unknown>>>()
  const hook=(name:string,callback:any)=>Effect.acquireRelease(Effect.sync(()=>{
    hooks.set(name,[...hooks.get(name)??[],callback]);return {dispose:Effect.void}
  }),()=>Effect.sync(()=>hooks.set(name,(hooks.get(name)??[]).filter(c=>c!==callback))))
  const ctx={app:{version:"2.2.5"},location:{directory:workRoot,project:{canonical:workRoot}},
    session:{get:()=>Effect.succeed({location:{directory:workRoot}}),hook,
      instructions:{entry:{put:()=>Effect.sync(()=>{writes++})}},generate:()=>Effect.sync(()=>{models++})},
    tool:{hook:(name:string,callback:any)=>hook("tool:"+name,callback)}} as unknown as Plugin.Context
  await Effect.runPromise(Effect.scoped(Effect.gen(function*(){
    yield* registerAutomaticControllerContext(ctx,root,id=>runtimes.get(id))
    const compact=hooks.get("compaction")![0]!,context=hooks.get("context")![0]!
    const event={sessionID:"ses_auto_first",model:{providerID:"MOCK",id:"no-call"},system:[]}
    yield* context(event)
    assert.equal((yield* Effect.exit(compact(event)))._tag,"Failure","No implicit profile or generic summary")
    const second={...event,sessionID:"ses_auto_second"}
    assert.equal((yield* Effect.exit(compact(second)))._tag,"Failure")
    const entry=runtimes.get("ses_auto_first")!
    const secondEntry=runtimes.get("ses_auto_second")!
    const firstAdmission=nativeContextAdmission(entry.root,hostId,workRoot)
    const secondAdmission=nativeContextAdmission(secondEntry.root,hostId,workRoot)
    denied.add("ses_auto_first")
    yield* Effect.promise(()=>assert.rejects(firstAdmission.compaction(event as never)))
    yield* Effect.promise(()=>secondAdmission.compaction(second as never))
    assert.equal((yield* Effect.exit(context(event)))._tag,"Failure")
    denied.clear();identityChanged=true
    assert.equal((yield* Effect.exit(context(event)))._tag,"Failure","Foreign canonical project cannot use the locator")
    identityChanged=false
    roleHeld=true
    assert.equal((yield* Effect.exit(context(event)))._tag,"Failure","Awaiting consent cannot extract or publish before the role guard")
    assert.equal((yield* Effect.exit(compact(event)))._tag,"Failure")
    roleHeld=false
    assert.equal((yield* Effect.exit(compact({...event,sessionID:"ses_unknown"})))._tag,"Failure")
    assert.equal(writes,0);assert.equal(models,0);assert.equal((event as any).result,undefined)
    profileInstalled=true
    yield* context(event)
    assert.equal(writes,1);assert.equal(policyChecks,1);assert.equal(models,0)
    activeRole="importer";yield* context(event)
    assert.equal(writes,2);assert.equal(policyChecks,2);assert.equal(models,0)
    const originalRecover=NativeControllerRestoration.prototype.recover
    let recoveryCut:"none"|"unsafe"|"swap"="none"
    NativeControllerRestoration.prototype.recover=async sessionID=>{
      assert.equal(sessionID,event.sessionID)
      if(recoveryCut==="unsafe")nativeReady=false
      if(recoveryCut==="swap"){
        const old=runtimes.get(sessionID)!;runtimes.set(sessionID,{...old,runtime:{...old.runtime}})
      }
      return {reference:{fixture:"MOCK-continuation"},packet:contextJSON([{key:"writhelm-controller-"+id,value:"Exact MOCK no-task profile"}]),
        residual:contextJSON({kind:"restored-controller-residual-not-norms",progress:{completedWork:["reported"],remainingWork:["proposed"]}})}
    }
    yield* Effect.addFinalizer(()=>Effect.sync(()=>{NativeControllerRestoration.prototype.recover=originalRecover}))
    previousInstalled=true
    const restored={...event,system:[] as any[]}
    yield* context(restored)
    assert.equal(restored.system.length,1);assert.match(restored.system[0].text,/completedWork.*reported/)
    recoveryCut="unsafe"
    const unsafe={...event,system:[] as any[]}
    assert.equal((yield* Effect.exit(context(unsafe)))._tag,"Failure");assert.equal(unsafe.system.length,0)
    nativeReady=true;recoveryCut="swap"
    const stale={...event,system:[] as any[]}
    assert.equal((yield* Effect.exit(context(stale)))._tag,"Failure");assert.equal(stale.system.length,0);assert.equal(models,0)
  })))
  for(const entry of runtimes.values())assert.throws(()=>nativeContextAdmission(entry.root,hostId,workRoot))
  assert.ok([...hooks.values()].every(callbacks=>callbacks.length===0))
})
