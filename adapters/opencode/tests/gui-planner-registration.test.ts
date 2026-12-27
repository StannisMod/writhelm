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
import { createRoot, createSignal } from "solid-js"
import * as solid from "solid-js"
import * as effect from "effect"
import * as sdk from "@opencode/plugin/gui"
import * as rpc from "@opencode/plugin/rpc"
import { parseHTML } from "linkedom"
import { reply } from "../src/contracts.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"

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
  project?:"unregistered"|"registered"|"initialized";storedState?:string;redeemRetryState?:string;
  bridgeRefused?:boolean;approvalResult?:"refused";importRefused?:boolean;clock?:()=>number}){
  const {document,window}=parseHTML("<html><body></body></html>")
  Object.assign(globalThis,{document,window})
  const chats=options.chats??[{id:"ses_offer",created:Date.now()+1000}]
  // The SDK's sessions.current() is reactive in the window: the fixture backs it with a real
  // signal so the P2 lifecycle-driven surfaces re-run exactly as they do in the app.
  const [currentKey,switchCurrent]=createSignal(chats[0]!.id)
  const chatOf=(id:string)=>chats.find(chat=>chat.id===id)??chats[0]!
  const current=()=>{const chat=chatOf(currentKey())
    return {key:"sidecar\n"+chat.id,id:chat.id,server:{id:"sidecar"},pending:false,
      directory:"/synthetic/offer-project",location:{directory:"/synthetic/offer-project"}}}
  const registrations:any[]=[],toasts:any[]=[],contributions:any[]=[],timers=new Set<()=>void>()
  const statusCalls:any[]=[],retries:any[]=[],incidentReports:any[]=[],serviceActions:any[]=[]
  const incidentStores=new Map<string,{value:{pending:Array<{stage:string;code:string;reference?:string}>}}>()
  // P2: the app's own storage — the same plugin-namespace keys the main boundary writes. The
  // desktop loads a store's stored value over IPC after the open (undefined until then,
  // reactive afterwards); a microtask stands in for that hop, and the seeded registration
  // states stand in for the main boundary's settle-time projections.
  const openedStores=new Map<string,[()=>unknown,(next:unknown)=>void]>()
  const project=()=>options.project??"unregistered"
  let bridgeRefused=options.bridgeRefused??false,bridgeCalls=0,dismissedToasts=0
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
    "planner-registration.sessionStatus":async(input:any)=>{statusCalls.push(input)
      // P2: the passive status surface must never ask — the handler stays only as the
      // regression witness that records any poll that should no longer exist.
      return reply("OK",{pageJSON:JSON.stringify({kind:"planner-session-status",state:"unknown-missed"})})},
    "planner-registration.redeemRetry":async(input:any)=>{retries.push(input)
      return reply("OK",{pageJSON:JSON.stringify({kind:"planner-redeem-retry",
        state:options.redeemRetryState??"planner"})})},
    "planner-service.status":async()=>reply("OK",{pageJSON:JSON.stringify({kind:"planner-service-status",
      instances:[{id:"primary",kind:"primary",health:"healthy",healthCause:null,cliConfigured:true,
        phase:"READY",stage:"ready",attempt:1,problem:null,resourcesPending:false}]})}),
    "planner-service.action":async(input:any)=>{serviceActions.push(input)
      return input.action==="stop"?reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"planner-service-action",
        action:input.action,applied:false})}):
        reply("OK",{pageJSON:JSON.stringify({kind:"planner-service-action",action:input.action,applied:true})})},
    "import.view":async()=>options.importRefused===true?reply("UNAVAILABLE"):reply("OK",{pageJSON:""}),
    "owner-order.view":async()=>reply("OK",{pageJSON:""}),
    "owner-order.requested":async()=>reply("OK",{pageJSON:""}),
    "approval-presentation.requested":async()=>options.approvalResult==="refused"
      ?reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"approval-preparation-error",blockers:["PROJECT_MISSING"]})})
      :reply("OK",{pageJSON:""}),
    "planner-incident.report":async(payload:any)=>{incidentReports.push(payload);return reply()},
  }
  const bridge={call:async(envelope:any)=>{bridgeCalls++
    if(bridgeRefused)throw Error("the bridge channel is off")
    return bridgeHandlers[envelope.method](envelope.payload)}}
  // No process global: renderer evaluation must not initialize Node custody imported by main.
  const sandbox:any={console,Buffer,URL,TextDecoder,TextEncoder,document,window,setTimeout,clearTimeout,
    setInterval:(fn:()=>void)=>{timers.add(fn);return fn},clearInterval:(fn:()=>void)=>timers.delete(fn),module:{exports:{}},exports:{}}
  if(options.clock!==undefined){
    // E-g-3: the bridge backoff window is measured with Date.now inside the bundle's VM realm;
    // every other Date use (including construction) stays the real one.
    sandbox.Date=class extends Date{static now(){return options.clock!()}}
  }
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
        incidents:(session:any)=>{
          // A per-session retained outbox (the real SDK retains one store per session): a
          // recorded incident stays until its delivery answer removes it, so a background
          // refusal is observable as exactly one planner-incident delivery.
          let store=incidentStores.get(session.key)
          if(store===undefined){store={value:{pending:[]}};incidentStores.set(session.key,store)}
          return {get value(){return store.value},set(next:{pending:Array<{stage:string;code:string;reference?:string}>}){store.value=next}}
        }},
      locale:{locale:()=>"en"},
      sessions:{current,list:()=>chats.map(chat=>({key:"sidecar\n"+chat.id,id:chat.id,server:{id:"sidecar"},
        pending:false,location:{directory:"/synthetic/offer-project"}}))},
      servers:{get:(id:string)=>id==="sidecar"?{client:{session:{get:async({sessionID}:any)=>
        ({id:sessionID,time:{created:chats.find(chat=>chat.id===sessionID)!.created}})}}}:undefined},
      storage:{store:(key:string,storeOptions:{initial?:unknown})=>{
        let opened=openedStores.get(key)
        if(opened===undefined){
          const [value,setValue]=createSignal<unknown>(undefined)
          opened=[value,setValue];openedStores.set(key,opened)
          queueMicrotask(()=>setValue(key.startsWith("registration.")&&options.storedState!==undefined?
            {state:options.storedState}:storeOptions?.initial))
        }
        const [value,setValue]=opened
        return {get value(){return value()},set(next:unknown){setValue(next)},ready:()=>value()!==undefined}
      }},
      add:(token:any,item:any)=>contributions.push({token,item}),main:()=>bridge,
      layout:{open:()=>{},close:()=>{},toggle:()=>{}},toast:{show:(options:any)=>{toasts.push(options);return {dismiss(){dismissedToasts++}}}}})
  })
  const command=()=>{for(const contribution of contributions.filter(entry=>entry.token===sdk.Command)){
    const item=contribution.item()
    if(item.id==="planner-register")return item as {enabled:boolean;slash:{name:string};run:()=>void}
  }
    assert.fail("planner-register command was not contributed")}
  const commandById=(id:string)=>{
    for(const contribution of contributions.filter(entry=>entry.token===sdk.Command)){
      const item=contribution.item()
      if(item.id===id)return item as {id:string;title:string;enabled:boolean;run:()=>void}
    }
    assert.fail(id+" command was not contributed")}
  const panels=()=>contributions.filter(entry=>entry.token===sdk.Panel).map(entry=>entry.item)
  return {registrations,toasts,command,commandById,panels,statusCalls,retries,incidentReports,serviceActions,
    bridgeCalls:()=>bridgeCalls,dismissedToasts:()=>dismissedToasts,setBridgeRefused:(down:boolean)=>{bridgeRefused=down},
    setCurrent:(chat:{id:string})=>{chats.unshift({id:chat.id,created:Date.now()+1000});switchCurrent(chat.id)},
    visit:(id:string)=>{switchCurrent(id)},
    setStoredState:(state:string)=>{for(const [key,entry] of openedStores)
      if(key.startsWith("registration."))entry[1]({state})},
    rescan(){for(const timer of timers)timer()},
    close(){dispose()}}
}
test("offer stays hidden while the installation cannot register the app's own serve",async()=>{
  const f=guiFixture({available:false})
  try{
    await tick();f.rescan();await tick();f.rescan();await tick()
    assert.ok(f.toasts.every(toast=>toast.title!=="Зарегистрировать как планировщика Writhelm?"),
      "no registration offer without an available installation context")
    assert.equal(f.registrations.length,0)
    // P2: an installation whose one-shot probe answered not-available keeps the honest Layer B
    // unavailable surface for a chat with nothing settled — the same installation context the
    // former status hop read fresh, delivered here without any bridge traffic.
    assert.equal(f.toasts.length,1)
    assert.equal(f.toasts[0].title,"Регистрация планировщика не решена")
    assert.equal(f.statusCalls.length,0,"no status poll exists: the state never crosses the bridge")
  }finally{f.close()}
})
test("availability opens the one-shot new-chat offer for a fresh sidecar chat only",async()=>{
  const f=guiFixture({available:true,chats:[
    {id:"ses_offer",created:Date.now()+1000},{id:"ses_restored_tab",created:Date.now()-100000}]})
  try{
    await tick()
    assert.equal(f.toasts.length,1,"exactly the fresh chat is offered, once")
    assert.equal(f.toasts[0].title,"Зарегистрировать как планировщика Writhelm?")
    assert.ok(f.toasts[0].description.includes("offer-project"))
    // The toast payload crosses from the bundle's VM realm; compare through a JSON round-trip
    // instead of deepStrictEqual's realm-sensitive prototype check.
    assert.equal(JSON.stringify(f.toasts[0].actions.map((action:any)=>action.label)),
      JSON.stringify(["Зарегистрировать","Не сейчас"]))
    f.visit("ses_restored_tab");await tick()
    assert.equal(f.toasts.length,1,"a restored tab the interface visits is never offered")
    f.visit("ses_offer");await tick()
    assert.equal(f.toasts.length,1,"a revisited chat never offers twice")
    f.toasts[0].actions[1].run();await tick()
    assert.equal(f.registrations.length,0,"declining the offer never registers")
    f.toasts[0].actions[0].run();await tick()
    assert.equal(f.registrations.length,1)
    assert.equal(JSON.stringify(f.registrations[0]),
      JSON.stringify({session:{id:"ses_offer",directory:"/synthetic/offer-project"}}),
      "the offer names only the current chat's id and directory")
    assert.equal(f.toasts[1].variant,"success")
    assert.equal(f.toasts[1].title,"Сессия зарегистрирована как планировщик Writhelm")
    assert.ok(f.toasts[1].description.includes("offer-project"),"registration toast names the human folder, not a UUID prefix")
    assert.ok(!f.toasts[1].description.includes("00000000"))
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
    assert.ok(!/[A-Z]{4,}(?:_[A-Z0-9]+)+/.test(f.toasts[1].description??""),"registration error toast carries no machine error codes")
    assert.equal(f.toasts[1].actions[0].label,"Повторить",
      "E-g-7: a registration failure is never a dead end; the retry is one explicit click")
    f.toasts[1].actions[0].run();await tick()
    assert.equal(f.registrations.length,2,"the retry is the user's explicit second attempt")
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
    assert.ok(f.toasts.some(toast=>toast.variant==="success"&&
      toast.title==="Сессия зарегистрирована как планировщик Writhelm"),
      "the command registers even while the offer is gated and the context surfaces unavailable")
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
/** E-g-7 Layer B (owner directive 2026-12-17): every registration problem must surface before
 * the chat's first message, and an ordinary chat exists only by an explicit decision. SDK
 * 2.4.2 gives the composer no send-gate, so the strongest available hold is the persistent
 * status surface: the current chat's settled redemption state from the main boundary's
 * ledger, with [Повторить] and the explicit [Продолжить без Writhelm] downgrade. */
test("an unresolved redemption surfaces the persistent red choice before the first message",async()=>{
  const f=guiFixture({available:false,storedState:"error-unresolved"})
  try{
    await tick()
    assert.equal(f.statusCalls.length,0,
      "the settled state is delivered by the storage projection, never a status poll")
    assert.equal(f.toasts.length,1)
    assert.equal(f.toasts[0].variant,"error")
    assert.equal(f.toasts[0].persistent,true)
    assert.equal(f.toasts[0].title,"Регистрация планировщика не решена")
    assert.equal(JSON.stringify(f.toasts[0].actions.map((action:any)=>action.label)),
      JSON.stringify(["Повторить","Продолжить без Writhelm"]))
    f.rescan();await tick()
    assert.equal(f.toasts.length,1,"a settled state never re-surfaces on its own")
  }finally{f.close()}
})
test("[Повторить] on the unresolved surface re-drives the redemption and reports the settled state",async()=>{
  const f=guiFixture({available:false,storedState:"error-unresolved",redeemRetryState:"planner"})
  try{
    await tick()
    f.toasts[0].actions[0].run();await tick()
    assert.equal(f.retries.length,1)
    assert.equal(JSON.stringify(f.retries[0].session),
      JSON.stringify({session:{id:"ses_offer",directory:"/synthetic/offer-project"}}.session),
      "the retry names only the current chat's id and directory")
    assert.equal(f.toasts[1].variant,"success")
    assert.equal(f.toasts[1].title,"Сессия зарегистрирована как планировщик Writhelm")
    assert.ok(!/[A-Z]{4,}(?:_[A-Z0-9]+)+/.test(f.toasts[1].description??""))
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(f.toasts[1].description??""))
  }finally{f.close()}
})
test("a retry that still fails re-surfaces the persistent choice, never a silent ordinary",async()=>{
  const f=guiFixture({available:false,storedState:"error-unresolved",redeemRetryState:"error-unresolved"})
  try{
    await tick()
    f.toasts[0].actions[0].run();await tick()
    assert.equal(f.retries.length,1)
    assert.equal(f.toasts[1].persistent,true)
    assert.equal(f.toasts[1].title,"Регистрация планировщика не решена")
  }finally{f.close()}
})
test("[Продолжить без Writhelm] is the explicit downgrade: the surface never returns for that chat",async()=>{
  const f=guiFixture({available:false,storedState:"error-unresolved"})
  try{
    await tick()
    f.toasts[0].actions[1].run();await tick()
    f.rescan();await tick()
    assert.equal(f.toasts.length,1,"the downgraded chat never re-surfaces in this process")
    f.setCurrent({id:"ses_next_chat"});f.rescan();await tick()
    assert.equal(f.toasts.length,2,"a new chat with the same unresolved state still surfaces")
    assert.equal(f.toasts[1].title,"Регистрация планировщика не решена")
  }finally{f.close()}
})
test("an unregistered restored chat surfaces the persistent choice the offer never informed",async()=>{
  const f=guiFixture({available:true,storedState:"unregistered",
    chats:[{id:"ses_restored_tab",created:Date.now()-100000}]})
  try{
    await tick();f.rescan();await tick()
    assert.equal(f.toasts.length,1,"exactly the persistent status choice; the offer skips restored tabs")
    assert.equal(f.toasts[0].title,"Этот чат работает без Writhelm")
    assert.equal(f.toasts[0].persistent,true)
    assert.equal(JSON.stringify(f.toasts[0].actions.map((action:any)=>action.label)),
      JSON.stringify(["Зарегистрировать","Продолжить без Writhelm"]))
    f.toasts[0].actions[0].run();await tick()
    assert.equal(f.registrations.length,1,"the choice registers exactly like the offer's consent")
  }finally{f.close()}
})
test("a fresh unregistered chat stays the offer's informed chat, never a second surface",async()=>{
  const f=guiFixture({available:true,storedState:"unregistered"})
  try{
    await tick();f.rescan();await tick()
    assert.equal(f.toasts.length,1,"the offer alone informs a fresh chat of an available installation")
    assert.equal(f.toasts[0].title,"Зарегистрировать как планировщика Writhelm?")
    assert.equal(f.toasts[0].persistent,undefined)
  }finally{f.close()}
})
test("a planner chat and a never-attempted chat stay silent",async()=>{
  const planner=guiFixture({available:false,storedState:"planner"})
  try{
    await tick();planner.rescan();await tick()
    assert.equal(planner.toasts.length,0,
      "a settled planner state wins silently even while the installation context answers not-available")
  }finally{planner.close()}
  const untouched=guiFixture({available:true,chats:[{id:"ses_old_tab",created:Date.now()-100000}]})
  try{
    await tick();untouched.rescan();await tick()
    assert.equal(untouched.toasts.length,0,
      "a never-attempted chat of an available installation stays silent")
    assert.equal(untouched.statusCalls.length,0,"no status poll exists to ask")
  }finally{untouched.close()}
})

/** P2 (owner approval 2026-12-20): the settled registration state is delivered by the main
 * boundary's storage projection — the same plugin-store key this window opens — and reacts
 * without any bridge traffic: the bridge stays a channel for the explicit actions. */
test("the settled registration state arrives through storage without any status poll",async()=>{
  const f=guiFixture({available:true,chats:[{id:"ses_store_delivery",created:Date.now()+1000}]})
  try{
    await tick()
    assert.equal(f.toasts.length,1,"the fresh chat's offer alone appears")
    assert.equal(f.statusCalls.length,0,"no status poll exists")
    const bridgeBefore=f.bridgeCalls()
    f.setStoredState("error-unresolved") // the main boundary's projection lands at settle time
    await tick()
    assert.equal(f.statusCalls.length,0,"the settled state still never crosses the bridge")
    assert.equal(f.bridgeCalls(),bridgeBefore,"reactive delivery costs no bridge call at all")
    assert.equal(f.toasts.length,2,"the persistent choice surfaces the moment the state settles")
    assert.equal(f.toasts[1].title,"Регистрация планировщика не решена")
    assert.equal(f.toasts[1].persistent,true)
    assert.equal(JSON.stringify(f.toasts[1].actions.map((action:any)=>action.label)),
      JSON.stringify(["Повторить","Продолжить без Writhelm"]))
  }finally{f.close()}
})

/** P1 (owner approval 2026-12-20): a settled refusal is never a bridge outage — the
 * control-plane-only installation's import surface settles honestly over a live bridge, so
 * every other surface keeps its cadence: no status toast, no backoff, actions still run. */
test("a settled import refusal never poisons the bridge status or the other surfaces",async()=>{
  const f=guiFixture({available:true,importRefused:true,
    chats:[{id:"ses_refused_import",created:Date.now()-100000}]})
  try{
    await tick();f.rescan();await tick();f.rescan();await tick()
    assert.equal(f.toasts.length,0,
      "a settled refusal is not an outage: no bridge status toast, no offer for a restored chat")
    assert.equal(f.statusCalls.length,0)
    f.commandById("planner-register").run();await tick()
    assert.equal(f.registrations.length,1,"the bridge still carries actions while a surface settles refused")
    assert.ok(f.toasts.some(toast=>toast.variant==="success"))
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
  race?:{window:number;delay:number};serviceCli?:string;health?:{kind?:string;state:string;causeClass?:string}}){
  const {document,window}=parseHTML("<html><body></body></html>")
  Object.assign(globalThis,{document,window})
  const provided=new Map<any,any>()
  const rpcCalls:Array<{method:string;directory:string}>=[]
  const notes:Array<{level:string;message:string;data:Record<string,unknown>}>=[]
  // P1/P2 witnesses: the approval-client boundary's first observable hop (the host verify's
  // session read), the governed admission RPC attempts, and every storage projection the
  // main boundary writes at redemption settle time.
  const sessionGets=new Array<string>(),admitAttempts=new Array<string>()
  const storeWrites=new Map<string,unknown>()
  const listeners=new Array<{types:Set<string>;queue:unknown[];wake:()=>void}>()
  const env={...process.env}
  if(context.primaryRoot===undefined)delete env.WRITHELM_PRIMARY_ROOT
  else env.WRITHELM_PRIMARY_ROOT=context.primaryRoot
  if(context.serviceCli===undefined)delete env.WRITHELM_SERVICE_CLI
  else env.WRITHELM_SERVICE_CLI=context.serviceCli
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
      session:{get:async(input:{sessionID:string})=>{sessionGets.push(input?.sessionID??"");return {}}},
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
        register:async(input:{session:{id:string;directory:string}})=>
          ({kind:"planner-registered",sessionID:input.session.id,
            projectId:"00000000-0000-4000-a000-000000000003",directory:input.session.directory}),
        redeem:async(input:{serve:{url:string};session:{id:string;directory:string}})=>{
          rpcCalls.push({method:"redeem",directory:input.session.directory})
          const behavior=context.redeem??(() => ({kind:"planner-registered"} as Record<string,unknown>))
          return await behavior(input.session.id)
        },
        admitController:async(input:{sessionID:string})=>{
          admitAttempts.push(input.sessionID)
          throw Object.assign(new Error("RPC is unavailable"),{type:"rpc.unavailable"})
        },
        health:async()=>{
          rpcCalls.push({method:"health",directory:""})
          return context.health??{kind:"service-health",state:"healthy"}
        },
      }),
    },
    windows:{get:(id:number)=>id===1?{}:undefined,on:()=>{}},
    storage:{store:(key:string,storeOptions:{initial?:unknown})=>{
      // P2: main-process storage is synchronous — value always defined, set writes at once —
      // and the recorder keeps every projection the main boundary makes.
      let value=storeOptions?.initial
      storeWrites.set(key,value)
      return {get value(){return value},set(next:unknown){value=next;storeWrites.set(key,next)},ready:()=>true}
    }},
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
    sessionStatus:(input:any,caller:any)=>bridgeCall({v:1,method:"planner-registration.sessionStatus",payload:input},caller),
    redeemRetry:(input:any,caller:any)=>bridgeCall({v:1,method:"planner-registration.redeemRetry",payload:input},caller),
    serviceStatus:(input:any,caller:any)=>bridgeCall({v:1,method:"planner-service.status",payload:input},caller),
    serviceAction:(input:any,caller:any)=>bridgeCall({v:1,method:"planner-service.action",payload:input},caller),
  }
  return {registration,rpcCalls,pushEvent,notes,storeWrites,sessionGets,admitAttempts,
    bridge:(method:string,payload:any,caller:any)=>bridgeCall({v:1,method,payload},caller),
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

/** P1 (owner approval 2026-12-20): the control-plane-only installation settles the import
 * owner surface before any admission work. The never-created native registration file the
 * trusted bootstrap names is the same marker automaticSatelliteServe reads, so the admission
 * RPC that can never appear on such an installation is never hammered — one settled refusal,
 * zero admission attempts, zero approval-client hops. A full installation keeps today's
 * path: the identical call proceeds into the approval-client boundary exactly as before. */
test("a control-plane-only installation settles the import owner surface without any admission attempt",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-control-plane-import-"))
  const chatDirectory=await fs.mkdtemp(path.join(area,"chat-"))
  const root=path.join(area,"primary")
  await fs.mkdir(root,{mode:0o700})
  const custody=new LinuxNativeCustody(path.join(root,"bootstrap"),[chatDirectory])
  await custody.initialize()
  await custody.retain("automatic-bootstrap","current",JSON.stringify({
    formatVersion:1,storeId:"00000000-0000-4000-a000-000000000001",
    serviceOrigin:"http://127.0.0.1:18672",nativeOrigin:"http://127.0.0.1:18672",
    nativeRegistrationFile:path.join(area,"never-created-registration.json"),
    enrollmentProof:"A".repeat(43),clientPolicyFile:path.join(area,"profile/opencode.json"),
    schemas:{"work-command3":"explicit synthetic schema"}}))
  const probe=await mainProbe({primaryRoot:root,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"}})
  try{
    const started=Date.now()
    const result=await probe.bridge("import.view",probe.wire({session:{key:"sidecar\nses_control_plane",
      id:"ses_control_plane",server:"sidecar",directory:chatDirectory,projectRoot:chatDirectory}}),probe.caller)
    assert.equal(result.ok,false)
    assert.equal(result.code,"UNAVAILABLE","the refusal is settled, never a bridge outage")
    assert.ok(Date.now()-started<5000,"the impossible class settles in one bounded check, never a 30s admission loop")
    assert.equal(probe.admitAttempts.length,0,"no admission RPC is ever attempted on the impossible class")
    assert.equal(probe.sessionGets.length,0,"the approval-client boundary is never entered")
  }finally{await probe.close()}
  // The contrast: the same installation with its registration file present keeps today's
  // bounded-retry path — the call proceeds into the approval-client boundary.
  await fs.writeFile(path.join(area,"never-created-registration.json"),JSON.stringify(
    {id:"native",version:1,url:"http://127.0.0.1:18672",pid:12345,password:"x"}))
  const full=await mainProbe({primaryRoot:root,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"}})
  try{
    const settled=await full.bridge("import.view",full.wire({session:{key:"sidecar\nses_full_installation",
      id:"ses_full_installation",server:"sidecar",directory:chatDirectory,projectRoot:chatDirectory}}),full.caller)
    assert.equal(settled.ok,false)
    assert.ok(full.sessionGets.length>0,
      "a full installation keeps today's path: the approval-client boundary is entered")
    assert.equal(full.admitAttempts.length,0,
      "the unregistered session settles before the admission RPC — only the impossible host ever stormed")
  }finally{await full.close()}
})

/** P2 (owner approval 2026-12-20): every settled redemption outcome is projected into the
 * session's own plugin-store key at the moment it is recorded — the delivery vehicle the
 * window's status surface reads reactively. The watch's redemption and the explicit
 * registration both write it; a refusal writes its honest state for the persistent choice. */
test("the main boundary projects every settled redemption outcome into the session's storage key",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-projection-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"}})
  try{
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_projection_ok",location:{directory:"/synthetic/projection-project"}}})
    await settle(()=>{
      const written=probe.storeWrites.get("registration.ses_projection_ok")
      return (written as {state?:string}|undefined)?.state==="planner"
    },2000,"redemption projection")
    const registered=await probe.registration.register(probe.wire({session:{id:"ses_projection_register",
      directory:"/synthetic/projection-project"}}),probe.caller)
    assert.equal(registered.ok,true)
    // The projection crosses from the bundle's VM realm; compare through a JSON round-trip
    // instead of deepStrictEqual's realm-sensitive prototype check.
    assert.equal(JSON.stringify(probe.storeWrites.get("registration.ses_projection_register")),
      JSON.stringify({state:"planner"}),
      "an explicit registration projects the same settled planner state")
  }finally{await probe.close()}
})
test("a refused redemption projects its honest state for the persistent choice surface",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-projection-refused-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    redeem:()=>{throw Object.assign(new Error("проект не зарегистрирован"),
      {type:"REFUSED",data:{code:"PROJECT_UNREGISTERED",message:"проект не зарегистрирован"}})}})
  try{
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_projection_unregistered",location:{directory:"/synthetic/refused-project"}}})
    await settle(()=>probe.storeWrites.get("registration.ses_projection_unregistered")!==undefined,
      2000,"refused projection")
    // Realm-safe comparison: the projected value is built inside the bundle's VM realm.
    assert.equal(JSON.stringify(probe.storeWrites.get("registration.ses_projection_unregistered")),
      JSON.stringify({state:"unregistered"}),
      "an unregistered project's refusal projects the state the persistent choice surfaces")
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
      return refusals<3?Promise.reject({type:"REFUSED",message:"Регистрация не выполнена: сессия не подтверждена на вашем serve",data:{code:"SESSION_UNCONFIRMED",message:"Регистрация не выполнена: сессия не подтверждена на вашем serve"}}):{kind:"planner-registered"}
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
    redeem:()=>Promise.reject({type:"REFUSED",message:"Регистрация не выполнена: сессия не подтверждена на вашем serve",data:{code:"SESSION_UNCONFIRMED",message:"Регистрация не выполнена: сессия не подтверждена на вашем serve"}})})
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
test("an undeclared host failure never rides the race window and settles honestly (live 2026-12-19 gap)",async()=>{
  // The exact live-stand failure shape: the 2.4.2 host answers a thrown (undeclared)
  // handler failure as {type:"rpc.internal",message:"RPC call failed"} — no refusal text,
  // no code. E-g-7a must treat it as an honest refused outcome (never a silent ordinary
  // chat) and must never mistake it for the visibility race.
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-undeclared-gap-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    race:{window:4000,delay:100},
    redeem:()=>Promise.reject({type:"rpc.internal",message:"RPC call failed"})})
  try{
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_undeclared_gap",location:{directory:"/synthetic/gap/project"}}})
    await settle(()=>probe.rpcCalls.filter(call=>call.method==="redeem").length>=1,2000,
      "the undeclared failure surfaces")
    await grace(400)
    assert.equal(probe.rpcCalls.filter(call=>call.method==="redeem").length,1,
      "an undeclared host failure is never retried as a visibility race")
    const status=await probe.registration.sessionStatus(
      probe.wire({session:{id:"ses_undeclared_gap",directory:"/synthetic/gap/project"}}),probe.caller)
    assert.equal(status.ok,true)
    const view=JSON.parse(status.pageJSON)
    assert.equal(view.kind,"planner-session-status")
    assert.equal(view.state,"error-unresolved",
      "the host-level failure settles as an unresolved red choice, never an ordinary chat")
    assert.ok(probe.notes.some(note=>note.message==="planner session redemption refused"&&note.level==="warn"),
      "the failure is logged once as a real failure")
  }finally{await probe.close()}
})
test("an unregistered project stays the ordinary single refusal, never retried",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-session-ordinary-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    race:{window:4000,delay:100},
    redeem:()=>Promise.reject({type:"REFUSED",message:"Регистрация не выполнена: проект не зарегистрирован",data:{code:"PROJECT_UNREGISTERED",message:"Регистрация не выполнена: проект не зарегистрирован"}})})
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
/** E-g-7 Layer B: the main boundary's redemption-outcome ledger — the honest, never-silent
 * answer to "is this chat a planner?" that the interface's persistent status surface reads,
 * and the explicit retry that re-drives the same race-windowed redemption the watch used. */
