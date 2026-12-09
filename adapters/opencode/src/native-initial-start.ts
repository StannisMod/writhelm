// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from "node:crypto"
import {isLosslessNumber} from "lossless-json"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { NativeCredentialRegistry } from "./native-credentials.js"
import { NativeInitialAdapter } from "./native-initial.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import { sendContext } from "./native-context-protocol.js"
import type { BoundWorkChannel } from "./connected-tools.js"
import type { LaunchAdmission } from "./native-launch-admission.js"

const parse=(raw:string)=>exactJSON(raw,nativeUnavailable)
const same=(a:unknown,b:unknown)=>contextJSON(a)===contextJSON(b)
type Actual=Pick<ToolContext,"sessionID"|"messageID"|"id"|"signal">
export type NativeInitialControl=Readonly<{
  prepare:(subject:NativeSubject,intentId:string)=>Promise<unknown>
  prepareLaunch:(subject:NativeSubject,intentId:string)=>Promise<Readonly<{preparedJSON:string|null}>|null>
  deliver:(subject:NativeSubject,intentId:string)=>Promise<unknown>
  witness:(intentId:string)=>Promise<Readonly<{heldJSON:string|null}>|null>
  awaitBoundary:(sessionID:string,signal:AbortSignal)=>Promise<void>
  release:(sessionID:string)=>Promise<void>
}>
type NativeSubject=Parameters<NativeCredentialRegistry["initialContext"]>[1]
export type NativeInitialExecution=Readonly<{initial:NativeInitialControl;deployment:Pick<LinuxNativeCustody,"read">;
  initialContext:(subject:NativeSubject,intentId:string,signal:AbortSignal)=>ReturnType<NativeCredentialRegistry["initialContext"]>}>

/** Canonical request-start -> passive preparation witness -> canonical ACTIVE ->
 * final permissions -> one retained NORMAL prompt. Parent/tool cancellation never implies rollback, safe retry with new
 * IDs, completed work or fenced writers. This helper contains no provider/model implementation. */
