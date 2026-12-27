// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import type {Plugin} from "@opencode/plugin"
import type {OpenCodeClient} from "@opencode/client"
import {NativeInitialAdapter} from "./native-initial.js"
import {NativeRuntimeClient,closedObject,nativeUnavailable,type NativeWorkerHostProfile} from "./native-runtime-client.js"
import {createNativeCredentialRegistry} from "./native-host-identity.js"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {LinuxWorkRequestCustody,registerConnectedWorkTools} from "./connected-tools.js"
import {NativeContextPolicy} from "./native-context-policy.js"
import {NativeContextSources,NativeContextProvenanceHold} from "./native-context-source.js"
import {LinuxGitWitness,resolveSatelliteGitExecutable} from "./linux-git-witness.js"
import {NativePassiveWorkers} from "./native-passive-worker.js"
import {NativeResultRetention} from "./native-result-retention.js"
import {resultSubmissionPreflight} from "./native-runtime.js"
import {contextJSON} from "./native-context-codec.js"
import {exactJSON,exactLoopback} from "./strict-json.js"
import {ModelReads} from "./model-read.js"

const parse=(raw:string)=>exactJSON(raw,nativeUnavailable)
type Disposal={dispose():Promise<void>}

/** Assignment execution only. No controller credential/session, planner, frontier or second engine.
 * Startup/attachment installs closed hooks; only exact original start + held/ACTIVE opens them. */
