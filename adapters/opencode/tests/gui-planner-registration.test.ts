// SPDX-License-Identifier: AGPL-3.0-only
// Built GUI registration surfaces after the interim desktop-entry demolition
// (H1-PLANNER-REGISTRATION-001 A4): the new-chat offer is gated by the one-shot
// PlannerRegistrationIpc.availability probe (owner decision D1) and the palette/slash command
// remains the honest path independent of that gate. The main-process availability boundary is
// exercised directly through the bundle's main() export. Synthetic DOM/IPC doubles; no installed
// Electron, serve, credential or model is claimed.
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createRequire } from "node:module"
import { runInNewContext } from "node:vm"
import { createRoot } from "solid-js"
import * as solid from "solid-js"
import * as effect from "effect"
import * as sdk from "@opencode/plugin/gui"
import * as rpc from "@opencode/plugin/rpc"
import { parseHTML } from "linkedom"
import { reply } from "../src/contracts.js"

const require=createRequire(import.meta.url)
const tick=async()=>{for(let n=0;n<12;n++)await new Promise(resolve=>setImmediate(resolve))}
/** E-g-1 measurement repair: the watch's real async chain (event wake → readdir → service hop →
 * readdir → init hop) does not settle within a fixed count of setImmediate turns — under suite
 * load even its first hop outlasts 24 turns, and a fixed turn budget made negative assertions
 * vacuously true (the watch had not even started). Positive claims now wait bounded for their
 * condition; negative claims wait a real-time grace that demonstrably covers the whole chain
 * (measured: full chain <1s under load, ~30ms idle). The exact-sequence assertions are unchanged. */
const settle=async(condition:()=>boolean,boundMs=2000,what="watch condition")=>{
  const start=Date.now()
  while(!condition()){
    assert.ok(Date.now()-start<boundMs,"bounded "+what+" timed out")
    await new Promise(resolve=>setTimeout(resolve,10))
  }
}
const grace=async(ms=400)=>{await new Promise(resolve=>setTimeout(resolve,ms))}
const bundle=()=>readFileSync(new URL("../../dist/gui-experimental.cjs",import.meta.url),"utf8")

/** GUI-side fixture: the built bundle in synthetic DOM with a controllable availability answer.
 * The interim auto-entry/fence/landing surfaces are gone, so setup's only registration-context
 * call is the one-shot availability probe; the offer effect must stay dormant unless it answers
 * available, and the slash command must work either way. The projectOpen bridge answer names the
 * project state rule B gates the offer on: "unregistered" (offer-needed), "registered" (never
 * offered) or "initialized" (an empty project the boundary just retained silently). */