test("the session status ledger answers the chat's settled redemption state",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-session-status-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    race:{window:400,delay:80},
    redeem:sessionID=>{
      if(sessionID==="ses_status_unregistered")return Promise.reject({type:"REFUSED",message:"Регистрация не выполнена: проект не зарегистрирован",data:{code:"PROJECT_UNREGISTERED",message:"Регистрация не выполнена: проект не зарегистрирован"}})
      if(sessionID==="ses_status_race")return Promise.reject({type:"REFUSED",message:"Регистрация не выполнена: сессия не подтверждена на вашем serve",data:{code:"SESSION_UNCONFIRMED",message:"Регистрация не выполнена: сессия не подтверждена на вашем serve"}})
      return {kind:"planner-registered"}
    }})
  try{
    // never attempted: a restarted process's honest answer, never a silent ordinary
    let status=await probe.registration.sessionStatus(
      probe.wire({session:{id:"ses_status_never",directory:"/synthetic/status/project"}}),probe.caller)
    assert.equal(status.ok,true)
    assert.equal(JSON.parse(status.pageJSON).state,"unknown-missed")
    // planner: the watch's successful redemption
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_status_ok",location:{directory:"/synthetic/status/project"}}})
    await settle(()=>probe.rpcCalls.some(call=>call.method==="redeem"),2000,"status-ok redemption")
    status=await probe.registration.sessionStatus(
      probe.wire({session:{id:"ses_status_ok",directory:"/synthetic/status/project"}}),probe.caller)
    assert.equal(JSON.parse(status.pageJSON).state,"planner")
    // unregistered: the ordinary single refusal, named for what it is
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_status_unregistered",location:{directory:"/synthetic/status/project"}}})
    await settle(()=>probe.notes.some(note=>note.message==="planner session redemption refused"),2000,
      "the unregistered single refusal")
    status=await probe.registration.sessionStatus(
      probe.wire({session:{id:"ses_status_unregistered",directory:"/synthetic/status/project"}}),probe.caller)
    const unregistered=JSON.parse(status.pageJSON)
    assert.equal(unregistered.state,"unregistered")
    assert.ok(typeof unregistered.reason==="string"&&unregistered.reason.includes("проект не зарегистрирован"),
      "the refusal's reason crosses for the interface's surface")
    // error-unresolved: the exhausted race window is a state, never a settled ordinary
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_status_race",location:{directory:"/synthetic/status/project"}}})
    await settle(()=>probe.notes.some(note=>note.message==="planner session redemption visibility race unresolved"),4000,
      "the exhausted race window")
    status=await probe.registration.sessionStatus(
      probe.wire({session:{id:"ses_status_race",directory:"/synthetic/status/project"}}),probe.caller)
    assert.equal(JSON.parse(status.pageJSON).state,"error-unresolved")
  }finally{await probe.close()}
})
test("a mid-attempt session answers unknown until its window settles",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-session-pending-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    redeem:()=>new Promise(()=>{})})
  try{
    probe.pushEvent({type:"session.created",created:Date.now(),
      data:{sessionID:"ses_status_pending",location:{directory:"/synthetic/status/project"}}})
    await settle(()=>probe.rpcCalls.some(call=>call.method==="redeem"),2000,"the pending attempt")
    const status=await probe.registration.sessionStatus(
      probe.wire({session:{id:"ses_status_pending",directory:"/synthetic/status/project"}}),probe.caller)
    assert.equal(JSON.parse(status.pageJSON).state,"unknown",
      "the watch marks the session before its attempt: mid-attempt is unknown, never a guess")
  }finally{await probe.close()}
})
test("an explicitly registered session is a settled planner outcome in the ledger",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-session-register-ledger-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"}})
  try{
    const registered=await probe.registration.register(
      probe.wire({session:{id:"ses_status_registered",directory:"/synthetic/status/project"}}),probe.caller)
    assert.equal(registered.ok,true)
    const status=await probe.registration.sessionStatus(
      probe.wire({session:{id:"ses_status_registered",directory:"/synthetic/status/project"}}),probe.caller)
    assert.equal(JSON.parse(status.pageJSON).state,"planner",
      "the explicit registration settles the ledger the status surface reads")
  }finally{await probe.close()}
})
test("the explicit redeem retry re-drives the redemption and settles the ledger",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-session-retry-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"},
    redeem:sessionID=>sessionID==="ses_retry_refused"?
      Promise.reject({type:"REFUSED",message:"Регистрация не выполнена: проект не зарегистрирован",data:{code:"PROJECT_UNREGISTERED",message:"Регистрация не выполнена: проект не зарегистрирован"}}):{kind:"planner-registered"}})
  try{
    const refused=await probe.registration.redeemRetry(
      probe.wire({session:{id:"ses_retry_refused",directory:"/synthetic/status/project"}}),probe.caller)
    assert.equal(refused.ok,true)
    assert.equal(JSON.parse(refused.pageJSON).state,"unregistered")
    const ok=await probe.registration.redeemRetry(
      probe.wire({session:{id:"ses_retry_ok",directory:"/synthetic/status/project"}}),probe.caller)
    assert.equal(JSON.parse(ok.pageJSON).state,"planner")
    const status=await probe.registration.sessionStatus(
      probe.wire({session:{id:"ses_retry_ok",directory:"/synthetic/status/project"}}),probe.caller)
    assert.equal(JSON.parse(status.pageJSON).state,"planner",
      "the retry's success is the ledger's settled answer")
  }finally{await probe.close()}
})
test("the status and retry surfaces refuse foreign windows",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"registration-session-foreign-"))
  const probe=await mainProbe({primaryRoot:area,sidecar:{url:"http://127.0.0.1:18679",password:"pw-123"}})
  try{
    const status=await probe.registration.sessionStatus(
      probe.wire({session:{id:"ses_foreign",directory:"/synthetic/status/project"}}),probe.foreign)
    assert.equal(status.ok,false);assert.equal(status.code,"FORBIDDEN")
    const retry=await probe.registration.redeemRetry(
      probe.wire({session:{id:"ses_foreign",directory:"/synthetic/status/project"}}),probe.foreign)
    assert.equal(retry.ok,false);assert.equal(retry.code,"FORBIDDEN")
  }finally{await probe.close()}
})

