// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { NativeCredentialRegistry } from "./native-credentials.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { NativePassiveWorkers } from "./native-passive-worker.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { closedObject, nativeUnavailable, uuidPattern, NativeRuntimeReadHold, type NativeSubject } from "./native-runtime-client.js"
import { sendContext } from "./native-context-protocol.js"
import type { BoundWorkChannel } from "./connected-tools.js"
import type { NativeInitialStart } from "./native-initial-start.js"
import type { LaunchAdmission } from "./native-launch-admission.js"
import { OwnerOrderHold } from "./native-owner-order.js"

const parse=(raw:string)=>exactJSON(raw,nativeUnavailable)
const same=(a:unknown,b:unknown)=>contextJSON(a)===contextJSON(b)
/** Bounded, redacted single stderr line (P1c): the 2026-12-29 incident loop was invisible in every
 * log surface. Never throws, never carries tokens/paths or multiline server prose. */
const frontierLogLine=(text:string)=>{try{process.stderr.write("Writhelm "+String(text).replace(/wh1\.[A-Za-z0-9._-]+/g,"[redacted]")
  .replace(/[\r\n\t]+/g," ").slice(0,300)+"\n")}catch{/* logging must never break the frontier */}}
const redactedBounded=(value:unknown)=>String(value instanceof Error?value.message:value)
  .replace(/wh1\.[A-Za-z0-9._-]+/g,"[redacted]").replace(/[\r\n\t]+/g," ").slice(0,220)
const failureCode=(error:unknown)=>error instanceof OwnerOrderHold?error.code:
  error instanceof NativeRuntimeReadHold?"NATIVE_RUNTIME_READ_HOLD":null
type Actual=Pick<ToolContext,"sessionID"|"messageID"|"id"|"signal">
type PlannedAttempt=Readonly<{planRefJSON:string;previousRefJSON?:string;rootPreparationId?:string;startId?:string}>
export type NativeWorkerExecutionHost=Readonly<{originHostId:string;
  preparationContext:NativeCredentialRegistry["preparationContext"];
  bind:(sessionID:string,credentialId:string,workRoot:string,subject:NativeSubject,admit:()=>Promise<void>)=>Promise<void>;
  deliverContext:(sessionID:string,signal:AbortSignal)=>Promise<unknown>}>
export type NativeWorkerPreparer=Pick<NativeWorkerPreparation,"run"|"runController"|"runPlannedController"|
  "restoreController"|"restorePlannedController"|"retryEligibilityController">

/** Concrete reserve -> passive native creation -> scoped enrollment -> bind. No initial prompt,
 * start intent, active acknowledgement, result acceptance, resource release or model call here.
 * An uncertain reply reuses the same retained IDs/command bytes; current service policy still wins. */
