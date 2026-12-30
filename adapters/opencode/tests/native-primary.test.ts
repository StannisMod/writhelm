// SPDX-License-Identifier: AGPL-3.0-only
// Actual protected filesystem custody; SDK hook/service authority fixtures are explicit MOCK.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { hostname } from "node:os"
import { createHash } from "node:crypto"
import { linuxHostEpoch } from "../src/native-host-identity.js"
import type { Plugin } from "@opencode/plugin"
import { registerPrimaryGovernor, primaryInstructions, registerAutomaticPrimaryGovernor } from "../src/native-primary.js"
import { NativeCredentialRegistry } from "../src/native-credentials.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { boundedPlanningKnowledgeChannel } from "../src/connected-tools.js"
import {promisePrimaryServer as primaryServer,automaticWorkerLocationResolver,retainAutomaticWorkerRuntime,automaticWorkerContextReference,automaticSatelliteServe} from "../src/primary-server.js"
import nativePrimaryPluginEffect from "../src/primary-server.js"
import { ClientAdmission } from "../src/primary-rpc.js"
import { PlannerRegistration } from "../src/planner-registration.js"
import { Effect } from "effect"
import { installFreshPrimaryPolicy, primaryPermissionRules, primaryPolicyStatements, requirePrimaryPolicy } from "../src/primary-policy.js"
import { AutomaticEnrollmentClient, provisionAutomaticPrimary, provisionAutomaticContractRelease, provisionExecutionDeployment, provisionHarnessExecutionDeployment } from "../src/primary-bootstrap.js"
import { contextJSON } from "../src/native-context-codec.js"

test("production worker locator holds unbound receivers without enrollment and ignores another native project",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"worker-locator-")),root=path.join(area,"runtime")
  const source=path.join(area,"source"),work=path.join(area,"worker")
  await fs.mkdir(source);await fs.mkdir(work);await fs.mkdir(root,{mode:0o700})
  const id=(n:number)=>`00000000-0000-4000-a000-${n.toString(16).padStart(12,"0")}`
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[source,work]);await bootstrap.initialize()
  const nativeOrigin="http://127.0.0.1:43551",serviceOrigin="http://127.0.0.1:43552"
  let effects=0
  const ctx={app:{version:"2.2.5"},location:{directory:work,project:{canonical:source}}}
  const native={server:{info:async()=>({version:"2.2.5",urls:[nativeOrigin]})},
    session:{create:async()=>{effects++;throw Error("No enrollment or wake allowed")},prompt:async()=>{effects++;throw Error("No prompt allowed")}}}
  const make=()=>automaticWorkerLocationResolver(ctx as never,native as never,root,bootstrap,id(1),nativeOrigin,serviceOrigin)
  const empty=make();assert.equal(await empty.resolve("ses_unbound"),undefined);await empty.close()
  const controllerRoot=path.join(root,"controller-"+id(3));await fs.mkdir(controllerRoot,{mode:0o700})
  const config={storeId:id(1),projectId:id(2),controllerId:id(3),hostId:id(4),root:controllerRoot,
    controllerSessionID:"ses_controller",sourceRoot:source,nativeOrigin,serviceOrigin,
    serviceProof:Buffer.alloc(32,17).toString("base64url"),ownerOrderRoot:root}
  await retainAutomaticWorkerRuntime(bootstrap,config)
  const retained=await bootstrap.read("automatic-worker-runtime",id(3))
  await retainAutomaticWorkerRuntime(bootstrap,config)
  assert.equal(await bootstrap.read("automatic-worker-runtime",id(3)),retained)
  const worker=make()
  for(let attempt=0;attempt<2;attempt++)
    await assert.rejects(worker.resolve("ses_unbound"),/not yet canonically bound/)
  assert.equal(effects,0)
  await worker.close();await assert.rejects(worker.resolve("ses_unbound"))
  const foreign=automaticWorkerLocationResolver({...ctx,location:{directory:work,project:{canonical:area}}} as never,
    native as never,root,bootstrap,id(1),nativeOrigin,serviceOrigin)
  assert.equal(await foreign.resolve("ses_foreign"),undefined)
  await foreign.close()
  assert.equal(effects,0)
})
import { decodeNativeExecutionDeployment } from "../src/native-initial.js"
import { NativeContextExtraction } from "../src/native-context-extraction.js"
import { assertNativeContextPolicy } from "../src/native-context-policy.js"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { NativeSessionToolRouter } from "../src/native-runtime.js"
import { NativeRuntimeReadHold } from "../src/native-runtime-client.js"
import { registerAutomaticClientUI } from "../src/primary-tui.js"
import {prepareKnowledgeDocument} from "../src/knowledge-preparation.js"
import {contractBundleDigest,selectedContractSchemas} from "../src/contract-release.js"
import {createNativeCredentialRegistry} from "../src/native-host-identity.js"
import {NativeRuntimeClient} from "../src/native-runtime-client.js"
import {LinuxWorkRequestCustody} from "../src/connected-tools.js"

test("worker-location resolves exact next-generation custody, refuses revoked generation zero and never invents a launch witness",async()=>{
  const {createServer}=await import("node:http")
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"next-generation-locator-")),root=path.join(area,"private")
  const source=path.join(area,"source"),work=path.join(area,"worker")
  await fs.mkdir(root,{mode:0o700});await fs.mkdir(source);await fs.mkdir(work)
  const u=(n:number)=>`00000000-0000-4000-a000-${n.toString(16).padStart(12,"0")}` as const
  const store=u(1),project=u(2),controller=u(3),host=u(4),assignment=u(5)
  const binding=(generation:number)=>contextJSON({family:"assignment-bindings",
    key:{projectId:project,assignmentId:assignment,generation},digest:String(generation+1).repeat(64)})
  let revoked=false,effects=0
  const server=createServer(async(request,response)=>{
    let raw="";for await(const part of request)raw+=part
    const input=JSON.parse(raw),key=String(request.headers.authorization).split(".")[2]
    const worker=key!==u(9),generation=key===u(10)?"0":"1"
    if(revoked&&key===u(10)){response.writeHead(403);response.end("{}");return}
    response.setHeader("Content-Type","application/json")
    response.end(contextJSON(input.operation.endsWith("identity")?{formatVersion:1,storeId:store,projectId:project,
      controllerId:controller,nativeHostId:host,principalId:worker?(key===u(10)?u(20):u(21)):u(19),
      credentialId:key,scope:worker?"assignment":"controller",delegationId:worker?(key===u(10)?u(30):u(31)):null,
      assignmentId:worker?assignment:null,executionGeneration:worker?generation:null}:
      {formatVersion:1,basis:{},active:false,prepare:false,dispatch:false,pause:false,delivery:false,quiescent:false,
        freshEnvelope:false,freshPause:false,bindingJSON:binding(Number(input.subject?.executionGeneration??generation)),
        nativeHostId:host,nativeSessionId:String(input.subject?.executionGeneration??generation)==="0"?"ses_old_worker":"ses_next_worker",
        intentId:null,intentOperation:null,attemptId:null,envelopeDigest:null}))
  })
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve))
  const address=server.address();assert.ok(address&&typeof address!=="string")
  const origin="http://127.0.0.1:"+address.port,nativeOrigin="http://127.0.0.1:43556"
  const hooks=new Set<unknown>()
  const hook=async(_name:string,callback:unknown)=>{hooks.add(callback);return {dispose:async()=>{hooks.delete(callback)}}}
  const ctx={app:{version:"2.2.5"},location:{directory:work,project:{canonical:source,id:"native-project"}},
    session:{get:async({sessionID}:any)=>({id:sessionID,location:{directory:sessionID==="ses_controller"?source:work}}),hook,
      instructions:{entry:{list:async()=>[],put:async()=>{effects++}}}},
    tool:{hook,transform:async()=>({dispose:async()=>{}}),reload:async()=>{}}}
  const native={server:{info:async()=>({version:"2.2.5",urls:[nativeOrigin]})},session:{
    get:ctx.session.get,prompt:async()=>{effects++;throw Error("No prompt permitted")}}}
  const controllerRoot=path.join(root,"controller-"+controller)
  const custody=new LinuxNativeCustody(path.join(controllerRoot,"native"),[source,work]);await custody.initialize()
  const registry=await createNativeCredentialRegistry(ctx as never,native as never,nativeOrigin,custody,
    new NativeRuntimeClient(origin,Buffer.alloc(32,17).toString("base64url"),store,project,controller,host),origin,
    new LinuxWorkRequestCustody(path.join(controllerRoot,"requests"),[source,work]))
  await registry.prepare(u(19),u(9));await registry.bind("ses_controller",u(9),source)
  for(const generation of [0,1]){
    await registry.prepare(generation===0?u(20):u(21),generation===0?u(10):u(11))
    await registry.bind(generation===0?"ses_old_worker":"ses_next_worker",generation===0?u(10):u(11),work,
      {assignmentId:assignment,executionGeneration:String(generation),bindingJSON:binding(generation)})
  }
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[source,work]);await bootstrap.initialize()
  await retainAutomaticWorkerRuntime(bootstrap,{storeId:store,projectId:project,controllerId:controller,hostId:host,
    root:controllerRoot,controllerSessionID:"ses_controller",sourceRoot:source,nativeOrigin,serviceOrigin:origin,
    serviceProof:Buffer.alloc(32,17).toString("base64url"),ownerOrderRoot:root})
  const resolver=automaticWorkerLocationResolver(ctx as never,native as never,root,bootstrap,store,nativeOrigin,origin)
  try{
    const old=await resolver.resolve("ses_old_worker");assert.equal(old?.role,"assignment")
    const oldContext=automaticWorkerContextReference(controllerRoot,host,work,"ses_old_worker");assert.ok(oldContext)
    revoked=true
    const next=await resolver.resolve("ses_next_worker");assert.equal(next?.role,"assignment");await next!.current()
    const nextContext=automaticWorkerContextReference(controllerRoot,host,work,"ses_next_worker");assert.ok(nextContext)
    assert.notEqual(oldContext,nextContext,"Two chats in the same area must not share a context runtime")
    assert.equal(automaticWorkerContextReference(controllerRoot,host,work,"ses_unknown_worker"),undefined)
    await assert.rejects(next!.admitContext({sessionID:"ses_next_worker"}),"No protected original must remain held")
    await assert.rejects(resolver.resolve("ses_old_worker"))
    await next!.current();assert.equal(effects,0)
  }finally{await resolver.close();await new Promise<void>(resolve=>server.close(()=>resolve()))}
  assert.equal(hooks.size,0)
  assert.equal(automaticWorkerContextReference(controllerRoot,host,work,"ses_old_worker"),undefined)
  assert.equal(automaticWorkerContextReference(controllerRoot,host,work,"ses_next_worker"),undefined)
})

test("planner instructions preserve the original product across bounded qualification operations",()=>{
  assert.match(primaryInstructions,/originating owner's project objective/)
  assert.match(primaryInstructions,/diagnostic, authoring and harness-repair instructions are subordinate/)
  assert.match(primaryInstructions,/Do not ask the owner to choose between their product and its review\/tooling interface/)
  assert.match(primaryInstructions,/do not erase the parent objective or grant execution authority/)
})
import { ApprovalDelivery } from "../src/approval-delivery.js"
import {ReviewDisplayCustody} from "../src/review-display-custody.js"

const id="00000000-0000-0000-0000-000000000001"
import * as http from "node:http"
/** The UI discovers its own serve through the SDK service registration that serve wrote. Unit
 * tests must never read a developer's real XDG state home: every UI-family test points
 * XDG_STATE_HOME at a disposable state home whose registration names a loopback serve the test
 * itself owns, so discovery, probing and credential forwarding are all observed, not assumed. */
const ownServeEnvironment=async(withRegistration=true)=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const state=await fs.mkdtemp(path.join(base,"tui-own-serve-"))
  const previous=process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME=state
  const pid=Math.trunc(process.pid*1.5)+1,password="tui-own-serve-password"
  const server=http.createServer((request,response)=>{
    response.setHeader("connection","close")
    if(request.url!=="/api/info"){response.statusCode=404;response.end();return}
    response.setHeader("content-type","application/json")
    response.end(JSON.stringify({version:"2.2.5",pid}))
  })
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve))
  const address=server.address()
  assert.ok(address!==null&&typeof address==="object"&&typeof address.port==="number")
  const url=`http://127.0.0.1:${address.port}`
  if(withRegistration){
    await fs.mkdir(path.join(state,"opencode"))
    await fs.writeFile(path.join(state,"opencode","service.json"),JSON.stringify(
      {id:"00000000-0000-4000-8000-000000000001",version:"2.2.5",url,pid,password}))
  }
  const restore=async()=>{
    if(previous===undefined)delete process.env.XDG_STATE_HOME;else process.env.XDG_STATE_HOME=previous
    await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections()})
    await fs.rm(state,{recursive:true,force:true})
  }
  return {restore,serve:{url,password}}
}
/** Bounded macrotask-yielding wait. A microtask-only spin (while(...)await Promise.resolve())
 * starves the real fs/http I/O the UI performs and was measured hanging the whole runner at
 * 105% CPU; every in-flight wait below must yield to the event loop and stay bounded. */
