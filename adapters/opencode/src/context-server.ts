// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import * as fs from "node:fs/promises"
import {createHash} from "node:crypto"
import { Effect,Scope,Exit } from "effect"
import { Plugin } from "@opencode/plugin/effect"
import type {SessionCompaction} from "@opencode/plugin/effect/session"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { exactJSON } from "./strict-json.js"
import { closedObject,nativeUnavailable,uuidPattern } from "./native-runtime-client.js"
import { registerNativeContextDispatcher } from "./native-context-dispatch.js"
import {automaticWorkerContextReference} from "./primary-server.js"
import {nativeRuntimeForSession,type NativeContextRuntime} from "./native-runtime.js"
import {NativeControllerRestoration} from "./native-controller-restoration.js"

const io=<A>(f:()=>Promise<A>)=>Effect.tryPromise({try:f,catch:()=>new Error("protected native context bootstrap unavailable")})
/** Source controllers are enrolled after plugin setup. Register their foreground
 * hook before Promise guards, then select ONLY the exact chat's current runtime.
 * Installation is lazy, not a second compaction scheduler or a model wake. */
export function registerAutomaticControllerContext(ctx:Plugin.Context,root:string,
  select:typeof nativeRuntimeForSession=nativeRuntimeForSession){
 return Effect.gen(function*(){
  if(process.platform!=="linux"||!["2.2.5","2.4.2"].includes(ctx.app.version)||!path.isAbsolute(root)||
    (yield* io(()=>fs.realpath(root)))!==root)nativeUnavailable()
  const workRoot=yield* io(()=>fs.realpath(ctx.location.directory))
  if(workRoot!==ctx.location.project.canonical)return
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[workRoot]);yield* io(()=>bootstrap.initialize())
  const raw=yield* io(()=>bootstrap.read("automatic-bootstrap","current"))
  if(raw===undefined)return // legacy explicit composition is handled by the normal dispatcher
  const automatic=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","storeId","serviceOrigin",
    "nativeOrigin","nativeRegistrationFile","enrollmentProof","clientPolicyFile","schemas"])
  if(automatic.formatVersion?.value!=="1"||typeof automatic.storeId!=="string"||!uuidPattern.test(automatic.storeId))nativeUnavailable()
  const scope=yield* Scope.Scope
  type Entry={root:string;runtime:NativeContextRuntime;scope:Scope.Closeable;
    pipeline:Readonly<{compact:(event:SessionCompaction)=>Effect.Effect<void,never>}>}
  const entries=new Map<string,Entry>()
  let closed=false
  yield* Effect.addFinalizer(()=>Effect.sync(()=>{closed=true;entries.clear()}))
  const current=(sessionID:string)=>Effect.gen(function*(){
    const found=select(sessionID)
    if(closed||!found||found.runtime.controllerSessionID!==sessionID)nativeUnavailable()
    const binding=yield* io(()=>found.runtime.registry.inspect(sessionID))
    if(binding?.scope!=="controller"||binding.workRoot!==workRoot||binding.hostId!==found.runtime.hostId)nativeUnavailable()
    const identity=yield* io(()=>found.runtime.registry.sourceIdentity(sessionID))
    if(identity.scope!=="controller"||identity.storeId!==automatic.storeId)nativeUnavailable()
    const mode=yield* io(()=>found.runtime.registry.importMode(sessionID))
    if(mode.role!=="planner"&&mode.role!=="importer")nativeUnavailable()
    const locator=yield* io(()=>bootstrap.read("automatic-worker-runtime",identity.controllerId))
    if(locator===undefined)nativeUnavailable()
    const c=closedObject(exactJSON(locator,nativeUnavailable),["formatVersion","storeId","projectId","controllerId","hostId",
      "root","controllerSessionID","sourceRoot","nativeOrigin","serviceOrigin","serviceProof","ownerOrderRoot"])
    if(c.formatVersion?.value!=="1"||c.storeId!==automatic.storeId||c.projectId!==identity.projectId||
      c.controllerId!==identity.controllerId||c.hostId!==found.runtime.hostId||c.root!==found.root||
      c.controllerSessionID!==sessionID||c.sourceRoot!==workRoot||c.ownerOrderRoot!==root||
      c.serviceOrigin!==automatic.serviceOrigin||c.nativeOrigin!==automatic.nativeOrigin||
      !path.isAbsolute(found.root)||path.relative(root,found.root).split(path.sep).includes(".."))nativeUnavailable()
    return found
  })
  const deployment=(runtime:NativeContextRuntime)=>Effect.gen(function*(){
    const raw=yield* io(()=>runtime.deployment.read("controller-context","current"))
    if(raw===undefined)return undefined
    const d=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","profileKeyJSON","governingTaskJSON"])
    if(!["1","2"].includes(d.formatVersion?.value)||typeof d.profileKeyJSON!=="string"||
      typeof d.governingTaskJSON!=="string"&&!(d.formatVersion?.value==="2"&&d.governingTaskJSON===null))nativeUnavailable()
    return d.profileKeyJSON as string
  })
  const packet=(sessionID:string,runtime:NativeContextRuntime)=>Effect.gen(function*(){
    const profile=yield* deployment(runtime)
    if(profile===undefined)throw new Error("Explicit controller continuation profile is not installed")
    const frame=yield* io(()=>runtime.registry.controllerContext(sessionID,profile))
    if(frame.nativeReady!==true)nativeUnavailable()
    yield* io(()=>runtime.checkContextPolicy(sessionID,frame.profileRecordJSON))
    const values=exactJSON(frame.packet,nativeUnavailable)
    if(!Array.isArray(values)||values.length!==1)nativeUnavailable()
    for(const value of values){
      const item=closedObject(value,["key","value"])
      if(item.key!=="writhelm-controller-"+frame.controllerId||typeof item.value!=="string")nativeUnavailable()
      yield* ctx.session.instructions.entry.put({sessionID:sessionID as never,key:item.key as never,value:item.value})
    }
    const again=yield* current(sessionID)
    if(again.runtime!==runtime)nativeUnavailable()
    return {frame,profile}
  })
  const ensure=(sessionID:string)=>Effect.gen(function*(){
    const found=yield* current(sessionID)
    let entry=entries.get(sessionID)
    if(entry&&entry.runtime!==found.runtime){entries.delete(sessionID);yield* Scope.close(entry.scope,Exit.void);entry=undefined}
    if(entry)return entry
    if(entries.size>=256)nativeUnavailable()
    const child=yield* Scope.fork(scope)
    const pipeline=yield* registerNativeContextDispatcher(ctx,{root:found.root,hostId:found.runtime.hostId,workRoot,
      includes:id=>id===sessionID,listenCompaction:false},()=>{
        const now=select(sessionID)
        return !closed&&now?.root===found.root?now.runtime:undefined
      }).pipe(Effect.provideService(Scope.Scope,child),Effect.onExit(exit=>
        Exit.isFailure(exit)?Scope.close(child,exit):Effect.void))
    entry={root:found.root,runtime:found.runtime,scope:child,pipeline};entries.set(sessionID,entry)
    return entry
  })
  yield* ctx.session.hook("compaction",event=>Effect.gen(function*(){
    const info=yield* ctx.session.get({sessionID:event.sessionID})
    if(info.location.directory!==workRoot)return
    const entry=yield* ensure(event.sessionID)
    yield* packet(event.sessionID,entry.runtime)
    yield* entry.pipeline.compact(event)
  }).pipe(Effect.orDie))
  yield* ctx.session.hook("context",event=>Effect.gen(function*(){
    const found=select(event.sessionID)
    if(!found||found.runtime.controllerSessionID!==event.sessionID)return
    const info=yield* ctx.session.get({sessionID:event.sessionID})
    if(info.location.directory!==workRoot)return
    const actual=yield* current(event.sessionID)
    if((yield* deployment(actual.runtime))===undefined)return
    const {frame,profile}=yield* packet(event.sessionID,actual.runtime)
    if(frame.previousReferenceJSON!==null){
      const restored=yield* io(()=>new NativeControllerRestoration(actual.runtime.registry,actual.runtime.sources,profile)
        .recover(event.sessionID,new AbortController().signal))
      const latest=yield* io(()=>actual.runtime.registry.controllerContext(event.sessionID,profile))
      if(latest.nativeReady!==true||latest.packet!==restored.packet||
        (yield* deployment(actual.runtime))!==profile||(yield* current(event.sessionID)).runtime!==actual.runtime)nativeUnavailable()
      event.system.push({type:"text",text:restored.residual})
    }
  }).pipe(Effect.orDie))
 })
}
/** Same foreground pipeline as the source runtime. Protected locators register
 * admission ahead of first compaction; only the exact live worker reference may
 * consume a candidate. No source/worker enrollment, fallback summary or wake. */