test("a bridge outage shows exactly one status toast and silences every background poll",async()=>{
  // E-g-3 (owner directive 2026-12-17, the run-3 toast storm): a bridge-level reject means the
  // call never reached a handler; the whole outage is ONE persistent status toast, and every
  // background poll backs off to one attempt per 30 seconds instead of hammering a dead
  // channel. A settled refusal over a live bridge is a different class and never enters here.
  const f=guiFixture({available:true,bridgeRefused:true,chats:[{id:"ses_outage_old",created:Date.now()-100000}]})
  try{
    await settle(()=>f.toasts.length===1,3000,"single bridge status toast")
    assert.equal(f.toasts.length,1,"one status toast for the whole outage, never a storm")
    assert.equal(f.toasts[0].title,"Writhelm UI недоступен в этой версии приложения")
    assert.equal(f.toasts[0].variant,"error")
    assert.equal(f.toasts[0].persistent,true)
    assert.equal(f.toasts[0].actions,undefined,"the quiet status carries no actions: recovery is automatic")
    const silenced=f.bridgeCalls()
    for(let scan=0;scan<3;scan++){f.rescan();await tick()}
    assert.equal(f.bridgeCalls(),silenced,"every background poll stays in its 30s backoff while the bridge is down")
    assert.equal(f.toasts.length,1,"no poll failure ever adds a toast of its own")
  }finally{f.close()}
})