const settle=async(condition:()=>unknown,limit=500)=>{
  for(let attempt=0;attempt<limit&&!condition();attempt++)await new Promise(resolve=>setImmediate(resolve))
  assert.ok(condition(),"bounded settle exhausted")
}
test("native UI persists ordinary sessions and recovers an uncertain creation without a second create",async()=>{
  const env=await ownServeEnvironment()
  try{
    const state:{pending:null|{sessionID:string;directory:string}}={pending:null},sessions=new Map<string,any>()
    const created:string[]=[],lookedUp:string[]=[],routes:unknown[]=[],commands:any[]=[],registers:any[]=[]
    let loaded=false,lost=true
    const context={app:{version:"2.2.5"},location:{directory:"/synthetic/ui-project"},
      storage:{memory:()=>[state,(mutate:(draft:typeof state)=>void)=>mutate(state)],store:()=>[{pending:null},()=>{}]},
      data:{location:{agent:{sync:async()=>{loaded=true}}}},
      client:{rpc:()=>({register:async(input:any)=>{
        assert.deepEqual(Object.keys(input).sort(),["serve","session"])
        registers.push(input)
        return {kind:"planner-registered",sessionID:input.session.id,projectId:id,directory:input.session.directory}
      }}),session:{create:async(input:any)=>{
        // The chat is born an ORDINARY session (goodwill, owner decision 3): create passes only
        // the retained id and location — no permissions, no agent pin. Registration binds the
        // planner role per request; it never mutates the chat's rights, so there is nothing to
        // assert here beyond the exact create arguments.
        assert.ok(loaded);assert.deepEqual(Object.keys(input).sort(),["id","location"])
        assert.deepEqual(input.location,{directory:"/synthetic/ui-project"})
        created.push(input.id);const session={id:input.id,location:input.location};sessions.set(input.id,session)
        if(lost)throw Error("MOCK lost reply after native creation")
        return session
      },get:async({sessionID}:any)=>{lookedUp.push(sessionID);if(!sessions.has(sessionID))throw Error("MOCK unavailable native session");return sessions.get(sessionID)}}},
      keymap:{layer:(factory:()=>any)=>commands.push(factory())},
      ui:{router:{current:()=>({type:"home"}),navigate:(route:unknown)=>routes.push(route)},toast:{show:()=>{}}},
    } as unknown as Parameters<typeof registerAutomaticClientUI>[0]
    const first=registerAutomaticClientUI(context,()=>{})
    await first.create()
    assert.equal(created.length,1);assert.deepEqual(lookedUp,[created[0]])
    assert.equal(state.pending,null)
    assert.equal(registers.length,1);assert.deepEqual(registers[0].serve,env.serve)
    assert.deepEqual(registers[0].session,{id:created[0],directory:"/synthetic/ui-project"})
    assert.deepEqual(routes,[{type:"session",sessionID:created[0]}])
    assert.equal(commands[0].commands[0].id,"session.new");assert.equal(commands[0].commands[0].bind,"<leader>n")
    first.close();lost=false
    const reopened=registerAutomaticClientUI(context,()=>{})
    await reopened.create()
    assert.equal(created.length,2);assert.notEqual(created[0],created[1])
    assert.equal(registers.length,2);assert.deepEqual(registers[1].serve,env.serve)
    assert.equal(registers[1].session.id,created[1])
    await reopened.create();assert.equal(created.length,3);assert.equal(registers.length,3)
    assert.equal(state.pending,null)
    reopened.close();await assert.rejects(reopened.create())
  } finally { await env.restore() }
})
test("unresolved UI creation is retained and held rather than silently minting another session",async()=>{
  const env=await ownServeEnvironment()
  try{
    const state={pending:{sessionID:"ses_retained",directory:"/synthetic/ui-project"}}
    let creates=0,navigations=0,registrations=0
    const minted:string[]=[]
    const context={app:{version:"2.2.5"},location:{directory:"/synthetic/ui-project"},
      storage:{memory:()=>[state,()=>{}],store:()=>[{pending:null},()=>{}]},data:{location:{agent:{sync:async()=>{}}}},
      client:{rpc:()=>({register:async()=>{registrations++;throw Error("must not register an unresolved creation")}}),
        session:{get:async()=>{throw Error("MOCK unavailable")},create:async(input:any)=>{creates++;minted.push(input.id);throw Error("must not recreate")}}},
      keymap:{layer:()=>{}},ui:{router:{current:()=>({type:"home"}),navigate:()=>{navigations++}},toast:{show:()=>{}}},
    } as unknown as Parameters<typeof registerAutomaticClientUI>[0]
    const lifecycle=registerAutomaticClientUI(context,()=>{})
    await assert.rejects(lifecycle.create());await assert.rejects(lifecycle.create())
    assert.equal(creates,2);assert.deepEqual(minted,["ses_retained","ses_retained"])
    assert.equal(registrations,0);assert.equal(navigations,0);assert.equal(state.pending.sessionID,"ses_retained")
    lifecycle.close()
  } finally { await env.restore() }
})
test("UI New session uses the active native location and checks but never claims the legacy pending store",async()=>{
  const env=await ownServeEnvironment()
  try{
    const state:{pending:null|{sessionID:string;directory:string}}={pending:null}
    const active={directory:"/synthetic/second-project"};let key="",created=0
    const registers:any[]=[],minted:string[]=[]
    const context={app:{version:"2.2.5"},location:{directory:"/synthetic/first-project"},
      storage:{memory:()=>[state,(mutate:(draft:typeof state)=>void)=>mutate(state)],store:(selected:string)=>{key=selected;return [{pending:null},()=>{}]}},
      data:{location:{agent:{sync:async(location:unknown)=>assert.deepEqual(location,active)}}},
      client:{rpc:()=>({register:async(input:any)=>{registers.push(input)
        return {kind:"planner-registered",sessionID:input.session.id,projectId:id,directory:input.session.directory}}}),
        session:{get:async({sessionID}:any)=>({id:sessionID,location:active}),create:async(input:any)=>{
        assert.deepEqual(input.location,active);created++;minted.push(input.id);return {id:input.id,location:active}
      }}},keymap:{layer:()=>{}},
      ui:{router:{current:()=>({type:"session",sessionID:"ses_active"}),navigate:()=>{}},toast:{show:()=>{}}},
    } as unknown as Parameters<typeof registerAutomaticClientUI>[0]
    const lifecycle=registerAutomaticClientUI(context,()=>{})
    // The restored-route registration is its own concurrent chain (one Service.discover probe
    // each). Awaiting it before the explicit New session is the only deterministic order:
    // measured 2026-12-30 (.private/flake-root-cause-2026-12-30), unawaited, the first-issued
    // loopback probe completes second ~4.5% of the time and this assert saw 1 registration.
    await lifecycle.initial
    await lifecycle.create()
    assert.equal(created,1)
    assert.equal(key,"automatic-session-intent-v1-"+createHash("sha256").update(active.directory).digest("hex"))
    // The restored route first revalidates and registers the session it opened on; the explicit
    // New session then registers the freshly minted chat. Both name only this UI's own serve.
    assert.equal(registers.length,2)
    for(const observed of registers)assert.deepEqual(observed.serve,env.serve)
    assert.deepEqual(registers.map(observed=>observed.session.id),["ses_active",minted[0]])
    for(const observed of registers)assert.deepEqual(observed.session.directory,active.directory)
    lifecycle.close()
  } finally { await env.restore() }
})
test("UI waits for current server registration and holds invalid replies without recreating native sessions",async()=>{
  for(const failure of ["unavailable","wrong-session","no-credentials"]){
    const env=await ownServeEnvironment(failure!=="no-credentials")
    try{
      const state:{pending:null|{sessionID:string;directory:string}}={pending:null}
      let creates=0,navigations=0,release!:()=>void,command!:()=>Promise<void>
      const barrier=new Promise<void>(resolve=>{release=resolve}),holds:string[]=[],registers:any[]=[],minted:string[]=[]
      const context={app:{version:"2.2.5"},location:{directory:"/synthetic/admission"},
        storage:{memory:()=>[state,(mutate:(draft:typeof state)=>void)=>mutate(state)],store:()=>[{pending:null},()=>{}]},
        data:{location:{agent:{sync:async()=>{}}}},
        client:{session:{create:async(input:any)=>{creates++;minted.push(input.id);return {id:input.id,location:input.location}},
          get:async()=>({id:state.pending!.sessionID,location:{directory:state.pending!.directory}})},
          rpc:()=>({register:async(input:any)=>{
            registers.push(input);await barrier
            if(failure==="unavailable")throw Error("MOCK registration refused")
            return failure==="wrong-session"?{kind:"planner-registered",sessionID:"ses_other",projectId:id,directory:input.session.directory}:
              {kind:"planner-registered",sessionID:input.session.id,projectId:id,directory:input.session.directory}
          }})},keymap:{layer:(factory:()=>any)=>{command=factory().commands[0].run}},
        ui:{router:{current:()=>({type:"home"}),navigate:()=>{navigations++}}},
      } as unknown as Parameters<typeof registerAutomaticClientUI>[0]
      const lifecycle=registerAutomaticClientUI(context,stage=>{holds.push(stage)})
      await settle(()=>state.pending!==null)
      const queued=command()
      assert.equal(navigations,0)
      release();await lifecycle.initial;await queued
      assert.deepEqual(holds,[failure==="no-credentials"?"serve-credentials":"planner-registration"])
      assert.ok(state.pending)
      assert.equal(registers.length,failure==="no-credentials"?0:1)
      await assert.rejects(lifecycle.create())
      assert.equal(creates,2);assert.ok(minted.length>=2)
      assert.ok(minted.every(mintedID=>mintedID===minted[0]),"held registration retried the exact same chat, never minted another")
      assert.equal(navigations,0)
      lifecycle.close()
    } finally { await env.restore() }
  }
})
test("restored UI routes revalidate native identity and current authority without creating sessions",async()=>{
  for(const failure of ["none","identity","authority"]){
    const env=await ownServeEnvironment()
    try{
      let release!:()=>void,finished=false,creates=0,stores=0,navigations=0
      const barrier=new Promise<void>(resolve=>{release=resolve}),holds:string[]=[],registers:any[]=[]
      const location={directory:"/synthetic/restored"}
      const context={app:{version:"2.2.5"},storage:{store:()=>{stores++;throw Error("must not create intent")}},
        client:{session:{get:async()=>({id:failure==="identity"?"ses_foreign":"ses_restored",location}),
          create:async()=>{creates++;throw Error("must not create")}},
          rpc:()=>({register:async(input:any)=>{
            registers.push(input);await barrier
            if(failure==="authority")throw Error("MOCK revoked authority")
            return {kind:"planner-registered",sessionID:"ses_restored",projectId:id,directory:location.directory}
          }})},keymap:{layer:()=>{}},
        ui:{router:{current:()=>({type:"session",sessionID:"ses_restored"}),navigate:()=>{navigations++}}},
      } as unknown as Parameters<typeof registerAutomaticClientUI>[0]
      const lifecycle=registerAutomaticClientUI(context,stage=>{holds.push(stage)})
      void lifecycle.initial.then(()=>{finished=true})
      await Promise.resolve();await Promise.resolve()
      if(failure!=="identity")assert.equal(finished,false)
      release();await lifecycle.initial
      assert.equal(creates,0);assert.equal(stores,0);assert.equal(navigations,0)
      assert.deepEqual(registers,failure==="identity"?[]:[{serve:env.serve,session:{id:"ses_restored",directory:location.directory}}])
      assert.deepEqual(holds,failure==="none"?[]:[failure==="identity"?"restored-session":"planner-registration"])
      lifecycle.close()
    } finally { await env.restore() }
  }
})
test("New session received during initial registration creates a distinct session after registration completes",async()=>{
  const env=await ownServeEnvironment()
  try{
    const state:{pending:null|{sessionID:string;directory:string}}={pending:null}
    let release!:()=>void,command!:()=>Promise<void>,creates=0
    const barrier=new Promise<void>(resolve=>{release=resolve}),routes:string[]=[],registers:string[]=[]
    const location={directory:"/synthetic/early-new"}
    const context={app:{version:"2.2.5"},location,
      storage:{memory:()=>[state,(mutate:(draft:typeof state)=>void)=>mutate(state)],store:()=>[{pending:null},()=>{}]},
      data:{location:{agent:{sync:async()=>{}}}},
      client:{session:{get:async({sessionID}:any)=>({id:sessionID,location}),create:async(input:any)=>{creates++;return {id:input.id,location}}},
        rpc:()=>({register:async(input:any)=>{
          registers.push(input.session.id)
          if(registers.length===1)await barrier
          return {kind:"planner-registered",sessionID:input.session.id,projectId:id,directory:input.session.directory}
        }})},keymap:{layer:(factory:()=>any)=>{command=factory().commands[0].run}},
      ui:{router:{current:()=>({type:"home"}),navigate:(route:any)=>{routes.push(route.sessionID)}}},
    } as unknown as Parameters<typeof registerAutomaticClientUI>[0]
    const lifecycle=registerAutomaticClientUI(context,()=>assert.fail("unexpected hold"))
    await settle(()=>registers.length===1)
    const requested=command()
    assert.equal(creates,1)
    release();await lifecycle.initial;await requested
    assert.equal(creates,2);assert.equal(routes.length,2);assert.notEqual(routes[0],routes[1])
    assert.deepEqual(registers,[routes[0],routes[1]])
    lifecycle.close()
  } finally { await env.restore() }
})
test("two UI contexts in one folder create distinct chats without mutating a shared pending slot",async()=>{
  const env=await ownServeEnvironment()
  try{
    const durable:{pending:null|{sessionID:string;directory:string}}={pending:null}
    let creates=0,updates=0
    const chats=new Set<string>()
    const holds:string[]=[]
    // View-local memory survives reload; shared durable storage is read only for legacy refusal.
    const context=()=>({app:{version:"2.2.5"},location:{directory:"/synthetic/concurrent"},
      storage:{memory:()=>{const local={pending:null};return [local,(mutate:any)=>mutate(local)]},store:()=>[durable,async(mutate:(draft:typeof durable)=>void)=>{updates++;mutate(durable)}]},
      data:{location:{agent:{sync:async()=>{}}}},
      client:{session:{get:async({sessionID}:any)=>({id:sessionID,location:{directory:"/synthetic/concurrent"}}),
        create:async(input:any)=>({id:input.id,location:{directory:"/synthetic/concurrent"}})},
        rpc:()=>({register:async(input:any)=>{creates++;chats.add(input.session.id)
          return {kind:"planner-registered",sessionID:input.session.id,projectId:id,directory:input.session.directory}}})},
      keymap:{layer:()=>{}},ui:{router:{current:()=>({type:"home"}),navigate:()=>{}}},
    } as unknown as Parameters<typeof registerAutomaticClientUI>[0])
    const a=registerAutomaticClientUI(context(),stage=>{holds.push(stage)}),b=registerAutomaticClientUI(context(),stage=>{holds.push(stage)})
    await Promise.all([a.initial,b.initial])
    assert.equal(creates,2);assert.equal(chats.size,2);assert.deepEqual(holds,[]);assert.equal(durable.pending,null)
    assert.equal(updates,0);a.close();b.close()
  } finally { await env.restore() }
})
test("a new view cannot adopt or erase an ambiguous legacy per-folder creation",async()=>{
  const legacy={pending:{sessionID:"ses_legacy",directory:"/synthetic/legacy"}}
  const holds:string[]=[];let rpcCalls=0,memoryCalls=0
  const context={app:{version:"2.2.5"},location:{directory:legacy.pending.directory},
    storage:{store:()=>[legacy,()=>assert.fail("must not clear legacy state")],memory:()=>{memoryCalls++;throw Error("must not claim")}},
    client:{rpc:()=>{rpcCalls++;throw Error("must not dispatch")}},keymap:{layer:()=>{}},
    ui:{router:{current:()=>({type:"home"}),navigate:()=>assert.fail("must not navigate")}},
  } as unknown as Parameters<typeof registerAutomaticClientUI>[0]
  const lifecycle=registerAutomaticClientUI(context,stage=>{holds.push(stage)})
  await lifecycle.initial;assert.deepEqual(holds,["intent-store"])
  assert.equal(rpcCalls,0);assert.equal(memoryCalls,0);assert.equal(legacy.pending.sessionID,"ses_legacy")
  lifecycle.close()
})
async function executionInstallation(){
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"execution-provision-")),work=path.join(area,"work")
  await fs.mkdir(work);await fs.writeFile(path.join(work,"owner.txt"),"untouched\n")
  const key={projectId:id,profileId:id,revision:0},profileKeyJSON=contextJSON(key)
  const profile={formatVersion:1,family:"profiles",key,payload:{nativeProfileId:"test-native",qualificationEvidence:[],
    model:{providerId:"test-provider",modelId:"test-model",variant:null},route:"explicit-route",effort:"bounded",
    contextTokens:8192,outputReserveTokens:512,toolReserveTokens:512,compactionReserveTokens:512,
    compactionPolicyId:"test-foreground",requestAccountingProfileId:"test-accounting",executionAssurance:"E-COOP-1",
    permissions:[{tool:"shell",scope:"workspace",action:"allow"}],platform:"linux",qualification:"unqualified"}}
  const execution={formatVersion:1,profileKeyJSON,model:{providerID:"test-provider",id:"test-model"},baseURL:null,
    routeID:"explicit-route",effortOptionKey:"effort",nativeOptions:{effort:"bounded",maxTokens:64}}
  const policy={formatVersion:1,profileKeyJSON,policyId:"test-foreground",nativeProfileId:"test-native",
    auto:true,background:false,keepTokens:2048,bufferTokens:1024}
  const config={root:path.join(area,"private"),projectId:id,forbiddenAreas:[work],
    profileRecordJSON:contextJSON(profile),executionJSON:contextJSON(execution),contextPolicyJSON:contextJSON(policy)}
  return {area,work,key,profile,execution,policy,config}
}
test("trusted execution provisioning installs runtime-consumed records idempotently and retains bash without model calls",async()=>{
  const f=await executionInstallation()
  const receipt=await provisionExecutionDeployment(f.config)
  assert.equal(receipt.kind,"deployment-provisioned")
  const custody=new LinuxNativeCustody(path.join(f.config.root,"bootstrap"),[f.work]);await custody.initialize()
  assert.equal(await custody.read("execution-profile",contextJSON(f.key)),f.config.executionJSON)
  assert.equal(await custody.read("native-context-policy",contextJSON(f.key)),f.config.contextPolicyJSON)
  assert.deepEqual(await provisionExecutionDeployment(f.config),receipt)
  const translated=decodeNativeExecutionDeployment(f.config.profileRecordJSON,f.config.executionJSON)
  assert.ok(translated.permissions.some(p=>p.action==="shell"&&p.effect==="allow"))
  assertNativeContextPolicy([{type:"document",info:{experimental:{background_compaction:false},
    compaction:{auto:true,keep:{tokens:2048},buffer:1024}}}] as never,f.config.profileRecordJSON,f.config.contextPolicyJSON)
  for(const entry of await fs.readdir(custody.root))assert.equal((await fs.stat(path.join(custody.root,entry))).mode&0o077,0)
  assert.equal(await fs.readFile(path.join(f.work,"owner.txt"),"utf8"),"untouched\n")
})
test("harness provisioning reads current session and materialized native model settings without credential access",async()=>{
  const f=await executionInstallation(),calls:string[]=[]
  const sessionModel={providerID:"session-prov",id:"session-model"} // intentionally != WProfile.model
  const info={id:"ses_harness",model:sessionModel,location:{directory:f.work}}
  let effort="bounded",getCount=0,flipMidProvision=false
  const native={
    session:{get:async()=>{
      calls.push("session.get");getCount++
      return flipMidProvision&&getCount%2===0?{...info,model:{providerID:"session-prov",id:"changed-mid"}}:info
    }},
    model:{list:async()=>{calls.push("model.list");return {data:[{providerID:"test-provider",id:"test-model",enabled:true,
      variants:[],limit:{context:8192,output:512},settings:{effort,baseURL:"http://127.0.0.1:19199/v1",apiKey:"DO-NOT-RETAIN",headers:{authorization:"DO-NOT-RETAIN"}}}]}},
      default:async()=>{throw Error("Canonical profile model must not fall back to session/default")}},
    config:{get:async()=>{calls.push("config.get");return [{type:"document",info:{experimental:{background_compaction:false},
      compaction:{auto:true,keep:{tokens:2048},buffer:1024}}}]}},
    integration:{connection:{resolve:()=>{throw Error("Never read native credentials")}}}
  }
  const config={...f.config,sessionID:info.id,workRoot:f.work}
  await provisionHarnessExecutionDeployment(config,native as never)
  assert.deepEqual(calls,["session.get","model.list","config.get","session.get"])
  const custody=new LinuxNativeCustody(path.join(f.config.root,"bootstrap"),[f.work]);await custody.initialize()
  const raw=await custody.read("execution-profile",contextJSON(f.key));assert.ok(raw)
  assert.deepEqual(JSON.parse(raw).model,{providerID:"test-provider",id:"test-model"})
  assert.equal(JSON.parse(raw).baseURL,"http://127.0.0.1:19199/v1")
  assert.equal(JSON.parse(raw).nativeOptions.effort,"bounded")
  assert.equal(raw.includes("DO-NOT-RETAIN"),false)
  assert.equal(raw.includes("session-model"),false)

  // Effort mismatch still refuses and never overwrites retained custody.
  effort="other"
  await assert.rejects(provisionHarnessExecutionDeployment(config,native as never))
  effort="bounded";assert.equal(await custody.read("execution-profile",contextJSON(f.key)),raw)

  // Mid-provision session model change refuses (before.model !== after.model guard preserved).
  flipMidProvision=true
  await assert.rejects(provisionHarnessExecutionDeployment(config,native as never))
  assert.equal(await custody.read("execution-profile",contextJSON(f.key)),raw)

  // Unknown canonical profile model refuses rather than falling back to session model.
  const unknownProfile=contextJSON({...f.profile,payload:{...f.profile.payload,model:{providerId:"missing",modelId:"missing",variant:null}}})
  await assert.rejects(provisionHarnessExecutionDeployment({...config,profileRecordJSON:unknownProfile},native as never))
  assert.equal(await custody.read("execution-profile",contextJSON(f.key)),raw)
})
test("native-default effort inherits OpenCode without an effort override and survives context extraction validation",async()=>{
  const f=await executionInstallation()
  const profile={...f.profile,payload:{...f.profile.payload,effort:"native-default"}}
  const profileRecordJSON=contextJSON(profile)
  const info={id:"ses_default",model:{providerID:"test-provider",id:"test-model"},location:{directory:f.work}}
  const native={session:{get:async()=>info},model:{list:async()=>({data:[{
    providerID:"test-provider",id:"test-model",enabled:true,variants:[],limit:{context:8192,output:512},settings:{}
  }]})},config:{get:async()=>[{type:"document",info:{experimental:{background_compaction:false},
    compaction:{auto:true,keep:{tokens:2048},buffer:1024}}}]}}
  await provisionHarnessExecutionDeployment({...f.config,profileRecordJSON,sessionID:info.id,workRoot:f.work},native as never)
  const custody=new LinuxNativeCustody(path.join(f.config.root,"bootstrap"),[f.work]);await custody.initialize()
  const raw=await custody.read("execution-profile",contextJSON(f.key));assert.ok(raw)
  const translated=decodeNativeExecutionDeployment(profileRecordJSON,raw)
  assert.equal(translated.d.effortOptionKey,null)
  assert.deepEqual(translated.options,{maxTokens:512})
  const extraction=new NativeContextExtraction({app:{version:"2.2.5"}} as never,{} as never,{
    profileJSON:contextJSON(f.key),model:translated.selected,baseURL:null,routeID:f.profile.payload.route,
    effortOptionKey:null,nativeOptions:translated.options})
  extraction.assertProfile(profileRecordJSON)
  assert.throws(()=>extraction.assertProfile(f.config.profileRecordJSON))
  assert.throws(()=>decodeNativeExecutionDeployment(f.config.profileRecordJSON,raw))
  for(const options of [{maxTokens:64,effort:"bounded"},{maxTokens:64,reasoningEffort:"high"},{maxTokens:64,temperature:0.5}])
    assert.throws(()=>decodeNativeExecutionDeployment(profileRecordJSON,contextJSON({...JSON.parse(raw),nativeOptions:options})))
})
test("execution provisioning refuses mismatched model route effort policy secrets and conflicting originals",async()=>{
  const f=await executionInstallation()
  for(const execution of [
    {...f.execution,model:{providerID:"other",id:"test-model"}},
    {...f.execution,routeID:"other"},{...f.execution,nativeOptions:{effort:"other",maxTokens:64}},
    {...f.execution,nativeOptions:{effort:"bounded",maxTokens:513}},
    {...f.execution,nativeOptions:{effort:"bounded",maxTokens:64,apiKey:"not-a-real-key"}},
    {...f.execution,baseURL:"https://user:password@example.invalid/v1"},
    {...f.execution,unexpected:true}
  ])await assert.rejects(provisionExecutionDeployment({...f.config,executionJSON:contextJSON(execution)}))
  for(const policy of [{...f.policy,background:true},{...f.policy,keepTokens:8192},{...f.policy,policyId:"other"}])
    await assert.rejects(provisionExecutionDeployment({...f.config,contextPolicyJSON:contextJSON(policy)}))
  for(const payload of [{...f.profile.payload,compactionReserveTokens:32},{...f.profile.payload,extra:"not-a-profile-field"}])
    await assert.rejects(provisionExecutionDeployment({...f.config,profileRecordJSON:contextJSON({...f.profile,payload})}))
  assert.equal(await fs.stat(f.config.root).then(()=>true,()=>false),false,"Invalid configuration must precede custody creation")
  const receipt=await provisionExecutionDeployment(f.config)
  await assert.rejects(provisionExecutionDeployment({...f.config,executionJSON:contextJSON({...f.execution,
    nativeOptions:{effort:"bounded",maxTokens:32}})}))
  assert.deepEqual(await provisionExecutionDeployment(f.config),receipt)
  await assert.rejects(provisionExecutionDeployment({...f.config,projectId:"00000000-0000-0000-0000-000000000002"}))
})
test("execution provisioning reconciles the original partial publication but refuses another bundle",async()=>{
  const f=await executionInstallation()
  const custody=new LinuxNativeCustody(path.join(f.config.root,"bootstrap"),[f.work]);await custody.initialize()
  const original=contextJSON({formatVersion:1,profileRecordJSON:f.config.profileRecordJSON,
    executionJSON:f.config.executionJSON,contextPolicyJSON:f.config.contextPolicyJSON})
  await custody.retain("execution-deployment",contextJSON(f.key),original)
  await assert.rejects(provisionExecutionDeployment({...f.config,executionJSON:contextJSON({...f.execution,
    nativeOptions:{effort:"bounded",maxTokens:32}})}))
  assert.equal(await custody.read("execution-profile",contextJSON(f.key)),undefined)
  await provisionExecutionDeployment(f.config)
  assert.equal(await custody.read("execution-deployment",contextJSON(f.key)),original)
  assert.equal(await custody.read("native-context-policy",contextJSON(f.key)),f.config.contextPolicyJSON)
})
test("competing trusted deployment installs cannot mix execution and context projections",async()=>{
  const f=await executionInstallation()
  const other={...f.config,executionJSON:contextJSON({...f.execution,nativeOptions:{effort:"bounded",maxTokens:32}}),
    contextPolicyJSON:contextJSON({...f.policy,keepTokens:1024})}
  const attempts=await Promise.allSettled([provisionExecutionDeployment(f.config),provisionExecutionDeployment(other)])
  assert.equal(attempts.filter(r=>r.status==="fulfilled").length,1)
  const winner=attempts[0]!.status==="fulfilled"?f.config:other
  const custody=new LinuxNativeCustody(path.join(f.config.root,"bootstrap"),[f.work]);await custody.initialize()
  assert.equal(await custody.read("execution-profile",contextJSON(f.key)),winner.executionJSON)
  assert.equal(await custody.read("native-context-policy",contextJSON(f.key)),winner.contextPolicyJSON)
})
test("trusted execution CLI provisions from stdin in a separate process without native or service configuration",async()=>{
  const f=await executionInstallation()
  const run=(input:unknown)=>new Promise<{code:number|null;out:string;error:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[fileURLToPath(new URL("../src/primary-bootstrap.js",import.meta.url)),"provision-execution"],
      {env:{},stdio:["pipe","pipe","pipe"]})
    let out="",error=""
    child.stdout.on("data",chunk=>{out+=chunk});child.stderr.on("data",chunk=>{error+=chunk})
    child.on("error",reject);child.on("close",code=>resolve({code,out,error}))
    child.stdin.end(JSON.stringify(input))
  })
  const first=await run(f.config)
  assert.equal(first.code,0,first.error)
  assert.equal(JSON.parse(first.out).kind,"deployment-provisioned")
  assert.deepEqual(await run(f.config),first)
  const refused=await run({...f.config,executionJSON:contextJSON({...f.execution,routeID:"wrong-route"})})
  assert.equal(refused.code,2);assert.equal(refused.out,"")
  assert.match(refused.error,/deployment held; no model or native host was started/)
  assert.equal((await run(f.config)).out,first.out)
})
test("trusted automatic provisioning creates a protected reusable bootstrap and refuses conflicting profiles",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"automatic-provision-")),work=path.join(area,"work")
  await fs.mkdir(work)
  const config={root:path.join(area,"private"),forbiddenAreas:[work],storeId:id,
    serviceOrigin:"http://127.0.0.1:18671",nativeOrigin:"http://127.0.0.1:18672",
    nativeRegistrationFile:path.join(area,"native-registration.json"),clientPolicyFile:path.join(area,"profile/opencode.json"),
    plugin:path.join(area,"plugin"),schemas:{"work-command3":"explicit synthetic schema"}}
  await provisionAutomaticPrimary(config)
  const custody=new LinuxNativeCustody(path.join(config.root,"bootstrap"),[work]);await custody.initialize()
  const first=await custody.read("automatic-bootstrap","current");assert.ok(first)
  const descriptor=JSON.parse(first)
  assert.match(descriptor.enrollmentProof,/^[A-Za-z0-9_-]{43}$/)
  assert.equal(Object.hasOwn(descriptor,"ownerToken"),false)
  await provisionAutomaticPrimary(config);assert.equal(await custody.read("automatic-bootstrap","current"),first)
  await assert.rejects(provisionAutomaticPrimary({...config,storeId:"00000000-0000-0000-0000-000000000002"}))
  assert.equal(await custody.read("automatic-bootstrap","current"),first)
  const insecure={plugins:[config.plugin],permissions:[...primaryPermissionRules,{action:"shell",resource:"*",effect:"allow"}],policies:primaryPolicyStatements}
  const bytes=JSON.stringify(insecure);await fs.writeFile(config.clientPolicyFile,bytes)
  await assert.rejects(provisionAutomaticPrimary(config))
  assert.equal(await fs.readFile(config.clientPolicyFile,"utf8"),bytes)
  assert.equal(await custody.read("automatic-bootstrap","current"),first)
})
test("automatic provisioning retains explicit execution policy separately and rejects conflicting or invalid deployments",async()=>{
  const f=await executionInstallation()
  const config={root:path.join(f.area,"automatic"),forbiddenAreas:[f.work],storeId:id,
    serviceOrigin:"http://127.0.0.1:18671",nativeOrigin:"http://127.0.0.1:18672",
    nativeRegistrationFile:path.join(f.area,"registration.json"),clientPolicyFile:path.join(f.area,"profile/opencode.json"),
    plugin:path.join(f.area,"plugin"),schemas:{"work-command3":"explicit synthetic schema"}}
  await provisionAutomaticPrimary(config)
  const custody=new LinuxNativeCustody(path.join(config.root,"bootstrap"),[f.work]);await custody.initialize()
  const original=await custody.read("automatic-bootstrap","current")
  const deployment={profileRecordJSON:f.config.profileRecordJSON,executionJSON:f.config.executionJSON,contextPolicyJSON:f.config.contextPolicyJSON}
  await provisionAutomaticPrimary({...config,executionDeployments:[deployment]})
  const policy=await custody.read("automatic-execution-deployments","current");assert.ok(policy)
  assert.equal(await custody.read("automatic-bootstrap","current"),original)
  await provisionAutomaticPrimary(config)
  assert.equal(await custody.read("automatic-execution-deployments","current"),policy)
  await assert.rejects(provisionAutomaticPrimary({...config,executionDeployments:[{...deployment,
    executionJSON:contextJSON({...f.execution,routeID:"wrong"})}]}))
  await assert.rejects(provisionAutomaticPrimary({...config,executionDeployments:[]}))
  assert.equal(await custody.read("automatic-execution-deployments","current"),policy)
})
test("read-contract addition preserves original bootstrap and refuses replacement of existing contracts",async()=>{
  const f=await executionInstallation()
  const config={root:path.join(f.area,"read-contract-upgrade"),forbiddenAreas:[f.work],storeId:id,
    serviceOrigin:"http://127.0.0.1:18671",nativeOrigin:"http://127.0.0.1:18672",
    nativeRegistrationFile:path.join(f.area,"registration.json"),clientPolicyFile:path.join(f.area,"profile/opencode.json"),
    plugin:path.join(f.area,"plugin"),schemas:{"work-command3":"original command contract"}}
  await provisionAutomaticPrimary(config)
  const custody=new LinuxNativeCustody(path.join(config.root,"bootstrap"),[f.work]);await custody.initialize()
  const original=await custody.read("automatic-bootstrap","current")
  const read=contextJSON({formatVersion:1,kind:"canonical-codec-source-v1",namespace:"knowledge-read1",files:[]})
  await provisionAutomaticPrimary({...config,schemas:{...config.schemas,"knowledge-read1":read}})
  assert.equal(await custody.read("automatic-bootstrap","current"),original)
  assert.equal(await custody.read("read-contract","knowledge-read1"),read)
  await assert.rejects(provisionAutomaticPrimary({...config,schemas:{"work-command3":"changed command contract","knowledge-read1":read}}))
  await assert.rejects(provisionAutomaticPrimary({...config,schemas:{...config.schemas,"unknown-new-contract":"not approved"}}))
  assert.equal(await custody.read("automatic-bootstrap","current"),original)
})
test("protected explicit API release permits only selected package and retains immutable bootstrap through reopen",async()=>{
  const f=await executionInstallation()
  const contract=(source:string)=>contextJSON({formatVersion:1,kind:"canonical-codec-source-v1",namespace:"knowledge-command1",
    notice:"Synthetic exact source, not authority.",files:[{path:"codec/Synthetic.kt",source,sha256:createHash("sha256").update(source).digest("hex")}]})
  const config={root:path.join(f.area,"explicit-contract-release"),forbiddenAreas:[f.work],storeId:id,
    serviceOrigin:"http://127.0.0.1:18671",nativeOrigin:"http://127.0.0.1:18672",
    nativeRegistrationFile:path.join(f.area,"registration.json"),clientPolicyFile:path.join(f.area,"profile/opencode.json"),
    plugin:path.join(f.area,"plugin"),schemas:{"knowledge-command1":contract("original")}}
  await provisionAutomaticPrimary(config)
  const storage=new LinuxNativeCustody(path.join(config.root,"bootstrap"),[f.work]);await storage.initialize()
  const original=(await storage.read("automatic-bootstrap","current"))!
  const next={...config,schemas:{"knowledge-command1":contract("new exact source")}}
  await assert.rejects(provisionAutomaticPrimary(next)) // no implicit package acceptance
  const approval={root:config.root,forbiddenAreas:[f.work],
    expectedBootstrapDigest:createHash("sha256").update(original).digest("hex"),previousBundleDigest:contractBundleDigest(config.schemas),
    previousReleaseDigest:null,schemas:next.schemas}
  const approved=await provisionAutomaticContractRelease(approval)
  assert.match(approved.releaseDigest,/^[a-f0-9]{64}$/)
  await provisionAutomaticPrimary(next)
  await assert.rejects(provisionAutomaticPrimary(config)) // no silent downgrade
  await assert.rejects(provisionAutomaticPrimary({...next,serviceOrigin:"http://127.0.0.1:18673"}))
  const reopened=new LinuxNativeCustody(path.join(config.root,"bootstrap"),[f.work]);await reopened.initialize()
  assert.equal(await reopened.read("automatic-bootstrap","current"),original)
  assert.deepEqual(await selectedContractSchemas(reopened,original),next.schemas)
  const run=(input:unknown)=>new Promise<{code:number|null;out:string;error:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[fileURLToPath(new URL("../src/primary-bootstrap.js",import.meta.url)),"provision-contract-release"],
      {env:{},stdio:["pipe","pipe","pipe"]})
    let out="",error=""
    child.stdout.on("data",chunk=>{out+=chunk});child.stderr.on("data",chunk=>{error+=chunk})
    child.on("error",reject);child.on("close",code=>resolve({code,out,error}));child.stdin.end(JSON.stringify(input))
  })
  const retried=await run(approval)
  assert.equal(retried.code,0,retried.error);assert.deepEqual(JSON.parse(retried.out),approved)
  assert.equal(retried.out.includes("new exact source"),false)
  const bad=await run({...approval,expectedBootstrapDigest:"0".repeat(64)})
  assert.equal(bad.code,2);assert.equal(bad.out,"");assert.match(bad.error,/contract release held/)
})
test("native compatibility ignores process metadata and historical executable pins",async()=>{
  const origin="http://127.0.0.1:18671"
  const info={version:"2.2.5",pid:process.pid,hostname:hostname(),urls:[origin],paths:{tmp:"/synthetic"}}
  const digest="a".repeat(64),original=await linuxHostEpoch(info,origin,digest)
  assert.match(original,/^[a-f0-9]{64}$/)
  for(const changed of [{...info,hostname:hostname()+"-changed"},{...info,pid:process.pid+1}])
    assert.equal(await linuxHostEpoch(changed,origin,"0".repeat(64)),original)
  for(const changed of [{...info,urls:["http://127.0.0.1:18672"]},{...info,version:"wrong"}])
    await assert.rejects(linuxHostEpoch(changed,origin,digest))
  await assert.rejects(linuxHostEpoch(info,"http://0.0.0.0:18671",digest))
  assert.equal(await linuxHostEpoch(info,origin,"0".repeat(64)),original)
  assert.equal(await linuxHostEpoch({...info,version:"2.4.2"},origin,digest),original,
    "A supported upgrade retains logical host identity, not process/version identity")
  for(const version of ["2.4.1","2.4.3","3.0.0","2.4.2-dev"])
    await assert.rejects(linuxHostEpoch({...info,version},origin,digest))
})
test("shared custody serializes separate location instances without weakening exclusive records",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const root=await fs.mkdtemp(path.join(base,"shared-custody-")),work=path.join(root,"work");await fs.mkdir(work)
  const independent=await import(new URL("../src/native-runtime-custody.js?independent-plugin",import.meta.url).href)
  const a=new LinuxNativeCustody(path.join(root,"private"),[work]),b=new independent.LinuxNativeCustody(path.join(root,"private"),[work]) as LinuxNativeCustody
  await a.initialize();await b.initialize()
  const results=await Promise.all(Array.from({length:16},(_,i)=>(i%2?a:b).retain("sample",String(i),String(i))))
  assert.ok(results.every(Boolean))
  for(let i=0;i<8;i++){
    const [,inventory]=await Promise.all([a.retain("sample",`scan-${i}`,String(i)),b.scan("sample")])
    assert.equal(inventory.length,17+i)
  }
  await assert.rejects(b.retain("sample","0","conflicting bytes"))
  assert.equal(await a.read("sample","0"),"0")
})
test("native fallback policy compares exact rule fields independently of JSON object key order",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const work=await fs.mkdtemp(path.join(base,"policy-order-")),file=path.join(work,"opencode.json")
  const rules=primaryPolicyStatements.map(rule=>({effect:rule.effect,resource:rule.resource,action:rule.action}))
  await fs.writeFile(file,JSON.stringify({policies:rules}));await requirePrimaryPolicy(work)
  await fs.writeFile(file,JSON.stringify({policies:rules.map((rule,i)=>i===0?{...rule,effect:"allow"}:rule)}))
  await assert.rejects(requirePrimaryPolicy(work))
  await fs.writeFile(file,JSON.stringify({policies:rules.map((rule,i)=>i===0?{...rule,extra:true}:rule)}))
  await assert.rejects(requirePrimaryPolicy(work))
})
test("shared runtime tools dispatch by session binding not the last registered project",async()=>{
  const transforms=new Set<(editor:any)=>void>(),tools=new Map<string,any>()
  const rebuild=()=>{tools.clear();for(const transform of transforms)transform({add:(tool:any)=>tools.set(tool.name,tool)})}
  const ctx={session:{},permission:{},tool:{transform:async(callback:(editor:any)=>void)=>{
    transforms.add(callback)
    try{rebuild()}catch(error){transforms.delete(callback);rebuild();throw error}
    return {dispose:async()=>{transforms.delete(callback);rebuild()}}
  }}} as unknown as Plugin.Context
  const router=new NativeSessionToolRouter(ctx)
  let ambiguous=false,readHold=false,executed=0
  const a=router.context("ses_a",async sid=>sid==="ses_a"||sid==="ses_worker_a")
  const b=router.context("ses_b",async sid=>{if(readHold)throw new NativeRuntimeReadHold(429);return sid==="ses_b"||ambiguous&&sid==="ses_a"})
  const definition=(owner:string)=>({name:"writhelm_work_command",description:"scoped command",options:{codemode:false},
    input:{type:"object",properties:{}},execute:async(_:unknown,actual:any)=>{executed++;return {content:owner+":"+actual.sessionID}}})
  const first=await a.tool.transform(editor=>editor.add(definition("project-a")))
  const captured=tools.get("writhelm_work_command")
  const second=await b.tool.transform(editor=>editor.add(definition("project-b")))
  assert.equal((await captured.execute({}, {sessionID:"ses_a"})).content,"project-a:ses_a")
  assert.equal((await captured.execute({}, {sessionID:"ses_b"})).content,"project-b:ses_b")
  assert.equal((await captured.execute({}, {sessionID:"ses_worker_a"})).content,"project-a:ses_worker_a")
  const beforeHold=executed;readHold=true
  const held=JSON.parse((await captured.execute({}, {sessionID:"ses_a"})).content)
  assert.equal(held.phase,"native-tool-admission-held");assert.equal(held.httpStatus,429)
  assert.equal(held.handlerDispatched,false);assert.equal(executed,beforeHold)
  readHold=false
  const attachedTools=new Map<string,any>()
  const attachment=await router.attach({tool:{
    transform:async(callback:any)=>{callback({add:(tool:any)=>attachedTools.set(tool.name,tool)})
      return {dispose:async()=>{attachedTools.clear()}}},
    reload:async()=>{},
  }} as any)
  assert.equal((await attachedTools.get("writhelm_work_command").execute({}, {sessionID:"ses_worker_a"})).content,
    "project-a:ses_worker_a","A worker location must receive the original executable router")
  await assert.rejects(attachedTools.get("writhelm_work_command").execute({}, {sessionID:"ses_unregistered"}))
  await attachment.dispose()
  assert.equal(attachedTools.size,0)
  await assert.rejects(captured.execute({}, {sessionID:"ses_unregistered"}))
  ambiguous=true;await assert.rejects(captured.execute({}, {sessionID:"ses_a"}));ambiguous=false
  await first.dispose()
  await assert.rejects(captured.execute({}, {sessionID:"ses_a"}))
  assert.equal((await captured.execute({}, {sessionID:"ses_b"})).content,"project-b:ses_b")
  router.close();await assert.rejects(captured.execute({}, {sessionID:"ses_b"}));await second.dispose()
})
test("automatic lifecycle enrolls distinct sessions before context and coalesces creation/prompt races",{timeout:10000},async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const root=await fs.mkdtemp(path.join(base,"automatic-primary-")),work=path.join(root,"work");await fs.mkdir(work)
  const hooks=new Map<string,(event:any)=>Promise<void>>(),queue:any[]=[]
  let wake:(()=>void)|undefined
  const emit=(sessionID:string)=>{queue.push({data:{sessionID}});wake?.()}
  // Goodwill (owner decision 3): every chat here is born ORDINARY — no governed pre-start deny
  // set. The activation path below must enroll and activate them exactly as before (the former
  // pre-start permission condition is removed), while never writing to session.permissions.
  const sessions=new Map<string,any>(["ses_first","ses_second","ses_failed"].map(sessionID=>[sessionID,{id:sessionID,location:{directory:work},permissions:[]}]))
  sessions.set("ses_reserved",{id:"ses_reserved",location:{directory:work},permissions:[],
    metadata:{writhelm:{kind:"passive-preparation-v1"}}})
  const hook=(domain:string)=>(name:string,callback:(event:any)=>Promise<void>)=>{
    hooks.set(domain+":"+name,callback);return Promise.resolve({dispose:async()=>{hooks.delete(domain+":"+name)}})
  }
  const ctx={app:{version:"2.2.5"},location:{directory:work,project:{id:"native_project"}},
    session:{get:async({sessionID}:any)=>sessions.get(sessionID),context:async()=>[],
      update:async({sessionID,permissions}:any)=>{sessions.get(sessionID)!.permissions=permissions},hook:hook("session")},
    tool:{hook:hook("tool")},permission:{hook:hook("permission")},
    event:{subscribe:({signal}:any)=>({async *[Symbol.asyncIterator](){
      signal.addEventListener("abort",()=>wake?.(),{once:true})
      while(!signal.aborted){if(queue.length)yield queue.shift();else await new Promise<void>(resolve=>{wake=resolve})}
    }})}} as unknown as Plugin.Context
  let enter!:()=>void,release!:()=>void
  const entered=new Promise<void>(resolve=>{enter=resolve}),released=new Promise<void>(resolve=>{release=resolve})
  const enrollments:string[]=[],activations:string[]=[],closed:string[]=[]
  const toolAdmissions:Array<{sessionID:string;toolName:string|undefined}>=[]
  let assignmentAttached=false
  const enrollment={openSession:async(sessionID:string)=>{
    enrollments.push(sessionID)
    return {sessionID,workRoot:work,projectId:id,controllerId:id,principalId:id,credentialId:id,token:"MOCK_SCOPED_SECRET_NOT_IN_CONTEXT"}
  }}
  const governor=await registerAutomaticPrimaryGovernor(ctx,new LinuxNativeCustody(path.join(root,"private"),[work]),enrollment,async binding=>{
    activations.push(binding.sessionID)
    if(binding.sessionID==="ses_first"){enter();await released}
    if(binding.sessionID==="ses_failed")throw Error("MOCK unavailable native runtime")
    return {sessionID:binding.sessionID,projectId:id,workRoot:work,role:"controller" as const,current:async()=>{},
      admitPrompt:async()=>{},admitContext:async()=>{},admitModel:async()=>{},admitTool:async(sessionID:string,toolName?:string)=>{toolAdmissions.push({sessionID,toolName})},admitGenerate:async()=>{},admitCompaction:async()=>{},
      close:async()=>{closed.push(binding.sessionID)}}
  },async sessionID=>sessionID==="ses_reserved"&&assignmentAttached?{
    sessionID,projectId:id,workRoot:work,role:"assignment" as const,current:async()=>{},
    admitPrompt:async()=>{},admitContext:async()=>{},admitModel:async()=>{},admitTool:async()=>{},
    admitGenerate:async()=>{},admitCompaction:async()=>{},close:async()=>{},
  }:undefined)
  try {
    await assert.rejects(governor.ensure("ses_reserved"))
    assert.equal(enrollments.includes("ses_reserved"),false,"A not-yet-attached passive receiver cannot become a planner")
    assignmentAttached=true
    assert.equal((await governor.ensure("ses_reserved")).role,"assignment")
    assert.equal(enrollments.includes("ses_reserved"),false,"Later exact role attachment must not enroll a worker as a planner")
    emit("ses_foreign_unavailable")
    emit("ses_first");await entered
    const first=hooks.get("session:prompt")!({sessionID:"ses_first",prompt:{text:"ordinary owner task"}})
    const second={sessionID:"ses_second",system:[] as any[],tools:{shell:{},read:{},question:{},writhelm_work_command:{}}}
    await hooks.get("session:context")!(second)
    assert.deepEqual(Object.keys(second.tools),["read","question","writhelm_work_command"])
    assert.ok(second.system.some(part=>part.text.startsWith(primaryInstructions)))
    assert.equal(JSON.stringify(second).includes("MOCK_SCOPED_SECRET"),false)
    assert.equal(enrollments.filter(session=>session==="ses_first").length,1)
    release();await first;await governor.ensure("ses_first")
    assert.equal(activations.filter(session=>session==="ses_first").length,1)
    // An ordinary-born chat activates through registration/enrollment with its rights untouched:
    // no deny-set injection, no normalization write — the exact empty set it was born with.
    assert.deepEqual(sessions.get("ses_first").permissions,[])
    await assert.rejects(hooks.get("tool:execute.before")!({sessionID:"ses_second",tool:"shell"}))
    await hooks.get("tool:execute.before")!({sessionID:"ses_second",tool:"read"})
    assert.deepEqual(toolAdmissions,[{sessionID:"ses_second",toolName:"read"}],"Actual tool identity must reach the scoped runtime guard")
    await assert.rejects(hooks.get("session:model.request")!({sessionID:"ses_failed",kind:"primary"}))
    await assert.rejects(hooks.get("session:prompt")!({sessionID:"ses_failed",prompt:{text:"retry"}}))
    assert.equal(activations.filter(session=>session==="ses_failed").length,1)
    const permission={sessionID:"ses_failed",action:"edit",effect:"allow"}
    await hooks.get("permission:evaluate")!(permission);assert.equal(permission.effect,"deny")
  }finally{release();await governor.close()}
  assert.deepEqual(closed.sort(),["ses_first","ses_second"])
})
test("automatic enrollment sends only native session identity and never accepts mismatched scoped credentials",async()=>{
  const proof=new Uint8Array(32).fill(7),secret=Buffer.alloc(32,9).toString("base64url")
  let calls=0
  const expected={formatVersion:1,kind:"session-enrolled",sessionID:"ses_new",workRoot:"/synthetic/test-project",projectId:id,
    controllerId:id,principalId:id,credentialId:id,token:`wh1.${id}.${id}.${secret}`}
  let reply:unknown=expected
  const client=new AutomaticEnrollmentClient("http://127.0.0.1:18671",proof,id,async(url,options)=>{
    calls++;assert.equal(url,"http://127.0.0.1:18671/internal/enrollment/v1")
    assert.deepEqual(JSON.parse(options!.body as string),{formatVersion:1,operation:"open-session",sessionID:"ses_new"})
    const headers=options!.headers as Record<string,string>
    assert.equal(headers["X-Writhelm-Enrollment-Proof"],Buffer.from(proof).toString("base64url"))
    assert.equal(headers.Authorization,undefined)
    assert.equal(options!.redirect,"error")
    return new Response(JSON.stringify(reply),{status:200})
  })
  assert.equal((await client.openSession("ses_new")).token,expected.token)
  reply={...expected,sessionID:"ses_other"};await assert.rejects(client.openSession("ses_new"))
  reply={...expected,token:expected.token.replace(`wh1.${id}.`,"wh1.00000000-0000-0000-0000-000000000002.")}
  await assert.rejects(client.openSession("ses_new"))
  reply={...expected,ownerToken:expected.token};await assert.rejects(client.openSession("ses_new"))
  await assert.rejects(client.openSession("../../project"));assert.equal(calls,4)
  let uncertainCalls=0
  const uncertain=new AutomaticEnrollmentClient("http://127.0.0.1:18671",proof,id,async()=>{uncertainCalls++;throw Error("MOCK lost enrollment reply")})
  await assert.rejects(uncertain.openSession("ses_new"));assert.equal(uncertainCalls,1)
  let busyCalls=0
  const busy=new AutomaticEnrollmentClient("http://127.0.0.1:18671",proof,id,async()=>{
    busyCalls++;return busyCalls===1?new Response("",{status:429}):new Response(JSON.stringify(expected),{status:200})
  })
  assert.equal((await busy.openSession("ses_new")).token,expected.token);assert.equal(busyCalls,2)
  let failedCalls=0
  const failed=new AutomaticEnrollmentClient("http://127.0.0.1:18671",proof,id,async()=>{failedCalls++;return new Response("",{status:503})})
  await assert.rejects(failed.openSession("ses_new"));assert.equal(failedCalls,1)
})
test("package server entrypoint refuses absent trusted bootstrap instead of presenting GUI-only governance",async()=>{
  const previous=process.env.WRITHELM_PRIMARY_ROOT
  delete process.env.WRITHELM_PRIMARY_ROOT
  try{await assert.rejects(Promise.resolve().then(()=>primaryServer.setup({app:{version:"2.2.5"}} as unknown as Plugin.Context)))}
  finally{if(previous!==undefined)process.env.WRITHELM_PRIMARY_ROOT=previous}
})
async function fixture(withApproval=false,strictDisplay=false) {
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const root=await fs.mkdtemp(path.join(base,"primary-")),work=path.join(root,"work")
  await fs.mkdir(work);await fs.writeFile(path.join(work,"README.md"),"existing project, read-only")
  await installFreshPrimaryPolicy(work)
  const hooks=new Map<string,(event:any)=>Promise<void>>(),tools=new Map<string,any>(),sessions=new Map<string,any>()
  let readable=true,scope:"controller"|"assignment"="controller",binds=0,knowledgeReads=0
  let role:"planner"|"importer"|"awaiting-consent"|"held"="planner"
  const bound=new Set<string>()
  for(const sessionID of ["ses_primary","ses_competitor","ses_child"])
    // Goodwill (owner decision 3): governor sessions are born ORDINARY — no governed pre-start
    // deny set (the former enrollment condition is removed); the adapter never touches their
    // rights, and the planner surface is per-request context supply only.
    sessions.set(sessionID,{id:sessionID,location:{directory:work},parentID:sessionID==="ses_child"?"ses_primary":undefined,
      permissions:[]})
  const hook=(domain:string)=>(name:string,callback:(event:any)=>Promise<void>)=>{
    hooks.set(domain+":"+name,callback);return Promise.resolve({dispose:async()=>{hooks.delete(domain+":"+name)}})
  }
  let knowledgeReply=contextJSON({formatVersion:1,kind:"read",operation:"list_documents",basis:{algorithm:"sha1",hex:"a".repeat(40)},
    data:{snapshotId:id,nextCursor:null,complete:true,items:[]}})
  let responder:((route:string,raw:string)=>string)|undefined
  const registry={scopeKind:(id:string)=>bound.has(id)?scope:undefined,bound:(id:string)=>bound.has(id),
    importMode:async()=>({role,importId:role==="planner"?null:id,phase:null,version:null,generation:null}),
    restore:async()=>false,
    bind:async(sessionID:string)=>{binds++;bound.add(sessionID)},inspect:async()=>({scope,credentialId:id}),
    sourceIdentity:async()=>{if(!readable)throw Error("MOCK current READ withdrawn");return {scope,projectId:id,controllerId:id}},
    planningKnowledgeChannel:async(actual:any)=>({scope,projectID:id,readBinding:contextJSON({
      storeId:id,projectId:id,controllerId:id,sessionID:actual.sessionID,principalId:id,scope,
      delegationId:null,assignmentId:null,executionGeneration:null,bindingJSON:null}),
       send:async(route:string,raw:string)=>{knowledgeReads++;return responder?responder(route,raw):knowledgeReply}})} as unknown as NativeCredentialRegistry
  const ctx={app:{version:"2.2.5"},location:{directory:work},
    session:{get:async({sessionID}:{sessionID:string})=>sessions.get(sessionID),context:async()=>[],
      update:async({sessionID,permissions}:{sessionID:string;permissions:unknown})=>{sessions.get(sessionID).permissions=permissions},hook:hook("session")},
    permission:{hook:hook("permission")},tool:{hook:hook("tool"),reload:async()=>{},
      transform:async(callback:(editor:any)=>void)=>{callback({add:(t:any)=>tools.set(t.name,t)});return {dispose:async()=>tools.clear()}}}} as unknown as Plugin.Context
  const custody=new LinuxNativeCustody(path.join(root,"private"),[work]);await custody.initialize()
  const delivery=new ApprovalDelivery(custody)
  const display=new ReviewDisplayCustody(custody)
  const governor=await registerPrimaryGovernor(ctx,registry,custody,
    {workRoot:work,controllerId:id,controllerCredentialId:id,projectId:id,schemas:{"work-command3":"synthetic schema fixture"},
       ...(withApproval?{approvalDelivery:delivery}:{}),...(strictDisplay?{reviewDisplay:{storeId:id,custody:display}}:{})})
  const invoke=(name:string,event:any)=>hooks.get(name)!(event)
  return {root,work,hooks,tools,sessions,governor,invoke,delivery,display,reply:(raw:string)=>{knowledgeReply=raw},
    respond:(callback:(route:string,raw:string)=>string)=>{responder=callback},
    setRole:(value:typeof role)=>{role=value},
    binds:()=>binds,knowledgeReads:()=>knowledgeReads,revoke:()=>{readable=false},assignment:()=>{scope="assignment"}}
}

