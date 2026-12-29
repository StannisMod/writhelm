// SPDX-License-Identifier: AGPL-3.0-only
// Built GUI + actual native-main/protected storage. Native host/session and HTTP authority are
// explicit doubles; no installed Electron window, service publication or model call is claimed.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import { readFileSync } from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import { runInNewContext } from "node:vm"
import { createRoot } from "solid-js"
import * as solid from "solid-js"
import * as effect from "effect"
import * as sdk from "@opencode/plugin/gui"
import * as rpc from "@opencode/plugin/rpc"
import { parseHTML } from "linkedom"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { LinuxProtectedFiles } from "../src/protected.js"
import { approvalClientDirectory } from "../src/automatic-approval.js"
import { credential } from "../src/helper.js"
import { NativeOwnerOrder } from "../src/native-owner-order.js"
import { OrderOpenDelivery } from "../src/order-open-delivery.js"
import { NativeLaunchAdmission } from "../src/native-launch-admission.js"
import type { NativeCredentialRegistry } from "../src/native-credentials.js"
import { contextJSON } from "../src/native-context-codec.js"

const require=createRequire(import.meta.url),id=(n:number)=>`00000000-0000-0000-0000-${n.toString(16).padStart(12,"0")}`
const sha=(raw:string)=>createHash("sha256").update(raw).digest("hex")
const pause=()=>new Promise(resolve=>setImmediate(resolve))
test("built owner panel requires explicit exact native selection; same persisted choice admits/restores launch scope",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"owner-ui-")),work=path.join(area,"work"),root=path.join(area,"private")
  await fs.mkdir(work);await fs.mkdir(root,{mode:0o700})
  const session={key:"sidecar\nses_owner_ui",id:"ses_owner_ui",server:{id:"sidecar"},directory:work,project:{worktree:work}}
  const owner=credential(id(1),id(2),id(3)),agent=credential(id(1),id(2),id(4))
  const clientRoot=approvalClientDirectory(root,session.id)
  await fs.mkdir(path.dirname(clientRoot),{recursive:true,mode:0o700})
  const files=await LinuxProtectedFiles.open(clientRoot,[work],true)
  await files.write({formatVersion:1,origin:"http://127.0.0.1:18679",storeId:id(1),projectId:id(2),principalId:id(3),
    active:{credentialId:owner.credentialId,token:owner.token},agent:{principalId:id(4),credentialId:agent.credentialId,token:agent.token},pending:null})
  await files.close()
  await fs.writeFile(path.join(clientRoot,"binding.json"),contextJSON({formatVersion:1,storeId:id(1),projectId:id(2),sessionId:session.id,
    directory:work,projectRoot:work,controllerId:id(5)}),{mode:0o600})
  const record={formatVersion:1,family:"task-revisions",key:{projectId:id(2),taskId:id(6),revision:0},
    payload:{objective:"Exact UI task <not executable HTML>",constraints:["Preserve original effects"],state:"executable"}}
  const raw=contextJSON(record),plan=contextJSON({formatVersion:1,family:"dispatch-plans",key:{projectId:id(2),id:id(7)},payload:{entries:[]}})
  const custody=new LinuxNativeCustody(path.join(root,"owner-orders"),[work]);await custody.initialize()
  const order=new NativeOwnerOrder(custody,{storeId:id(1),projectId:id(2),controllerId:id(5),sessionID:session.id})
  const proposal=await order.propose({proposalId:id(8),planRefJSON:contextJSON({family:"dispatch-plans",key:{projectId:id(2),id:id(7)},digest:sha(plan)}),
    tasks:[{taskJSON:contextJSON({family:"task-revisions",key:record.key,digest:sha(raw)}),after:[]}]})
  const {document,window}=parseHTML("<html><body></body></html>")
  // Electron documents have a real URL; Linkedom's null default cannot resolve the
  // GUI bundle's import.meta.url compatibility expression.
  Object.defineProperty(document,"baseURI",{value:new URL("../../dist/gui-experimental.cjs",import.meta.url).href})
  Object.assign(globalThis,{document,window})
  const provided=new Map<any,any>(),panels:any[]=[],opens:any[]=[],timers=new Set<()=>void>()
  const importAdmissions:any[]=[]
  let selects=0,selectedReply=false,dispose=()=>{},disposePanel=()=>{},close=async()=>{},allowRead=true
  const fetcher:typeof fetch=async(_url,input)=>{
    const request=JSON.parse(String(input?.body))
    if(request.operation!=="read_task_revisions"||!allowRead)return new Response('{"formatVersion":2,"kind":"error","code":"FORBIDDEN"}')
    assert.equal(request.subject.digest,sha(raw))
    assert.equal(new Headers(input?.headers).get("Authorization"),"Bearer "+owner.token)
    return new Response(contextJSON({formatVersion:2,kind:"read",basis:{algorithm:"sha1",hex:"a".repeat(40)},operation:request.operation,data:record}))
  }
  const sandbox:any={console,process:{...process,env:{...process.env,WRITHELM_PRIMARY_ROOT:root}},Buffer,URL,TextEncoder,TextDecoder,
    document,window,AbortController,AbortSignal,fetch:fetcher,performance,setTimeout,clearTimeout,
    setInterval:(fn:()=>void)=>{timers.add(fn);return fn},clearInterval:(fn:()=>void)=>timers.delete(fn),module:{exports:{}},exports:{}}
  sandbox.exports=sandbox.module.exports
  sandbox.require=(name:string)=>name==="@opencode/plugin/gui"?sdk:name==="@opencode/plugin/rpc"?rpc:name==="solid-js"?solid:name==="effect"?effect:name==="electron"?{dialog:{}}:require(name)
  runInNewContext(readFileSync(new URL("../../dist/gui-experimental.cjs",import.meta.url),"utf8"),sandbox)
  const definition=sandbox.module.exports.default??sandbox.module.exports
  const caller={window:1,signal:new AbortController().signal}
  try{
    close=await definition.main({app:{platform:"desktop",version:"2.2.5"},options:{},
      client:{session:{get:async()=>({id:session.id,location:{directory:work}})},project:{list:async()=>[{canonical:work,sandboxes:[]}]},
        rpc:()=>({admitController:async(input:any,options:any)=>{
          importAdmissions.push({input,location:options.location})
          return runInNewContext("("+JSON.stringify({kind:"governed-planning",role:"controller",
            sessionID:"ses_wrong_import_chat",projectId:id(2)})+")",sandbox)
        }})},
      windows:{get:()=>({}),on:()=>{}},storage:{store:()=>({value:{root:""},set(){}})},provide:(token:any,value:any)=>provided.set(token,value)})
    // E-g-1: the main entry provides exactly one Ipc — the bridge channel; the import surface
    // is reached through its envelope exactly the way the gui-side wrapper does.
    const bridgeImpl=[...provided.values()].find(p=>typeof p.call==="function")
    assert.ok(bridgeImpl,"the single bridge channel was provided")
    const imports={view:(input:any,caller:any)=>bridgeImpl.call({v:1,method:"import.view",payload:input},caller)}
    // Match structured RPC/IPC decoding into the plugin realm, not foreign VM prototypes.
    const importInput=runInNewContext("("+JSON.stringify({session:{key:session.key,id:session.id,server:"sidecar",directory:work,projectRoot:work}})+")",sandbox)
    const rejectedImport=await imports.view(importInput,caller)
    assert.equal(rejectedImport.ok,false,"Wrong native admission cannot proceed to importer enrollment or owner action")
    assert.equal(rejectedImport.code,"UNAVAILABLE")
    assert.deepEqual(JSON.parse(JSON.stringify(importAdmissions)),[{input:{sessionID:session.id},location:{directory:work}}])
    createRoot(d=>{
      dispose=d
      definition.setup({app:{platform:"desktop",version:"2.2.5"},id:"writhelm-opencode",sessions:{current:()=>session},
        // P2: the registration status surface opens the session's plugin-store key; this
        // harness models a store whose IPC load never delivers a settled value — the surface
        // stays silent exactly as a chat with nothing settled does.
        storage:{store:()=>({get value(){return undefined},set(){},ready:()=>false})},
        add:(token:any,item:any)=>{if(token===sdk.Panel)panels.push(item)},
        main:(token:any)=>new Proxy({},{get:(_target,method)=>async(input:any)=>{
          // E-g-1: every former per-contract call crosses as one bridge envelope; the owner-order
          // select counter hooks the envelope's method string now.
          const selection=method==="call"&&input?.method==="owner-order.select"
          if(selection)selects++
          const result=await provided.get(token)[method](input,caller)
          if(selection)selectedReply=result.ok
          return result
        }}),layout:{open:(key:any)=>opens.push(key)},toast:{show:()=>({dismiss(){}})}})
    })
    const deadline=Date.now()+5000
    while(!opens.includes("writhelm-opencode:owner-order")&&Date.now()<deadline)await pause()
    assert.ok(opens.includes("writhelm-opencode:owner-order"))
    assert.equal(selects,0);assert.equal((await order.pending())!.selected,false)
    let panel!:HTMLElement
    createRoot(d=>{disposePanel=d;panel=panels.find(p=>p.id==="owner-order").render({session,tab:{id:"owner-order"},screen:{}});document.body.append(panel)})
    while(!panel.querySelector("button")&&Date.now()<deadline)await pause()
    assert.ok(panel.textContent?.includes(record.payload.objective));assert.equal(panel.querySelector("not"),null)
    assert.equal(selects,0,"render/poll never chooses an order")
    assert.ok(!panel.querySelector("[data-action=launch-order]"),"P71: an un-selected order never offers a launch button")
    panel.querySelector("button")!.click()
    while(!selectedReply&&Date.now()<deadline)await pause()
    assert.equal(selectedReply,true)
    assert.equal(selects,1);assert.equal((await order.pending())!.selected,true)
    const restored=new NativeLaunchAdmission(new NativeOwnerOrder(custody,{storeId:id(1),projectId:id(2),controllerId:id(5),sessionID:session.id}),
      {sourceIdentity:async()=>({}),dispatchContext:async()=>({planJSON:plan,entries:[{taskJSON:raw}]})} as unknown as NativeCredentialRegistry,session.id,id(2))
    await restored.task(record.key,caller.signal)
    assert.equal((await order.pending())!.selection.proposalId,proposal.proposalId)
    // Revoke this synthetic view's source access: it cannot publish another owner choice.
    allowRead=false
    const native={select:(input:any,caller:any)=>bridgeImpl.call({v:1,method:"owner-order.select",payload:input},caller),
      view:(input:any,caller:any)=>bridgeImpl.call({v:1,method:"owner-order.view",payload:input},caller)}
    const rejected=await native.select({session:{key:session.key,id:session.id,server:"sidecar",directory:work,projectRoot:work},proposalId:proposal.proposalId,
      proposalDigest:proposal.proposalDigest,expectedDecision:(await order.current()).decisionDigest},caller)
    assert.equal(rejected.ok,false)
  }finally{disposePanel();dispose();await close()}
  assert.equal(timers.size,0)
})

