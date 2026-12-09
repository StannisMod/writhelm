// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import {createHash} from "node:crypto"
import type {Plugin} from "@opencode/plugin"
import {OpenCode} from "@opencode/client"
import {Service} from "@opencode/client/service"
import {NativeCredentialRegistry} from "./native-credentials.js"
import {createNativeCredentialRegistry} from "./native-host-identity.js"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {LinuxWorkRequestCustody} from "./connected-tools.js"
import {NativePassiveWorkers} from "./native-passive-worker.js"
import type {LinuxGitWitness} from "./linux-git-witness.js"
import type {NativeWorkerExecutionHost} from "./native-worker-preparation.js"
import {closedObject,nativeUnavailable,uuidPattern,type NativeWorkerHostProfile} from "./native-runtime-client.js"
import {exactJSON,exactLoopback} from "./strict-json.js"
import {provisionHarnessExecutionDeployment} from "./primary-bootstrap.js"
import type {NativeInitialExecution} from "./native-initial-start.js"
import {setTimeout as delay} from "node:timers/promises"
import {contextJSON} from "./native-context-codec.js"
import {sendContext} from "./native-context-protocol.js"

/** Authenticated read-only worker-machine observations. No caller-selected operations, API paths,
 * credentials, session IDs or source roots; no native effect/retry or readiness certification. */