export async function createBoundWorkerRuntime(ctx:Plugin.Context,native:OpenCodeClient,nativeOrigin:string,
  p:NativeWorkerHostProfile,epoch:string){
  const deployment=new LinuxNativeCustody(path.join(p.root,"bootstrap"),[p.workRoot,ctx.location.directory])
  await deployment.initialize()
  const raw=await deployment.read("worker-service-link","current")
  if(raw===undefined)nativeUnavailable()
  const link=closedObject(parse(raw),["formatVersion","serviceOrigin","storeId","projectId","controllerId","hostId"])
  if(link.formatVersion?.value!=="1"||["storeId","projectId","controllerId","hostId"].some(k=>link[k]!==p[k as keyof NativeWorkerHostProfile]))nativeUnavailable()
  exactLoopback(link.serviceOrigin,nativeUnavailable)
  const custody=new LinuxNativeCustody(path.join(p.root,"native"),[p.workRoot,ctx.location.directory])
  const requests=new LinuxWorkRequestCustody(path.join(p.root,"requests"),[p.workRoot,ctx.location.directory])
  const service=new NativeRuntimeClient(link.serviceOrigin,p.serviceProof,p.storeId,p.projectId,p.controllerId,p.hostId)
  const registry=await createNativeCredentialRegistry(ctx,native,nativeOrigin,custody,service,link.serviceOrigin,requests)
  const policy=new NativeContextPolicy(native,deployment),sources=new NativeContextSources(registry,custody)
  const layoutRaw=await deployment.read("passive-profile","current");if(layoutRaw===undefined)nativeUnavailable()
  const layout=closedObject(parse(layoutRaw),["formatVersion","repositoryId","worktreeParent","git","agents"])
  const git=closedObject(layout.git,["path","sha256"]),agents=closedObject(layout.agents,["executor-v1","reviewer-v1"])
  if(layout.formatVersion?.value!=="1"||typeof layout.worktreeParent!=="string")nativeUnavailable()
  const witness=new LinuxGitWitness(await resolveSatelliteGitExecutable({path:git.path,sha256:git.sha256},AbortSignal.timeout(15000)))
  const modelReads=new ModelReads(new LinuxNativeCustody(path.join(p.root,"read-references"),[p.workRoot,layout.worktreeParent]))
  await modelReads.initialize()
  const passive=new NativePassiveWorkers(native,registry,custody,p.originSessionID,{sourceRoot:p.workRoot,
    worktreeParent:layout.worktreeParent,nativeProjectId:ctx.location.project.id,repositoryId:layout.repositoryId,
    controllerId:p.controllerId,hostId:p.hostId,agents:agents as Record<"executor-v1"|"reviewer-v1",string>,
    splitHost:{originHostId:p.originHostId,workerEpoch:epoch,observe:async()=>({
      hostId:p.hostId,epoch,originHostId:p.originHostId,originSessionID:p.originSessionID,originEpoch:p.originEpoch})}},witness)
  const retention=new NativeResultRetention(p.workRoot,custody,witness,async()=>false,async()=>false)
  const initials=new Map<string,NativeInitialAdapter>()
  const observations=new Map<string,Awaited<ReturnType<NativeContextSources["captureContext"]>>&{frame:any}>()
  const locations=new Map<Plugin.Context,{ready:boolean;registrations:Disposal[]}>()
  let closed=false
  const initial=(sessionID:string)=>{
    if(closed)nativeUnavailable()
    const selected=initials.get(sessionID);if(!selected)nativeUnavailable()
    return selected
  }
  const runtime={
    registry,sources,retention,passive,
    ready(target:Plugin.Context,sessionID:string){
      return !closed&&locations.get(target)?.ready===true&&initials.get(sessionID)?.managed(sessionID)===true
    },
    initial,
    async witness(intentId:string){
      const raw=await custody.read("initial-original",intentId)
      if(raw===undefined)return null
      const envelope=parse(parse(raw).raw)
      if(envelope.intentId!==intentId||!initials.has(envelope.nativeSessionId))nativeUnavailable()
      return initial(envelope.nativeSessionId).witness(intentId)
    },
    async attachLocation(target:Plugin.Context){
      if(closed)nativeUnavailable()
      if(locations.has(target)){if(!locations.get(target)!.ready)nativeUnavailable();return}
      const location={ready:false,registrations:[] as Disposal[]};locations.set(target,location)
      try{
        location.registrations.push(await registerConnectedWorkTools(target,registry,
          resultSubmissionPreflight(registry,custody,p.workRoot,()=>passive,()=>witness),modelReads,
          undefined,undefined,async actual=>{
            await initial(actual.sessionID).admitTool(actual.sessionID)
            const observed=observations.get(actual.sessionID)
            if(!observed)throw new NativeContextProvenanceHold("current-source-observation-unavailable")
            if(observed.artifact.pendingNativeMessages.length)throw new NativeContextProvenanceHold("pending-ledger-messages")
            await sources.read(actual.sessionID,observed.artifact.locatorId,observed.digest)
            const bindingRef=parse(observed.artifact.scope.bindingJSON!)
            const rows=parse(observed.frame.packet).filter((entry:any)=>entry.key.startsWith("writhelm-record-"))
              .map((entry:any)=>parse(entry.value)).filter((record:any)=>record.family==="assignment-bindings"&&
                contextJSON(record.key)===contextJSON(bindingRef.key))
            if(rows.length!==1)nativeUnavailable()
            const binding=rows[0].payload
              // Source observations and acknowledgement metadata do not require worker
              // continuation plan/view/checkpoint initialization.
              let current=await registry.assignmentContext(actual.sessionID)
              if(current.recordGeneration===undefined&&binding.intendedExecution.template!=="reviewer-v1")
                current=await registry.workerContext(actual.sessionID)
              return {kind:"native-context-observation",task:binding.task,manifest:binding.manifest,
                ...(current?{recordGeneration:current.recordGeneration}:{}),
                handoffDeliveries:current?.handoffDeliveries??[],
              sourceCutData:{task:binding.task,assignment:{assignmentId:observed.artifact.scope.assignmentId,
                generation:observed.artifact.scope.executionGeneration},nativeHostId:p.hostId,nativeSessionId:actual.sessionID,
                profile:parse(observed.artifact.profileJSON),sourceFormatVersion:1,
                renderedRequestDigest:observed.proof.renderedRequestDigest,packetDigest:observed.proof.packetDigest,
                retainedLocatorId:observed.artifact.locatorId,nativeMessages:observed.proof.nativeMessages,
                retainedFragments:[],pending:[]}}
          }))
        location.registrations.push(await target.session.hook("context",async event=>{
          if(!initials.has(event.sessionID))return
          // Use the ACTUAL native context event, after the initial held/ACTIVE barrier. This is a
          // read-only observation; no compaction event, source messages or rendered packet is invented.
          await initial(event.sessionID).admitContext(event.sessionID,event)
          // A failed fresh observation must never leave an older positive source proof current.
          observations.delete(event.sessionID)
          const frame=await registry.assignmentContext(event.sessionID)
          const observed=await sources.observeContext(native,event,contextJSON(parse(frame.profileRecordJSON).key),frame.packet)
          if(observed)observations.set(event.sessionID,{...observed,frame})
        }))
        for(const adapter of initials.values())location.registrations.push(await adapter.register(target))
        await target.tool.reload()
        if(closed)nativeUnavailable()
        location.ready=true
      }catch(error){location.ready=false;throw error}
    },
    async detachLocation(target:Plugin.Context){
      const location=locations.get(target);if(!location)return
      location.ready=false;locations.delete(target)
      for(const registration of location.registrations.reverse())await registration.dispose()
    },
    async attach(sessionID:string){
      if(closed||!/^ses_[A-Za-z0-9_-]{1,128}$/.test(sessionID))nativeUnavailable()
      // Inspect protected metadata BEFORE restore: never enroll/adopt a local controller fallback.
      const raw=await custody.read("session",sessionID)
      if(raw===undefined)nativeUnavailable()
      const record=parse(raw)
      if(record.scope!=="assignment"||record.hostId!==p.hostId||record.epoch!==epoch)nativeUnavailable()
      const binding=await registry.inspect(sessionID)
      if(binding?.scope!=="assignment"||binding.hostId!==p.hostId||binding.epoch!==epoch)nativeUnavailable()
      await registry.sourceIdentity(sessionID)
      if(!initials.has(sessionID)){
        if(initials.size>=256)nativeUnavailable()
        const adapter=new NativeInitialAdapter(ctx,native,registry,custody,deployment,sessionID,()=>false,
          undefined,async(sid,profile)=>{const b=await registry.inspect(sid);if(!b)nativeUnavailable()
            await registry.sourceIdentity(sid);await policy.check(sid,b.workRoot,profile);await registry.sourceIdentity(sid)},
          undefined,undefined,undefined,undefined,true,true)
        initials.set(sessionID,adapter)
        for(const [target,location]of locations)location.registrations.push(await adapter.register(target))
      }
      return {formatVersion:1,hostId:p.hostId,epoch,sessionID,assignmentId:binding.assignmentId,
        executionGeneration:binding.executionGeneration,scope:"assignment",planner:false,executionGranted:false}
    },
    immutableIdentity(){
      if(closed)nativeUnavailable()
      return {formatVersion:1,kind:"assignment-worker-runtime-v1",hostId:p.hostId,epoch,controllerId:p.controllerId,
        originHostId:p.originHostId,originSessionID:p.originSessionID,planner:false,
        sessions:[...initials.keys()].sort()}
    },
    async close(){
      closed=true
      for(const adapter of initials.values())await adapter.close()
      for(const target of [...locations.keys()])await runtime.detachLocation(target)
    }
  }
  return runtime
}
export type BoundWorkerRuntime=Awaited<ReturnType<typeof createBoundWorkerRuntime>>