export function registerAutomaticWorkerContext(ctx:Plugin.Context,root:string,storeId:string,serviceOrigin:string){
 return Effect.gen(function*(){
  if(process.platform!=="linux"||!["2.2.5","2.4.2"].includes(ctx.app.version)||!uuidPattern.test(storeId)||!path.isAbsolute(root)||
    (yield* io(()=>fs.realpath(root)))!==root)nativeUnavailable()
  const workRoot=yield* io(()=>fs.realpath(ctx.location.directory))
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[workRoot]);yield* io(()=>bootstrap.initialize())
  const entries=yield* io(()=>bootstrap.scan("automatic-worker-runtime"))
  if(entries.length>256)nativeUnavailable()
  for(const entry of entries){
   const c=closedObject(exactJSON(entry.raw,nativeUnavailable),["formatVersion","storeId","projectId","controllerId","hostId",
    "root","controllerSessionID","sourceRoot","nativeOrigin","serviceOrigin","serviceProof","ownerOrderRoot"])
   if(c.sourceRoot!==ctx.location.project.canonical||c.sourceRoot===workRoot)continue
   if(c.formatVersion?.value!=="1"||c.storeId!==storeId||c.serviceOrigin!==serviceOrigin||
     typeof c.hostId!=="string"||!uuidPattern.test(c.hostId)||typeof c.controllerId!=="string"||!uuidPattern.test(c.controllerId)||
     createHash("sha256").update(c.controllerId).digest("hex")!==entry.keyDigest||
     typeof c.root!=="string"||!path.isAbsolute(c.root)||path.relative(root,c.root).split(path.sep).includes("..")||
     c.ownerOrderRoot!==root||(yield* io(()=>fs.realpath(c.root)))!==c.root)nativeUnavailable()
   const lookup=(sessionID:string)=>automaticWorkerContextReference(c.root,c.hostId,workRoot,sessionID)
   yield* registerNativeContextDispatcher(ctx,{root:c.root,hostId:c.hostId,workRoot,
     includes:sessionID=>lookup(sessionID)?.registry.scopeKind(sessionID)==="assignment"},lookup)
  }
 })
}
/** Companion to the Promise primary plugin. Direct host Effect scope owns extraction/generation;
 * no nested runPromise bridge, default profile, service discovery or model wake at setup. */