export class NativeWorkerPreparation {
  private readonly executionHost?:NativeWorkerExecutionHost
  constructor(private readonly registry:NativeCredentialRegistry,private readonly passive:NativePassiveWorkers,
    private readonly custody:LinuxNativeCustody,private readonly controllerSessionID:string,
    private readonly config:Readonly<{projectId:string;controllerId:string;hostId:string;worktreeParent:string}>,
     private readonly admission?:LaunchAdmission,executionHost?:NativeWorkerExecutionHost){
    if(executionHost&&(!admission||!uuidPattern.test(executionHost.originHostId)||executionHost.originHostId===config.hostId))nativeUnavailable()
    this.executionHost=executionHost?Object.freeze({...executionHost}):undefined
  }
  private async executionOrigin(sessionID:string){
    if(!this.executionHost)return
    const origin=await this.registry.inspect(sessionID)
    if(sessionID!==this.controllerSessionID||origin?.scope!=="controller"||origin.sessionID!==sessionID||
      origin.hostId!==this.executionHost.originHostId)nativeUnavailable()
  }
  private async preparationContext(sessionID:string,assignmentId:string,generation:string,signal:AbortSignal){
    if(!this.executionHost)return this.registry.preparationContext(sessionID,assignmentId,generation,signal)
    await this.executionOrigin(sessionID)
    return this.executionHost.preparationContext(sessionID,assignmentId,generation,signal)
  }
  private async assignment(channel:BoundWorkChannel,id:string,taskId:string,signal:AbortSignal){
    let cursor:string|null=null,count=0;const seen=new Set<string>()
    do{
      const result=await sendContext(channel,"reads",contextJSON({formatVersion:2,projectId:this.config.projectId,operation:"list_work_records",
        subject:{family:"assignments",taskId,pageSize:32,cursor}}),signal)
      if(result.kind!=="read"||!Array.isArray(result.data?.items))nativeUnavailable()
      for(const row of result.data.items){
        if(++count>8192)nativeUnavailable()
        if(row.family!=="assignments"||row.key?.projectId!==this.config.projectId)nativeUnavailable()
        if(row.key.id!==id)continue
        const exact=await sendContext(channel,"reads",contextJSON({formatVersion:2,projectId:this.config.projectId,operation:"read_assignments",
          subject:{key:row.key,generation:row.generation}}),signal)
        if(exact.kind!=="read"||exact.data?.key?.id!==id||!same(exact.data.payload.generation,row.generation))nativeUnavailable()
        return exact.data
      }
      cursor=result.data.nextCursor
      if(cursor!==null&&(typeof cursor!=="string"||seen.has(cursor)))nativeUnavailable()
      if(cursor)seen.add(cursor)
    }while(cursor)
    nativeUnavailable()
  }
  async run(selectionJSON:string,actual:Actual,preparationId?:string){
    if(actual.sessionID!==this.controllerSessionID||actual.signal.aborted)nativeUnavailable()
    const channel=await this.registry.resolve(actual)
    if(channel?.scope!=="controller"||channel.projectID!==this.config.projectId)nativeUnavailable()
    return this.execute(selectionJSON,actual.sessionID,actual.signal,channel,preparationId,contextJSON([actual.sessionID,actual.messageID,actual.id]))
  }
  /** Engine callers supply a durable original ID; no native tool-call identity is invented. */
  async runController(selectionJSON:string,preparationId:string,signal:AbortSignal){
    if(signal.aborted||typeof preparationId!=="string"||!uuidPattern.test(preparationId))nativeUnavailable()
    const channel=await this.registry.contextChannel(this.controllerSessionID,signal)
    if(channel.scope!=="controller"||channel.projectID!==this.config.projectId)nativeUnavailable()
    return this.execute(selectionJSON,this.controllerSessionID,signal,channel,preparationId)
  }
  /** Bind the exact retained reserve command to the canonical plan before any reservation. */
  async runPlannedController(selectionJSON:string,preparationId:string,attempt:PlannedAttempt,signal:AbortSignal){
    if(signal.aborted||typeof preparationId!=="string"||!uuidPattern.test(preparationId))nativeUnavailable()
    const channel=await this.registry.contextChannel(this.controllerSessionID,signal)
    if(channel.scope!=="controller"||channel.projectID!==this.config.projectId)nativeUnavailable()
    await this.custody.initialize()
    const original=await this.custody.read("preparation-driver",preparationId)
    if(original!==undefined){
      const retained=parse(original),selected=parse(selectionJSON),before=parse(retained.selectionJSON)
      const identities=(selection:any)=>({...selection,resources:selection.resources.map((r:any)=>r.resource)})
      if(!same(identities(selected),identities(before)))nativeUnavailable()
      return this.execute(retained.selectionJSON,this.controllerSessionID,signal,channel,preparationId,undefined,attempt)
    }
    return this.execute(selectionJSON,this.controllerSessionID,signal,channel,preparationId,undefined,attempt)
  }
  async restorePlannedController(preparationId:string,attempt:PlannedAttempt,signal:AbortSignal){
    if(signal.aborted||typeof preparationId!=="string"||!uuidPattern.test(preparationId))nativeUnavailable()
    const channel=await this.registry.contextChannel(this.controllerSessionID,signal)
    if(channel.scope!=="controller"||channel.projectID!==this.config.projectId)nativeUnavailable()
    await this.custody.initialize()
    const raw=await this.custody.read("preparation-driver",preparationId)
    if(raw===undefined)nativeUnavailable()
    const job=closedObject(parse(raw),["formatVersion","id","controllerSessionID","selectionJSON","reserveJSON","principalId","credentialId","delegationId","enrollmentKey","bindKey"])
    if(job.id!==preparationId||job.controllerSessionID!==this.controllerSessionID||typeof job.selectionJSON!=="string")nativeUnavailable()
    return this.execute(job.selectionJSON,this.controllerSessionID,signal,channel,preparationId,undefined,attempt)
  }
  /** Recovery never creates an attempt when its original protected driver is absent. */
  async restoreController(preparationId:string,signal:AbortSignal){
    if(signal.aborted||typeof preparationId!=="string"||!uuidPattern.test(preparationId))nativeUnavailable()
    const channel=await this.registry.contextChannel(this.controllerSessionID,signal)
    if(channel.scope!=="controller"||channel.projectID!==this.config.projectId)nativeUnavailable()
    await this.custody.initialize()
    const raw=await this.custody.read("preparation-driver",preparationId)
    if(raw===undefined)nativeUnavailable()
    const job=closedObject(parse(raw),["formatVersion","id","controllerSessionID","selectionJSON","reserveJSON","principalId","credentialId","delegationId","enrollmentKey","bindKey"])
    if(job.id!==preparationId||job.controllerSessionID!==this.controllerSessionID||typeof job.selectionJSON!=="string")nativeUnavailable()
    return this.execute(job.selectionJSON,this.controllerSessionID,signal,channel,preparationId)
  }
  /** A protected original plus a current-authorized canonical rejection is necessary, not
   * sufficient, to authorize a subsequent attempt. No new ID or effect is created here. */
  async retryEligibilityController(preparationId:string,signal:AbortSignal){
    if(signal.aborted||typeof preparationId!=="string"||!uuidPattern.test(preparationId))nativeUnavailable()
    const channel=await this.registry.contextChannel(this.controllerSessionID,signal)
    if(channel.scope!=="controller"||channel.projectID!==this.config.projectId)nativeUnavailable()
    await this.registry.sourceIdentity(this.controllerSessionID,signal)
    await this.custody.initialize()
    const raw=await this.custody.read("preparation-driver",preparationId)
    if(raw===undefined)nativeUnavailable()
    const job=closedObject(parse(raw),["formatVersion","id","controllerSessionID","selectionJSON","reserveJSON","principalId","credentialId","delegationId","enrollmentKey","bindKey"])
    if(job.formatVersion?.value!=="1"||job.id!==preparationId||job.controllerSessionID!==this.controllerSessionID||typeof job.reserveJSON!=="string")nativeUnavailable()
    const original=parse(job.reserveJSON)
    if(original.operation!=="reserve_assignment"||original.projectId!==this.config.projectId||original.payload?.intendedExecution?.controllerId!==this.config.controllerId)nativeUnavailable()
    return this.registry.reservationRetryEligibility(this.controllerSessionID,job.reserveJSON,signal)
  }
  /** T5 held-phase visibility: one bounded record per (preparationId,phase), read-before-retain so
   * idempotent re-execution never rewrites custody. Allowlisted fields only, never the full outcome;
   * the timestamp fixes the first observation, so status consumers can see "held since". */
  private async retainHeldPhase(preparationId:string,phase:string,outcome:unknown){
    await this.custody.initialize()
    const key=preparationId+":"+phase
    if(await this.custody.read("preparation-held",key)!==undefined)return
    const record=(outcome??{}) as {kind?:unknown;outcome?:{kind?:unknown;code?:unknown}}
    await this.custody.retain("preparation-held",key,contextJSON({formatVersion:1,preparationId,phase,
      kind:typeof record.kind==="string"?record.kind:null,
      outcomeKind:typeof record.outcome?.kind==="string"?record.outcome.kind:null,
      code:typeof record.outcome?.code==="string"?record.outcome.code:null,
      at:new Date().toISOString()}))
  }
  private async execute(selectionJSON:string,sessionID:string,signal:AbortSignal,channel:BoundWorkChannel,preparationId?:string,callKey?:string,planned?:PlannedAttempt){
    const actual={sessionID,signal}
    await this.registry.sourceIdentity(actual.sessionID,actual.signal)
    await this.executionOrigin(actual.sessionID)
    const selection=closedObject(parse(selectionJSON),["task","manifest","profile","resources","reviewSubjects"])
    if(selection.task?.projectId!==this.config.projectId||selection.manifest?.key?.projectId!==this.config.projectId||
      selection.manifest.family!=="input-manifests"||selection.profile?.projectId!==this.config.projectId||
      !Array.isArray(selection.resources)||!selection.resources.length||!Array.isArray(selection.reviewSubjects))nativeUnavailable()
    let retainedAssignmentId:string|undefined
    if(preparationId!==undefined){
      const original=await this.custody.read("preparation-driver",preparationId)
      if(original!==undefined){
        const retained=parse(original)
        if(retained.id!==preparationId||retained.controllerSessionID!==sessionID||
          retained.selectionJSON!==contextJSON(selection)||typeof retained.reserveJSON!=="string")nativeUnavailable()
        const reservation=parse(retained.reserveJSON)
        if(reservation.operation==="reserve_assignment"&&reservation.projectId===this.config.projectId&&
          uuidPattern.test(reservation.payload?.assignmentId))retainedAssignmentId=reservation.payload.assignmentId
      }
    }
    await this.admission?.preparation(selection,signal,retainedAssignmentId)
    await this.custody.initialize()
    let id=preparationId
    if(id===undefined){
      if(callKey===undefined)nativeUnavailable()
      const previous=await this.custody.read("preparation-call",callKey)
      id=previous===undefined?randomUUID():parse(previous).preparationId
      if(typeof id!=="string"||!uuidPattern.test(id))nativeUnavailable()
      await this.custody.retain("preparation-call",callKey,contextJSON({formatVersion:1,preparationId:id,selectionJSON:contextJSON(selection)}))
    }
    if(typeof id!=="string"||!uuidPattern.test(id))nativeUnavailable()
    let raw=await this.custody.read("preparation-driver",id)
    if(raw===undefined){
      const assignmentId=randomUUID(),workspaceId=randomUUID(),intentId=randomUUID(),executionId=randomUUID()
      const payload={assignmentId,task:selection.task,manifest:selection.manifest,profile:selection.profile,workspaceId,resources:selection.resources,
        reviewSubjects:selection.reviewSubjects,intentId,correlationId:randomUUID(),bodies:[],intendedExecution:{controllerId:this.config.controllerId,
          executionId,template:selection.reviewSubjects.length?"reviewer-v1":"executor-v1",nativeHostId:this.config.hostId,
          nativeSessionId:"ses_writhelm_"+randomUUID().replaceAll("-","")}}
      raw=contextJSON({formatVersion:1,id,controllerSessionID:this.controllerSessionID,selectionJSON:contextJSON(selection),
        reserveJSON:contextJSON({formatVersion:3,projectId:this.config.projectId,requestKey:randomUUID(),operation:"reserve_assignment",payload}),
        principalId:randomUUID(),credentialId:randomUUID(),delegationId:randomUUID(),enrollmentKey:randomUUID(),bindKey:randomUUID()})
      await this.custody.retain("preparation-driver",id,raw)
    }
    const job=closedObject(parse(raw),["formatVersion","id","controllerSessionID","selectionJSON","reserveJSON","principalId","credentialId","delegationId","enrollmentKey","bindKey"])
    if(job.formatVersion?.value!=="1"||job.id!==id||job.controllerSessionID!==actual.sessionID||job.selectionJSON!==contextJSON(selection))nativeUnavailable()
    const reserved=parse(job.reserveJSON),expected=reserved.payload
    if(reserved.operation!=="reserve_assignment"||reserved.projectId!==this.config.projectId||
      !same(expected.task,selection.task)||!same(expected.manifest,selection.manifest)||!same(expected.profile,selection.profile)||
      !same(expected.resources,selection.resources)||!same(expected.reviewSubjects,selection.reviewSubjects)||
      expected.intendedExecution?.controllerId!==this.config.controllerId||expected.intendedExecution?.nativeHostId!==this.config.hostId)nativeUnavailable()
    if(planned){
      const plan=parse(planned.planRefJSON)
      if(plan.family!=="dispatch-plans"||plan.key?.projectId!==this.config.projectId||!uuidPattern.test(plan.key?.id)||!/^[a-f0-9]{64}$/.test(plan.digest))nativeUnavailable()
      const successor=planned.previousRefJSON!==undefined||planned.rootPreparationId!==undefined||planned.startId!==undefined
      let payload:Record<string,unknown>={formatVersion:successor?2:1,plan,preparationId:id,reservation:reserved}
      if(successor){
        if(typeof planned.previousRefJSON!=="string"||typeof planned.rootPreparationId!=="string"||!uuidPattern.test(planned.rootPreparationId)||
          typeof planned.startId!=="string"||!uuidPattern.test(planned.startId))nativeUnavailable()
        const previous=parse(planned.previousRefJSON)
        if(previous.family!=="dispatch-attempts"||previous.key?.projectId!==this.config.projectId||!uuidPattern.test(previous.key?.id)||!/^[a-f0-9]{64}$/.test(previous.digest))nativeUnavailable()
        payload={...payload,previous,rootPreparationId:planned.rootPreparationId,startId:planned.startId}
      }
      let binding=await this.custody.read("dispatch-attempt-command",id)
      if(binding===undefined){
        binding=contextJSON({formatVersion:3,projectId:this.config.projectId,requestKey:randomUUID(),operation:"bind_dispatch_attempt",payload})
        await this.custody.retain("dispatch-attempt-command",id,binding)
      }
      const retained=parse(binding)
      if(retained.projectId!==this.config.projectId||retained.operation!=="bind_dispatch_attempt"||!same(retained.payload,payload)||!uuidPattern.test(retained.requestKey))nativeUnavailable()
       const bindChannel=await this.registry.dispatchAttemptChannel(actual.sessionID)
       if(bindChannel.scope!=="controller"||bindChannel.projectID!==this.config.projectId)nativeUnavailable()
        await this.admission?.preparation(selection,signal,expected.assignmentId)
      const bound=await sendContext(bindChannel,"commands",binding,actual.signal)
      if(bound.kind!=="settled"||bound.outcome?.kind!=="success"){await this.retainHeldPhase(id,"attempt-binding-held",bound);return {preparationId:id,phase:"attempt-binding-held",outcome:bound}}
      if(bound.identity?.projectId!==this.config.projectId||bound.identity?.operation!=="bind_dispatch_attempt"||bound.identity?.requestKey!==retained.requestKey||
        bound.outcome?.result?.key?.projectId!==this.config.projectId||bound.outcome?.result?.key?.id!==id)nativeUnavailable()
    }
    await this.admission?.preparation(selection,signal,expected.assignmentId)
    const result=await sendContext(channel,"commands",job.reserveJSON,actual.signal)
    if(result.kind!=="settled"||result.outcome?.kind!=="success"){await this.retainHeldPhase(id,"reservation-held",result);return {preparationId:id,phase:"reservation-held",outcome:result}}
    let current=await this.assignment(channel,expected.assignmentId,selection.task.taskId,actual.signal),a=current.payload
    if(!same(a.task,expected.task)||!same(a.manifest,expected.manifest)||!same(a.profile,expected.profile)||a.workspaceId!==expected.workspaceId||
      a.executionGeneration?.value!=="0"||!same(a.intendedExecution,expected.intendedExecution))nativeUnavailable()
    const credential=await this.registry.prepare(job.principalId,job.credentialId)
    if(!a.binding){
      await this.admission?.preparation(selection,signal,expected.assignmentId)
      const prepared=await this.passive.prepare(expected.assignmentId,"0",actual.signal)
      const observation=await this.passive.proof(expected.assignmentId,"0");if(!observation)nativeUnavailable()
      const enrollmentName="preparation-enroll"
      let enrollment=await this.custody.read(enrollmentName,id)
      if(enrollment===undefined){
        const frame=await this.preparationContext(actual.sessionID,expected.assignmentId,"0",actual.signal)
        enrollment=contextJSON({formatVersion:3,projectId:this.config.projectId,requestKey:job.enrollmentKey,operation:"register_delegation",payload:{
          delegationId:job.delegationId,binding:{controllerId:this.config.controllerId,projectId:this.config.projectId,principalId:credential.principalId,
            initialCredentialId:credential.credentialId,taskId:expected.task.taskId,assignmentId:expected.assignmentId,executionId:expected.intendedExecution.executionId,
            executionGeneration:0,template:expected.intendedExecution.template,subjectResults:expected.reviewSubjects},
          expectedAssignmentGeneration:parse(frame.assignmentJSON).payload.generation,verifierVersion:1,verifierDigest:credential.verifierDigest,knowledgeCapabilities:["READ"]}})
        await this.custody.retain(enrollmentName,id,enrollment)
      }
      const enroller=await this.registry.preparationEnrollmentChannel(actual.sessionID)
       await this.admission?.preparation(selection,signal,expected.assignmentId)
      const enrolled=await sendContext(enroller,"commands",enrollment,actual.signal)
      if(enrolled.kind!=="settled"||enrolled.outcome?.kind!=="success"){await this.retainHeldPhase(id,"enrollment-held",enrolled);return {preparationId:id,phase:"enrollment-held",outcome:enrolled}}
      let bind=await this.custody.read("preparation-bind",id)
      if(bind===undefined){
         const frame=await this.preparationContext(actual.sessionID,expected.assignmentId,"0",actual.signal),i=parse(frame.intentJSON)
        bind=contextJSON({formatVersion:3,projectId:this.config.projectId,requestKey:job.bindKey,operation:"bind_assignment",payload:{assignmentId:expected.assignmentId,
          expectedGeneration:parse(frame.assignmentJSON).payload.generation,intentId:i.key.id,expectedIntentGeneration:i.payload.generation,nativeHostId:this.config.hostId,
          nativeSessionId:prepared.sessionID,workspaceId:expected.workspaceId,observations:[{kind:"artifact",artifact:parse(observation.snapshotJSON)}],bodies:[]}})
        await this.custody.retain("preparation-bind",id,bind)
      }
      await this.admission?.preparation(selection,signal,expected.assignmentId)
      const bound=await sendContext(channel,"commands",bind,actual.signal)
      if(bound.kind!=="settled"||bound.outcome?.kind!=="success"){await this.retainHeldPhase(id,"binding-held",bound);return {preparationId:id,phase:"binding-held",outcome:bound}}
      current=await this.assignment(channel,expected.assignmentId,selection.task.taskId,actual.signal);a=current.payload
    }
    if(!a.binding||a.execution?.executionId!==expected.intendedExecution.executionId||a.execution.principalId!==credential.principalId||
      a.execution.credentialId!==credential.credentialId||a.delegationId!==job.delegationId||!same(a.intendedExecution,expected.intendedExecution))nativeUnavailable()
    const directory=path.join(this.config.worktreeParent,expected.workspaceId)
    await this.admission?.preparation(selection,signal,expected.assignmentId)
    const subject={assignmentId:expected.assignmentId,executionGeneration:"0",bindingJSON:contextJSON(a.binding)}
    if(this.executionHost){
      await this.executionOrigin(actual.sessionID)
      await this.executionHost.bind(expected.intendedExecution.nativeSessionId,credential.credentialId,directory,subject,
        async()=>{if(!this.admission)nativeUnavailable();await this.admission.preparation(selection,signal,expected.assignmentId)})
    }else {
      await this.registry.bind(expected.intendedExecution.nativeSessionId,credential.credentialId,directory,subject)
    }
    // A review ticket itself binds the final service packet to this canonical binding, so its
    // issuance must follow binding. Never manufacture/omit that ticket to make preparation pass.
    // The review lifecycle issues it before initial-start packet materialization and any prompt.
    const contextDelivery=expected.intendedExecution.template==="reviewer-v1"?"awaiting-service-review-ticket":"installed"
    if(contextDelivery==="installed"){
      if(this.executionHost)await this.executionHost.deliverContext(expected.intendedExecution.nativeSessionId,signal)
      else await this.passive.deliverContext(this.registry,expected.intendedExecution.nativeSessionId,signal)
    }
    return {preparationId:id,phase:"binding-confirmed",state:a.state,currentIntent:a.currentIntent,assignmentId:expected.assignmentId,executionGeneration:"0",binding:a.binding,
      assignmentSelector:{family:"assignments",key:current.key,generation:a.generation},execution:a.execution,nativeSessionId:expected.intendedExecution.nativeSessionId,workspaceId:expected.workspaceId,
      contextDelivery}
  }
}