test("canonical import role replaces planner in the same chat and freezes cached ordinary tools",async()=>{
  const f=await fixture()
  try{
    await f.invoke("session:prompt",{sessionID:"ses_primary"})
    f.setRole("awaiting-consent")
    await assert.rejects(()=>f.invoke("session:context",{sessionID:"ses_primary",system:[],tools:{read:{}}}))
    f.setRole("importer")
    for(const action of ["glob","grep"]){
      const permission={sessionID:"ses_primary",action,effect:"allow"}
      await f.invoke("permission:evaluate",permission)
      assert.equal(permission.effect,"allow","Current importer needs native read-only discovery")
    }
    for(const action of ["shell","edit","execute","subagent"]){
      const permission={sessionID:"ses_primary",action,effect:"allow"}
      await f.invoke("permission:evaluate",permission);assert.equal(permission.effect,"deny")
    }
    const event={sessionID:"ses_primary",system:[] as any[],tools:{read:{},shell:{},writhelm_import_read:{},writhelm_prepare_task:{}}}
    await f.invoke("session:context",event)
    assert.match(event.system[0].text,/IMPORTER/)
    assert.doesNotMatch(event.system[0].text,/You are the Writhelm primary PLANNER/)
    assert.deepEqual(Object.keys(event.tools),["read","writhelm_import_read"])
    await assert.rejects(()=>f.invoke("tool:execute.before",{sessionID:"ses_primary",tool:"writhelm_prepare_task"}))
    f.setRole("held")
    for(const action of ["glob","grep"]){
      const permission={sessionID:"ses_primary",action,effect:"allow"}
      await f.invoke("permission:evaluate",permission);assert.equal(permission.effect,"deny")
    }
    await assert.rejects(()=>f.invoke("tool:execute.before",{sessionID:"ses_primary",tool:"read"}))
    f.setRole("planner")
    for(const action of ["glob","grep"]){
      const permission={sessionID:"ses_primary",action,effect:"allow"}
      await f.invoke("permission:evaluate",permission);assert.equal(permission.effect,"deny")
    }
    const finished={sessionID:"ses_primary",system:[] as any[],tools:{read:{},writhelm_import_read:{},writhelm_prepare_task:{}}}
    await f.invoke("session:context",finished)
    assert.match(finished.system[0].text,/primary PLANNER/)
    assert.deepEqual(Object.keys(finished.tools),["read","writhelm_prepare_task"])
    assert.equal(f.binds(),1)
  }finally{await f.governor.close()}
})