export class NativeWorkerMachineClient {
  private readonly profile:NativeWorkerHostProfile
  readonly epoch:string
  constructor(profile:NativeWorkerHostProfile){
    this.profile=Object.freeze({...profile})
    exactLoopback(profile.transportOrigin,nativeUnavailable)
    if(![profile.storeId,profile.projectId,profile.controllerId,profile.originHostId,profile.hostId].every(v=>uuidPattern.test(v))||
      profile.hostId===profile.originHostId||!/^ses_[A-Za-z0-9_-]{1,128}$/.test(profile.originSessionID)||
      !/^[a-f0-9]{64}$/.test(profile.originEpoch)||!/^[A-Za-z0-9_-]{43}$/.test(profile.transportProof)||
      Buffer.from(profile.transportProof,"base64url").toString("base64url")!==profile.transportProof)nativeUnavailable()
    this.epoch=createHash("sha256").update(JSON.stringify(["native-logical-host-v2",profile.storeId,profile.projectId,profile.hostId])).digest("hex")
  }
  private async request(operation:string,extra:Readonly<Record<string,unknown>>={},signal?:AbortSignal){
    try{
      const response=await fetch(this.profile.transportOrigin+"/native/v1",{method:"POST",redirect:"error",credentials:"omit",
        headers:{"Content-Type":"application/json","X-Writhelm-Native-Proof":this.profile.transportProof},
        body:JSON.stringify({formatVersion:1,operation,...extra}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000)})
      if(!response.ok||!response.body)nativeUnavailable()
      const reader=response.body.getReader(),parts:Uint8Array[]=[];let bytes=0
      try{while(true){const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength
        if(bytes>16384){await reader.cancel();nativeUnavailable()}parts.push(next.value)}}finally{reader.releaseLock()}
      const outer=closedObject(exactJSON(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts)),nativeUnavailable),
        ["formatVersion","kind","result"])
      if(outer.formatVersion?.value!=="1"||outer.kind!=="native-result")nativeUnavailable()
      return outer.result
    }catch{nativeUnavailable()} // never surface remote response/proof-bearing transport text
  }
  async startup(signal?:AbortSignal){
    const p=this.profile,v=closedObject(await this.request("worker-startup-identity",{},signal),["formatVersion","kind","storeId",
      "projectId","controllerId","hostId","epoch","originHostId","originSessionID","originEpoch","workRoot","assignmentReady"])
    if(v.formatVersion?.value!=="1"||v.kind!=="unassigned-worker-native-host-v1"||v.assignmentReady!==false||v.epoch!==this.epoch||
      ["storeId","projectId","controllerId","hostId","originHostId","originSessionID","originEpoch","workRoot"].some(k=>v[k]!==p[k as keyof NativeWorkerHostProfile]))nativeUnavailable()
    return {hostId:p.hostId,epoch:this.epoch,originHostId:p.originHostId,originSessionID:p.originSessionID,originEpoch:p.originEpoch}
  }
  async nativeApi(signal?:AbortSignal){
    const v=closedObject(await this.request("worker-native-api",{},signal),["formatVersion","hostId","epoch","nativeOrigin"])
    if(v.formatVersion?.value!=="1"||v.hostId!==this.profile.hostId||v.epoch!==this.epoch||typeof v.nativeOrigin!=="string")nativeUnavailable()
    exactLoopback(v.nativeOrigin,nativeUnavailable)
    return v.nativeOrigin as string
  }
  async attach(sessionID:string,assignmentId:string,generation:string,signal:AbortSignal){
    const v=closedObject(await this.request("worker-assignment-attach",{sessionID},signal),
      ["formatVersion","hostId","epoch","sessionID","assignmentId","executionGeneration","scope","planner","executionGranted"])
    if(v.formatVersion?.value!=="1"||v.hostId!==this.profile.hostId||v.epoch!==this.epoch||v.sessionID!==sessionID||
      v.assignmentId!==assignmentId||v.executionGeneration!==generation||v.scope!=="assignment"||v.planner!==false||
      v.executionGranted!==false)nativeUnavailable()
  }
  async restore(sessionID:string,signal:AbortSignal){
    const phases=await this.request("worker-assignment-restore",{sessionID},signal)
    if(!Array.isArray(phases)||phases.length>1||phases.some(item=>item.sessionID!==sessionID||
      typeof item.intentId!=="string"||!uuidPattern.test(item.intentId)||
      !["active-admission-restored","initial-held"].includes(item.phase)))nativeUnavailable()
    return phases
  }
  async initial(action:"prepare"|"prepare-launch"|"deliver"|"release",sessionID:string,subject:Parameters<NativeCredentialRegistry["initialContext"]>[1],
    intentId:string,signal:AbortSignal){
    return this.request("worker-initial-"+action,{sessionID,subject,intentId},signal)
  }
  async witness(intentId:string,signal:AbortSignal){
    const value=await this.request("initial-proof",{intentId},signal)
    if(value===null)return null
    const v=closedObject(value,value.formatVersion?.value==="2"?
      ["formatVersion","envelopeJSON","envelopeDigest","packetDigest","epoch","heldJSON","protocolJSON","armingJSON","armingConfirmedJSON","preparedJSON"]:
      ["formatVersion","envelopeJSON","envelopeDigest","packetDigest","epoch","heldJSON"])
    if(!["1","2"].includes(v.formatVersion?.value)||typeof v.envelopeJSON!=="string"||
      createHash("sha256").update(v.envelopeJSON).digest("hex")!==v.envelopeDigest||
      !/^[a-f0-9]{64}$/.test(v.packetDigest)||v.epoch!==this.epoch||
      v.heldJSON!==null&&typeof v.heldJSON!=="string")nativeUnavailable()
    const e=exactJSON(v.envelopeJSON,nativeUnavailable)
    if(e.intentId!==intentId||e.nativeHostId!==this.profile.hostId)nativeUnavailable()
    return v as Readonly<{heldJSON:string|null}>
  }
}

/** Bounded reconstruction only, never assignment creation or a replacement protocol. Kept as an
 * explicit ordered port so revoke/abort/interruption boundaries can be tested without model calls. */
export type WorkerRecoveryReport=Readonly<{restored:readonly string[];pending:readonly string[];
  held:readonly Readonly<{sessionID:string;stage:string}>[]}>