/** Lifecycle-owned bounded frontier. Canonical reserve remains the final readiness/claim arbiter.
 * Materialization publishes only closure-gapped inputs, never a verified packet or a worker start. */
export class NativeDispatchFrontier {
  private readonly controller=new AbortController()
  private readonly inflight=new Map<string,Promise<void>>()
  private readonly lastScan=new Map<string,{basis:string;at:number}>()
  private timer:ReturnType<typeof setInterval>|undefined
  private scanning=false
  private scanCompletion:Promise<void>=Promise.resolve()
  private dirty=false
  private closed=false
  private failure:unknown
  private lastFailureAt:number|undefined
  private consecutiveScanFailures=0
  private backoffUntil=0
  private backoffTimer:ReturnType<typeof setTimeout>|undefined
  private readonly taskFailures=new Map<string,number>()
  private readonly heldTasks=new Map<string,{code:string|null;at:number}>()
  private readonly reconciledStarts=new Set<string>()
  constructor(private readonly registry:NativeCredentialRegistry,private readonly preparation:NativeWorkerPreparer,
    private readonly initial:NativeInitialStart,private readonly custody:LinuxNativeCustody,private readonly sessionID:string,
    private readonly planId:string,private readonly capacity:number,private readonly pollMillis:number,
    private readonly admission?:LaunchAdmission){
    if(!uuidPattern.test(planId)||!Number.isInteger(capacity)||capacity<1||capacity>32||!Number.isInteger(pollMillis)||pollMillis<250||pollMillis>60000)nativeUnavailable()
  }
  get lastFailure(){return this.failure}
  /** P1b observability snapshot: lastFailure is retained with a timestamp and consecutive-failure
   * count instead of being cleared by every successful scan (the 2026-12-29 oscillation), and
   * budget-held tasks are listed explicitly. Read-only; never a completion or authority claim. */
  get observation(){return {failureCount:this.consecutiveScanFailures,lastFailureAt:this.lastFailureAt,
    heldTasks:[...this.heldTasks.entries()].map(([taskId,hold])=>({taskId,code:hold.code,at:hold.at}))}}
  start(){
    if(this.closed||this.timer)nativeUnavailable()
    this.timer=setInterval(()=>this.wake(),this.pollMillis);this.timer.unref()
    this.wake()
  }
  wake(){
    if(this.closed)return
    this.dirty=true
    if(Date.now()<this.backoffUntil){this.scheduleBackoffWake();return}
    if(!this.scanning)this.scanCompletion=this.drain()
  }
  /** A failing drain backs off exponentially (1s..60s, reset by a successful scan). The pending
   * timer honors later wakes after the backoff instead of spinning; the poll timer keeps its role. */
  private scheduleBackoffWake(){
    if(this.backoffTimer!==undefined||this.closed)return
    this.backoffTimer=setTimeout(()=>{this.backoffTimer=undefined;this.wake()},Math.max(0,this.backoffUntil-Date.now()))
    this.backoffTimer.unref()
  }
  /** Request a normal reconciliation turn and await its actual scan/queued-operation completion.
   * This is NOT task completion, native-writer quiescence or permission to repeat an unknown effect.
   * Callers bound their wait externally; ordinary polling uses the same drain and retained IDs. */
  async reconcileTurn(){
    if(this.closed)nativeUnavailable()
    this.wake()
    await this.scanCompletion
    // A turn is finite: later polls and completion-triggered scans belong to later turns.
    // Waiting for global idleness here can chase retries forever and flood admission.
    await Promise.allSettled([...this.inflight.values()])
    if(this.closed)nativeUnavailable()
  }
  private async drain(){
    this.scanning=true
    try { while(this.dirty&&!this.closed){
      if(Date.now()<this.backoffUntil)break
      this.dirty=false
      try { await this.scan(); this.consecutiveScanFailures=0 }
      catch(e){
        // P1b/P2: a failing scan keeps lastFailure WITH a timestamp (never cleared by the next
        // successful scan) and backs off restarts exponentially instead of re-entering a
        // saturated ingress in a tight loop (measured 2026-12-29 self-sustaining storm).
        this.failure=e;this.lastFailureAt=Date.now();this.consecutiveScanFailures++
        this.backoffUntil=Date.now()+Math.min(1000*2**(this.consecutiveScanFailures-1),60000)
        frontierLogLine(`dispatch frontier scan failed (consecutive ${this.consecutiveScanFailures})`)
      }
    } }
    finally {this.scanning=false;if(this.dirty&&!this.closed)this.wake()}
  }
  private async scan(){
    // P72 owner dispatch hold: one bounded read stops new assignment reservations/starts while
    // held. Running assignments are untouched; every scan re-checks so a release takes effect
    // on the next poll without reconstructing the frontier.
    try {
      const holdRaw = await this.custody.read("dispatch-hold", contextJSON({ sessionID: this.sessionID }))
      if (typeof holdRaw === "string" && parse(holdRaw)?.held === true) return
    } catch { /* an unavailable hold read never gates the scan (open degradation) */ }
    const signal=this.controller.signal,frame=await this.registry.dispatchContext(this.sessionID,this.planId,signal)
    if(this.closed)return
    await this.admission?.plan(frame.planJSON,signal)
    const plan=parse(frame.planJSON),basis=contextJSON(frame.basis),planDigest=createHash("sha256").update(frame.planJSON,"utf8").digest("hex")
    const planRefJSON=contextJSON({family:"dispatch-plans",key:plan.key,digest:planDigest})
    const attempts=frame.attemptsJSON.map((raw:string)=>({raw,row:parse(raw)}))
    const active=frame.activeAssignments.map((raw:string)=>parse(raw))
    const activeTasks=new Set<string>(active.map((r:any)=>r.payload?.task?.taskId).filter((id:unknown):id is string=>typeof id==="string"))
    let occupied=active.length+[...this.inflight.keys()].filter(id=>!activeTasks.has(id)).length
    for(const projected of frame.entries){
      if(this.closed)break
      let task=parse(projected.taskJSON),selectionJSON=projected.selectionJSON,selection=parse(selectionJSON)
      const id=task.key?.taskId
      const declaration=plan.payload.entries.find((e:any)=>e.preparationId===projected.preparationId&&e.startId===projected.startId)
      const last=typeof id==="string"?this.lastScan.get(id):undefined
      if(typeof id!=="string"||!declaration||this.inflight.has(id)||this.heldTasks.has(id)||
        (last?.basis===basis&&Date.now()-last.at<this.pollMillis))continue
      const admissionSelection=projected.closedJSON?parse(parse(projected.closedJSON).selectionJSON):selection
      try{await this.admission?.task(admissionSelection.task,signal)}
      catch(error){if(error instanceof OwnerOrderHold){this.failure=error;continue}throw error}
      const future=Array.isArray(declaration.futureDependencies)&&declaration.futureDependencies.length>0
      if(future && projected.closedJSON!=null){
        const closed=closedObject(parse(projected.closedJSON),["materializationJSON","closureJSON","taskJSON","manifestJSON","selectionJSON"])
        task=parse(closed.taskJSON);selectionJSON=closed.selectionJSON;selection=parse(selectionJSON)
        if(task.key?.taskId!==id||selection.task?.taskId!==id)nativeUnavailable()
      } else if(future){
        if(task.payload?.kind!=="implementation"||task.payload?.state!=="executable"||!Array.isArray(task.payload.unresolved)||task.payload.unresolved.length)continue
        let raw=await this.custody.read("dispatch-materialization",projected.preparationId)
        if(raw===undefined&&!projected.futureReady)continue
        if(raw===undefined){
          const revision=task.key?.revision?.value
          if(typeof revision!=="string"||!/^(0|[1-9][0-9]*)$/.test(revision)||BigInt(revision)>=9223372036854775807n||
            !uuidPattern.test(task.key?.projectId)||!uuidPattern.test(task.key?.taskId))nativeUnavailable()
          raw=contextJSON({formatVersion:3,projectId:task.key.projectId,requestKey:randomUUID(),operation:"materialize_dispatch_dependency",
            payload:{plan:parse(planRefJSON),task:task.key,newTask:{...task.key,revision:parse((BigInt(revision)+1n).toString())},
              verificationPlan:{projectId:task.key.projectId,id:randomUUID(),revision:0},manifest:{projectId:task.key.projectId,id:randomUUID()}}})
          await this.custody.retain("dispatch-materialization",projected.preparationId,raw)
        }
        const command=parse(raw)
        if(command.operation!=="materialize_dispatch_dependency"||command.projectId!==task.key?.projectId||!uuidPattern.test(command.requestKey)||
          !same(command.payload?.plan,parse(planRefJSON))||!same(command.payload?.task,task.key))nativeUnavailable()
        this.lastScan.set(id,{basis,at:Date.now()})
        const operation=(async()=>{
           const channel=await this.registry.dispatchMaterializationChannel(this.sessionID)
           if(channel.scope!=="controller"||channel.projectID!==command.projectId)nativeUnavailable()
           await this.admission?.task(selection.task,signal)
          const result=await sendContext(channel,"commands",raw!,signal)
          if(result.kind!=="settled"||result.outcome?.kind!=="success")return
          if(result.identity?.operation!==command.operation||result.identity?.projectId!==command.projectId||result.identity?.requestKey!==command.requestKey||
             result.outcome.result?.key?.projectId!==command.projectId||result.outcome.result?.key?.id!==command.requestKey)nativeUnavailable()
          const materialization={family:"dispatch-materializations",key:result.outcome.result.key,digest:result.outcome.result.digest}
          if(typeof materialization.digest!=="string"||!/^[0-9a-f]{64}$/.test(materialization.digest))nativeUnavailable()
          let closureRaw=await this.custody.read("dispatch-closure",projected.preparationId)
          if(closureRaw===undefined){
            const current=await this.registry.dispatchContext(this.sessionID,this.planId,signal)
            if(current.planJSON!==frame.planJSON)nativeUnavailable()
            closureRaw=contextJSON({formatVersion:3,projectId:command.projectId,requestKey:randomUUID(),operation:"close_dispatch_inputs",
              payload:{materialization,expectedHead:current.basis,assessment:{kind:"work",reference:materialization},
                manifest:{projectId:command.projectId,id:randomUUID()}}})
            await this.custody.retain("dispatch-closure",projected.preparationId,closureRaw)
          }
          let closure=parse(closureRaw)
          for(let depth=0;;depth++){
            if(depth>=256)nativeUnavailable()
            const successor=await this.custody.read("dispatch-closure-successor",closure.requestKey)
            if(successor===undefined)break
            const next=parse(successor)
            if(next.operation!=="close_dispatch_inputs"||next.projectId!==command.projectId||!uuidPattern.test(next.requestKey)||
              next.requestKey===closure.requestKey||!same(next.payload?.materialization,materialization)||
              !same(next.payload?.manifest,closure.payload?.manifest))nativeUnavailable()
            closureRaw=successor;closure=next
          }
          if(closure.operation!=="close_dispatch_inputs"||closure.projectId!==command.projectId||!uuidPattern.test(closure.requestKey)||
            !same(closure.payload?.materialization,materialization))nativeUnavailable()
          await this.admission?.task(selection.task,signal)
          const closed=await sendContext(channel,"commands",closureRaw,signal)
          if(closed.kind==="settled"&&closed.outcome?.kind==="rejected"&&closed.outcome?.code==="STALE_GENERATION"){
            if(closed.identity?.operation!==closure.operation||closed.identity?.projectId!==closure.projectId||closed.identity?.requestKey!==closure.requestKey)nativeUnavailable()
            const current=await this.registry.dispatchContext(this.sessionID,this.planId,signal)
            if(current.planJSON!==frame.planJSON)nativeUnavailable()
            const successor=contextJSON({...closure,requestKey:randomUUID(),payload:{...closure.payload,expectedHead:current.basis}})
            await this.custody.retain("dispatch-closure-successor",closure.requestKey,successor)
          }
          if(closed.kind==="settled"&&closed.outcome?.kind==="success"&&
            (closed.identity?.operation!==closure.operation||closed.identity?.projectId!==closure.projectId||closed.identity?.requestKey!==closure.requestKey))nativeUnavailable()
        })().then(()=>{if(!this.closed)this.noteTaskProgress(id)}).catch(e=>{if(!this.closed)this.noteTaskFailure(id,e)}).finally(()=>{this.inflight.delete(id);this.wake()})
        this.inflight.set(id,operation)
        continue
      }
      if(task.payload?.kind!=="implementation"||task.payload?.state!=="executable"||!Array.isArray(task.payload.unresolved)||task.payload.unresolved.length||
        !Array.isArray(task.payload.dependencies)||task.payload.dependencies.some((d:any)=>d.selectedResult===null))continue
      const chain=attempts.filter(({row}:any)=>(row.payload.rootPreparationId??row.payload.preparationId)===projected.preparationId)
      const previous=new Set(chain.map(({row}:any)=>row.payload.previous?.key?.id).filter(Boolean))
      const tips=chain.filter(({row}:any)=>!previous.has(row.key.id))
      if(tips.length>1)nativeUnavailable()
      const tipRecord=tips[0],tip=tipRecord?.row,attemptId=tip?.payload.preparationId??projected.preparationId
      const ownActive=active.filter((r:any)=>r.payload?.task?.taskId===id)
      if(ownActive.length>1)nativeUnavailable()
      if(ownActive.length && (!tip||tip.payload.reservation?.payload?.assignmentId!==ownActive[0].key?.id))continue
      // A held/incompatible canonical claim is a current-H scheduling hint, never a replacement
      // for atomic reservation. Existing active attempts still need reconciliation.
      if(!ownActive.length&&projected.claimsAvailable===false)continue
      if(!ownActive.length && occupied>=this.capacity)continue
      const retained=await this.custody.read("preparation-driver",attemptId)
      if(tip&&retained===undefined)continue // canonical original exists, but operational custody is missing
      if(tip&&retained!==undefined){
        const job=parse(retained)
        if(typeof job.reserveJSON!=="string"||!same(parse(job.reserveJSON),tip.payload.reservation))nativeUnavailable()
      }
      const binding:PlannedAttempt=tip?.payload.previous?{planRefJSON,previousRefJSON:contextJSON(tip.payload.previous),
        rootPreparationId:tip.payload.rootPreparationId,startId:tip.payload.startId}:{planRefJSON}
      const startId=tip?.payload.startId??projected.startId
      if(!uuidPattern.test(startId)||!uuidPattern.test(attemptId)||selection.task?.taskId!==id)nativeUnavailable()
      if(ownActive[0]?.payload?.state==="active"&&this.reconciledStarts.has(startId))continue
      this.lastScan.set(id,{basis,at:Date.now()})
      if(!ownActive.length)occupied++
      const operation=(async()=>{
        const prepared=retained===undefined?await this.preparation.runPlannedController(selectionJSON,attemptId,binding,signal):
          await this.preparation.restorePlannedController(attemptId,binding,signal)
        if(prepared.phase==="reservation-held"&&tipRecord&&!ownActive.length){
          const eligibility=await this.preparation.retryEligibilityController(attemptId,signal)
          if(eligibility!=="definitive-refusal")return
          const previousRefJSON=contextJSON({family:"dispatch-attempts",key:tip.key,
            digest:createHash("sha256").update(tipRecord.raw,"utf8").digest("hex")})
          let raw=await this.custody.read("dispatch-successor",attemptId)
          if(raw===undefined){
            raw=contextJSON({formatVersion:1,previousRefJSON,preparationId:randomUUID(),startId:randomUUID()})
            await this.custody.retain("dispatch-successor",attemptId,raw)
          }
          const successor=closedObject(parse(raw),["formatVersion","previousRefJSON","preparationId","startId"])
          if(successor.formatVersion?.value!=="1"||successor.previousRefJSON!==previousRefJSON||
            !uuidPattern.test(successor.preparationId)||!uuidPattern.test(successor.startId)||successor.preparationId===successor.startId)nativeUnavailable()
          const nextBinding:PlannedAttempt={planRefJSON,previousRefJSON,rootPreparationId:projected.preparationId,startId:successor.startId}
          const nextRetained=await this.custody.read("preparation-driver",successor.preparationId)
          if(nextRetained===undefined)await this.preparation.runPlannedController(selectionJSON,successor.preparationId,nextBinding,signal)
          else await this.preparation.restorePlannedController(successor.preparationId,nextBinding,signal)
          return
        }
        if(prepared.phase!=="binding-confirmed"||!['bound','active'].includes(prepared.state))return
        const startRaw=await this.custody.read("initial-driver",startId)
        if(startRaw!==undefined){
          const result=await this.initial.restoreController(startId,signal)
          if(result?.phase==="active-admission-restored")this.reconciledStarts.add(startId)
        }
        else if(prepared.state==="bound"&&prepared.currentIntent===null)
          {
            const result=await this.initial.runController(contextJSON({assignment:prepared.assignmentSelector,binding:prepared.binding}),startId,signal)
            if(result?.phase==="active-admission-confirmed")this.reconciledStarts.add(startId)
          }
      })().then(()=>{if(!this.closed)this.noteTaskProgress(id)}).catch(e=>{if(!this.closed)this.noteTaskFailure(id,e)}).finally(()=>{this.inflight.delete(id);this.wake()})
      this.inflight.set(id,operation)
    }
  }
  /** P2 budget: five consecutive failed executions stop re-executing the task and surface it as
   * an explicit hold (durable custody record + recovery_status + one log line). Progress — any
   * completion without a thrown client failure, including a server held phase — resets the count. */
  private noteTaskFailure(taskId:string,error:unknown){
    this.failure=error;this.lastFailureAt=Date.now()
    const count=(this.taskFailures.get(taskId)??0)+1;this.taskFailures.set(taskId,count)
    if(count<5||this.heldTasks.has(taskId))return
    const code=failureCode(error),at=Date.now()
    this.heldTasks.set(taskId,{code,at})
    const raw=contextJSON({formatVersion:1,taskId,planId:this.planId,consecutiveFailures:count,code,at:new Date(at).toISOString(),
      message:redactedBounded(error)})
    void (async()=>{
      try{
        await this.custody.initialize()
        if(await this.custody.read("frontier-task-hold",taskId)===undefined)
          await this.custody.retain("frontier-task-hold",taskId,raw)
      }catch{/* the in-memory hold and status surfacing remain authoritative */}
    })()
    frontierLogLine(`dispatch frontier held task ${taskId} after ${count} consecutive failed preparations`)
  }
  private noteTaskProgress(taskId:string){
    this.taskFailures.delete(taskId)
  }
  async close(){
    this.closed=true;this.dirty=false;if(this.timer)clearInterval(this.timer);this.timer=undefined
    if(this.backoffTimer){clearTimeout(this.backoffTimer);this.backoffTimer=undefined}
    this.controller.abort()
    await Promise.allSettled([this.scanCompletion])
    await Promise.allSettled([...this.inflight.values()])
  }
}