export class NativeInitialStart {
  constructor(private readonly registry:NativeCredentialRegistry,private readonly initial:NativeInitialControl,
    private readonly custody:LinuxNativeCustody,private readonly deployment:LinuxNativeCustody,
    private readonly controllerSessionID:string,private readonly projectId:string,private readonly admission?:LaunchAdmission,
    private readonly executionFor?:(bindingJSON:string,signal:AbortSignal)=>Promise<NativeInitialExecution|undefined>){}
  async run(selectionJSON:string,actual:Actual,startId?:string){
    if(actual.sessionID!==this.controllerSessionID||actual.signal.aborted)nativeUnavailable()
    const channel=await this.registry.resolve(actual)
    if(channel?.scope!=="controller"||channel.projectID!==this.projectId)nativeUnavailable()
    return this.execute(selectionJSON,actual.sessionID,actual.signal,channel,startId,contextJSON([actual.sessionID,actual.messageID,actual.id]))
  }
  /** Engine callers supply a durable original ID; no native tool-call identity is invented. */
  async runController(selectionJSON:string,startId:string,signal:AbortSignal){
    if(signal.aborted||typeof startId!=="string"||!uuidPattern.test(startId))nativeUnavailable()
    const channel=await this.registry.contextChannel(this.controllerSessionID,signal)
    if(channel.scope!=="controller"||channel.projectID!==this.projectId)nativeUnavailable()
    return this.execute(selectionJSON,this.controllerSessionID,signal,channel,startId)
  }
  /** Recovery never creates an attempt when its original protected driver is absent. */
  async restoreController(startId:string,signal:AbortSignal){
    if(signal.aborted||typeof startId!=="string"||!uuidPattern.test(startId))nativeUnavailable()
    const channel=await this.registry.contextChannel(this.controllerSessionID,signal)
    if(channel.scope!=="controller"||channel.projectID!==this.projectId)nativeUnavailable()
    await this.custody.initialize()
    const raw=await this.custody.read("initial-driver",startId)
    if(raw===undefined)nativeUnavailable()
    const job=closedObject(parse(raw),["formatVersion","id","controllerSessionID","selectionJSON","intentId","observeKey","requestJSON"])
    if(job.id!==startId||job.controllerSessionID!==this.controllerSessionID||typeof job.selectionJSON!=="string")nativeUnavailable()
    return this.execute(job.selectionJSON,this.controllerSessionID,signal,channel,startId)
  }
  private async execute(selectionJSON:string,sessionID:string,signal:AbortSignal,channel:BoundWorkChannel,startId?:string,call?:string){
    const actual={sessionID,signal}
    await this.registry.sourceIdentity(actual.sessionID,actual.signal)
    const selection=closedObject(parse(selectionJSON),["assignment","binding"]),key=selection.assignment?.key,binding=selection.binding
    if(selection.assignment?.family!=="assignments"||key?.projectId!==this.projectId||binding?.family!=="assignment-bindings"||
      binding.key?.projectId!==this.projectId||binding.key?.assignmentId!==key.id||
      !isLosslessNumber(binding.key?.generation)||!/^(0|[1-9][0-9]*)$/.test(binding.key.generation.value)||
      BigInt(binding.key.generation.value)>9223372036854775807n)nativeUnavailable()
    await this.admission?.assignment(key,selection.assignment.generation,signal)
    const execution=await this.executionFor?.(contextJSON(binding),signal)
    const initial=execution?.initial??this.initial,deployment=execution?.deployment??this.deployment
    const initialContext=(subject:NativeSubject,intent:string)=>execution?
      execution.initialContext(subject,intent,signal):this.registry.initialContext(actual.sessionID,subject,intent,signal)
    await this.custody.initialize()
    let id=startId
    if(id===undefined){
      if(call===undefined)nativeUnavailable()
      const old=await this.custody.read("initial-call",call)
      id=old===undefined?randomUUID():parse(old).startId
      if(typeof id!=="string"||!uuidPattern.test(id))nativeUnavailable()
      await this.custody.retain("initial-call",call,contextJSON({formatVersion:1,startId:id,selectionJSON:contextJSON(selection)}))
    }
    if(typeof id!=="string"||!uuidPattern.test(id))nativeUnavailable()
    let raw=await this.custody.read("initial-driver",id)
    if(raw===undefined){
      const exact=await sendContext(channel,"reads",contextJSON({formatVersion:2,projectId:this.projectId,operation:"read_assignments",
        subject:{key,generation:selection.assignment.generation}}),actual.signal)
      if(exact.kind!=="read"||!same(exact.data?.key,key)||!same(exact.data?.payload?.binding,binding))nativeUnavailable()
      const a=exact.data.payload
      if(a.state!=="bound"||a.currentIntent!==null)return {startId:id,phase:"start-held",state:a.state,currentIntent:a.currentIntent}
      if(await deployment.read("execution-profile",contextJSON(a.profile))===undefined)
        return {startId:id,phase:"start-held",reason:"No qualified execution deployment is configured; no start intent or model wake"}
      const intentId=randomUUID()
      raw=contextJSON({formatVersion:1,id,controllerSessionID:actual.sessionID,selectionJSON:contextJSON(selection),intentId,observeKey:randomUUID(),
        requestJSON:contextJSON({formatVersion:3,projectId:this.projectId,requestKey:randomUUID(),operation:"request_native_transition",payload:{
          assignmentId:key.id,expectedGeneration:selection.assignment.generation,intentId,correlationId:randomUUID(),transition:"start",checkpoint:null,bodies:[]}})})
      await this.custody.retain("initial-driver",id,raw)
    }
    const job=closedObject(parse(raw),["formatVersion","id","controllerSessionID","selectionJSON","intentId","observeKey","requestJSON"])
    if(job.formatVersion?.value!=="1"||job.id!==id||job.controllerSessionID!==actual.sessionID||job.selectionJSON!==contextJSON(selection))nativeUnavailable()
    const command=parse(job.requestJSON)
    if(command.operation!=="request_native_transition"||command.projectId!==this.projectId||command.payload?.transition!=="start"||
      command.payload.assignmentId!==key.id||command.payload.intentId!==job.intentId)nativeUnavailable()
    await this.admission?.assignment(key,selection.assignment.generation,signal)
    const requested=await sendContext(channel,"commands",job.requestJSON,actual.signal)
    if(requested.kind!=="settled"||requested.outcome?.kind!=="success")return {startId:id,phase:"start-intent-held",outcome:requested}
    const subject={assignmentId:key.id,executionGeneration:binding.key.generation.value,bindingJSON:contextJSON(binding)}
    let frame=await initialContext(subject,job.intentId)
    const envelope=parse(frame.envelopeJSON)
    if(frame.active){
      await initial.prepare(subject,job.intentId);await initial.release(envelope.nativeSessionId)
      return {startId:id,phase:"active-admission-restored",assignmentId:key.id,intentId:job.intentId,completionAsserted:false}
    }
    await this.admission?.assignment(key,selection.assignment.generation,signal)
    // Launch-readiness witness (protected, same-incarnation) precedes the original prompt dispatch.
    const launchWitness=await initial.prepareLaunch(subject,job.intentId)
    if(!launchWitness?.preparedJSON)nativeUnavailable()
    await initial.deliver(subject,job.intentId)
    const witness=await initial.witness(job.intentId)
    if(!witness?.heldJSON)await initial.awaitBoundary(envelope.nativeSessionId,actual.signal)
    frame=await initialContext(subject,job.intentId)
    let observed=await this.custody.read("initial-observe-command",id)
    if(observed===undefined){
      const a=parse(frame.assignmentJSON).payload,i=parse(frame.intentJSON)
      observed=contextJSON({formatVersion:3,projectId:this.projectId,requestKey:job.observeKey,operation:"observe_native_transition",payload:{
        assignmentId:key.id,expectedGeneration:a.generation,intentId:job.intentId,expectedIntentGeneration:i.payload.generation,outcome:"confirmed",
        observations:[{kind:"work",reference:binding}],bodies:[]}})
      await this.custody.retain("initial-observe-command",id,observed)
    }
    await this.admission?.assignment(key,selection.assignment.generation,signal)
    const result=await sendContext(channel,"commands",observed,actual.signal)
    if(result.kind!=="settled"||result.outcome?.kind!=="success")return {startId:id,phase:"active-observation-held",outcome:result}
    await initial.release(envelope.nativeSessionId)
    return {startId:id,phase:"active-admission-confirmed",assignmentId:key.id,intentId:job.intentId,completionAsserted:false}
  }
}
