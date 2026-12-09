// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import { createHash,randomUUID } from "node:crypto"
import type { OpenCodeClient } from "@opencode/client"
import { isSessionNotFoundError } from "@opencode/client"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { NativeCredentialRegistry } from "./native-credentials.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import { LinuxGitWitness, type GitSnapshot } from "./linux-git-witness.js"
import {deliverNativeAssignmentContext} from "./native-assignment-context.js"
import { receiverCreatePermissions } from "./native-initial.js"

type Client=Pick<OpenCodeClient,"project"|"worktree"|"session">
export type PassiveWorkerConfiguration=Readonly<{
  sourceRoot:string;worktreeParent:string;nativeProjectId:string;controllerId:string;hostId:string
  repositoryId:string
  agents:Readonly<Record<"executor-v1"|"reviewer-v1",string>>
  splitHost?:Readonly<{originHostId:string;workerEpoch:string;
    observe:()=>Promise<Readonly<{hostId:string;epoch:string;originHostId:string;originSessionID:string;
      originEpoch:string}>>}>
}>
const parse=(raw:string)=>exactJSON(raw,nativeUnavailable)
const same=(a:unknown,b:unknown)=>contextJSON(a)===contextJSON(b)
export type NativePassiveProofScope=Readonly<{controllerId:string;hostId:string;originSessionID:string;
  splitHost?:Readonly<{originHostId:string;workerEpoch:string;originEpoch?:string}>}>

/** Immutable original passive-proof reader. Safe under the service's H monitor: no service/SDK
 * reentry, controller-key transfer, native effect or inferred writer/launch fact. */
export async function readNativePassiveProof(custody:LinuxNativeCustody,scope:NativePassiveProofScope,assignmentId:string,generation:string){
  // Successor generations (feature/import-docs rebind) carry their own worker-prepared records;
  // validate the generation as a bounded non-negative integer instead of pinning generation 0.
  if(!uuidPattern.test(assignmentId)||!/^(0|[1-9][0-9]{0,18})$/.test(generation)||
    BigInt(generation)>9223372036854775807n)nativeUnavailable()
  const key=contextJSON([assignmentId,generation]),raw=await custody.read("worker-prepared",key)
  if(raw===undefined)return null
  const observed=closedObject(parse(raw),["formatVersion","kind","preparationJSON","nativeInfoJSON","contextCount","inboxCount","nativeRunning","workspaceDirectory","qualification"])
  const job=parse(observed.preparationJSON),native=JSON.parse(observed.nativeInfoJSON)
  if(observed.formatVersion?.value!=="1"||job.formatVersion?.value!=="1"||observed.kind!=="passive-receiver-observation"||
    observed.contextCount?.value!=="0"||observed.inboxCount?.value!=="0"||observed.nativeRunning!==false||
    job.assignmentId!==assignmentId||job.generation!==generation||job.directory!==observed.workspaceDirectory||
    job.intendedExecution?.controllerId!==scope.controllerId||job.intendedExecution?.nativeHostId!==scope.hostId)nativeUnavailable()
  const protocol=await custody.read("worker-split-preparation",key)
  if(protocol!==undefined){
    const p=closedObject(parse(protocol),["formatVersion","kind","preparationDigest","originHostId","originSessionID","originEpoch","workerHostId","workerEpoch"])
    if(!scope.splitHost||p.formatVersion?.value!=="2"||p.kind!=="split-host-passive-v2"||
      p.preparationDigest!==createHash("sha256").update(observed.preparationJSON).digest("hex")||
      p.originHostId!==scope.splitHost.originHostId||p.originSessionID!==scope.originSessionID||
      p.workerHostId!==scope.hostId||p.workerEpoch!==scope.splitHost.workerEpoch||p.workerEpoch!==job.epoch||
      typeof p.originEpoch!=="string"||!/^[a-f0-9]{64}$/.test(p.originEpoch)||
      scope.splitHost.originEpoch!==undefined&&p.originEpoch!==scope.splitHost.originEpoch)nativeUnavailable()
  }else if(scope.splitHost)nativeUnavailable()
  return {formatVersion:protocol===undefined?1:2,...(protocol===undefined?{}:{protocolJSON:protocol}),
    preparationJSON:observed.preparationJSON,snapshotJSON:job.snapshotJSON,
    contextCount:0,inboxCount:0,nativeRunning:false,
    nativeJSON:contextJSON({sessionID:native.id,directory:native.location.directory,parentID:native.parentID??null,
      fork:native.fork??null,revert:native.revert??null,agent:native.agent,model:native.model,permissions:native.permissions,metadata:native.metadata})}
}