export async function restoreRetainedWorkerSessions(input:Readonly<{
  custody:Pick<LinuxNativeCustody,"scan"|"retain">;registry:Pick<NativeCredentialRegistry,"inspect">;
  machine:Pick<NativeWorkerMachineClient,"attach"|"restore">;hostId:string;
  connect:()=>Promise<void>;signal:AbortSignal
}>):Promise<WorkerRecoveryReport>{
  const {custody,registry,machine,hostId,signal}=input
  const attached:Array<NonNullable<Awaited<ReturnType<NativeCredentialRegistry["inspect"]>>>>=[]
  const restored:string[]=[],pending:string[]=[],held:Array<{sessionID:string;stage:string}>=[]
  const alive=()=>{if(signal.aborted)throw signal.reason??Error("worker recovery cancelled")}
  const hold=async(sessionID:string,stage:string)=>{
    alive();held.push(Object.freeze({sessionID,stage}))
    await custody.retain("worker-recovery-hold",sessionID+":"+stage,JSON.stringify({sessionID,stage,state:"held"}))
  }
  const rows=await custody.scan("session");alive()
  if(rows.length>256)nativeUnavailable()
  for(const row of rows){
    const record=exactJSON(row.raw,nativeUnavailable)
    if(typeof record.sessionID!=="string"||!/^ses_[A-Za-z0-9_-]{1,128}$/.test(record.sessionID)||
      createHash("sha256").update(record.sessionID).digest("hex")!==row.keyDigest||record.scope!=="assignment")
      nativeUnavailable()
    try{
      const current=await registry.inspect(record.sessionID);alive()
      if(!current||current.scope!=="assignment"||current.hostId!==hostId)nativeUnavailable()
      await machine.attach(record.sessionID,current.assignmentId!,current.executionGeneration!,signal);alive()
      attached.push(Object.freeze({...current}))
    }catch{await hold(record.sessionID,"current-binding-attachment")}
  }
  if(attached.length){
    try{await input.connect();alive()}
    catch{
      alive()
      for(const record of attached)await hold(record.sessionID,"execution-reconnection")
      return Object.freeze({restored:Object.freeze(restored),pending:Object.freeze(pending),held:Object.freeze(held)})
    }
    for(const before of attached){
      try{
        const current=await registry.inspect(before.sessionID);alive()
        if(!current||current.scope!=="assignment"||current.hostId!==hostId||
          current.assignmentId!==before.assignmentId||current.executionGeneration!==before.executionGeneration||
          current.bindingJSON!==before.bindingJSON||current.workRoot!==before.workRoot||current.epoch!==before.epoch)
          nativeUnavailable()
        const phases=await machine.restore(before.sessionID,signal);alive()
        if(phases.some(value=>value.phase==="active-admission-restored"))restored.push(before.sessionID)
        else if(phases.length===0)pending.push(before.sessionID)
        else await hold(before.sessionID,"initial-admission-restoration")
      }catch{await hold(before.sessionID,"initial-admission-restoration")}
    }
  }
  return Object.freeze({restored:Object.freeze(restored),pending:Object.freeze(pending),held:Object.freeze(held)})
}

/** Trusted primary-side composition for an already started, explicitly selected worker host.
 * Starts no process/session/planner. The primary key stays in its original registry; only the
 * genuine service-issued ASSIGNMENT key can be retained in the worker's protected registry.
 * signal is the owning runtime's lifetime signal, NOT a completed tool call's cancellation scope. */