test("typed review uses a single submit command and delivers the exact native panel without per-source reads",async()=>{
  const f=await fixture(true)
  try{
    await f.invoke("session:prompt",{sessionID:"ses_primary",messageID:"msg_review",prompt:{text:"Prepare proposal"}})
    const actual={sessionID:"ses_primary",signal:new AbortController().signal}
    const revision=prepareKnowledgeDocument(id,id,id,[{id:"TECH-01",title:"Proposal",text:"Exact text."}],"")
    f.reply(contextJSON({formatVersion:1,kind:"read",operation:"read_revision",basis:{algorithm:"sha1",hex:"a".repeat(40)},
      data:{...revision,bodyDigest:createHash("sha256").update(revision.body).digest("hex"),proposedBy:id}}))
    const observed=await f.tools.get("writhelm_knowledge_read").execute({operation:"read_revision",
      documentId:revision.revisionKey.document.documentId,revisionId:revision.revisionKey.revisionId,
      revisionDigest:revision.revisionDigest,format:"canonical"},actual)
    let commands=0,reads=0,requestId=""
    const bundleFixture=JSON.parse(await fs.readFile(new URL("../../tests/fixtures/bundle.json",import.meta.url),"utf8"))
    f.respond((route,raw)=>{
      const value=JSON.parse(raw)
      if(route==="commands"){
        commands++;assert.equal(value.operation,"submit_review");requestId=value.payload.requestId
        return contextJSON({kind:"settled",outcome:{kind:"success",operation:"submit_review",result:requestId}})
      }
      reads++;assert.equal(value.subject.id,requestId)
      if(value.operation==="read_review_bundle"){
        const bundle=JSON.parse(JSON.stringify(bundleFixture).replaceAll(bundleFixture.data.request.payload.projectId,id))
        bundle.data.request.key=requestId;bundle.data.request.payload.requestDigest="a".repeat(64)
        bundle.data.request.payload.packetDigest="b".repeat(64)
        bundle.data.actionable=false;bundle.data.blockers=["FORBIDDEN"]
        bundle.data.feedbackAllowed=false;bundle.data.approvalBlockers=["UNAPPROVED_INPUT"]
        return JSON.stringify(bundle)
      }
      assert.equal(value.operation,"read_request")
      return contextJSON({kind:"read",operation:"read_request",data:{record:{family:"requests",key:requestId,payload:{
        projectId:id,requestDigest:"a".repeat(64),packetDigest:"b".repeat(64)}}}})
    })
    const result=await f.tools.get("writhelm_request_review").execute({intentId:"atomic-native-review",reviewLanguage:"ru",
      items:[{key:"TECH-01",target:{reference:observed.metadata.writhelmReadReference,clauseId:"TECH-01"},before:null}],
      question:"Review?",scope:"Proposal only.",rationale:"Exact synthetic input.",consequences:["Named point."],
      alternatives:[],uncertainties:[],contexts:[],dependencies:[],informationGaps:[],
      presentations:[{language:"ru",sourceLanguage:"en",items:[{itemKey:"TECH-01",title:"Предложение",text:"Точный текст."}]}]},actual)
    assert.equal(commands,1);assert.equal(reads,2) // only post-success readiness/delivery, no source preparation calls
    assert.match(result.content,/Native approval panel: preparation-error/)
    assert.match(result.content,/UNAPPROVED_INPUT/);assert.match(result.content,/ERROR: approval preparation failed/)
    assert.equal(await f.delivery.current("ses_primary",id),undefined)
  }finally{await f.governor.close()}
})