export type StageBoundaryRequest=Readonly<{assignmentId:string;generation:string;executionId:string;stageId:string;
  requestKey:string;commandFingerprint:string;snapshot:GitSnapshot}>

/** Reserve precedes this helper. It creates ONLY passive receivers, never a native prompt/wake,
 * delegation, bind, resource release or a writer-fencing fact. Original dispatch is durable before
 * each native create. Existing dispatch means reconcile ONLY; absence is UNKNOWN, not permission
 * to repeat create. SDK-shaped tests do not qualify the actual host's create/startup semantics. */
export class NativePassiveWorkers {
  private readonly config:PassiveWorkerConfiguration
  /** Called only after canonical binding/key adoption. Service packet delivery is independent of
   * the passive create proof and of execution provisioning, for both legacy and split hosts. */
  async deliverContext(registry:Pick<NativeCredentialRegistry,"inspect"|"assignmentContext">,sessionID:string,signal:AbortSignal){
    const binding=await registry.inspect(sessionID)
    if(binding?.scope!=="assignment"||binding.hostId!==this.config.hostId)nativeUnavailable()
    const result=await deliverNativeAssignmentContext(this.native.session,registry,sessionID,signal)
    const key=contextJSON([binding.assignmentId,binding.executionGeneration])
    if(await this.custody.read("worker-context-delivered",key)===undefined){
      // The exact create-time permission set is the immutable retained session-create original.
      // The adapter never recomputes a different set here and never writes permissions post-start.
      const original=await this.custody.read("session-create",key)
      if(original===undefined)nativeUnavailable()
      const created=parse(original)
      if(!Array.isArray(created.permissions))nativeUnavailable()
      const [info,messages]=await Promise.all([this.native.session.get({sessionID},{signal}),this.native.session.context({sessionID},{signal})])
      if(info.id===sessionID&&info.cost===0&&messages.length===0&&same(info.permissions,created.permissions))
        await this.custody.retain("worker-context-delivered",key,contextJSON({formatVersion:1,sessionID,
          assignmentId:binding.assignmentId,executionGeneration:binding.executionGeneration,bindingJSON:binding.bindingJSON,
          packetDigest:result.packetDigest,entries:result.entries,cost:0,contextCount:0,permissionsJSON:contextJSON(created.permissions),executionGranted:false}))
    }
    return result
  }
  constructor(private readonly native:Client,private readonly registry:Pick<NativeCredentialRegistry,"preparationContext"|"inspect">,
    private readonly custody:LinuxNativeCustody,private readonly controllerSessionID:string,
    config:PassiveWorkerConfiguration,private readonly git:LinuxGitWitness,
    private readonly provisionExecution?: (profileRecordJSON:string)=>Promise<unknown>,
     private readonly launchAdmission?:(selection:unknown,signal:AbortSignal,assignmentId?:string)=>Promise<void>){
    if(config.splitHost&&(!uuidPattern.test(config.splitHost.originHostId)||config.splitHost.originHostId===config.hostId||
      !/^[a-f0-9]{64}$/.test(config.splitHost.workerEpoch)))nativeUnavailable()
    this.config=Object.freeze({...config,agents:Object.freeze({...config.agents}),
      ...(config.splitHost?{splitHost:Object.freeze({...config.splitHost})}:{})})
  }
  private async controller(){
    const controller=await this.registry.inspect(this.controllerSessionID),split=this.config.splitHost
    if(controller?.scope!=="controller"||controller.hostId!==(split?.originHostId??this.config.hostId)||
      !/^[0-9a-f]{64}$/.test(controller.epoch))nativeUnavailable()
    if(split){
      if(controller.sessionID!==this.controllerSessionID)nativeUnavailable()
      const worker=await split.observe()
      if(worker.hostId!==this.config.hostId||worker.epoch!==split.workerEpoch||worker.originHostId!==controller.hostId||
        worker.originSessionID!==this.controllerSessionID||worker.originEpoch!==controller.epoch)nativeUnavailable()
    }
    return controller
  }
  private async current(assignmentId:string,generation:string,signal:AbortSignal){
    const raw=await this.registry.preparationContext(this.controllerSessionID,assignmentId,generation,signal)
    const a=parse(raw.assignmentJSON),i=parse(raw.intentJSON),task=parse(raw.taskJSON),profile=parse(raw.profileJSON),manifest=parse(raw.manifestJSON)
    const data=a.payload,intended=data?.intendedExecution
    if(a.family!=="assignments"||a.key?.id!==assignmentId||data?.state!=="reserved"||data.executionGeneration?.value!==generation||
      intended?.controllerId!==this.config.controllerId||intended?.nativeHostId!==this.config.hostId||
      !["executor-v1","reviewer-v1"].includes(intended?.template)||!/^ses_[A-Za-z0-9_-]{1,128}$/.test(intended?.nativeSessionId)||
      i.family!=="native-intents"||i.key?.id!==data.currentIntent?.id||i.payload?.operation!=="prepare"||i.payload.outcome!=="pending"||
      !same(i.payload.assignment,{assignmentId,generation:BigInt(generation)})||i.payload.expectedSession!==intended.nativeSessionId||i.payload.expectedWorkspace!==data.workspaceId||
      task.family!=="task-revisions"||!same(task.key,data.task)||task.payload?.state!=="executable"||
       profile.family!=="profiles"||!same(profile.key,data.profile)||!same(manifest.key,data.manifest?.key))nativeUnavailable()
    await this.launchAdmission?.({task:task.key,manifest:data.manifest,profile:data.profile,
       resources:data.requiredResources,reviewSubjects:data.reviewSubjects},signal,assignmentId)
    return {raw,a,i,task,profile,manifest}
  }
  /** Read-only source observation under service capture; never reenter service authority. */
  async reservationSource(snapshotJSON:string,signal:AbortSignal){
    const snapshot=closedObject(parse(snapshotJSON),["repositoryId","commit","tree","dirtyContentDigest","retainedLocatorId"])
    if(snapshot.repositoryId!==this.config.repositoryId)nativeUnavailable()
    await this.git.verifyRetainedSource(this.config.sourceRoot,snapshot as GitSnapshot,signal)
    return {requestDigest:createHash("sha256").update(snapshotJSON).digest("hex")}
  }
  private async project(signal:AbortSignal){
    const projects=await this.native.project.list({},{signal})
    const project=projects.find(p=>p.id===this.config.nativeProjectId)
    if(!project||project.canonical!==this.config.sourceRoot||project.vcs!=="git"||project.commands?.start)
      throw new Error("passive worktree requires the exact qualified Git project and no startup command")
    return project
  }
  private async inventory(signal:AbortSignal){
    const inventory=await this.native.worktree.list({projectID:this.config.nativeProjectId},{signal})
    if(inventory.length>1024||inventory.some(p=>!path.isAbsolute(p.directory)))nativeUnavailable()
    return inventory
  }
  async prepare(assignmentId:string,generation:string,signal:AbortSignal){
    if(process.platform!=="linux"||!uuidPattern.test(assignmentId)||!/^(0|[1-9][0-9]{0,18})$/.test(generation)||
      BigInt(generation)>9223372036854775807n||signal.aborted)nativeUnavailable()
    if(await fs.realpath(this.config.sourceRoot)!==this.config.sourceRoot||await fs.realpath(this.config.worktreeParent)!==this.config.worktreeParent)nativeUnavailable()
    const parent=await fs.lstat(this.config.worktreeParent)
    if(!parent.isDirectory()||parent.uid!==process.getuid!()||parent.mode&0o022)nativeUnavailable()
    await this.custody.initialize();await this.custody.requireOutside(this.config.sourceRoot);await this.custody.requireOutside(this.config.worktreeParent)
    const basis=await this.current(assignmentId,generation,signal),a=basis.a.payload,intended=a.intendedExecution
    const base=basis.task.payload.base?.code
    // The first adapter supports an explicitly selected clean Git snapshot only; never discard or
    // silently omit required dirty contents, another repository, submodules or a second code base.
    if(!Array.isArray(base)||base.length!==1||base[0].repositoryId!==this.config.repositoryId||base[0].dirtyContentDigest!==null||!base[0].commit)
      throw new Error("passive Git preparation requires one exact registered clean code base")
    const agent=this.config.agents[intended.template as "executor-v1"|"reviewer-v1"]
    const model=basis.profile.payload.model
    // Passive receiver creation pins the requested identity; it neither executes the model nor
    // promotes a profile's historical qualification label into execution permission.
    if(!agent||!model?.providerId||!model.modelId)nativeUnavailable()
    // Pinned native 2.2.5 stores an omitted variant as the explicit native default. Pin that
    // representation before create/recovery rather than accepting an arbitrary returned variant.
    const modelRef={providerID:model.providerId,id:model.modelId,variant:model.variant??"default"}
    const directory=path.join(this.config.worktreeParent,a.workspaceId)
    const key=contextJSON([assignmentId,generation])
    // A successor is not a fresh workspace reservation. Only the current service's
    // explicit rebind state may reuse the immediately preceding owned area. This
    // observes neither completion nor exclusion: those belong to canonical rebind.
    if(generation!=="0"){
      if(a.checkpoint?.family!=="checkpoints"||a.recovery?.family!=="recoveries"||
        a.checkpoint.key?.projectId!==basis.a.key.projectId||a.recovery.key?.projectId!==basis.a.key.projectId)
        nativeUnavailable()
      const priorKey=contextJSON([assignmentId,(BigInt(generation)-1n).toString()])
      const priorRaw=await this.custody.read("worker-preparation",priorKey)
      const priorProof=await this.proof(assignmentId,(BigInt(generation)-1n).toString())
      if(priorRaw===undefined||priorProof===null)nativeUnavailable()
      const prior=parse(priorRaw)
      if(prior.assignmentId!==assignmentId||prior.generation!==(BigInt(generation)-1n).toString()||
        prior.workspaceId!==a.workspaceId||prior.directory!==directory||
        prior.intendedExecution?.controllerId!==this.config.controllerId||
        prior.intendedExecution?.nativeHostId!==this.config.hostId||
        prior.intendedExecution?.executionId===intended.executionId||
        prior.intendedExecution?.nativeSessionId===intended.nativeSessionId||
        priorProof.preparationJSON!==priorRaw)nativeUnavailable()
    }
    const controller=await this.controller(),split=this.config.splitHost
    const previous=await this.custody.read("worker-preparation",key)
    const artifactLocatorId=previous===undefined?randomUUID():parse(previous).artifactLocatorId
    if(!uuidPattern.test(artifactLocatorId))nativeUnavailable()
    const snapshot={repositoryId:base[0].repositoryId,commit:base[0].commit,tree:base[0].tree,dirtyContentDigest:null,retainedLocatorId:artifactLocatorId}
    const expected={formatVersion:1,assignmentId,generation,intentId:basis.i.key.id,workspaceId:a.workspaceId,
      intendedExecution:intended,taskJSON:contextJSON(basis.task.key),profileJSON:contextJSON(basis.profile),
      baseJSON:contextJSON(base[0]),snapshotJSON:contextJSON(snapshot),artifactLocatorId,epoch:split?.workerEpoch??controller.epoch,directory,agent,model:modelRef}
    const raw=contextJSON(expected)
    await this.custody.retain("worker-preparation",key,raw)
    if(split)await this.custody.retain("worker-split-preparation",key,contextJSON({formatVersion:2,kind:"split-host-passive-v2",
      preparationDigest:createHash("sha256").update(raw).digest("hex"),originHostId:controller.hostId,
      originSessionID:this.controllerSessionID,originEpoch:controller.epoch,workerHostId:this.config.hostId,workerEpoch:split.workerEpoch}))
    else if(await this.custody.read("worker-split-preparation",key)!==undefined)nativeUnavailable()
    const unchanged=async()=>{
      const now=await this.current(assignmentId,generation,signal)
      if(!same(now.a.payload.intendedExecution,intended)||now.a.payload.workspaceId!==a.workspaceId||now.i.key.id!==basis.i.key.id||
        !same(now.a.payload.checkpoint??null,a.checkpoint??null)||!same(now.a.payload.recovery??null,a.recovery??null)||
        !same(now.task,basis.task)||!same(now.profile,basis.profile)||!same(now.manifest,basis.manifest))nativeUnavailable()

      if(split){const current=await this.controller();if(!same(current,controller))nativeUnavailable()}
      await this.project(signal)
    }
    await unchanged()
    if(this.provisionExecution)await this.provisionExecution(contextJSON(basis.profile))
    await this.git.qualifySource(this.config.sourceRoot,parse(expected.baseJSON) as GitSnapshot,signal)
    const unusedSession=async()=>{
      try{
        await this.native.session.get({sessionID:intended.nativeSessionId},{signal})
      }catch(error){
        if(isSessionNotFoundError(error)&&error.sessionID===intended.nativeSessionId)return
        throw error // no transport/auth/other 404 error is evidence of absence
      }
      throw new Error("native session ID collision; do not create or adopt an unrelated receiver")
    }
    if(await this.custody.read("session-create",key)===undefined)await unusedSession()
    const before=await this.inventory(signal)
    const issued=await this.custody.read("worktree-create",key)
    if(generation!=="0"){
      // Never recreate, reset, clean or adopt a suffixed area for a successor.
      // The unchanged inventory and Git verification below must observe the
      // already-owned exact area with the newly selected canonical clean base.
      if(issued!==undefined)nativeUnavailable()
    }else if(issued===undefined){
      if(before.some(p=>p.directory.startsWith(directory)))throw new Error("worktree name collision; no creation attempted")
      try{await fs.lstat(directory);throw new Error("worktree path already exists")}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error}
      await unchanged()
      if(await this.custody.retain("worktree-create",key,raw)){
        const created=await this.native.worktree.create({projectID:this.config.nativeProjectId,from:this.config.sourceRoot,
          branch:base[0].commit.hex,directory:this.config.worktreeParent,name:a.workspaceId},{signal})
        if(created.directory!==directory)throw new Error("native worktree collision/refusal; retain original identity for recovery")
      }
    }else if(issued!==raw)nativeUnavailable()
    await unchanged()
    const matches=(await this.inventory(signal)).filter(p=>p.directory===directory)
    if(matches.length!==1||matches[0]!.strategy!=="git")throw new Error("original worktree outcome unknown or conflicting; never repeat create")
    const area=await fs.lstat(directory)
    if(!area.isDirectory()||area.isSymbolicLink()||area.uid!==process.getuid!())nativeUnavailable()
    await this.git.verify(directory,this.config.sourceRoot,parse(expected.baseJSON) as GitSnapshot,signal)
    const metadata={writhelm:{kind:"passive-preparation-v1",assignmentId,executionGeneration:generation,
      controllerId:this.config.controllerId,executionId:intended.executionId,workspaceId:a.workspaceId,
      taskJSON:expected.taskJSON,profileKeyJSON:contextJSON(basis.profile.key)}}
    // Session permission invariant: the receiver's FINAL set is computed from the canonical
    // profile and binding template BEFORE the native session exists and is applied at create.
    // Nothing widens or repairs it after start; initial arming/release only verify it.
    const createPermissions=receiverCreatePermissions(basis.profile.payload,intended.template)
    const sessionRaw=contextJSON({sessionID:intended.nativeSessionId,directory,agent,model:modelRef,permissions:createPermissions,metadata})
    const template=parse(sessionRaw) // immutable expected bytes, independent of any SDK input object
    const original=await this.custody.read("session-create",key)
    if(original===undefined){
      await unchanged()
      await unusedSession()
      if(await this.custody.retain("session-create",key,sessionRaw)){
        const created=await this.native.session.create({id:intended.nativeSessionId,location:{directory},agent,model:modelRef,
          title:`Bounded ${intended.template} — ${assignmentId}`,permissions:createPermissions,metadata},{signal})
        if(created.id!==intended.nativeSessionId)nativeUnavailable()
      }
    }else if(original!==sessionRaw)nativeUnavailable()
    await unchanged()
    const info=await this.native.session.get({sessionID:intended.nativeSessionId},{signal})
    if(info.id!==intended.nativeSessionId||info.parentID||info.fork||info.revert||info.projectID!==this.config.nativeProjectId||
      info.location.directory!==directory||info.agent!==agent||!same(info.model,template.model)||!same(info.permissions,template.permissions)||!same(info.metadata,template.metadata))
      throw new Error("original passive native receiver is missing or changed")
    if(info.cost!==0||[info.tokens?.input,info.tokens?.output,info.tokens?.reasoning,info.tokens?.cache?.read,info.tokens?.cache?.write].some(n=>n!==0))
      throw new Error("native receiver has usage or unavailable usage metadata; passive creation is not confirmed")
    const [context,inbox,active]=await Promise.all([this.native.session.context({sessionID:info.id},{signal}),
      this.native.session.inbox.list({sessionID:info.id},{signal}),this.native.session.active({signal})])
    if(context.length||inbox.length||active[info.id])throw new Error("passive receiver has input/history/running work; preparation cannot grant execution")
    await this.git.verify(directory,this.config.sourceRoot,parse(expected.baseJSON) as GitSnapshot,signal)
    await unchanged()
    const observation=contextJSON({formatVersion:1,kind:"passive-receiver-observation",preparationJSON:raw,nativeInfoJSON:JSON.stringify(info),
      contextCount:context.length,inboxCount:inbox.length,nativeRunning:Boolean(active[info.id]),
      workspaceDirectory:directory,qualification:"passive preparation only; no bind/start/completion/fencing authority"})
    const retained=await this.custody.read("worker-prepared",key)
    if(retained!==undefined){
      const old=closedObject(parse(retained),["formatVersion","kind","preparationJSON","nativeInfoJSON","contextCount","inboxCount","nativeRunning","workspaceDirectory","qualification"])
      if(old.kind!=="passive-receiver-observation"||old.preparationJSON!==raw||old.workspaceDirectory!==directory)nativeUnavailable()
    }else await this.custody.retain("worker-prepared",key,observation)
    return Object.freeze({assignmentId,generation,sessionID:info.id,directory,observation:retained??observation})
  }
  /** Immutable private observer only. May be called while the service owns its monitor/admission:
   * no current service request, SDK query, new creation or authority decision is made here. Native
   * cost/time numbers stay opaque; only known scalar identity/model/permission fields are lowered. */
  async proof(assignmentId:string,generation:string){
    return readNativePassiveProof(this.custody,{controllerId:this.config.controllerId,hostId:this.config.hostId,
      originSessionID:this.controllerSessionID,splitHost:this.config.splitHost},assignmentId,generation)
  }
  /** Private read-only observation from the original retained worktree identity. The requested
   * result is a selector, never authority or proof of retention; no service callback occurs here. */
  async resultDiffProof(assignmentId:string,generation:string,resultJSON:string,signal:AbortSignal){
    if(!uuidPattern.test(assignmentId)||typeof generation!=="string"||!/^(0|[1-9][0-9]{0,18})$/.test(generation)||
      BigInt(generation)>9223372036854775807n||typeof resultJSON!=="string"||signal.aborted)nativeUnavailable()
    const raw=await this.custody.read("worker-preparation",contextJSON([assignmentId,generation]))
    if(raw===undefined)return null
    const job=closedObject(parse(raw),["formatVersion","assignmentId","generation","intentId","workspaceId","intendedExecution","taskJSON","profileJSON",
      "baseJSON","snapshotJSON","artifactLocatorId","epoch","directory","agent","model"])
    if(job.formatVersion?.value!=="1"||job.assignmentId!==assignmentId||job.generation!==generation||
      !uuidPattern.test(job.workspaceId)||job.directory!==path.join(this.config.worktreeParent,job.workspaceId)||
      job.intendedExecution?.controllerId!==this.config.controllerId||job.intendedExecution?.nativeHostId!==this.config.hostId||
      job.intendedExecution?.template!=="executor-v1"||typeof job.baseJSON!=="string"||typeof job.taskJSON!=="string")nativeUnavailable()
    const base=parse(job.baseJSON) as GitSnapshot,result=parse(resultJSON) as GitSnapshot
    if(base.repositoryId!==this.config.repositoryId||result.repositoryId!==this.config.repositoryId||!uuidPattern.test(result.retainedLocatorId))nativeUnavailable()
    const observed=await this.git.observeDiff(job.directory,this.config.sourceRoot,base,result,signal)
    return {formatVersion:1,preparationJSON:raw,resultJSON:contextJSON(result),diffSha256:observed.sha256,diffByteLength:observed.byteLength}
  }
  /** Observation for a retention attempt, not authority or proof of writer fencing. */
  async resultRetentionWorktree(assignmentId:string,generation:string,executionId:string,resultJSON:string,signal:AbortSignal):Promise<boolean>{
    if(!uuidPattern.test(executionId))nativeUnavailable()
    const proof=await this.resultDiffProof(assignmentId,generation,resultJSON,signal)
    if(!proof)return false
    const job=parse(proof.preparationJSON)
    return job.intendedExecution?.executionId===executionId && proof.resultJSON===contextJSON(parse(resultJSON))
  }
  private stageBoundaryKey(requestKey:string,commandFingerprint:string){
    if(!uuidPattern.test(requestKey)||!/^[a-f0-9]{64}$/.test(commandFingerprint))nativeUnavailable()
    return contextJSON([requestKey,commandFingerprint])
  }
  /** Current observation and historical original are deliberately separate.
   * Even a repeated uncommitted command must recheck today's clean boundary.
   * Retention neither publishes the checkpoint nor authorizes a writer. */
  async retainStageBoundary(input:StageBoundaryRequest,signal:AbortSignal):Promise<string>{
    const request=closedObject(parse(contextJSON(input)),["assignmentId","generation","executionId","stageId",
      "requestKey","commandFingerprint","snapshot"]) as StageBoundaryRequest
    const key=this.stageBoundaryKey(request.requestKey,request.commandFingerprint)
    if(!uuidPattern.test(request.stageId)||!uuidPattern.test(request.executionId))nativeUnavailable()
    const proof=await this.resultDiffProof(request.assignmentId,request.generation,contextJSON(request.snapshot),signal)
    if(!proof)nativeUnavailable()
    const job=parse(proof.preparationJSON)
    if(job.intendedExecution?.executionId!==request.executionId)nativeUnavailable()
    const hash=(raw:string)=>createHash("sha256").update(raw).digest("hex")
    const raw=contextJSON({formatVersion:1,request,controllerId:this.config.controllerId,hostId:this.config.hostId,
      task:parse(job.taskJSON),preparationDigest:hash(proof.preparationJSON),
      diffSha256:proof.diffSha256,diffByteLength:proof.diffByteLength})
    await this.custody.retain("stage-boundary",key,raw)
    const original=await this.stageBoundaryOriginal(request.requestKey,request.commandFingerprint)
    if(original!==raw)nativeUnavailable()
    return raw
  }
  /** Immutable original only: no source observation, native request, ref write or
   * recovery effect. Missing originals remain missing after host/service restart. */
  async stageBoundaryOriginal(requestKey:string,commandFingerprint:string):Promise<string|null>{
    const raw=await this.custody.read("stage-boundary",this.stageBoundaryKey(requestKey,commandFingerprint))
    if(raw===undefined)return null
    const frame=closedObject(parse(raw),["formatVersion","request","controllerId","hostId","task",
      "preparationDigest","diffSha256","diffByteLength"])
    const request=closedObject(frame.request,["assignmentId","generation","executionId","stageId",
      "requestKey","commandFingerprint","snapshot"])
    if(frame.formatVersion?.value!=="1"||frame.controllerId!==this.config.controllerId||frame.hostId!==this.config.hostId||
      request.requestKey!==requestKey||request.commandFingerprint!==commandFingerprint||
      ![request.assignmentId,request.executionId,request.stageId].every(v=>typeof v==="string"&&uuidPattern.test(v))||
       typeof request.generation!=="string"||!/^(0|[1-9][0-9]{0,18})$/.test(request.generation)||
       BigInt(request.generation)>9223372036854775807n||!/^[a-f0-9]{64}$/.test(frame.preparationDigest)||
      !/^[a-f0-9]{64}$/.test(frame.diffSha256)||!frame.diffByteLength||
      !/^(0|[1-9][0-9]*)$/.test(frame.diffByteLength.value)||contextJSON(frame)!==raw)nativeUnavailable()
    return raw
  }
}