test("built GUI opens an already-selected order panel only on explicit open intent, acks once and never reopens after manual close",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"owner-open-intent-ui-")),work=path.join(area,"work"),root=path.join(area,"private")
  await fs.mkdir(work);await fs.mkdir(root,{mode:0o700})
  const session={key:"sidecar\nses_owner_open_intent",id:"ses_owner_open_intent",server:{id:"sidecar"},directory:work,project:{worktree:work}}
  const owner=credential(id(11),id(12),id(13)),agent=credential(id(11),id(12),id(14))
  const clientRoot=approvalClientDirectory(root,session.id)
  await fs.mkdir(path.dirname(clientRoot),{recursive:true,mode:0o700})
  const files=await LinuxProtectedFiles.open(clientRoot,[work],true)
  await files.write({formatVersion:1,origin:"http://127.0.0.1:18679",storeId:id(11),projectId:id(12),principalId:id(13),
    active:{credentialId:owner.credentialId,token:owner.token},agent:{principalId:id(14),credentialId:agent.credentialId,token:agent.token},pending:null})
  await files.close()
  await fs.writeFile(path.join(clientRoot,"binding.json"),contextJSON({formatVersion:1,storeId:id(11),projectId:id(12),sessionId:session.id,
    directory:work,projectRoot:work,controllerId:id(15)}),{mode:0o600})
  const record={formatVersion:1,family:"task-revisions",key:{projectId:id(12),taskId:id(16),revision:0},
    payload:{objective:"Already selected task",constraints:["Keep it clean"],state:"executable"}}
  const raw=contextJSON(record),plan=contextJSON({formatVersion:1,family:"dispatch-plans",key:{projectId:id(12),id:id(17)},payload:{entries:[]}})
  const custody=new LinuxNativeCustody(path.join(root,"owner-orders"),[work]);await custody.initialize()
  const order=new NativeOwnerOrder(custody,{storeId:id(11),projectId:id(12),controllerId:id(15),sessionID:session.id})
  const proposal=await order.propose({proposalId:id(18),planRefJSON:contextJSON({family:"dispatch-plans",key:{projectId:id(12),id:id(17)},digest:sha(plan)}),
    tasks:[{taskJSON:contextJSON({family:"task-revisions",key:record.key,digest:sha(raw)}),after:[]}]})
  // The owner already selected this order before any reopen request.
  await order.select(proposal.proposalId,proposal.proposalDigest,null)
  const decisionDigest=(await order.current()).decisionDigest

  const {document,window}=parseHTML("<html><body></body></html>")
  Object.defineProperty(document,"baseURI",{value:new URL("../../dist/gui-experimental.cjs",import.meta.url).href})
  Object.assign(globalThis,{document,window})
  const provided=new Map<any,any>(),timers=new Set<()=>void>(),opens:string[]=[]
  let dispose=()=>{},close=async()=>{}
  const fetcher:typeof fetch=async(_url,input)=>{
    const request=JSON.parse(String(input?.body))
    if(request.operation!=="read_task_revisions")return new Response('{"formatVersion":2,"kind":"error","code":"FORBIDDEN"}')
    return new Response(contextJSON({formatVersion:2,kind:"read",basis:{algorithm:"sha1",hex:"a".repeat(40)},operation:request.operation,data:record}))
  }
  const sandbox:any={console,process:{...process,env:{...process.env,WRITHELM_PRIMARY_ROOT:root}},Buffer,URL,TextEncoder,TextDecoder,
    document,window,AbortController,AbortSignal,fetch:fetcher,performance,setTimeout,clearTimeout,
    setInterval:(fn:()=>void)=>{timers.add(fn);return fn},clearInterval:(fn:()=>void)=>timers.delete(fn),module:{exports:{}},exports:{}}
  sandbox.exports=sandbox.module.exports
  sandbox.require=(name:string)=>name==="@opencode/plugin/gui"?sdk:name==="@opencode/plugin/rpc"?rpc:name==="solid-js"?solid:name==="effect"?effect:name==="electron"?{dialog:{}}:require(name)
  runInNewContext(readFileSync(new URL("../../dist/gui-experimental.cjs",import.meta.url),"utf8"),sandbox)
  const definition=sandbox.module.exports.default??sandbox.module.exports
  const caller={window:1,signal:new AbortController().signal}
  const flush=async()=>{for(let i=0;i<12;i++)await pause()}
  const runPolls=async()=>{for(const fn of [...timers])fn();await flush()}
  const orderOpens=()=>opens.filter(k=>k==="writhelm-opencode:owner-order").length
  try{
    close=await definition.main({app:{platform:"desktop",version:"2.4.2"},options:{},
      client:{session:{get:async()=>({id:session.id,location:{directory:work}})},project:{list:async()=>[{canonical:work,sandboxes:[]}]},rpc:()=>({})},
      windows:{get:()=>({}),on:()=>{}},storage:{store:()=>({value:{root:""},set(){}})},provide:(token:any,value:any)=>provided.set(token,value)})
    const bridgeImpl=[...provided.values()].find(p=>typeof p.call==="function")
    assert.ok(bridgeImpl,"Bridge provided by main")
    // Contract-level: requested is empty before any open intent, even though order is already selected.
    const sessionInput=runInNewContext("("+JSON.stringify({key:session.key,id:session.id,server:"sidecar",directory:work,projectRoot:work})+")",sandbox)
    const reqEnvelope=runInNewContext("({v:1,method:'owner-order.requested',payload:{session:null}})",sandbox)
    reqEnvelope.payload.session=sessionInput
    const beforeRes=await bridgeImpl.call(reqEnvelope,caller)
    assert.equal(beforeRes.ok,true);assert.equal(beforeRes.pageJSON,"")

    const driveRounds=async(rounds:number)=>{for(let r=0;r<rounds;r++){await runPolls();await new Promise(res=>setTimeout(res,5))}}
    createRoot(d=>{
      dispose=d
      definition.setup({app:{platform:"desktop",version:"2.4.2"},id:"writhelm-opencode",sessions:{current:()=>session},
        storage:{store:()=>({get value(){return undefined},set(){},ready:()=>false})},
        add:()=>{},
        main:(token:any)=>new Proxy({},{get:(_t,method)=>async(input:any)=>provided.get(token)[method](input,caller)}),
        layout:{open:(key:string)=>opens.push(key),close:()=>{},toggle:()=>{}},
        toast:{show:()=>({dismiss(){}})}})
    })
    await driveRounds(6)
    assert.equal(orderOpens(),0,"already-selected order never auto-opens on mount/poll/hot-swap reload")

    // Server-side open intent (what writhelm_open_approval / request_launch_order openOnly writes).
    const openCustody=new LinuxNativeCustody(path.join(root,"order-open-delivery"),[work]);await openCustody.initialize()
    const delivery=new OrderOpenDelivery(openCustody)
    const waitUntil=async(cond:()=>Promise<boolean>,what:string)=>{
      const deadline=Date.now()+4000
      while(Date.now()<deadline){
        await runPolls()
        if(await cond())return
        await new Promise(res=>setTimeout(res,10))
      }
      assert.fail("condition not met: "+what+"; opens="+JSON.stringify(opens))
    }
    await delivery.request(session.id,proposal.proposalId,proposal.proposalDigest)
    await waitUntil(async()=>orderOpens()===1&&(await delivery.pending(session.id))===undefined,
      "explicit open intent opens already-selected order once and is acknowledged")
    assert.equal(orderOpens(),1)
    assert.equal((await order.current()).decisionDigest,decisionDigest,"opening panel never changes owner selection")

    // Owner manually closes the tab: subsequent polls must NOT reopen it.
    opens.length=0
    await driveRounds(8)
    assert.equal(orderOpens(),0,"manual close is respected: no reopen loop after acknowledgement")

    // A fresh explicit request (owner asks planner again) opens it once more.
    await delivery.request(session.id,proposal.proposalId,proposal.proposalDigest)
    await waitUntil(async()=>orderOpens()===1&&(await delivery.pending(session.id))===undefined,
      "later explicit open request reopens after manual close")
    await driveRounds(6)
    assert.equal(orderOpens(),1,"after reopen and ack, panel is not repeatedly opened again")
  }finally{dispose();await close()}
  assert.equal(timers.size,0)
})