test("the bridge recovers after the backoff window and a later outage is one new status toast",async()=>{
  // E-g-3: recovery is automatic — the first settled answer dismisses the status toast and
  // restores the polling cadence; a later outage is a new event with its own single toast.
  // The 30s window is measured through the bundle's own Date.now (clock-shaped fixture).
  let clockNow=Date.now()
  const f=guiFixture({available:true,chats:[{id:"ses_recover_old",created:Date.now()-100000}],clock:()=>clockNow})
  try{
    await grace(300)
    assert.equal(f.toasts.length,0)
    const healthyCalls=f.bridgeCalls()
    f.setBridgeRefused(true)
    f.rescan()
    await settle(()=>f.toasts.length===1,3000,"single outage toast after a dead scan")
    clockNow+=31000
    f.setBridgeRefused(false)
    f.rescan();await tick();await grace(100)
    assert.ok(f.bridgeCalls()>healthyCalls,"the recovered cadence resumes through the live bridge")
    assert.equal(f.dismissedToasts(),1,"the status toast was dismissed on recovery")
    assert.equal(f.toasts.length,1,"no new toast appeared on recovery")
    f.setBridgeRefused(true)
    f.rescan()
    await settle(()=>f.toasts.length===2,3000,"a later outage is a new single status toast")
    assert.equal(f.toasts[1].title,"Writhelm UI недоступен в этой версии приложения")
    assert.equal(f.toasts.length,2,"the later outage adds exactly one toast")
  }finally{f.close()}
})

