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
const bundle=()=>readFileSync(new URL("../../dist/gui-experimental.cjs",import.meta.url),"utf8")

/** GUI-side fixture: the built bundle in synthetic DOM with a controllable availability answer.
 * The interim auto-entry/fence/landing surfaces are gone, so setup's only registration-context
 * call is the one-shot availability probe; the offer effect must stay dormant unless it answers
 * available, and the slash command must work either way. */
function guiFixture(options:{available:boolean;registerOk?:boolean;chats?:{id:string;created:number}[]}){
  const {document,window}=parseHTML("<html><body></body></html>")
  Object.assign(globalThis,{document,window})
  const chats=options.chats??[{id:"ses_offer",created:Date.now()+1000}]
  const current=()=>({key:"sidecar\n"+chats[0]!.id,id:chats[0]!.id,server:{id:"sidecar"},pending:false,
    directory:"/synthetic/offer-project",location:{directory:"/synthetic/offer-project"}})
  const registrations:any[]=[],toasts:any[]=[],contributions:any[]=[],timers=new Set<()=>void>()
  const bridge={
    availability:async()=>reply("OK",{pageJSON:JSON.stringify({kind:"planner-registration-availability",
      available:options.available})}),
    register:async(input:any)=>{registrations.push(input)
      return options.registerOk===false?reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"planner-registration-unavailable",
        reason:"no-sidecar-serve-credentials"})}):
        reply("OK",{pageJSON:JSON.stringify({kind:"planner-registered",sessionID:input.session.id,
        projectId:"00000000-0000-4000-a000-000000000002",directory:input.session.directory})})},
    view:async()=>reply("OK",{pageJSON:""}),requested:async()=>reply("OK",{pageJSON:""}),report:async()=>reply(),
  }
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

/** Main-process fixture: the bundle's main() export with a controllable installation context.
 * Pins the D1 availability boundary itself — automatic root presence plus this process's own
 * ability to fill the sidecar serve's Basic credentials — and that nothing else crosses. */
async function mainProbe(context:{primaryRoot?:string;sidecar?:{url:string;password?:string;headers?:Record<string,string>}}){
  const {document,window}=parseHTML("<html><body></body></html>")
  Object.assign(globalThis,{document,window})
  const provided=new Map<any,any>()
  const env={...process.env}
  if(context.primaryRoot===undefined)delete env.WRITHELM_PRIMARY_ROOT
  else env.WRITHELM_PRIMARY_ROOT=context.primaryRoot
  const sandbox:any={console,process:{...process,env},Buffer,URL,TextDecoder,TextEncoder,document,window,
    setTimeout,clearTimeout,setInterval,clearInterval,AbortController,AbortSignal,performance,fetch,
    module:{exports:{}},exports:{}}
  sandbox.exports=sandbox.module.exports
  sandbox.require=(id:string)=>id==="@opencode/plugin/gui"?sdk:id==="@opencode/plugin/rpc"?rpc:id==="solid-js"?solid:id==="effect"?effect:
    id==="electron"?{dialog:{}}:require(id)
  runInNewContext(bundle(),sandbox)
  const definition=sandbox.module.exports.default??sandbox.module.exports
  const close=await definition.main({app:{platform:"desktop",version:"2.2.5"},options:{},
    client:{session:{get:async()=>({})},project:{list:async()=>[]}},
    windows:{get:(id:number)=>id===1?{}:undefined,on:()=>{}},storage:{store:()=>({value:{root:""},set(){}})},
    serverEndpoints:{get:(id:string)=>id==="sidecar"?context.sidecar:undefined},
    provide:(token:any,value:any)=>provided.set(token,value)})
  const registration=[...provided.values()].find(value=>typeof value.availability==="function"&&typeof value.register==="function")
  assert.ok(registration,"PlannerRegistrationIpc handlers were provided")
  return {registration,close,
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