test("actual interface language gates delivery; exact same-language source needs no fake translation",async()=>{
  const f=await fixture(true,true)
  try{
    await f.invoke("session:prompt",{sessionID:"ses_primary",messageID:"msg_display",prompt:{text:"Review"}})
    const example=JSON.parse(await fs.readFile(new URL("../../tests/fixtures/bundle.json",import.meta.url),"utf8"))
    const bundle=JSON.parse(JSON.stringify(example).replaceAll(example.data.request.payload.projectId,id))
    bundle.data.request.key=id;bundle.data.request.payload.requestDigest="a".repeat(64)
    bundle.data.request.payload.packetDigest="b".repeat(64);bundle.data.approvalBlockers=[]
    f.respond((_route,raw)=>{
      const input=JSON.parse(raw)
      if(input.operation==="read_request")return contextJSON({kind:"read",operation:"read_request",
        data:{record:bundle.data.request}})
      return JSON.stringify(bundle)
    })
    await f.display.rememberInterface(id,id,"ses_primary","ru")
    const actual={sessionID:"ses_primary",signal:new AbortController().signal}
    const held=await f.tools.get("writhelm_open_approval").execute({requestId:id},actual)
    assert.match(held.content,/preparation-error/);assert.match(held.content,/APPROVAL_PREPARATION_FAILED/)
    assert.equal(await f.delivery.current("ses_primary",id),undefined)
    await f.display.rememberInterface(id,id,"ses_primary","en")
    await f.display.retainSourceLanguage({storeId:id,projectId:id,sessionID:"ses_primary",requestId:id,
      requestDigest:"a".repeat(64),packetDigest:"b".repeat(64)},"en")
    const prepared=await f.tools.get("writhelm_open_approval").execute({requestId:id},actual)
    assert.match(prepared.content,/requested/);assert.match(prepared.content,/"displayReady":true/)
    assert.equal((await f.delivery.current("ses_primary",id))?.requestId,id)
  }finally{await f.governor.close()}
})