export default Plugin.define({id:"writhelm-task-context",effect:ctx=>Effect.gen(function*(){
  const root=process.env.WRITHELM_PRIMARY_ROOT
  if(process.platform!=="linux"||!["2.2.5","2.4.2"].includes(ctx.app.version)||!root||!path.isAbsolute(root)||
    (yield* io(()=>fs.realpath(root)))!==root)nativeUnavailable()
  const workRoot=yield* io(()=>fs.realpath(ctx.location.directory))
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[workRoot])
  yield* io(()=>bootstrap.initialize())
   const automatic=yield* io(()=>bootstrap.read("automatic-bootstrap","current"))
   if(automatic!==undefined){
     const descriptor=closedObject(exactJSON(automatic,nativeUnavailable),
       ["formatVersion","storeId","serviceOrigin","nativeOrigin","nativeRegistrationFile","enrollmentProof","clientPolicyFile","schemas"])
     if(descriptor.formatVersion?.value!=="1"||typeof descriptor.storeId!=="string"||
       typeof descriptor.serviceOrigin!=="string")nativeUnavailable()
     yield* registerAutomaticWorkerContext(ctx,root,descriptor.storeId,descriptor.serviceOrigin)
     return
   }
   const raw=yield* io(()=>bootstrap.read("primary-bootstrap","current"))
  if(raw===undefined)nativeUnavailable()
   const descriptor=exactJSON(raw,nativeUnavailable)
   if(descriptor.formatVersion?.value==="1"&&descriptor.hostId===undefined){
     if(typeof descriptor.storeId!=="string"||typeof descriptor.serviceOrigin!=="string"||
       typeof descriptor.enrollmentProof!=="string")nativeUnavailable()
     yield* registerAutomaticWorkerContext(ctx,root,descriptor.storeId,descriptor.serviceOrigin)
     return
   }
  if(descriptor.formatVersion?.value!=="1"||typeof descriptor.hostId!=="string"||!uuidPattern.test(descriptor.hostId))nativeUnavailable()
  yield* registerNativeContextDispatcher(ctx,{root,hostId:descriptor.hostId,workRoot})
}).pipe(Effect.orDie)})