function guiFixture(options:{available:boolean;registerOk?:boolean;chats?:{id:string;created:number}[];
  project?:"unregistered"|"registered"|"initialized"}){
  const {document,window}=parseHTML("<html><body></body></html>")
  Object.assign(globalThis,{document,window})
  const chats=options.chats??[{id:"ses_offer",created:Date.now()+1000}]
  const current=()=>({key:"sidecar\n"+chats[0]!.id,id:chats[0]!.id,server:{id:"sidecar"},pending:false,
    directory:"/synthetic/offer-project",location:{directory:"/synthetic/offer-project"}})
  const registrations:any[]=[],toasts:any[]=[],contributions:any[]=[],timers=new Set<()=>void>()
  const project=()=>options.project??"unregistered"
  // E-g-1: the fixture's ctx.main serves the single bridge channel. Every surface the bundle's
  // polls, offers and commands use is keyed by its envelope method string, payload unchanged.
  const bridgeHandlers:Record<string,(payload:any)=>Promise<any>>={
    "planner-registration.availability":async()=>reply("OK",{pageJSON:JSON.stringify({kind:"planner-registration-availability",
      available:options.available})}),
    "planner-registration.register":async(input:any)=>{registrations.push(input)
      return options.registerOk===false?reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"planner-registration-unavailable",
        reason:"no-sidecar-serve-credentials"})}):
        reply("OK",{pageJSON:JSON.stringify({kind:"planner-registered",sessionID:input.session.id,
        projectId:"00000000-0000-4000-a000-000000000002",directory:input.session.directory})})},
    "planner-registration.projectOpen":async(input:any)=>{
      const state=project()
      return reply("OK",{pageJSON:JSON.stringify(state==="unregistered"
        ?{kind:"project-open",registered:false,initialized:false,directory:input.directory}
        :state==="initialized"
        ?{kind:"project-open",registered:true,initialized:true,directory:input.directory,
          projectId:"00000000-0000-4000-a000-000000000002"}
        :{kind:"project-open",registered:true,initialized:false,directory:input.directory,
          projectId:"00000000-0000-4000-a000-000000000002"})})},
    "import.view":async()=>reply("OK",{pageJSON:""}),
    "owner-order.view":async()=>reply("OK",{pageJSON:""}),
    "approval-presentation.requested":async()=>reply("OK",{pageJSON:""}),
    "planner-incident.report":async()=>reply(),
  }
  const bridge={call:async(envelope:any)=>bridgeHandlers[envelope.method](envelope.payload)}
  // No process global: renderer evaluation must not initialize Node custody imported by main.
  const sandbox:any={console,Buffer,URL,TextDecoder,TextEncoder,document,window,setTimeout,clearTimeout,
    setInterval:(fn:()=>void)=>{timers.add(fn);return fn},clearInterval:(fn:()=>void)=>timers.delete(fn),module:{exports:{}},exports:{}}
  sandbox.exports=sandbox.module.exports
  sandbox.require=(id:string)=>id==="@opencode/plugin/gui"?sdk:id==="@opencode/plugin/rpc"?rpc:id==="solid-js"?solid:id==="effect"?effect:
    id==="electron"?{dialog:{}}:require(id)
  runInNewContext(bundle(),sandbox)
  const definition=sandbox.module.exports.default??sandbox.module.exports
  let dispose=()=>{}
  createRoot(d=>{
    dispose=d
    definition.setup({app:{platform:"desktop",version:"2.2.5"},id:"writhelm-opencode",
      stores:{reviewLink:()=>({get value(){return {reference:""}},set(){}}),
        incidents:()=>({get value(){return {pending:[]}},set(){}})},
      locale:{locale:()=>"en"},
      sessions:{current,list:()=>chats.map(chat=>({key:"sidecar\n"+chat.id,id:chat.id,server:{id:"sidecar"},
        pending:false,location:{directory:"/synthetic/offer-project"}}))},
      servers:{get:(id:string)=>id==="sidecar"?{client:{session:{get:async({sessionID}:any)=>
        ({id:sessionID,time:{created:chats.find(chat=>chat.id===sessionID)!.created}})}}}:undefined},
      add:(token:any,item:any)=>contributions.push({token,item}),main:()=>bridge,
      layout:{open:()=>{},close:()=>{},toggle:()=>{}},toast:{show:(options:any)=>{toasts.push(options);return {dismiss(){}}}}})
  })
  const command=()=>{for(const contribution of contributions.filter(entry=>entry.token===sdk.Command)){
    const item=contribution.item()
    if(item.id==="planner-register")return item as {enabled:boolean;slash:{name:string};run:()=>void}
  }
  assert.fail("planner-register command was not contributed")}
  return {registrations,toasts,command,setCurrent:(chat:{id:string})=>{chats.unshift({id:chat.id,created:Date.now()+1000})},
    rescan(){for(const timer of timers)timer()},
    close(){dispose()}}
}
test("offer stays hidden while the installation cannot register the app's own serve",async()=>{
  const f=guiFixture({available:false})
  try{
    await tick();f.rescan();await tick();f.rescan();await tick()
    assert.equal(f.toasts.length,0,"no registration offer without an available installation context")
    assert.equal(f.registrations.length,0)
  }finally{f.close()}
})
test("availability opens the one-shot new-chat offer for a fresh sidecar chat only",async()=>{
  const f=guiFixture({available:true,chats:[
    {id:"ses_restored_tab",created:Date.now()-100000},{id:"ses_offer",created:Date.now()+1000}]})
  try{
    await tick()
    assert.equal(f.toasts.length,1,"exactly the fresh chat is offered, once")
    assert.equal(f.toasts[0].title,"Зарегистрировать как планировщика Writhelm?")
    assert.ok(f.toasts[0].description.includes("offer-project"))
    // The toast payload crosses from the bundle's VM realm; compare through a JSON round-trip
    // instead of deepStrictEqual's realm-sensitive prototype check.
    assert.equal(JSON.stringify(f.toasts[0].actions.map((action:any)=>action.label)),
      JSON.stringify(["Зарегистрировать","Не сейчас"]))
    f.rescan();await tick()
    assert.equal(f.toasts.length,1,"a repeated scan never offers the same chat twice")
    f.toasts[0].actions[1].run();await tick()
    assert.equal(f.registrations.length,0,"declining the offer never registers")
    f.toasts[0].actions[0].run();await tick()
    assert.equal(f.registrations.length,1)
    assert.equal(JSON.stringify(f.registrations[0]),
      JSON.stringify({session:{id:"ses_offer",directory:"/synthetic/offer-project"}}),
      "the offer names only the current chat's id and directory")
    assert.equal(f.toasts[1].variant,"success")
    assert.equal(f.toasts[1].title,"Сессия зарегистрирована как планировщик Writhelm")
  }finally{f.close()}
})
test("a chat created before this window started is never offered",async()=>{
  const f=guiFixture({available:true,chats:[{id:"ses_old_tab",created:Date.now()-100000}]})
  try{
    await tick();f.rescan();await tick()
    assert.equal(f.toasts.length,0,"restored tabs predate the window and keep the command as their path")
    assert.equal(f.registrations.length,0)
  }finally{f.close()}
})
test("a refused registration surfaces the honest error toast, never a second silent attempt",async()=>{
  const f=guiFixture({available:true,registerOk:false})
  try{
    await tick()
    assert.equal(f.toasts.length,1)
    f.toasts[0].actions[0].run();await tick()
    assert.equal(f.registrations.length,1)
    assert.equal(f.toasts[1].variant,"error")
    assert.equal(f.toasts[1].title,"Регистрация не выполнена")
  }finally{f.close()}
})
test("the palette/slash command works regardless of the availability gate and only on the own serve",async()=>{
  const f=guiFixture({available:false})
  try{
    await tick()
    const command=f.command()
    assert.equal(command.slash.name,"writhelm_register")
    assert.equal(command.enabled,true,"the command is the honest path even while the offer is gated")
    command.run();await tick()
    assert.equal(f.registrations.length,1)
    assert.equal(JSON.stringify(f.registrations[0]),
      JSON.stringify({session:{id:"ses_offer",directory:"/synthetic/offer-project"}}))
    assert.equal(f.toasts[0].variant,"success")
  }finally{f.close()}
})
test("a new chat in a registered project is never offered (rule B's project gate)",async()=>{
  const f=guiFixture({available:true,project:"registered"})
  try{
    await tick();f.rescan();await tick()
    assert.equal(f.toasts.length,0,"a registered project's chat is already a planner through redemption")
    assert.equal(f.registrations.length,0)
  }finally{f.close()}
})
test("an empty project is retained silently with a progress notification, never an offer",async()=>{
  const f=guiFixture({available:true,project:"initialized"})
  try{
    await tick();f.rescan();await tick()
    assert.equal(f.toasts.length,1,"exactly the progress notification")
    assert.equal(f.toasts[0].variant,"success")
    assert.equal(f.toasts[0].title,"Проект зарегистрирован как планировщик Writhelm")
    assert.equal(f.toasts[0].actions,undefined,"no consent actions: an empty project never offers")
    assert.equal(f.registrations.length,0)
  }finally{f.close()}
})
test("declining the offer returns at the next new chat in the same project (rule B recurrence)",async()=>{
  const f=guiFixture({available:true})
  try{
    await tick()
    assert.equal(f.toasts.length,1)
    f.toasts[0].actions[1].run();await tick()
    assert.equal(f.registrations.length,0,"declining the offer never registers")
    f.setCurrent({id:"ses_next_chat"});f.rescan();await tick()
    assert.equal(f.toasts.length,2,"the next new chat in the same unregistered project offers again")
    assert.equal(f.toasts[1].title,"Зарегистрировать как планировщика Writhelm?")
    assert.ok(f.toasts[1].description.includes("offer-project"))
    f.toasts[1].actions[1].run();await tick()
    assert.equal(f.registrations.length,0)
  }finally{f.close()}
})