test("native server import closure never depends on renderer-only GUI SDK modules",async()=>{
  const seen=new Set<string>()
  async function visit(file:URL):Promise<void>{
    if(seen.has(file.href))return
    seen.add(file.href)
    const source=await fs.readFile(file,"utf8")
    for(const match of source.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)(["'])([^"']+)\1/g)){
      const spec=match[2]
      assert.ok(!spec.startsWith("@opencode/plugin/gui")&&!spec.includes("@opencode/plugin/dist/gui/"),
        "Renderer SDK in native server import closure: "+file.pathname.split("/").pop())
      if(spec.startsWith(".")&&/\.(?:js|cjs)$/.test(spec))await visit(new URL(spec,file))
    }
  }
  await visit(new URL("../src/primary-server.js",import.meta.url))
  assert.ok(seen.size>20,"Inspect the actual emitted transitive server graph, not one source line")
})

test("approval tool resolves exact digests itself, retains originating chat and rechecks current access",async()=>{
  const f=await fixture(true)
  try{
    await f.invoke("session:prompt",{sessionID:"ses_primary",messageID:"msg_review",prompt:{text:"Prepare the contract"}})
    const tool=f.tools.get("writhelm_open_approval"),actual={sessionID:"ses_primary",signal:new AbortController().signal}
    f.reply(contextJSON({kind:"read",operation:"read_request",data:{record:{family:"requests",key:id,payload:{
      projectId:id,requestDigest:"a".repeat(64),packetDigest:"b".repeat(64)}}}}))
    const result=await tool.execute({requestId:id},actual)
    assert.match(result.content,/preparation-error/);assert.match(result.content,/READINESS_UNAVAILABLE/)
    assert.equal(result.content.includes("a".repeat(64)),false)
    assert.match(result.metadata.writhelmReviewReference,/^writhelm-review\/v1\//)
    assert.equal(await f.delivery.current("ses_primary",id),undefined)
    assert.equal(await f.delivery.current("ses_competitor",id),undefined)
    await assert.rejects(tool.execute({requestId:id,requestDigest:"c".repeat(64)},actual))
    f.reply(contextJSON({kind:"read",operation:"read_request",data:{record:{family:"requests",key:id,payload:{
      projectId:"00000000-0000-0000-0000-000000000002",requestDigest:"a".repeat(64),packetDigest:"b".repeat(64)}}}}))
    await assert.rejects(tool.execute({requestId:id},actual))
    f.revoke();await assert.rejects(tool.execute({requestId:id},actual))
  }finally{await f.governor.close()}
})

test("malformed knowledge listing points to its read contract, not service unavailability",async()=>{
  const f=await fixture()
  try{
    await f.invoke("session:prompt",{sessionID:"ses_primary",messageID:"msg_read",prompt:{text:"Inspect current project"}})
    const tool=f.tools.get("writhelm_knowledge_read"),actual={sessionID:"ses_primary",signal:new AbortController().signal}
    assert.match(tool.description,/knowledge-read1/)
    const invalid=await tool.execute({json:JSON.stringify({projectId:id,operation:"list"})},actual)
    assert.match(invalid.content,/INVALID_READ_INPUT/);assert.equal(f.knowledgeReads(),0)
    const valid=await tool.execute({json:JSON.stringify({formatVersion:1,projectId:id,operation:"list_documents",subject:{cursor:null,pageSize:32}}),format:"canonical"},actual)
    assert.equal(JSON.parse(valid.content).kind,"read");assert.equal(f.knowledgeReads(),1)
    f.revoke()
    await assert.rejects(tool.execute({json:'{"operation":"list"}'},actual))
  }finally{await f.governor.close()}
})

test("flat knowledge read parameters work first try and misshapen input returns named recoverable faults",async()=>{
  const f=await fixture()
  try{
    await f.invoke("session:prompt",{sessionID:"ses_primary",messageID:"msg_flat",prompt:{text:"Inspect current project"}})
    const tool=f.tools.get("writhelm_knowledge_read"),actual={sessionID:"ses_primary",signal:new AbortController().signal}
    assert.equal(f.tools.has("writhelm_knowledge_command"),false,"raw knowledge command surface is retired; commands route through preparation helpers")
    let sent:{route:string;value:any}|undefined
    f.respond((route,raw)=>{sent={route,value:JSON.parse(raw)};return contextJSON({formatVersion:1,kind:"read",operation:"list_documents",
      basis:{algorithm:"sha1",hex:"a".repeat(40)},data:{snapshotId:id,nextCursor:null,complete:true,items:[]}})})
    const listed=await tool.execute({operation:"list_documents"},actual)
    assert.equal(f.knowledgeReads(),1)
    assert.equal(sent?.route,"reads")
    assert.deepEqual(sent?.value.subject,{cursor:null,pageSize:32})
    assert.match(listed.content,/complete/)
    await assert.rejects(tool.execute({operation:"list_documents",subject:'{"cursor":null}'},actual),/UNKNOWN_PARAMETER: 'subject'/)
    await assert.rejects(tool.execute({formatVersion:"1",operation:"list_projects",pageSize:"32"},actual),/UNKNOWN_PARAMETER: 'formatVersion'/)
    await assert.rejects(tool.execute({operation:"no_such_read"},actual),/UNKNOWN_OPERATION/)
    await assert.rejects(tool.execute({operation:"read_manifest"},actual),/MISSING_PARAMETER: knowledge read 'read_manifest' requires id/)
    await assert.rejects(tool.execute({reference:"wr1_"+"A".repeat(24),cursor:"x"},actual),/AMBIGUOUS_PARAMETER/)
    assert.equal(f.knowledgeReads(),1) // input faults send nothing to the service
  }finally{await f.governor.close()}
})

test("ordinary broad primary prompt binds once, preserves owner input and cannot dispatch cached shell/patch/subagent",async()=>{
  const f=await fixture()
  try{
    const prompt={sessionID:"ses_primary",messageID:"msg_first",prompt:{text:"Build a community chess tournament tracker with pairings, scores, standings and CSV export"}}
    await f.invoke("session:prompt",prompt)
    assert.equal(prompt.prompt.text,"Build a community chess tournament tracker with pairings, scores, standings and CSV export")
    assert.equal(f.binds(),1)
    const request={sessionID:"ses_primary",system:[],tools:{shell:{},patch:{},subagent:{},read:{},question:{},writhelm_work_command:{}}}
    await f.invoke("session:context",request)
    assert.deepEqual(Object.keys(request.tools),["read","question","writhelm_work_command"])
    assert.ok(request.system.some((part:{text:string})=>part.text.startsWith(primaryInstructions)))
    assert.ok(primaryInstructions.includes("Clarify consequential missing requirements"))
    assert.ok(primaryInstructions.includes("deterministic non-LLM operation"))
    assert.ok(primaryInstructions.includes("you cannot supply their independent review"))
    // Re-taught pin (goodwill, owner decision 3): an ordinary chat enrolls as the controller with
    // its born rights untouched — no governed deny-set is required, injected or normalized.
    assert.deepEqual(f.sessions.get("ses_primary").permissions,[])
    for(const tool of ["shell","patch","subagent","newly_registered_mutator"])
      await assert.rejects(f.invoke("tool:execute.before",{sessionID:"ses_primary",tool}))
    await f.invoke("tool:execute.before",{sessionID:"ses_primary",tool:"question"})
    for(const kind of ["generate","title","compaction"])
      await assert.rejects(f.invoke("session:model.request",{sessionID:"ses_primary",kind}))
    await assert.rejects(f.invoke("session:generate",{sessionID:"ses_primary",messages:[]}))
    await assert.rejects(f.invoke("session:compaction",{sessionID:"ses_primary",result:{summary:"untrusted prefilled summary"}}))
    const permission={sessionID:"ses_primary",action:"shell",effect:"allow",resources:["*"]}
    await f.invoke("permission:evaluate",permission);assert.equal(permission.effect,"deny")
    const question={sessionID:"ses_primary",action:"question",effect:"allow",resources:["*"]}
    await f.invoke("permission:evaluate",question);assert.equal(question.effect,"allow")
    await assert.rejects(f.invoke("session:prompt",{...prompt,sessionID:"ses_child"}))
    await assert.rejects(f.invoke("session:prompt",{...prompt,sessionID:"ses_competitor"}))
    f.revoke();await assert.rejects(f.invoke("session:context",request))
    await assert.rejects(f.invoke("tool:execute.before",{sessionID:"ses_primary",tool:"writhelm_work_command"}))
  }finally{await f.governor.close()}
})

test("primary installs candidate-commit loop and planned umbrella review without adding a per-patch reviewer or write tool",async()=>{
  const f=await fixture()
  try{
    await f.invoke("session:prompt",{sessionID:"ses_primary"})
    const request={sessionID:"ses_primary",system:[] as Array<{type:string;text:string}>,tools:{read:{},question:{},shell:{},patch:{},subagent:{}}}
    await f.invoke("session:context",request)
    const policy=request.system.map(part=>part.text).join("\n")
    for(const rule of [
      "planner -> bounded executor -> planner bearing-point control",
      "deterministic application and targeted tests -> local commit-candidate",
      "diagnostic/author-side, not independent review",
      "not independently verified, accepted, integrated or published",
      "Do not launch a new LLM applicator or independent reviewer for each small known patch",
      "Before execution, plan a bounded coherent umbrella task/MR",
      "independent gate before acceptance/integration",
      "whole exact selected MR diff against requirements",
      "Do not postpone, remove or weaken any existing prescribed earlier independent gate",
      "retain justified unaffected evidence",
      "new exact subject under the actual assignment/freshness rules",
    ])assert.ok(policy.includes(rule),rule)
    assert.deepEqual(Object.keys(request.tools),["read","question"])
    assert.equal(f.tools.has("writhelm_apply_patch"),false)
    await assert.rejects(f.invoke("tool:execute.before",{sessionID:"ses_primary",tool:"patch"}))
    await assert.rejects(f.invoke("tool:execute.before",{sessionID:"ses_primary",tool:"subagent"}))
  }finally{await f.governor.close()}
})

test("native read retains owner/secret restrictions and primary cannot grant external-directory access",async()=>{
  const f=await fixture()
  try{
    await f.invoke("session:prompt",{sessionID:"ses_primary"})
    await f.invoke("tool:execute.before",{sessionID:"ses_primary",tool:"read"})
    for(const effect of ["allow","ask","deny"]){
      const permission={sessionID:"ses_primary",action:"read",resources:[".env"],effect}
      await f.invoke("permission:evaluate",permission);assert.equal(permission.effect,effect)
    }
    const external={sessionID:"ses_primary",action:"external_directory",resources:["/private/*"],effect:"allow"}
    await f.invoke("permission:evaluate",external);assert.equal(external.effect,"deny")
    const ownerRestriction={action:"read",resource:"private.txt",effect:"deny"}
    f.sessions.get("ses_primary").permissions.push(ownerRestriction)
    await f.invoke("session:model.request",{sessionID:"ses_primary",kind:"primary"})
    assert.ok(f.sessions.get("ses_primary").permissions.some((r:unknown)=>JSON.stringify(r)===JSON.stringify(ownerRestriction)))
    f.revoke();await assert.rejects(f.invoke("tool:execute.before",{sessionID:"ses_primary",tool:"read"}))
  }finally{await f.governor.close()}
})

test("concurrent root selection has one durable winner; unknown direct model/tool/compaction paths hold",async()=>{
  const f=await fixture()
  try{
    await assert.rejects(f.invoke("session:model.request",{sessionID:"ses_primary"}))
    await assert.rejects(f.invoke("tool:execute.before",{sessionID:"ses_child",tool:"shell"}))
    const replies=await Promise.allSettled(["ses_primary","ses_competitor"].map(sessionID=>f.invoke("session:prompt",{sessionID})))
    assert.equal(replies.filter(r=>r.status==="fulfilled").length,1)
    assert.equal(f.binds(),1)
    const winner=replies[0]!.status==="fulfilled"?"ses_primary":"ses_competitor"
    await assert.rejects(f.invoke("session:compaction",{sessionID:winner}))
    // Re-taught pin (goodwill): the adapter never rewrites permissions — there is no governed
    // set to normalize toward anymore — so a permissive rule pushed after enrollment persists
    // in session state exactly as born-plus-owner-choice, while actual enforcement stays with
    // the unchanged permission:evaluate policy layer below.
    f.sessions.get(winner).permissions.push({action:"shell",resource:"*",effect:"allow"})
    await f.invoke("session:model.request",{sessionID:winner,kind:"primary"})
    assert.deepEqual(f.sessions.get(winner).permissions,[{action:"shell",resource:"*",effect:"allow"}],
      "No post-start permission write may occur")
    const stale={sessionID:winner,action:"shell",effect:"allow",resources:["*"]}
    await f.invoke("permission:evaluate",stale);assert.equal(stale.effect,"deny","The policy layer still denies the stale allow")
    const unrelated="ses_unrelated"
    f.sessions.set(unrelated,{id:unrelated,location:{directory:path.join(f.root,"unrelated")},permissions:[]})
    const other={sessionID:unrelated,system:[],tools:{shell:{}}}
    await f.invoke("session:context",other);assert.deepEqual(Object.keys(other.tools),["shell"])
    const permission={sessionID:unrelated,effect:"allow"}
    await f.invoke("permission:evaluate",permission);assert.equal(permission.effect,"allow")
  }finally{await f.governor.close()}
})

test("planning knowledge transport cannot approve, administer, dispatch another project or change version",async()=>{
  let posts=0,retains=0
  const channel=boundedPlanningKnowledgeChannel(id,"http://127.0.0.1:18001","wh1.fixture",{retain:async(_b,_k,raw)=>{retains++;return raw}},"MOCK primary binding",async(_url,init)=>{
    posts++;assert.equal(String(_url),"http://127.0.0.1:18001/api/v1/commands")
    assert.equal(new Headers(init!.headers).get("Authorization"),"Bearer wh1.fixture")
    return new Response('{"kind":"error","code":"MOCK_DOMAIN_REJECTION"}')
  })
  const command={formatVersion:1,projectId:id,requestKey:id,operation:"request_approval",payload:{}}
  for(const altered of [{...command,operation:"resolve_approval"},{...command,operation:"rotate_credential"},
    {...command,projectId:"foreign"},{...command,formatVersion:3}])
    await assert.rejects(channel.send("commands",JSON.stringify(altered),new AbortController().signal))
  assert.equal(posts,0);assert.equal(retains,0)
  const reply=await channel.send("commands",JSON.stringify(command),new AbortController().signal)
  assert.equal(posts,1);assert.equal(retains,1);assert.ok(reply.includes("MOCK_DOMAIN_REJECTION"));assert.equal(reply.includes("wh1.fixture"),false)
})

test("native fallback policy is mandatory and existing project configuration is not overwritten",async()=>{
  const f=await fixture()
  try{
    await requirePrimaryPolicy(f.work)
    const other=path.join(f.root,"other");await fs.mkdir(other)
    const original='{"policies":[],"description":"USER_CONFIGURATION"}\n'
    await fs.writeFile(path.join(other,"opencode.json"),original)
    await assert.rejects(installFreshPrimaryPolicy(other))
    assert.equal(await fs.readFile(path.join(other,"opencode.json"),"utf8"),original)
    const policy=JSON.parse(await fs.readFile(path.join(f.work,"opencode.json"),"utf8"))
    assert.deepEqual(policy.policies,[{action:"tool.use",resource:"*",effect:"deny"},
       {action:"tool.use",resource:"question:*",effect:"allow"},{action:"tool.use",resource:"read:*",effect:"allow"},
       {action:"tool.use",resource:"glob:*",effect:"allow"},{action:"tool.use",resource:"grep:*",effect:"allow"},
      {action:"tool.use",resource:"writhelm_*:*",effect:"allow"}])
  }finally{await f.governor.close()}
})

/** Satellite-detection fixtures for the control-plane-only tolerance
 * (H1-PLANNER-REGISTRATION-001 A5, D4): a trusted automatic bootstrap whose
 * nativeRegistrationFile the installation never creates. Every case provisions the real
 * protected bootstrap custody through provisionAutomaticPrimary, then observes the detection
 * and the plugin-level branch it selects. No serve, credential or network is claimed. */
async function satelliteInstallation(registration:"absent"|"malformed"){
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"satellite-tolerance-"))
  const work=await fs.mkdtemp(path.join(base,"satellite-work-"))
  const registrationFile=path.join(area,"native-registration.json")
  await provisionAutomaticPrimary({root:area,forbiddenAreas:[work],storeId:id,
    serviceOrigin:"http://127.0.0.1:18671",nativeOrigin:"http://127.0.0.1:18672",
    nativeRegistrationFile:registrationFile,clientPolicyFile:path.join(area,"profile/opencode.json"),
    plugin:path.join(area,"plugin"),schemas:{"work-command3":"explicit synthetic schema"}})
  if(registration==="malformed")await fs.writeFile(registrationFile,"{not-json")
  return {area,work,registrationFile,async close(){await fs.rm(area,{recursive:true,force:true});await fs.rm(work,{recursive:true,force:true})}}
}
test("an absent registration file is a control-plane-only installation: every serve is a satellite",async()=>{
  const installation=await satelliteInstallation("absent")
  const previous=process.env.WRITHELM_PRIMARY_ROOT
  try{
    process.env.WRITHELM_PRIMARY_ROOT=installation.area
    assert.equal(await automaticSatelliteServe(installation.work),true,
      "ENOENT of the bootstrap's nativeRegistrationFile means no governed serve exists")
  }finally{
    if(previous===undefined)delete process.env.WRITHELM_PRIMARY_ROOT;else process.env.WRITHELM_PRIMARY_ROOT=previous
    await installation.close()
  }
})
test("the control-plane-only plugin load registers the planner RPC and the session-keyed satellite layer",async()=>{
  const installation=await satelliteInstallation("absent")
  const previous=process.env.WRITHELM_PRIMARY_ROOT
  try{
    process.env.WRITHELM_PRIMARY_ROOT=installation.area
    // Effect-shell double mirroring registered-runtime.test.ts: only the domains the load path
    // touches are real; every other access is an auto-stub returning a settled registration.
    const rpcDefinitions:unknown[]=[]
    const hooks:Record<string,unknown>={}
    const tools=new Map<string,unknown>()
    const registration={dispose:Effect.void}
    const autoStub=new Proxy(function(){},{
      get:(_t:unknown,property:string|symbol)=>{
        if(property===Symbol.toPrimitive)return ()=>"stub"
        return autoStub
      },
      apply:()=>Effect.succeed(registration),
    })
    const sessionDomain=new Proxy({
      hook:(name:string,callback:unknown)=>{hooks[name]=callback;return Effect.succeed(registration)},
      get:()=>Effect.succeed({location:{directory:installation.work},parentID:undefined,fork:false,revert:false}),
    },{get:(target:object,property:string|symbol)=>property in target?Reflect.get(target,property):autoStub})
    const toolDomain=new Proxy({
      transform:(callback:(editor:unknown)=>void)=>{callback({add:(tool:{name:string})=>tools.set(tool.name,tool)});return Effect.succeed(registration)},
      reload:()=>Effect.succeed(undefined),
    },{get:(target:object,property:string|symbol)=>property in target?Reflect.get(target,property):autoStub})
    const context=new Proxy({app:{version:"2.2.5"},location:{directory:installation.work,project:{canonical:installation.work+"-other"}},
      session:sessionDomain,tool:toolDomain,
      rpc:{register:(definition:unknown)=>{rpcDefinitions.push(definition);return Effect.succeed(registration)}}},
      {get:(target:object,property:string|symbol)=>property in target?Reflect.get(target,property):autoStub})
    const exit=await Effect.runPromise(Effect.exit(Effect.scoped(
      Effect.gen(function*(){yield* nativePrimaryPluginEffect.effect(context as never)}))))
    assert.equal(exit._tag,"Success","the plugin loads; ENOENT never breaks the serve's bundle delivery")
    const registered=rpcDefinitions.map(definition=>(definition as {id?:unknown}).id)
    assert.ok(registered.includes(PlannerRegistration.id),"the planner-registration RPC is present on the serve")
    assert.equal(registered.includes(ClientAdmission.id),false,"the governed admission surface is not loaded")
    assert.ok(hooks["context"],"the session-keyed satellite gate is installed")
    assert.ok([...tools.keys()].some(name=>name.startsWith("writhelm_")),"the satellite work tools are registered")
  }finally{
    if(previous===undefined)delete process.env.WRITHELM_PRIMARY_ROOT;else process.env.WRITHELM_PRIMARY_ROOT=previous
    await installation.close()
  }
})
test("a present but malformed registration stays fail-closed through the governed branch",async()=>{
  const installation=await satelliteInstallation("malformed")
  const previous=process.env.WRITHELM_PRIMARY_ROOT
  try{
    process.env.WRITHELM_PRIMARY_ROOT=installation.area
    assert.equal(await automaticSatelliteServe(installation.work),false,
      "malformed is not absence: the satellite tolerance must not open for it")
    // The detection answer routes the load into the governed branch, whose own discovery
    // refuses the malformed registration instead of presenting GUI-only governance.
    await assert.rejects(Promise.resolve().then(()=>primaryServer.setup({app:{version:"2.2.5"},
      location:{directory:installation.work}} as unknown as Plugin.Context)))
  }finally{
    if(previous===undefined)delete process.env.WRITHELM_PRIMARY_ROOT;else process.env.WRITHELM_PRIMARY_ROOT=previous
    await installation.close()
  }
})