test("P71 already-selected order panel offers service launch; bridge validates CAS and wakes the serve-side order RPC exactly once",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"owner-launch-ui-")),work=path.join(area,"work"),root=path.join(area,"private")
  await fs.mkdir(work);await fs.mkdir(root,{mode:0o700})
  const session={key:"sidecar\nses_owner_launch_ui",id:"ses_owner_launch_ui",server:{id:"sidecar"},directory:work,project:{worktree:work}}
  const owner=credential(id(21),id(22),id(23)),agent=credential(id(21),id(22),id(24))
  const clientRoot=approvalClientDirectory(root,session.id)
  await fs.mkdir(path.dirname(clientRoot),{recursive:true,mode:0o700})
  const files=await LinuxProtectedFiles.open(clientRoot,[work],true)
  await files.write({formatVersion:1,origin:"http://127.0.0.1:18679",storeId:id(21),projectId:id(22),principalId:id(23),
    active:{credentialId:owner.credentialId,token:owner.token},agent:{principalId:id(24),credentialId:agent.credentialId,token:agent.token},pending:null})
  await files.close()
  await fs.writeFile(path.join(clientRoot,"binding.json"),contextJSON({formatVersion:1,storeId:id(21),projectId:id(22),sessionId:session.id,
    directory:work,projectRoot:work,controllerId:id(25)}),{mode:0o600})
  const record={formatVersion:1,family:"task-revisions",key:{projectId:id(22),taskId:id(26),revision:0},
    payload:{objective:"Launchable task after owner selection",constraints:["Keep the order"],state:"executable"}}
  const raw=contextJSON(record),plan=contextJSON({formatVersion:1,family:"dispatch-plans",key:{projectId:id(22),id:id(27)},payload:{entries:[]}})
  const custody=new LinuxNativeCustody(path.join(root,"owner-orders"),[work]);await custody.initialize()
  const order=new NativeOwnerOrder(custody,{storeId:id(21),projectId:id(22),controllerId:id(25),sessionID:session.id})
  const proposal=await order.propose({proposalId:id(28),planRefJSON:contextJSON({family:"dispatch-plans",key:{projectId:id(22),id:id(27)},digest:sha(plan)}),
    tasks:[{taskJSON:contextJSON({family:"task-revisions",key:record.key,digest:sha(raw)}),after:[]}]})
  // The order is already the owner's confirmed decision before the panel ever renders.
  await order.select(proposal.proposalId,proposal.proposalDigest,null)

  const {document,window}=parseHTML("<html><body></body></html>")
  Object.defineProperty(document,"baseURI",{value:new URL("../../dist/gui-experimental.cjs",import.meta.url).href})
  Object.assign(globalThis,{document,window})
  const provided=new Map<any,any>(),panels:any[]=[],timers=new Set<()=>void>()
  const wakeCalls:Array<{input:any,options:any}>=[]=[]
  let dispose=()=>{},disposePanel=()=>{},close=async()=>{}
  const fetcher:typeof fetch=async(_url,input)=>{
    const request=JSON.parse(String(input?.body))
    if(request.operation!=="read_task_revisions")return new Response('{"formatVersion":2,"kind":"error","code":"FORBIDDEN"}')
    assert.equal(new Headers(input?.headers).get("Authorization"),"Bearer "+owner.token)
    return new Response(contextJSON({formatVersion:2,kind:"read",basis:{algorithm:"sha1",hex:"a".repeat(40)},operation:request.operation,data:record}))
  }
  const sandbox:any={console,process:{...process,env:{...process.env,WRITHELM_PRIMARY_ROOT:root}},Buffer,URL,TextEncoder,TextDecoder,
    document,window,AbortController,AbortSignal,fetch:fetcher,performance,setTimeout,clearTimeout,
    setInterval:(fn:()=>void)=>{timers.add(fn);return fn},clearInterval:(fn:()=>void)=>timers.delete(fn),module:{exports:{}},exports:{}}
  sandbox.exports=sandbox.module.exports
  sandbox.require=(name:string)=>name==="@opencode/plugin/gui"?sdk:name==="@opencode/plugin/rpc"?rpc:name==="solid-js"?solid:name==="effect"?effect:name==="electron"?{dialog:{}}:require(name)
  runInNewContext(readFileSync(new URL("../../dist/gui-experimental.cjs",import.meta.url),"utf8"),sandbox)
  const definition=sandbox.module.exports.default??sandbox.module.exports
  const caller={window:1,signal:new AbortController().signal}
  try{
    close=await definition.main({app:{platform:"desktop",version:"2.4.2"},options:{},
      client:{session:{get:async()=>({id:session.id,location:{directory:work}})},project:{list:async()=>[{canonical:work,sandboxes:[]}]},
        rpc:()=>({
          // P71: the main boundary hands the launch to the serve-side owner-order RPC over the
          // app's own serve client. The double records the exact payload and location.
          wake:async(input:any,options:any)=>{wakeCalls.push({input,options});return{ok:true,code:"OK"}},
        })},
      windows:{get:()=>({}),on:()=>{}},storage:{store:()=>({value:{root:""},set(){}})},provide:(token:any,value:any)=>provided.set(token,value)})
    const bridgeImpl=[...provided.values()].find(p=>typeof p.call==="function")
    assert.ok(bridgeImpl,"Bridge provided by main")
    createRoot(d=>{
      dispose=d
      definition.setup({app:{platform:"desktop",version:"2.4.2"},id:"writhelm-opencode",sessions:{current:()=>session},
        storage:{store:()=>({get value(){return undefined},set(){},ready:()=>false})},
        add:(token:any,item:any)=>{if(token===sdk.Panel)panels.push(item)},
        main:(token:any)=>new Proxy({},{get:(_t,method)=>async(input:any)=>provided.get(token)[method](input,caller)}),
        layout:{open:()=>{},close:()=>{},toggle:()=>{}},
        toast:{show:()=>({dismiss(){}})}})
    })
    let panel!:HTMLElement
    createRoot(d=>{disposePanel=d;panel=panels.find(p=>p.id==="owner-order").render({session,tab:{id:"owner-order"},screen:{}});document.body.append(panel)})
    const deadline=Date.now()+5000
    while(!panel.querySelector("[data-action=launch-order]")&&Date.now()<deadline)await pause()
    // The already-selected state renders exactly one primary action: the service launch.
    const launch=panel.querySelector("[data-action=launch-order]") as HTMLButtonElement
    assert.ok(launch,"launch button renders for an already-selected order")
    assert.equal(launch.textContent,"Запустить реализацию по плану")
    assert.ok(!panel.querySelector("[data-action=select-order]"),"no choose button competes with launch in the selected state")
    assert.ok(panel.textContent?.includes("Реализацию начинает сервис"),"idle notice explains the service path")
    assert.equal(wakeCalls.length,0,"render/poll never launches anything")

    launch.click()
    while(!wakeCalls.length&&Date.now()<deadline)await pause()
    assert.equal(wakeCalls.length,1,"one click is exactly one service wake")
    assert.deepEqual(JSON.parse(JSON.stringify(wakeCalls[0]!.input)),{sessionID:session.id})
    assert.deepEqual(JSON.parse(JSON.stringify(wakeCalls[0]!.options.location)),{directory:work})
    while(!(panel.textContent||"").includes("Запуск передан сервису")&&Date.now()<deadline)await pause()
    assert.ok(panel.textContent?.includes("Запуск передан сервису. Задачи начнутся после его проверок допуска"))
    assert.ok(!panel.textContent?.includes(proposal.proposalId),"panel never exposes proposal UUIDs")
    // The recorded owner decision is untouched by the launch.
    assert.equal((await order.current()).selection.proposalId,proposal.proposalId)

    // CAS discipline: a stale rendered proposal never reaches the serve wake.
    const sessionInput=runInNewContext("("+JSON.stringify({key:session.key,id:session.id,server:"sidecar",directory:work,projectRoot:work})+")",sandbox)
    const staleEnvelope=runInNewContext("({v:1,method:'owner-order.launch',payload:{session:null,proposalId:'"+id(29)+"',proposalDigest:'"+"c".repeat(64)+"'}})",sandbox)
    staleEnvelope.payload.session=sessionInput
    const stale=await bridgeImpl.call(staleEnvelope,caller)
    assert.equal(stale.ok,false);assert.equal(stale.code,"STALE_VIEW")
    assert.equal(wakeCalls.length,1,"a stale launch never wakes the serve")
    // The same still-selected exact proposal may be nudged again (idempotent re-launch).
    const againEnvelope=runInNewContext("({v:1,method:'owner-order.launch',payload:{session:null,proposalId:'"+proposal.proposalId+"',proposalDigest:'"+proposal.proposalDigest+"'}})",sandbox)
    againEnvelope.payload.session=sessionInput
    const direct=await bridgeImpl.call(againEnvelope,caller)
    assert.equal(direct.ok,true,"the still-selected exact proposal launches again (idempotent re-nudge)")
    assert.equal(wakeCalls.length,2)
    // Closed input shape: extra fields never cross the bridge.
    const badEnvelope=runInNewContext("({v:1,method:'owner-order.launch',payload:{session:null,proposalId:'"+proposal.proposalId+"',proposalDigest:'"+proposal.proposalDigest+"',extra:1}})",sandbox)
    badEnvelope.payload.session=sessionInput
    const bad=await bridgeImpl.call(badEnvelope,caller)
    assert.equal(bad.ok,false)
  }finally{disposePanel();dispose();await close()}
  assert.equal(timers.size,0)
})