test("every toast the plugin shows is logged to the renderer console",async()=>{
  // E-g-3: the toast show itself is the measurable event — every one of them is logged to
  // the renderer console with its variant and title, owner-action results included.
  const logged:string[]=[]
  const realInfo=console.info
  console.info=(...parts:unknown[])=>{logged.push(parts.map(part=>String(part)).join(" "))}
  try{
    const f=guiFixture({available:true})
    await settle(()=>f.toasts.length===1,2000,"offer toast")
    f.toasts[0].actions[0].run()
    await settle(()=>f.toasts.length===2,2000,"registration result toast")
    assert.equal(f.toasts[1].title,"Сессия зарегистрирована как планировщик Writhelm")
    assert.ok(logged.some(line=>line.includes("[writhelm-toast]")&&line.includes("default")
      &&line.includes("Зарегистрировать как планировщика Writhelm?")),
      "the offer toast show was logged with its variant and title")
    assert.ok(logged.some(line=>line.includes("[writhelm-toast]")&&line.includes("success")
      &&line.includes("Сессия зарегистрирована как планировщик Writhelm")),
      "the owner-action result toast show was logged too")
  }finally{console.info=realInfo}
})

test("a refused background approval preparation never toasts; the incident report carries it",async()=>{
  // E-g-3: background polls never toast. A refused preparation stays on the honest status
  // surfaces — the retained planner incident — while the toast count stays at zero, the
  // exact inversion of the run-3 storm's per-poll error toasts. P2: the registration status
  // surface itself must stay silent here too — an available installation with nothing
  // settled never surfaces, so zero toasts remains the pure E-g-3 measurement.
  const f=guiFixture({available:true,approvalResult:"refused",chats:[{id:"ses_quiet_old",created:Date.now()-100000}]})
  try{
    await settle(()=>f.incidentReports.length>0,2000,"the refused preparation reaches the incident outbox")
    await grace(400)
    assert.equal(f.toasts.length,0,"a background refusal is never a toast")
    assert.ok(f.incidentReports.length>0,"the refusal is retained as a planner incident")
    for(const report of f.incidentReports)
      assert.equal(report.stage,"approval-poll","the incident names the background stage that saw it")
  }finally{f.close()}
})