export async function createSplitWorkerPreparationHost(ctx:Pick<Plugin.Context,"app">,source:NativeCredentialRegistry,
  selected:NativeWorkerHostProfile,layout:Readonly<{worktreeParent:string;repositoryId:string;git:LinuxGitWitness;
    agents:Readonly<Record<"executor-v1"|"reviewer-v1",string>>;
    passiveProfileJSON:string;admit:(selection:unknown,signal:AbortSignal,assignmentId?:string)=>Promise<void>;
    recoveryStage?:(stage:string)=>void}>,signal:AbortSignal){
  if(process.platform!=="linux"||ctx.app.version!=="2.2.5"||!signal||signal.aborted||
    typeof layout.admit!=="function")nativeUnavailable()
  layout=Object.freeze({...layout,agents:Object.freeze({...layout.agents})})
  layout.recoveryStage?.("worker-preparation-authority")
  const p=Object.freeze({...selected}),authority=await source.workerPreparationAuthority(p,signal)
  const machine=new NativeWorkerMachineClient(p)
  layout.recoveryStage?.("worker-startup-identity")
  await machine.startup(signal)
  layout.recoveryStage?.("worker-native-api")
  const nativeOrigin=await machine.nativeApi(signal)
  const registration=path.join(p.root,"native-profile","state","opencode","service.json")
  const registrationCustody=new LinuxNativeCustody(path.dirname(registration),[p.workRoot,layout.worktreeParent])
  await registrationCustody.initialize()
  layout.recoveryStage?.("worker-service-registration")
  const info=await fs.lstat(registration)
  if(!info.isFile()||info.isSymbolicLink()||info.uid!==process.getuid!()||info.nlink!==1||info.mode&0o077||
    await fs.realpath(registration)!==registration)nativeUnavailable()
  const endpoint=await Service.discover({file:registration,version:"2.2.5"})
  if(!endpoint||endpoint.url!==nativeOrigin)nativeUnavailable()
  const native=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
  const deployment=new LinuxNativeCustody(path.join(p.root,"bootstrap"),[p.workRoot,layout.worktreeParent]);await deployment.initialize()
  layout.recoveryStage?.("worker-service-link")
  await deployment.retain("worker-service-link","current",JSON.stringify({formatVersion:1,serviceOrigin:authority.serviceOrigin,
    storeId:p.storeId,projectId:p.projectId,controllerId:p.controllerId,hostId:p.hostId}))
  await deployment.retain("passive-profile","current",layout.passiveProfileJSON)
  const custody=new LinuxNativeCustody(path.join(p.root,"native"),[p.workRoot,layout.worktreeParent])
  const requests=new LinuxWorkRequestCustody(path.join(p.root,"requests"),[p.workRoot,layout.worktreeParent])
  const registry=await createNativeCredentialRegistry({app:ctx.app,session:native.session},native,nativeOrigin,custody,
    authority.service,authority.serviceOrigin,requests)
  layout.recoveryStage?.("worker-native-project")
  const projects=(await native.project.list({},{signal})).filter(project=>project.canonical===p.workRoot&&project.vcs==="git")
  if(projects.length!==1||projects[0]!.commands?.start)nativeUnavailable()
  const currentWorker=async()=>{
    const observed=await machine.startup(signal)
    if(await machine.nativeApi(signal)!==nativeOrigin)nativeUnavailable()
    return observed
  }
  const passive=new NativePassiveWorkers(native,authority,custody,p.originSessionID,{sourceRoot:p.workRoot,
    worktreeParent:layout.worktreeParent,nativeProjectId:projects[0]!.id,repositoryId:layout.repositoryId,controllerId:p.controllerId,
    hostId:p.hostId,agents:layout.agents,splitHost:{originHostId:p.originHostId,workerEpoch:machine.epoch,observe:currentWorker}},
    layout.git,undefined,layout.admit)
  const executionHost:NativeWorkerExecutionHost=Object.freeze({originHostId:p.originHostId,
    preparationContext:authority.preparationContext,async bind(sessionID,credentialId,workRoot,subject,admit){
      if(!subject||typeof admit!=="function")nativeUnavailable()
      let stage="assignment-key-binding"
      try{
      await source.bindWorkerAssignment(p,registry,sessionID,credentialId,workRoot,subject,async()=>{
        await admit();await currentWorker()
      },signal)
      stage="original-profile"
      const preparation=await custody.read("worker-preparation",contextJSON([subject.assignmentId,subject.executionGeneration]))
      if(preparation===undefined)nativeUnavailable()
      const original=exactJSON(preparation,nativeUnavailable)
      if(original.assignmentId!==subject.assignmentId||original.generation!==subject.executionGeneration||
        original.intendedExecution?.nativeSessionId!==sessionID||typeof original.profileJSON!=="string")nativeUnavailable()
      const profile=exactJSON(original.profileJSON,nativeUnavailable)
      stage="profile-channel"
      // This is controller-side deployment preparation, not a worker tool read before ACTIVE.
      // Keep the actual source key here; the receiver independently reads its fixed service packet.
      const channel=await source.contextChannel(p.originSessionID,signal)
      stage="profile-read"
      const current=await sendContext(channel,"reads",contextJSON({formatVersion:2,projectId:p.projectId,operation:"read_profiles",
        subject:{key:profile.key,digest:createHash("sha256").update(original.profileJSON).digest("hex")}}),signal)
      if(current.kind!=="read"||contextJSON(current.data)!==contextJSON(profile)){
        await custody.retain("worker-execution-read-hold",sessionID,JSON.stringify({kind:current.kind,
          code:typeof current.code==="string"&&/^[A-Z_]{1,64}$/.test(current.code)?current.code:null,
          fields:Object.keys(current.data??{}).filter(k=>["record","family","key","payload","formatVersion","digest","generation"].includes(k))}))
        nativeUnavailable()
      }
      stage="execution-deployment"
        await provisionHarnessExecutionDeployment({root:p.root,projectId:p.projectId,forbiddenAreas:[p.workRoot,layout.worktreeParent],
          sessionID,workRoot,profileRecordJSON:original.profileJSON},native)
      stage="worker-attach"
      await authority.inspect(p.originSessionID);await currentWorker()
      await machine.attach(sessionID,subject.assignmentId,subject.executionGeneration,signal)
      stage="execution-connection"
      await source.connectWorkerExecution(p,signal)
      }catch(error){
        const frames=error instanceof Error?error.stack?.split("\n").filter(line=>/^\s+at /.test(line)&&!line.includes("http")).slice(0,8)??[]:[]
        const key=contextJSON([sessionID,stage])
        if(await custody.read("worker-execution-hold",key)===undefined)
          await custody.retain("worker-execution-hold",key,JSON.stringify({stage,frames}))
        throw error
      }
    },async deliverContext(sessionID,callSignal){
      if(signal.aborted||callSignal.aborted)nativeUnavailable()
      await authority.inspect(p.originSessionID);await currentWorker()
      // The packet is assembled by the service and installed while this receiver is still held.
      // It must not wait for an execution deployment, ACTIVE, progress plan or model request.
      const result=await passive.deliverContext(registry,sessionID,AbortSignal.any([signal,callSignal]))
      await authority.inspect(p.originSessionID);await currentWorker()
      return result
    }})
  const initialExecution=(sessionID:string,callSignal:AbortSignal):NativeInitialExecution=>{
    const currentSignal=AbortSignal.any([signal,callSignal])
    let retained:Readonly<{subject:Parameters<NativeCredentialRegistry["initialContext"]>[1];intentId:string}>|undefined
    const frame=async(subject:Parameters<NativeCredentialRegistry["initialContext"]>[1],intentId:string,phase?:"pending"|"active")=>{
      await currentWorker()
      const f=await authority.initialContext(p.originSessionID,subject,intentId,currentSignal)
      const e=exactJSON(f.envelopeJSON,nativeUnavailable)
      if(e.nativeSessionId!==sessionID||e.nativeHostId!==p.hostId||phase==="pending"&&!f.dispatch||phase==="active"&&!f.active)nativeUnavailable()
      retained={subject,intentId};return f
    }
    return {deployment,initialContext:(subject,intentId)=>frame(subject,intentId),initial:{
      async prepare(subject,intentId){await frame(subject,intentId)
        return machine.initial("prepare",sessionID,subject,intentId,currentSignal)},
      async prepareLaunch(subject,intentId){await frame(subject,intentId)
        return machine.initial("prepare-launch",sessionID,subject,intentId,currentSignal)},
      async deliver(subject,intentId){await frame(subject,intentId,"pending")
        return machine.initial("deliver",sessionID,subject,intentId,currentSignal)},
      witness:intentId=>machine.witness(intentId,currentSignal),
      async awaitBoundary(sid,abort){
        if(sid!==sessionID||!retained)nativeUnavailable()
        const deadline=Date.now()+30000,combined=AbortSignal.any([currentSignal,abort])
        while(Date.now()<deadline){if((await machine.witness(retained.intentId,combined))?.heldJSON)return
          await delay(100,undefined,{signal:combined})}
        nativeUnavailable()
      },
      async release(sid){if(sid!==sessionID||!retained)nativeUnavailable()
        await frame(retained.subject,retained.intentId,"active")
        await machine.initial("release",sid,retained.subject,retained.intentId,currentSignal)}
    }}
  }
  // Reconstruct existing bindings before a newly eligible dispatch is needed. Restore only
  // exact retained selectors; each registry/native attach rechecks current canonical authority.
  // One revoked/missing session remains a scoped hold, not a failure of independent assignments.
  layout.recoveryStage?.("retained-worker-sessions")
  const recovery=await restoreRetainedWorkerSessions({custody,registry,machine,hostId:p.hostId,
    connect:()=>source.connectWorkerExecution(p,signal),signal})
  return Object.freeze({passive,executionHost,registry,hostId:p.hostId,initialExecution,recovery})
}
