// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import {createHash} from "node:crypto"
import type {Plugin} from "@opencode/plugin"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {contextJSON} from "./native-context-codec.js"
import {closedObject,nativeUnavailable,uuidPattern,type NativeWorkerHostProfile} from "./native-runtime-client.js"
import {exactJSON,exactLoopback} from "./strict-json.js"
import {listenPrivateNativeTransport} from "./native-transport.js"
import {readNativePassiveProof} from "./native-passive-worker.js"
import {OpenCode} from "@opencode/client"
import {Service} from "@opencode/client/service"
import {linuxHostEpoch} from "./native-host-identity.js"
import {createBoundWorkerRuntime,type BoundWorkerRuntime} from "./native-bound-worker.js"
import {setTimeout as wait} from "node:timers/promises"

type HostTransport=Readonly<{close():Promise<void>}>
type HostEntry={raw:string;refs:number;transport:Promise<HostTransport>;closing?:Promise<void>;
  locations:Set<Plugin.Context>;runtime?:BoundWorkerRuntime;installing?:Promise<BoundWorkerRuntime>}
const hostKey=Symbol.for("writhelm.unassigned-worker-host.v1")
function hostEntries():Map<string,HostEntry>{
  const global=globalThis as unknown as Record<symbol,unknown>
  if(global[hostKey]===undefined)Object.defineProperty(global,hostKey,{value:Object.freeze({version:1,entries:new Map<string,HostEntry>()})})
  const state=global[hostKey] as {version?:unknown;entries?:unknown}
  if(state?.version!==1||!(state.entries instanceof Map))nativeUnavailable()
  return state.entries as Map<string,HostEntry>
}
async function releaseHost(root:string,entry:HostEntry){
  if(--entry.refs>0)return
  const entries=hostEntries()
  entry.closing=(async()=>{
    await entry.runtime?.close()
    const transport=await entry.transport
    await transport.close()
    if(entries.get(root)===entry)entries.delete(root)
  })()
  await entry.closing // unknown close remains held; never race another listener into its place
}

function profile(raw:unknown,root:string):NativeWorkerHostProfile {
  const p=closedObject(raw,["formatVersion","kind","storeId","projectId","controllerId","originHostId","originSessionID",
    "originEpoch","workRoot","root","hostId","transportOrigin","serviceProof","transportProof"])
  if(p.formatVersion?.value!=="1"||p.kind!=="worker-host-profile-v1"||
    !["storeId","projectId","controllerId","originHostId","hostId"].every(key=>typeof p[key]==="string"&&uuidPattern.test(p[key]))||
    p.hostId===p.originHostId||typeof p.originSessionID!=="string"||!/^ses_[A-Za-z0-9_-]{1,128}$/.test(p.originSessionID)||
    typeof p.originEpoch!=="string"||!/^[a-f0-9]{64}$/.test(p.originEpoch)||p.root!==root||
    typeof p.workRoot!=="string"||!path.isAbsolute(p.workRoot)||path.normalize(p.workRoot)!==p.workRoot||
    p.workRoot===root||root.startsWith(p.workRoot+path.sep)||p.workRoot.startsWith(root+path.sep)||
    typeof p.transportOrigin!=="string")nativeUnavailable()
  exactLoopback(p.transportOrigin,nativeUnavailable)
  for(const key of ["serviceProof","transportProof"])
    if(typeof p[key]!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(p[key])||
      Buffer.from(p[key],"base64url").toString("base64url")!==p[key])nativeUnavailable()
  if(p.serviceProof===p.transportProof)nativeUnavailable()
  return Object.freeze({...p,formatVersion:1}) as NativeWorkerHostProfile
}

/** Trusted bootstrap ONLY. Install exact metadata before starting the isolated native host.
 * It creates no sessions, copies no provider accounts and never changes the primary profile. */
export async function installUnassignedWorkerBootstrap(selected:NativeWorkerHostProfile){
  if(process.platform!=="linux"||!path.isAbsolute(selected.root)||path.normalize(selected.root)!==selected.root)nativeUnavailable()
  const p=profile(exactJSON(contextJSON(selected),nativeUnavailable),selected.root)
  const custody=new LinuxNativeCustody(path.join(p.root,"bootstrap"),[p.workRoot])
  await custody.initialize()
  await custody.retain("worker-host-bootstrap","current",contextJSON(p))
}

/** An explicitly UNASSIGNED execution host. Private operations provide compatibility, immutable
 * startup metadata and exact original passive receiver proofs (or null). No controller session is created/adopted and all native execution
 * remains held. Assignment runtime/qualification must be installed separately before any launch. */