test("the service panel renders the installation's instances and carries only the closed action enum",async()=>{
  // E-g-6: the lifecycle section opens through its command, reads the status once per open (never
  // a background poll) and its buttons send exactly the enum — the renderer cannot name an
  // executable, a path or an argument. The status row shows the pinned CLI's supervisor facts
  // and the E-g-2 health column.
  const f=guiFixture({available:true})
  try{
    const panels=f.panels()
    const service=panels.find(item=>item.id==="planner-service")
    assert.ok(service,"the planner-service panel is contributed")
    const tabs=service.list({open:["planner-service"]})
    assert.equal(tabs.length,1)
    assert.equal(tabs[0].title,"Writhelm · Сервис")
    assert.equal(service.list({open:[]}).length,0,"the tab exists only when opened")
    const root=service.render({session:{key:"sidecar\nses_service",id:"ses_service",server:{id:"sidecar"},
      directory:"/synthetic/offer-project",project:{worktree:"/synthetic/offer-project"}}}) as HTMLElement
    await settle(()=>root.textContent!.includes("здоров"),2000,"the instance row settles")
    assert.ok(root.textContent!.includes("READY"),"the supervisor phase is visible")
    assert.ok(root.textContent!.includes("здоров"),"the E-g-2 health column is visible")
    const buttons=[...root.querySelectorAll("button")].map(button=>button.textContent)
    assert.deepEqual(buttons,["Обновить состояние","Повторить запуск","Восстановить после сбоя","Остановить сервис"])
    const retry=[...root.querySelectorAll("button")].find(button=>button.textContent==="Повторить запуск")!
    retry.click()
    await settle(()=>f.serviceActions.length===1,2000,"the retry action crossed the bridge")
    assert.equal(JSON.stringify(f.serviceActions[0]),JSON.stringify({action:"retry"}),"only the enum crosses — no paths, no arguments")
    await settle(()=>f.toasts.some(toast=>toast.title==="Действие с сервисом Writhelm выполнено"),2000,"owner-action toast")
    const stop=[...root.querySelectorAll("button")].find(button=>button.textContent==="Остановить сервис")!
    stop.click()
    await settle(()=>f.serviceActions.length===2,2000,"the stop action crossed the bridge")
    assert.equal(JSON.stringify(f.serviceActions[1]),JSON.stringify({action:"stop"}))
    await settle(()=>f.toasts.some(toast=>toast.title==="Действие с сервисом Writhelm не выполнено"),2000,"refused owner action toasts honestly")
  }finally{f.close()}
})