/** Main-process fixture: the bundle's main() export with a controllable installation context.
 * Pins the D1 availability boundary itself — automatic root presence plus this process's own
 * ability to fill the sidecar serve's Basic credentials — and that nothing else crosses. The
 * client double also carries the project watch's surfaces: a pushable event stream (both the
 * redemption and the project watch subscribe to it), the PlannerRegistration RPC hop with
 * recorded calls, and the project.list baseline a restarted boundary observes. */
async function mainProbe(context:{primaryRoot?:string;sidecar?:{url:string;password?:string;headers?:Record<string,string>};
  projects?:Array<{id:string}>;status?:(directory:string)=>Record<string,unknown>;
  init?:(directory:string)=>Record<string,unknown>;
  redeem?:(sessionID:string)=>Promise<Record<string,unknown>>|Record<string,unknown>;
  race?:{window:number;delay:number}}){
  const {document,window}=parseHTML("<html><body></body></html>")
  Object.assign(globalThis,{document,window})
  const provided=new Map<any,any>()
  const rpcCalls:Array<{method:string;directory:string}>=[]
  const notes:Array<{level:string;message:string;data:Record<string,unknown>}>=[]
  const listeners=new Array<{types:Set<string>;queue:unknown[];wake:()=>void}>()
  const env={...process.env}
  if(context.primaryRoot===undefined)delete env.WRITHELM_PRIMARY_ROOT
  else env.WRITHELM_PRIMARY_ROOT=context.primaryRoot
  if(context.race!==undefined){
    env.WRITHELM_REDEMPTION_RACE_WINDOW=String(context.race.window)
    env.WRITHELM_REDEMPTION_RACE_DELAY=String(context.race.delay)
  }
  const sandbox:any={console,process:{...process,env},Buffer,URL,TextDecoder,TextEncoder,document,window,
    setTimeout,clearTimeout,setInterval,clearInterval,AbortController,AbortSignal,performance,fetch,
    module:{exports:{}},exports:{}}
  sandbox.exports=sandbox.module.exports
  sandbox.require=(id:string)=>id==="@opencode/plugin/gui"?sdk:id==="@opencode/plugin/rpc"?rpc:id==="solid-js"?solid:id==="effect"?effect:
    id==="electron"?{dialog:{}}:require(id)
  runInNewContext(bundle(),sandbox)
  const definition=sandbox.module.exports.default??sandbox.module.exports
  const pushEvent=(event:unknown)=>{
    for(const listener of listeners){
      listener.queue.push(event)
      listener.wake()
    }
  }
  let eventsStopped=false
  const stopEvents=()=>{eventsStopped=true;for(const listener of listeners)listener.wake()}
  const close=await definition.main({app:{platform:"desktop",version:"2.2.5"},options:{},
    client:{
      session:{get:async()=>({})},
      project:{list:async()=>context.projects??[]},
      event:{subscribe:(args:{types?:string[]})=>{
        const listener={types:new Set(args?.types??[]),queue:[] as unknown[],wake:()=>{}}
        listeners.push(listener)
        return (async function*(){
          for(;;){
            while(listener.queue.length){
              const event=listener.queue.shift() as {type?:string}
              if(listener.types.size===0||listener.types.has(event.type??""))yield event
            }
            if(eventsStopped)return
            await new Promise<void>(resolve=>{listener.wake=resolve})
          }
        })()
      }},
      rpc:()=>({
        projectStatus:async(input:{directory:string})=>{
          rpcCalls.push({method:"projectStatus",directory:input.directory})
          return (context.status??(() => ({kind:"project-status",registered:false,directory:input.directory,projectId:null})))(input.directory)
        },
        projectInit:async(input:{directory:string})=>{
          rpcCalls.push({method:"projectInit",directory:input.directory})
          return (context.init??(() => ({kind:"project-registered",projectId:"00000000-0000-4000-a000-000000000002",directory:input.directory})))(input.directory)
        },
        register:async()=>({kind:"planner-registered"}),
        redeem:async(input:{serve:{url:string};session:{id:string;directory:string}})=>{
          rpcCalls.push({method:"redeem",directory:input.session.directory})
          const behavior=context.redeem??(() => ({kind:"planner-registered"} as Record<string,unknown>))
          return await behavior(input.session.id)
        },
      }),
    },
    windows:{get:(id:number)=>id===1?{}:undefined,on:()=>{}},storage:{store:()=>({value:{root:""},set(){}})},
    serverEndpoints:{get:(id:string)=>id==="sidecar"?context.sidecar:undefined},
    log:{write:(level:"debug"|"warn",message:string,data:Record<string,unknown>)=>{notes.push({level,message,data})}},
    provide:(token:any,value:any)=>provided.set(token,value)})
  // E-g-1: the main entry provides exactly one Ipc — the bridge channel. The registration
  // surface is reached through its envelope, exactly the way the gui-side wrapper does.
  const bridgeImpl=[...provided.values()].find(value=>typeof value.call==="function")
  assert.ok(bridgeImpl,"the single bridge channel was provided")
  const bridgeCall=bridgeImpl.call as (envelope:unknown,caller:unknown)=>Promise<any>
  const registration={
    availability:(input:any,caller:any)=>bridgeCall({v:1,method:"planner-registration.availability",payload:input},caller),
    register:(input:any,caller:any)=>bridgeCall({v:1,method:"planner-registration.register",payload:input},caller),
    projectOpen:(input:any,caller:any)=>bridgeCall({v:1,method:"planner-registration.projectOpen",payload:input},caller),
    projectRegister:(input:any,caller:any)=>bridgeCall({v:1,method:"planner-registration.projectRegister",payload:input},caller),
  }
  return {registration,rpcCalls,pushEvent,notes,
    close:async()=>{stopEvents();await close()},
    // Real IPC decodes into the receiving realm (the incidentWire pattern): build inputs inside
    // the sandbox instead of passing outer-realm objects to the strict main boundary.
    wire:(value:unknown)=>runInNewContext("JSON.parse("+JSON.stringify(JSON.stringify(value))+")",sandbox),
    caller:{window:1,signal:new AbortController().signal},foreign:{window:2,signal:new AbortController().signal}}
}
test("main availability reports the installation context honestly and carries no serve material",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-availability-"))
  const cases:Array<{context:Parameters<typeof mainProbe>[0];available:boolean;detail:string}>= [
    {context:{sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"}},available:false,detail:"no trusted automatic root"},
    {context:{primaryRoot:area},available:false,detail:"no sidecar serve endpoint"},
    {context:{primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679"}},available:false,detail:"sidecar serve without fillable credentials"},
    {context:{primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"}},available:true,detail:"explicit sidecar password"},
    {context:{primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",headers:{authorization:"Basic "+Buffer.from("opencode:pw-456").toString("base64")}}},available:true,detail:"Basic authorization header"},
  ]
  for(const item of cases){
    const probe=await mainProbe(item.context)
    try{
      const result=await probe.registration.availability(probe.wire({}),probe.caller)
      assert.equal(result.ok,true,item.detail)
      assert.deepEqual(JSON.parse(result.pageJSON),{kind:"planner-registration-availability",available:item.available},item.detail)
      assert.equal(JSON.stringify(result).includes("pw-"),false,"no credential material may cross the boundary")
    }finally{await probe.close()}
  }
})
test("main availability refuses foreign windows and non-null-bounded input",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-availability-gate-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"}})
  try{
    const foreign=await probe.registration.availability(probe.wire({}),probe.foreign)
    assert.equal(foreign.ok,false);assert.equal(foreign.code,"FORBIDDEN")
    // The empty closed input is decode-bounded (measured: null refuses); excess properties pass
    // through the same closed(Schema.Struct({})) shape the demolished interim nativeServer input
    // used, and the answer never depends on window input, so nothing is weakened either way.
    const malformed=await probe.registration.availability(probe.wire(null),probe.caller)
    assert.equal(malformed.ok,false,"a null payload is not a valid availability probe")
  }finally{await probe.close()}
})

/** Task E2 first-open retention (E-c, rule B): the project watch's observable contract. A real
 * empty and a real populated directory stand in for the canonical directories the service
 * resolves, because the watch's emptiness check reads the filesystem exactly like the
 * window-driven projectOpen hop. */
test("the project watch retains a new empty unregistered project before its first session",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-project-watch-"))
  const emptyDir=await fs.mkdtemp(path.join(area,"empty-canonical-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    status:()=>({kind:"project-status",registered:false,directory:emptyDir,projectId:null})})
  try{
    probe.pushEvent({type:"project.updated",created:Date.now(),
      data:{id:"prj_fresh_empty",canonical:emptyDir}})
    await settle(()=>probe.rpcCalls.length>=2,2000,"empty-project retention")
    assert.deepEqual(probe.rpcCalls,[{method:"projectStatus",directory:emptyDir},
      {method:"projectInit",directory:emptyDir}],
      "the watch resolves the canonical project and silently retains exactly the empty canonical directory")
  }finally{await probe.close()}
})
test("a non-empty project is never asked about and never retained: retention is the offer's consent",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-project-watch-full-"))
  const fullDir=await fs.mkdtemp(path.join(area,"full-canonical-"))
  await fs.writeFile(path.join(fullDir,"existing-work.txt"),"not empty")
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    status:()=>{throw Error("the service must not be asked about a non-empty project")}})
  try{
    probe.pushEvent({type:"project.updated",created:Date.now(),
      data:{id:"prj_fresh_full",canonical:fullDir}})
    await grace()
    assert.equal(probe.rpcCalls.length,0,
      "the local emptiness check runs before any service hop, so a non-empty project costs nothing")
  }finally{await probe.close()}
})
test("baseline and stale projects are never treated as fresh openings",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-project-watch-baseline-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    projects:[{id:"prj_boot_baseline"}]})
  try{
    probe.pushEvent({type:"project.updated",created:Date.now(),
      data:{id:"prj_boot_baseline",canonical:"/synthetic/boot/cwd"}})
    await tick()
    probe.pushEvent({type:"project.updated",created:Date.now()-300000,
      data:{id:"prj_stale_replay",canonical:"/synthetic/replayed/project"}})
    await grace()
    assert.equal(probe.rpcCalls.length,0,
      "the serve's boot project is baseline by construction and a replayed durable event is not a fresh opening")
  }finally{await probe.close()}
})
test("without the installation's availability the project watch never calls the service",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-project-watch-unavailable-"))
  const probe=await mainProbe({primaryRoot:area})
  try{
    probe.pushEvent({type:"project.updated",created:Date.now(),
      data:{id:"prj_no_creds",canonical:"/synthetic/opened/no-creds"}})
    await grace()
    assert.equal(probe.rpcCalls.length,0,"the same honest availability gate as register")
  }finally{await probe.close()}
})
test("a project the service already retains is never re-initialized by the watch",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-project-watch-registered-"))
  const emptyDir=await fs.mkdtemp(path.join(area,"empty-but-registered-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    status:(directory)=>({kind:"project-status",registered:true,directory,projectId:"00000000-0000-4000-a000-000000000009"})})
  try{
    probe.pushEvent({type:"project.updated",created:Date.now(),
      data:{id:"prj_already_registered",canonical:emptyDir}})
    await settle(()=>probe.rpcCalls.length>=1,2000,"registered-project status hop")
    await grace()
    assert.deepEqual(probe.rpcCalls,[{method:"projectStatus",directory:emptyDir}])
  }finally{await probe.close()}
})
/** E-g-7 (owner directive 2026-12-17: a redemption refused by the session's not-yet-visible
 * race must never settle a chat as ordinary): the session watch's race window. The service
 * re-reads a not-yet-visible session with its own bounded retry (covered by the backend
 * endpoint test); this is the watch side — SESSION_UNCONFIRMED is retried inside a bounded
 * window, success inside the window ends the attempts, and a session that exhausts the
 * window is never left marked handled, so a durable redelivery attempts it again. */
test("the session watch retries a visibility-race refusal and redeems inside its window",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-session-race-"))
  let refusals=0
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    race:{window:4000,delay:100},
    redeem:sessionID=>{
      refusals++
      return refusals<3?Promise.reject(Error("сессия не подтверждена на вашем serve")):{kind:"planner-registered"}
    }})
  try{
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_race_window",location:{directory:"/synthetic/race/project"}}})
    await settle(()=>probe.rpcCalls.filter(call=>call.method==="redeem").length>=3,4000,
      "race-window retries to a successful redemption")
    await grace()
    assert.equal(probe.rpcCalls.filter(call=>call.method==="redeem").length,3,
      "the success inside the window ends the attempts")
    assert.equal(probe.notes.filter(note=>note.message==="planner session redemption visibility race unresolved").length,0,
      "a race that closed inside the window is never reported unresolved")
  }finally{await probe.close()}
})
test("a session that exhausts the race window is unmarked: a durable redelivery retries it",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-session-race-exhaust-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    race:{window:400,delay:80},
    redeem:()=>Promise.reject(Error("сессия не подтверждена на вашем serve"))})
  try{
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_race_exhaust",location:{directory:"/synthetic/race/project"}}})
    await settle(()=>probe.notes.some(note=>note.message==="planner session redemption visibility race unresolved"),4000,
      "the exhausted race window reports the unresolved state")
    const attempts=probe.rpcCalls.filter(call=>call.method==="redeem").length
    assert.ok(attempts>=2,"the window made repeated identical attempts")
    await grace(200)
    assert.equal(probe.rpcCalls.filter(call=>call.method==="redeem").length,attempts,
      "the exhausted session stops attempting once its window closed")
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_race_exhaust",location:{directory:"/synthetic/race/project"}}})
    await settle(()=>probe.rpcCalls.filter(call=>call.method==="redeem").length>attempts,4000,
      "the unmarked session is attempted again on redelivery")
  }finally{await probe.close()}
})
test("an unregistered project stays the ordinary single refusal, never retried",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-session-ordinary-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    race:{window:4000,delay:100},
    redeem:()=>Promise.reject(Error("проект не зарегистрирован"))})
  try{
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_ordinary_refusal",location:{directory:"/synthetic/ordinary/project"}}})
    await settle(()=>probe.rpcCalls.filter(call=>call.method==="redeem").length>=1,2000,
      "the single ordinary refusal")
    await grace(300)
    assert.equal(probe.rpcCalls.filter(call=>call.method==="redeem").length,1,
      "PROJECT_UNREGISTERED is the ordinary answer: no race window, no retry")
    assert.ok(probe.notes.some(note=>note.message==="planner session redemption refused"&&note.level==="debug"),
      "the ordinary refusal is logged at debug, not as a failure")
  }finally{await probe.close()}
})
test("projectOpen silently retains an empty canonical directory and reports it initialized",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-project-open-ipc-"))
  const emptyDir=await fs.mkdtemp(path.join(area,"empty-"))
  const fullDir=await fs.mkdtemp(path.join(area,"full-"))
  await fs.writeFile(path.join(fullDir,"work.txt"),"not empty")
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    status:(directory)=>directory.endsWith("registered")
      ?{kind:"project-status",registered:true,directory,projectId:"00000000-0000-4000-a000-000000000009"}
      :{kind:"project-status",registered:false,directory:directory.endsWith("empty")?emptyDir:fullDir,projectId:null}})
  try{
    const retained=await probe.registration.projectOpen(probe.wire({directory:"/synthetic/any/empty"}),probe.caller)
    assert.equal(retained.ok,true)
    assert.deepEqual(JSON.parse(retained.pageJSON),{kind:"project-open",registered:true,initialized:true,
      directory:emptyDir,projectId:"00000000-0000-4000-a000-000000000002"})
    const offered=await probe.registration.projectOpen(probe.wire({directory:"/synthetic/any/full"}),probe.caller)
    assert.equal(offered.ok,true)
    assert.deepEqual(JSON.parse(offered.pageJSON),{kind:"project-open",registered:false,initialized:false,
      directory:fullDir})
    const registered=await probe.registration.projectOpen(probe.wire({directory:"/synthetic/any/registered"}),probe.caller)
    assert.equal(registered.ok,true)
    assert.deepEqual(JSON.parse(registered.pageJSON),{kind:"project-open",registered:true,initialized:false,
      directory:"/synthetic/any/registered",projectId:"00000000-0000-4000-a000-000000000009"})
    const foreign=await probe.registration.projectOpen(probe.wire({directory:emptyDir}),probe.foreign)
    assert.equal(foreign.ok,false);assert.equal(foreign.code,"FORBIDDEN")
    assert.deepEqual(probe.rpcCalls.map(call=>call.method),["projectStatus","projectInit","projectStatus","projectStatus"],
      "exactly the empty canonical directory is initialized once")
  }finally{await probe.close()}
})
test("projectRegister is the offer's explicit consent and initializes exactly the named project",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-project-register-ipc-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"}})
  try{
    const consent=await probe.registration.projectRegister(probe.wire({directory:"/synthetic/consented/project"}),probe.caller)
    assert.equal(consent.ok,true)
    assert.deepEqual(JSON.parse(consent.pageJSON),{kind:"project-registered",
      projectId:"00000000-0000-4000-a000-000000000002",directory:"/synthetic/consented/project"})
    const foreign=await probe.registration.projectRegister(probe.wire({directory:"/synthetic/consented/project"}),probe.foreign)
    assert.equal(foreign.ok,false);assert.equal(foreign.code,"FORBIDDEN")
    assert.deepEqual(probe.rpcCalls,[{method:"projectInit",directory:"/synthetic/consented/project"}])
  }finally{await probe.close()}
})