export async function startUnassignedWorkerHost(ctx:Plugin.Context,root:string){
  if(process.platform!=="linux"||ctx.app.version!=="2.2.5"||!path.isAbsolute(root)||await fs.realpath(root)!==root)nativeUnavailable()
  const work=await fs.realpath(ctx.location.directory)
  const custody=new LinuxNativeCustody(path.join(root,"bootstrap"),[work])
  await custody.initialize()
  const raw=await custody.read("worker-host-bootstrap","current")
  if(raw===undefined)nativeUnavailable()
  const p=profile(exactJSON(raw,nativeUnavailable),root)
  const passive=new LinuxNativeCustody(path.join(root,"native"),[work,p.workRoot]);await passive.initialize()
  const epoch=createHash("sha256").update(JSON.stringify(["native-logical-host-v2",p.storeId,p.projectId,p.hostId])).digest("hex")
  // Do NOT use planner enrollment even as a fallback: an unassigned worker host must not retain
  // planner intents or activate a chat. Every execution boundary is closed until a real assignment
  // runtime is installed; immutable startup observation is not that installation.
  const registrations:Array<{dispose():Promise<void>}>=[]
  const closeAdmission=async()=>{for(const registration of registrations.reverse())await registration.dispose()}
  let entry:HostEntry|undefined,released=false
  try{
    for(const hook of ["prompt","context","model.request"] as const)
      registrations.push(await ctx.session.hook(hook,async event=>{
        if(entry?.runtime?.ready(ctx,event.sessionID))return
        // Ordinary reload may drain a retained session before its originating controller has
        // reconstructed routing/runtime. Wait only for an exact protected assignment selector;
        // never adopt an unassigned session or infer current authority from these historical bytes.
        const retained=await passive.read("session",event.sessionID)
        if(retained===undefined)nativeUnavailable()
        const binding=exactJSON(retained,nativeUnavailable)
        if(binding.kind!=="native-session-v1"||binding.sessionID!==event.sessionID||
          binding.scope!=="assignment"||binding.hostId!==p.hostId||binding.epoch!==epoch)nativeUnavailable()
        const deadline=performance.now()+60000
        while(!released&&performance.now()<deadline){
          if(entry?.runtime?.ready(ctx,event.sessionID))return
          await wait(100)
        }
        throw Error("worker-runtime-recovery-readiness-held")
      }))
    // Unsupported context extraction remains explicitly held, never a generic native fallback.
    for(const hook of ["generate","compaction"] as const)
      registrations.push(await ctx.session.hook(hook,async()=>nativeUnavailable()))
    registrations.push(await ctx.session.hook("title",async event=>{event.result="Writhelm — unassigned execution host"}))
    registrations.push(await ctx.tool.hook("execute.before",async event=>{
      if(!entry?.runtime?.ready(ctx,event.sessionID))nativeUnavailable()
    }))
    registrations.push(await ctx.permission.hook("evaluate",async event=>{
      if(!entry?.runtime?.ready(ctx,event.sessionID)){
        event.effect="deny";event.message="Writhelm execution host has no bound assignment runtime"
      }
    }))
    const entries=hostEntries()
    let current=entries.get(root)
    while(current?.closing){await current.closing;current=entries.get(root)}
    if(current&&current.raw!==raw)nativeUnavailable()
    if(!current){
      const nativeClient=async()=>{
        const runtime=path.join(root,"native-profile"),state=path.join(runtime,"state")
        if(process.env.XDG_STATE_HOME!==state||process.env.OPENCODE_DB!==path.join(runtime,"data","native.db")||
          await fs.realpath(state)!==state)nativeUnavailable()
        const endpoint=await Service.discover({file:path.join(state,"opencode","service.json"),version:"2.2.5"})
        if(!endpoint)nativeUnavailable()
        const native=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
        await linuxHostEpoch(await native.server.info(),endpoint.url,"")
        return {native,origin:endpoint.url}
      }
      const installed=()=>{
        const runtime=hostEntries().get(root)?.runtime;if(!runtime)nativeUnavailable()
        return runtime
      }
      const transport=listenPrivateNativeTransport(p.transportOrigin,Buffer.from(p.transportProof,"base64url"),async input=>{
      if(input.operation==="worker-assignment-attach"){
        closedObject(input,["formatVersion","operation","sessionID"])
        if(typeof input.sessionID!=="string")nativeUnavailable()
        const host=hostEntries().get(root);if(!host||host.closing)nativeUnavailable()
        if(!host.runtime){
          if(!host.installing)host.installing=(async()=>{
            const client=await nativeClient()
            const runtime=await createBoundWorkerRuntime(ctx,client.native,client.origin,p,epoch)
            for(const location of host.locations)await runtime.attachLocation(location)
            if(host.closing){await runtime.close();nativeUnavailable()}
            host.runtime=runtime;return runtime
          })()
          await host.installing
        }
        return installed().attach(input.sessionID)
      }
       if(input.operation==="worker-runtime-identity"){
        closedObject(input,["formatVersion","operation"]);return installed().immutableIdentity()
       }
       if(input.operation==="worker-assignment-restore"){
         closedObject(input,["formatVersion","operation","sessionID"])
         if(typeof input.sessionID!=="string")nativeUnavailable()
         return installed().initial(input.sessionID).restore()
       }
      if(input.operation==="execution-admission"){
        closedObject(input,["formatVersion","operation","requestJSON"])
        if(typeof input.requestJSON!=="string")nativeUnavailable()
        const request=exactJSON(input.requestJSON,nativeUnavailable)
        return installed().initial(request.sessionID).admission(input.requestJSON)
      }
      if(input.operation==="initial-proof"){
        closedObject(input,["formatVersion","operation","intentId"])
        if(typeof input.intentId!=="string"||!uuidPattern.test(input.intentId))nativeUnavailable()
        return installed().witness(input.intentId)
      }
      if(["worker-initial-prepare","worker-initial-prepare-launch","worker-initial-deliver","worker-initial-release"].includes(input.operation)){
        closedObject(input,["formatVersion","operation","sessionID","subject","intentId"])
        const subject=closedObject(input.subject,["assignmentId","executionGeneration","bindingJSON"])
        if(typeof input.sessionID!=="string"||typeof input.intentId!=="string"||!uuidPattern.test(input.intentId)||
          !uuidPattern.test(subject.assignmentId)||subject.executionGeneration!=="0"||typeof subject.bindingJSON!=="string")nativeUnavailable()
        const runtime=installed(),bound=await runtime.registry.inspect(input.sessionID)
        if(bound?.scope!=="assignment"||bound.assignmentId!==subject.assignmentId||bound.executionGeneration!==subject.executionGeneration||
          bound.bindingJSON!==subject.bindingJSON)nativeUnavailable()
        const adapter=runtime.initial(input.sessionID)
        if(input.operation==="worker-initial-release"){await adapter.release(input.sessionID);return {released:true}}
        if(input.operation==="worker-initial-prepare"){await adapter.prepare(subject as never,input.intentId);return {prepared:true}}
        if(input.operation==="worker-initial-prepare-launch")return adapter.prepareLaunch(subject as never,input.intentId)
        return adapter.deliver(subject as never,input.intentId)
      }
      if(input.operation==="source-proof"){
        closedObject(input,["formatVersion","operation","locatorId"])
        if(typeof input.locatorId!=="string")nativeUnavailable()
        return installed().sources.proof(input.locatorId)
      }
      if(input.operation==="result-diff-proof"){
        closedObject(input,["formatVersion","operation","assignmentId","executionGeneration","resultJSON"])
        return installed().passive.resultDiffProof(input.assignmentId,input.executionGeneration,input.resultJSON,AbortSignal.timeout(9000))
      }
      if(input.operation==="result-retention-proof"){
        closedObject(input,["formatVersion","operation","assignmentId","executionGeneration","executionId","snapshotJSON"])
        return installed().retention.proof({assignmentId:input.assignmentId,generation:input.executionGeneration,
          executionId:input.executionId,snapshot:exactJSON(input.snapshotJSON,nativeUnavailable)},AbortSignal.timeout(9000))
      }
      if(input.operation==="worker-native-api"){
        closedObject(input,["formatVersion","operation"])
        // Explicit Linux isolated-profile adapter only; NEVER discover the user's default service
        // or let a request supply an API URL, credentials, database or registration path.
        return {formatVersion:1,hostId:p.hostId,epoch,nativeOrigin:(await nativeClient()).origin}
      }
      if(input.operation==="worker-proof"){
        closedObject(input,["formatVersion","operation","assignmentId","executionGeneration"])
        if(typeof input.assignmentId!=="string"||typeof input.executionGeneration!=="string")nativeUnavailable()
        return readNativePassiveProof(passive,{controllerId:p.controllerId,hostId:p.hostId,originSessionID:p.originSessionID,
          splitHost:{originHostId:p.originHostId,originEpoch:p.originEpoch,workerEpoch:epoch}},input.assignmentId,input.executionGeneration)
      }
      closedObject(input,["formatVersion","operation"])
      if(input.operation==="host-capabilities")return {version:"2.2.5",protocol:"native-logical-host-v2"}
      if(input.operation!=="worker-startup-identity")nativeUnavailable()
      return {formatVersion:1,kind:"unassigned-worker-native-host-v1",storeId:p.storeId,projectId:p.projectId,
        controllerId:p.controllerId,hostId:p.hostId,epoch,originHostId:p.originHostId,originSessionID:p.originSessionID,
        originEpoch:p.originEpoch,workRoot:p.workRoot,assignmentReady:false}
      })
      current={raw,refs:0,transport,locations:new Set()};entries.set(root,current)
    }
    entry=current;entry.refs++
    await entry.transport
    entry.locations.add(ctx);await entry.runtime?.attachLocation(ctx)
    return async()=>{if(released)return;released=true;entry!.locations.delete(ctx)
      await entry!.runtime?.detachLocation(ctx);await releaseHost(root,entry!);await closeAdmission()}
  }catch(error){
    if(entry&&!released){released=true;try{await releaseHost(root,entry)}catch{/* retain unknown host-close hold */}}
    await closeAdmission();throw error
  }
}