test("the service command opens the lifecycle section like every other Writhelm panel",async()=>{
  const f=guiFixture({available:true})
  try{
    const command=f.commandById("planner-service")
    assert.equal(command.title,"Writhelm · Сервис")
    assert.equal(command.enabled,true)
    command.run()
    assert.equal(command.enabled,true,"the command stays available after opening")
  }finally{f.close()}
})

test("the service status answers health and the pinned CLI's supervisor facts",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"service-status-"))
  const argvLog=path.join(area,"argv.log")
  const cli=path.join(area,"writhelm-cli-stub")
  await fs.writeFile(cli,"#!/bin/sh\nprintf '%s\\n' \"$@\" > "+JSON.stringify(argvLog)+
    "\nprintf '%s\\n' '{\"formatVersion\":1,\"generation\":\"g\",\"phase\":\"READY\",\"attempt\":1,\"stage\":\"ready\",\"problem\":null,\"resourcesPending\":false}'\nexit 0\n",{mode:0o755})
  const probe=await mainProbe({primaryRoot:area,serviceCli:cli,health:{kind:"service-health",state:"unhealthy",causeClass:"http-500"}})
  try{
    const result=await probe.registration.serviceStatus(probe.wire({directory:"/synthetic/project"}),probe.caller)
    assert.equal(result.ok,true)
    const view=JSON.parse(result.pageJSON)
    assert.equal(view.kind,"planner-service-status")
    assert.equal(view.instances.length,1)
    const instance=view.instances[0]
    assert.deepEqual({id:instance.id,kind:instance.kind,phase:instance.phase,stage:instance.stage,
      attempt:instance.attempt,problem:instance.problem,resourcesPending:instance.resourcesPending,
      health:instance.health,healthCause:instance.healthCause,cliConfigured:instance.cliConfigured},
      {id:"primary",kind:"primary",phase:"READY",stage:"ready",attempt:1,problem:null,
        resourcesPending:false,health:"unhealthy",healthCause:"http-500",cliConfigured:true})
    const argv=(await fs.readFile(argvLog,"utf8")).trim().split("\n")
    assert.deepEqual(argv,["--service-status"],"the pinned CLI is spawned with exactly the fixed status flag")
    assert.equal(view.instances[0].id,"primary")
  }finally{await probe.close()}
})

test("the service status stays honest without a configured installation CLI",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"service-status-none-"))
  const probe=await mainProbe({primaryRoot:area,health:{kind:"service-health",state:"unknown"}})
  try{
    const result=await probe.registration.serviceStatus(probe.wire({directory:"/synthetic/project"}),probe.caller)
    assert.equal(result.ok,true)
    const view=JSON.parse(result.pageJSON)
    const instance=view.instances[0]
    assert.equal(instance.cliConfigured,false)
    assert.equal(instance.phase,"unknown")
    assert.equal(instance.health,"unknown","the serve's own honest unknown passes through, never a guess")
    assert.ok(!JSON.stringify(result).includes(area),"no installation path crosses to the window")
  }finally{await probe.close()}
})

test("the service status refuses foreign windows and relative directories",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"service-status-gate-"))
  const probe=await mainProbe({primaryRoot:area})
  try{
    const foreign=await probe.registration.serviceStatus(probe.wire({directory:"/synthetic/project"}),probe.foreign)
    assert.equal(foreign.ok,false);assert.equal(foreign.code,"FORBIDDEN")
    const relative=await probe.registration.serviceStatus(probe.wire({directory:"relative/path"}),probe.caller)
    assert.equal(relative.ok,false);assert.equal(relative.code,"INVALID_INPUT")
  }finally{await probe.close()}
})

test("the service action spawns the pinned CLI with exactly the fixed enum flag and refuses smuggled actions",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"service-action-"))
  const argvLog=path.join(area,"argv.log")
  const cli=path.join(area,"writhelm-cli-stub")
  await fs.writeFile(cli,"#!/bin/sh\nprintf '%s\\n' \"$@\" > "+JSON.stringify(argvLog)+"\nexit 0\n",{mode:0o755})
  const probe=await mainProbe({primaryRoot:area,serviceCli:cli})
  try{
    const stop=await probe.registration.serviceAction(probe.wire({action:"stop"}),probe.caller)
    assert.equal(stop.ok,true)
    assert.equal(JSON.parse(stop.pageJSON).applied,true)
    const argv=(await fs.readFile(argvLog,"utf8")).trim().split("\n")
    assert.deepEqual(argv,["--stop-service"],"the renderer's enum becomes exactly the fixed CLI flag")
    const smuggled=await probe.registration.serviceAction(probe.wire({action:"restart"}),probe.caller)
    assert.equal(smuggled.ok,false,"a non-enum action never reaches the CLI")
    const foreign=await probe.registration.serviceAction(probe.wire({action:"retry"}),probe.foreign)
    assert.equal(foreign.ok,false);assert.equal(foreign.code,"FORBIDDEN")
  }finally{await probe.close()}
})

test("a failing CLI call is an honest refusal with the failure logged",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"service-action-fail-"))
  const argvLog=path.join(area,"argv.log")
  const cli=path.join(area,"writhelm-cli-stub")
  await fs.writeFile(cli,"#!/bin/sh\nprintf '%s\\n' \"$@\" > "+JSON.stringify(argvLog)+"\nexit 2\n",{mode:0o755})
  const probe=await mainProbe({primaryRoot:area,serviceCli:cli})
  try{
    const stop=await probe.registration.serviceAction(probe.wire({action:"stop"}),probe.caller)
    assert.equal(stop.ok,false,"a held CLI refusal is an honest UNAVAILABLE")
    assert.equal(JSON.parse(stop.pageJSON).applied,false)
    const status=await probe.registration.serviceStatus(probe.wire({directory:"/synthetic/project"}),probe.caller)
    assert.equal(status.ok,true,"status stays answerable when the CLI reports no managed service")
    assert.equal(JSON.parse(status.pageJSON).instances[0].phase,"unknown")
    assert.ok(probe.notes.some(note=>note.message==="service-cli-call-failed"),
      "every failed trusted-surface call is logged")
  }finally{await probe.close()}
})
