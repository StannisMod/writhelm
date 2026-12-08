// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import type { OpenCodeClient } from "@opencode/client"
import type { SessionContext, SessionPrompt, SessionModelRequest } from "@opencode/plugin/promise/session"
import { NativeCredentialRegistry } from "./native-credentials.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { closedObject, nativeUnavailable, uuidPattern, type NativeSubject } from "./native-runtime-client.js"
import { reviewerToolAllowed, nativeEffortMatches, NativeContextPolicy } from "./native-context-policy.js"
import { primaryPermissionRules } from "./primary-policy.js"

const parse=(raw:string)=>exactJSON(raw,nativeUnavailable)
const same=(a:unknown,b:unknown)=>contextJSON(a)===contextJSON(b)
// Usage, money and UI timestamps are not execution authority.
const sessionAdmissionIdentity=(info:Awaited<ReturnType<OpenCodeClient["session"]["get"]>>)=>
  JSON.stringify({id:info.id,parentID:info.parentID,fork:info.fork,revert:info.revert,
    location:info.location,model:info.model,permissions:info.permissions})
// Pinned native 2.2.5 persists an omitted model variant as explicit default.
const sameModel=(a:any,b:any)=>a&&b&&same({...a,variant:a.variant??"default"},{...b,variant:b.variant??"default"})
const hash=(raw:string)=>createHash("sha256").update(raw).digest("hex")
/** Shared installation/runtime translation. Validation alone grants no execution admission. */
export function decodeNativeExecutionDeployment(profileJSON:string,deploymentJSON:string){
  const d=closedObject(parse(deploymentJSON),["formatVersion","profileKeyJSON","model","baseURL","routeID","effortOptionKey","nativeOptions"])
  const record=parse(profileJSON),p=record.payload
  if(record.family!=="profiles"||!p?.model)nativeUnavailable()
  const selected={providerID:p.model.providerId,id:p.model.modelId,...(p.model.variant===null?{}:{variant:p.model.variant})}
  if(typeof selected.providerID!=="string"||!selected.providerID||typeof selected.id!=="string"||!selected.id)nativeUnavailable()
  if(d.formatVersion?.value!=="1"||d.profileKeyJSON!==contextJSON(record.key)||!same(d.model,selected)||
    d.routeID!==p.route||!nativeEffortMatches(p.effort,d.effortOptionKey,d.nativeOptions)||
    !d.nativeOptions.maxTokens||BigInt(d.nativeOptions.maxTokens.value??d.nativeOptions.maxTokens)>BigInt(p.outputReserveTokens.value))nativeUnavailable()
  if(d.baseURL!==null){
    if(typeof d.baseURL!=="string")nativeUnavailable()
    const url=new URL(d.baseURL)
    if(url.username||url.password||url.search||url.hash||!['http:','https:'].includes(url.protocol)||
      url.protocol==='http:'&&!['127.0.0.1','[::1]'].includes(url.hostname))nativeUnavailable()
  }
  const options:Record<string,string|boolean|number>={}
  for(const [key,value]of Object.entries(d.nativeOptions)){
    if(/headers|credentials?|secrets?|api.?key|authorization/i.test(key))nativeUnavailable()
    if(typeof value==='string'||typeof value==='boolean')options[key]=value
    else {const raw=(value as any)?.value;if(typeof raw!=="string"||!/^(0|[1-9][0-9]*)$/.test(raw)||BigInt(raw)>2147483647n)nativeUnavailable();options[key]=Number(raw)}
  }
  if(typeof options.maxTokens!=="number"||options.maxTokens<1)nativeUnavailable()
  if(p.platform!=="linux"||!Array.isArray(p.permissions))nativeUnavailable()
  const actions:Record<string,string>={read:"read",glob:"glob",grep:"grep",shell:"shell",edit:"edit",write:"edit",patch:"edit",execute:"execute",
    question:"question",subagent:"subagent",external_directory:"external_directory"}
  const permissions:Array<{action:string;resource:string;effect:"allow"|"ask"|"deny"}>=[{action:"*",resource:"*",effect:"deny"}]
  for(const rule of p.permissions){
    if(typeof rule.tool!=="string"||!actions[rule.tool]||!["workspace","*"].includes(rule.scope)||!["allow","ask","deny"].includes(rule.action))
      throw new Error("qualified native permission translation is unavailable; no initial wake")
    permissions.push({action:actions[rule.tool]!,resource:"*",effect:rule.action})
  }
  return {d,p,selected,options,permissions}
}
/** The same final native policy is used for original release and isolated permission-engine probes.
 * This restricts native actions; it is not an OS sandbox or a qualification assertion. */
export function initialReleasePermissions(permissions:readonly Readonly<{action:string;resource:string;effect:"allow"|"ask"|"deny"}>[],template:string){
  const restricted=[...permissions,{action:"external_directory",resource:"*",effect:"deny" as const},{action:"subagent",resource:"*",effect:"deny" as const}]
  if(template==="reviewer-v1")for(const action of ["edit","shell","execute"])restricted.push({action,resource:"*",effect:"deny"})
  return restricted
}
type Original={raw:string;digest:string;packet:string;profileJSON:string;deploymentJSON:string;epoch:string}
type Gate={original:Original;envelope:any;closed:boolean}
type Native=Pick<OpenCodeClient,"session">&Partial<Pick<OpenCodeClient,"config"|"model"|"agent">>

/** Distinct initial NORMAL prompt protocol. It never fabricates a continuation or treats an inbox
 * match/ack/native idle as completed work. Canonical ACTIVE plus completed passive preparation opens
 * admission; every later use still checks current bindings/mandatory packet/service policy. */
export class NativeInitialAdapter {
  private readonly gates=new Map<string,Gate>()
  private closed=false
  private registered=false
  private readonly registrations:Array<{dispose():Promise<void>}>=[]
  private readonly stageContexts=new Map<string,string>()
  private staged(gate:Gate){
    return parse(gate.original.packet).some((entry:any)=>typeof entry.key==="string"&&entry.key.startsWith("writhelm-task-stage-"))
  }
  constructor(private readonly ctx:Plugin.Context,private readonly native:Native,private readonly registry:NativeCredentialRegistry,
    private readonly custody:LinuxNativeCustody,private readonly deployment:LinuxNativeCustody,private readonly controllerSessionID:string,
    private readonly connected:(sessionID:string)=>boolean=()=>false,
    private readonly auxiliary?:(event:SessionModelRequest)=>Promise<void>,
    private readonly contextPolicy?:(sessionID:string,profileRecordJSON:string)=>Promise<void>,
    private readonly cooperativeResume?:(sessionID:string,bindingJSON:string)=>Promise<boolean>,
    private readonly continuedPacket?:(sessionID:string,bindingJSON:string)=>Promise<boolean>,
    private readonly launchAdmission?:(assignment:unknown)=>Promise<void>){}
  managed(sessionID:string){return this.gates.has(sessionID)}
  /** Local restoration cursor only; callers still enter current admission. */
  released(sessionID:string){return !this.closed&&this.gates.get(sessionID)?.closed===false}
  /** Same-incarnation plugin reload only. Rebuild closed local gates from protected ORIGINAL
   * records, then re-enter the existing canonical ACTIVE release protocol. Never dispatch a prompt
   * or infer a new host incarnation/adoption from retained metadata, native idle or inbox presence. */
  async restore(onlySessionID?:string,strict=false):Promise<ReadonlyArray<Readonly<{sessionID:string;intentId:string;phase:"active-admission-restored"|"initial-held"}>>> {
    if(this.closed)nativeUnavailable()
    const restored:Array<{sessionID:string;intentId:string;phase:"active-admission-restored"|"initial-held"}>=[]
    const originals=await this.custody.scan("initial-original")
    if(originals.length>256)nativeUnavailable()
    const sessions=new Set<string>()
    for(const row of originals){
      const original=closedObject(parse(row.raw),["raw","digest","packet","profileJSON","deploymentJSON","epoch"]),e=parse(original.raw)
       if(!uuidPattern.test(e.intentId)||row.keyDigest!==hash(e.intentId)||hash(original.raw)!==original.digest||
         typeof e.nativeSessionId!=="string"||sessions.has(e.nativeSessionId))nativeUnavailable()
       sessions.add(e.nativeSessionId)
       if(onlySessionID!==undefined&&e.nativeSessionId!==onlySessionID)continue
      // Validate the immutable original/held witness even when the current receiver cannot be
      // adopted. Malformed protected records are corruption, never a reason to forget a session.
      await this.witness(e.intentId)
      const binding=await this.registry.inspect(e.nativeSessionId)
      let phase:"active-admission-restored"|"initial-held"="initial-held"
      if(binding?.scope==="assignment"&&binding.assignmentId===e.assignmentId&&binding.executionGeneration===e.executionGeneration&&
        binding.bindingJSON===contextJSON(e.binding)){
        try{
          const gate=await this.prepare({assignmentId:e.assignmentId,executionGeneration:e.executionGeneration,bindingJSON:binding.bindingJSON},e.intentId)
          if((await this.frame(gate)).active){await this.release(e.nativeSessionId);phase="active-admission-restored"}
        }catch(error){
          if(strict)throw error
          // Current revocation, source/profile change, pending/unknown outcome or missing held
          // boundary keeps this receiver held. It cannot disable independent primary planning.
        }
      }
      restored.push(Object.freeze({sessionID:e.nativeSessionId,intentId:e.intentId,phase}))
    }
    return Object.freeze(restored)
  }
  private applies(sessionID:string){return this.managed(sessionID)&&!this.connected(sessionID)}
  private async frame(gate:Gate){
    const e=gate.envelope
    if(this.closed||this.gates.get(e.nativeSessionId)!==gate)nativeUnavailable()
    const frame=await this.registry.initialContext(this.controllerSessionID,{assignmentId:e.assignmentId,executionGeneration:e.executionGeneration,
      bindingJSON:contextJSON(e.binding)},e.intentId)
    if(this.closed||this.gates.get(e.nativeSessionId)!==gate||frame.envelopeJSON!==gate.original.raw||frame.envelopeDigest!==gate.original.digest||frame.packetJSON!==gate.original.packet||
       !same(parse(frame.profileJSON),parse(gate.original.profileJSON)))nativeUnavailable()
    const assignment=parse(frame.assignmentJSON)
    await this.launchAdmission?.({key:assignment.key,generation:assignment.payload.generation})
    return frame
  }
  private async packet(gate:Gate){
    const current=(await this.ctx.session.instructions.entry.list({sessionID:gate.envelope.nativeSessionId})).filter(p=>p.key.startsWith("writhelm-"))
      .map(p=>({key:p.key,value:p.value})).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
    return contextJSON(current)===gate.original.packet
  }
  private model(gate:Gate){
    return this.deploymentModel(gate.original.profileJSON,gate.original.deploymentJSON)
  }
  private deploymentModel(profileJSON:string,deploymentJSON:string){
    return decodeNativeExecutionDeployment(profileJSON,deploymentJSON)
  }
  private matches(message:any,gate:Gate,inbox=false){
    const e=gate.envelope
    if(!message||message.id!==e.messageId||message.type!=="user"||
      inbox&&message.sessionID!==e.nativeSessionId||!inbox&&message.sessionID!==undefined&&message.sessionID!==e.nativeSessionId)return false
    const body=inbox?message.payload:message
    return body?.text===e.text&&same(body.metadata,e.metadata)&&![body.files,body.agents,body.skills].some(v=>v?.length)
  }
  private checkPrompt(event:SessionPrompt,gate:Gate){
    const e=gate.envelope
    if(event.messageID!==e.messageId||event.prompt.text!==e.text||!same(event.metadata,e.metadata)||event.delivery!=="queue"||
      [event.prompt.files,event.prompt.agents,event.prompt.skills].some(v=>v?.length))nativeUnavailable()
  }
  async register(){
    if(this.closed||this.registered||this.registrations.length||process.platform!=="linux"||!["2.2.5","2.4.2"].includes(this.ctx.app.version))nativeUnavailable()
    this.registrations.push(await this.ctx.session.hook("prompt",async event=>{
      if(!this.applies(event.sessionID))return
      await this.admitPrompt(event)
    }))
    this.registrations.push(await this.ctx.session.hook("context",async event=>{if(this.applies(event.sessionID))await this.admitContext(event.sessionID,event)}))
    this.registrations.push(await this.ctx.tool.hook("execute.before",async event=>{if(this.applies(event.sessionID))await this.admitTool(event.sessionID,event.tool)}))
    this.registrations.push(await this.ctx.session.hook("model.request",async event=>{
      if(!this.applies(event.sessionID))return
      await this.admitModel(event)
    }))
    this.registered=true
  }
  /** Read-only service capture: no current-policy RPC, permission mutation, prompt or model call.
    * Same-binding cooperative resume additionally needs the connected adapter's original pause
    * witness. The service independently checks the exact checkpoint/continuation at this boundary. */
  async admission(requestJSON:string){
    if(this.closed||!this.registered)nativeUnavailable()
    const r=closedObject(parse(requestJSON),["subject","sessionID","profileJSON","purpose","epoch"])
    if(!["start","resume","bound-access","access","retention"].includes(r.purpose)||typeof r.profileJSON!=="string"||typeof r.sessionID!=="string")nativeUnavailable()
    const subject=closedObject(r.subject,["assignmentId","executionGeneration","bindingJSON"])
    if(r.purpose==="resume"&&await this.cooperativeResume?.(r.sessionID,subject.bindingJSON)!==true)nativeUnavailable()
    if(typeof subject.executionGeneration!=="string"||!/^(0|[1-9][0-9]*)$/.test(subject.executionGeneration)||
      BigInt(subject.executionGeneration)>9223372036854775807n)nativeUnavailable()
    const receiver=await this.registry.retainedBinding(r.sessionID)
    if(receiver?.scope!=="assignment"||receiver.assignmentId!==subject.assignmentId||
      receiver.executionGeneration!==subject.executionGeneration||receiver.bindingJSON!==subject.bindingJSON)nativeUnavailable()
    const deployment=await this.deployment.read("execution-profile",contextJSON(parse(r.profileJSON).key))
    if(deployment===undefined)nativeUnavailable()
    const profile=this.deploymentModel(r.profileJSON,deployment)
    const info=await this.native.session.get({sessionID:r.sessionID})
    if(info.id!==r.sessionID||info.parentID||info.fork||info.revert||info.location.directory!==receiver.workRoot||
      !sameModel(info.model,profile.selected))nativeUnavailable()
    const denyAll=[{action:"*",resource:"*",effect:"deny"}]
    let original:Original|undefined
    const originals=await this.custody.scan("initial-original")
    if(originals.length>256)nativeUnavailable()
    for(const row of originals){
      const value=parse(row.raw) as Original,e=parse(value.raw)
      if(e.nativeSessionId!==r.sessionID)continue
      if(original||value.profileJSON!==r.profileJSON||value.deploymentJSON!==deployment||
        contextJSON(e.binding)!==subject.bindingJSON||e.assignmentId!==subject.assignmentId||e.executionGeneration!==subject.executionGeneration)nativeUnavailable()
      const witness=await this.witness(e.intentId)
       if(!witness||(!witness.heldJSON&&!witness.preparedJSON&&r.purpose!=="bound-access"))nativeUnavailable()
      original=value
    }
    if(r.purpose==="bound-access"&&original!==undefined){
      // An original initial call is still held behind native deny-all and registered hooks.
      // This read grants neither ACTIVE nor permission to repeat its pending/unknown dispatch.
      if(!same(info.permissions,denyAll)||await this.custody.read("initial-release",parse(original.raw).intentId)!==undefined)nativeUnavailable()
    }else if(r.purpose==="start"||original===undefined){
      if(!["start","bound-access"].includes(r.purpose)||!same(info.permissions,denyAll)||info.cost!==0)nativeUnavailable()
      const [context,inbox]=await Promise.all([this.native.session.context({sessionID:r.sessionID}),this.native.session.inbox.list({sessionID:r.sessionID})])
      if(context.length||inbox.length)nativeUnavailable()
    }else {
      // Canonical binding is opaque here; the immutable original packet carries the actual role.
      const entries=parse(original.packet)
      const bindings=entries.filter((v:any)=>v.key.startsWith("writhelm-record-")).map((v:any)=>parse(v.value)).filter((v:any)=>v.family==="assignment-bindings"&&
        v.key?.assignmentId===subject.assignmentId)
      const entry=bindings.length===1?bindings[0]:undefined
      // Use the service-rendered assignment entry, never a caller's role assertion.
      if(!entry)nativeUnavailable()
      const template=entry.payload?.intendedExecution?.template
      if(!["executor-v1","reviewer-v1"].includes(template))nativeUnavailable()
      const permissions=initialReleasePermissions(profile.permissions,template)
      const firstRelease=await this.custody.read("initial-release",parse(original.raw).intentId)===undefined
      const releasing=await this.custody.read("initial-dispatch",parse(original.raw).intentId)===undefined
      // A retained release intent precedes the actual permission update. It is
      // not evidence that the target permissions already exist. Allow canonical
      // access recapture before dispatch (including a sibling plugin observer).
      // Actual execution still needs its local gate open; release() still
      // refuses to repeat an unknown update and tools/retention remain held.
      if(!same(info.permissions,permissions)&&!(r.purpose==="access"&&(firstRelease||releasing)&&same(info.permissions,denyAll)))nativeUnavailable()
      const installed=await this.ctx.session.instructions.entry.list({sessionID:r.sessionID})
      if(!entries.every((v:any)=>installed.some(p=>p.key===v.key&&p.value===v.value))&&
        await this.continuedPacket?.(r.sessionID,subject.bindingJSON)!==true)nativeUnavailable()
    }
    const after=await this.native.session.get({sessionID:r.sessionID})
    if(r.purpose==="resume"&&await this.cooperativeResume?.(r.sessionID,subject.bindingJSON)!==true)nativeUnavailable()
    // Native SDK money/usage metadata is not canonical domain Int64 data.
    // Compare the observed DTO bytes without rewriting its floating fields.
    if(this.closed||sessionAdmissionIdentity(after)!==sessionAdmissionIdentity(info)||await this.deployment.read("execution-profile",contextJSON(parse(r.profileJSON).key))!==deployment)nativeUnavailable()
    return {requestDigest:hash(requestJSON),epoch:r.epoch}
  }
  /** Read-only controller phase observation under the service's current authority
   * snapshot. Never calls back into service policy, changes native state or wakes
   * a model. The current controller profile is supplied by the authenticated peer. */
  async controllerAdmission(requestJSON:string){
    const r=closedObject(parse(requestJSON),["sessionID","profileJSON","epoch"])
    if(this.closed||r.sessionID!==this.controllerSessionID||typeof r.profileJSON!=="string"||
      typeof r.epoch!=="string"||!/^[0-9a-f]{64}$/.test(r.epoch)||
      !this.registry.bound(r.sessionID)||this.registry.scopeKind(r.sessionID)!=="controller")nativeUnavailable()
    const receiver=this.registry.boundRecord(r.sessionID)
    if(receiver?.scope!=="controller"||receiver.sessionID!==this.controllerSessionID||receiver.epoch!==r.epoch)nativeUnavailable()
    const key=contextJSON(parse(r.profileJSON).key)
    const deployment=await this.deployment.read("execution-profile",key)
    if(deployment===undefined)nativeUnavailable()
    const model=this.deploymentModel(r.profileJSON,deployment)
    const selected=async(info:Awaited<ReturnType<OpenCodeClient["session"]["get"]>>)=>{
      if(info.model)return sameModel(info.model,model.selected)
      const models=this.native.model
      if(!models)return false
      const location={directory:receiver.workRoot}
      // Primary-agent selection does not change the session's selected model.
      // Use the same native default lookup as project preparation.
      const fallback=(await models.default({location})).data
      return !!fallback&&sameModel({providerID:fallback.providerID,id:fallback.id},model.selected)
    }
    const before=await this.native.session.get({sessionID:r.sessionID})
    if(before.id!==r.sessionID||before.parentID||before.fork||before.revert||before.location.directory!==receiver.workRoot||
      !await selected(before)||
      !same(before.permissions?.slice(-primaryPermissionRules.length),primaryPermissionRules))nativeUnavailable()
    const config=this.native.config
    if(!config)nativeUnavailable()
    await new NativeContextPolicy({session:this.native.session,config},this.deployment).check(r.sessionID,receiver.workRoot,r.profileJSON)
    // Native lifecycle is owned by the harness. Exact source-cut coverage and
    // pending-input preservation are checked by the context source adapter,
    // not by requiring every historical tool to have a terminal status here.
    const after=await this.native.session.get({sessionID:r.sessionID})
    if(this.closed||sessionAdmissionIdentity(before)!==sessionAdmissionIdentity(after)||!await selected(after)||
      await this.deployment.read("execution-profile",key)!==deployment)nativeUnavailable()
    return {requestDigest:hash(requestJSON),epoch:r.epoch}
  }
  async admitPrompt(event:SessionPrompt){
     const gate=this.gates.get(event.sessionID);if(!gate||this.closed)nativeUnavailable()
     if(event.messageID===gate.envelope.messageId)this.checkPrompt(event,gate)
     else {
       // Exact envelope matching belongs to the initial dispatch, not every
       // subsequent native user input. Do not allow a follow-up to replace launch.
       const dispatched=await this.custody.read("initial-dispatch",gate.envelope.intentId)
       if(dispatched!==contextJSON({digest:gate.original.digest,messageId:gate.envelope.messageId}))nativeUnavailable()
     }
     if(gate.closed||!(await this.frame(gate)).active||!await this.packet(gate)||
       this.closed||this.gates.get(event.sessionID)!==gate||gate.closed)nativeUnavailable()
  }
  async prepare(subject:NativeSubject,intentId:string){
    if(this.closed||!uuidPattern.test(intentId)||typeof subject.executionGeneration!=="string"||!/^(0|[1-9][0-9]*)$/.test(subject.executionGeneration)||
      BigInt(subject.executionGeneration)>9223372036854775807n)nativeUnavailable()
    const frame=await this.registry.initialContext(this.controllerSessionID,subject,intentId)
    if(this.closed)nativeUnavailable()
    if(typeof frame.envelopeJSON!=="string"||hash(frame.envelopeJSON)!==frame.envelopeDigest)nativeUnavailable()
    const e=parse(frame.envelopeJSON)
    if(e.kind!=="initial-start"||e.intentId!==intentId||e.assignmentId!==subject.assignmentId||e.executionGeneration!==subject.executionGeneration||
      contextJSON(e.binding)!==subject.bindingJSON||e.delivery!=="queue"||e.resume!==true)nativeUnavailable()
    const receiver=await this.registry.inspect(e.nativeSessionId)
    if(receiver?.scope!=="assignment"||receiver.assignmentId!==subject.assignmentId||receiver.bindingJSON!==subject.bindingJSON)nativeUnavailable()
    const key=contextJSON(parse(frame.profileJSON).key)
    const execution=await this.deployment.read("execution-profile",key)
    if(execution===undefined)throw new Error("qualified execution profile is unavailable; no initial model wake")
    const original:Original={raw:frame.envelopeJSON,digest:frame.envelopeDigest,packet:frame.packetJSON,profileJSON:frame.profileJSON,deploymentJSON:execution,epoch:receiver.epoch}
    const serialized=contextJSON(original)
    const retained=await this.custody.read("initial-original",intentId)
    if(retained===undefined&&!frame.dispatch)nativeUnavailable()
    if(retained!==undefined&&retained!==serialized)nativeUnavailable()
    let gate=this.gates.get(e.nativeSessionId)
    if(gate){if(gate.original.digest!==original.digest)nativeUnavailable()}
    else {
      if(this.gates.size>=256)nativeUnavailable()
      gate={original,envelope:e,closed:true};this.gates.set(e.nativeSessionId,gate)
    }
    const profile=this.model(gate)
    await this.contextPolicy?.(e.nativeSessionId,gate.original.profileJSON)
    const info=await this.native.session.get({sessionID:e.nativeSessionId})
    if(info.id!==e.nativeSessionId||info.parentID||info.fork||info.revert||info.location.directory!==receiver.workRoot||
      !sameModel(info.model,profile.selected))nativeUnavailable()
    if(retained===undefined){
      const [context,inbox]=await Promise.all([this.native.session.context({sessionID:e.nativeSessionId}),this.native.session.inbox.list({sessionID:e.nativeSessionId})])
      if(context.length||inbox.length||info.cost!==0||!same(info.permissions,[{action:"*",resource:"*",effect:"deny"}]))nativeUnavailable()
      await this.custody.retain("initial-original",intentId,serialized)
    }
    const entries=parse(original.packet)
    if(!Array.isArray(entries)||!entries.length||entries.length>256)nativeUnavailable()
    const old=await this.ctx.session.instructions.entry.list({sessionID:e.nativeSessionId})
    if(old.filter(p=>p.key.startsWith("writhelm-")).some(p=>!entries.some(v=>v.key===p.key&&v.value===p.value)))nativeUnavailable()
    for(const entry of entries){
      if(old.some(p=>p.key===entry.key&&p.value===entry.value))continue
      const current=await this.frame(gate)
      if(!current.dispatch&&!current.active)nativeUnavailable()
      await this.ctx.session.instructions.entry.put({sessionID:e.nativeSessionId,key:entry.key,value:entry.value})
    }
    if(!await this.packet(gate))nativeUnavailable()
    return gate
  }
  /** No inbox admission or native request while preparing. The service may
   * confirm launch readiness from this protected, same-incarnation witness. */
  async prepareLaunch(subject:NativeSubject,intentId:string){
    const gate=await this.prepare(subject,intentId),e=gate.envelope
    const value=contextJSON({digest:gate.original.digest,messageId:e.messageId,sessionID:e.nativeSessionId,
      packetDigest:hash(gate.original.packet),profileDigest:hash(gate.original.profileJSON),epoch:gate.original.epoch})
    const previous=await this.custody.read("initial-prepared",intentId)
    if(previous!==undefined){if(previous!==value)nativeUnavailable();return this.witness(intentId)}
    if(await this.custody.read("initial-dispatch",intentId)!==undefined)nativeUnavailable()
    const before=await this.native.session.get({sessionID:e.nativeSessionId})
    const [context,inbox]=await Promise.all([this.native.session.context({sessionID:e.nativeSessionId}),
      this.native.session.inbox.list({sessionID:e.nativeSessionId})])
    if(context.length||inbox.length||before.cost!==0||
      !same(before.permissions,[{action:"*",resource:"*",effect:"deny"}]))nativeUnavailable()
    if(!await this.packet(gate)||!(await this.frame(gate)).dispatch||
       sessionAdmissionIdentity(before)!==sessionAdmissionIdentity(await this.native.session.get({sessionID:e.nativeSessionId})))nativeUnavailable()
    await this.custody.retain("initial-prepared",intentId,value)
    return this.witness(intentId)
  }
  async deliver(subject:NativeSubject,intentId:string){
    const gate=await this.prepare(subject,intentId),e=gate.envelope
    const dispatch=contextJSON({digest:gate.original.digest,messageId:e.messageId})
    const previous=await this.custody.read("initial-dispatch",intentId)
    if(previous!==undefined){if(previous!==dispatch)nativeUnavailable();return this.witness(intentId)}
    if(gate.closed||!(await this.frame(gate)).active||!(await this.witness(intentId))?.preparedJSON)nativeUnavailable()
    const info=await this.native.session.get({sessionID:e.nativeSessionId})
    const template=parse((await this.frame(gate)).assignmentJSON).payload.intendedExecution.template
    if(!same(info.permissions,initialReleasePermissions(this.model(gate).permissions,template)))nativeUnavailable()
    if(!await this.custody.retain("initial-dispatch",intentId,dispatch))return this.witness(intentId)
    if(!(await this.frame(gate)).active||this.closed||this.gates.get(e.nativeSessionId)!==gate||gate.closed)nativeUnavailable()
    try{
      const output=await this.ctx.session.prompt({sessionID:e.nativeSessionId,id:e.messageId,text:e.text,metadata:e.metadata,delivery:"queue",resume:true})
      if(!this.matches(output,gate,true))throw new Error("conflicting original initial prompt reply")
      await this.custody.retain("initial-returned",intentId,contextJSON({digest:gate.original.digest,messageId:e.messageId}))
    }catch{
      await this.custody.retain("initial-unknown",intentId,contextJSON({digest:gate.original.digest,messageId:e.messageId}))
    }
    return this.witness(intentId)
  }
  async admitContext(sessionID:string,event?:SessionContext){
    const gate=this.gates.get(sessionID);if(!gate||this.closed)nativeUnavailable()
    if(gate.closed)throw new Error("Native request before completed launch preparation is forbidden")
    if(event)await this.configure(event)
    if(!await this.packet(gate))nativeUnavailable()
    await this.admitTool(sessionID)
  }
  async configure(event:SessionContext){
    const sessionID=event.sessionID,gate=this.gates.get(sessionID);if(!gate||this.closed)nativeUnavailable()
    const {selected,options}=this.model(gate)
    await this.contextPolicy?.(sessionID,gate.original.profileJSON)
      if(!sameModel(event.model,selected))nativeUnavailable()
      for(const key of Object.keys(event.options))delete event.options[key]
      Object.assign(event.options,options)
      // The reviewer receives a read/report surface, not assessed-code mutation or nested agents.
      const binding=await this.registry.inspect(sessionID)
      if(binding?.scope!=="assignment")nativeUnavailable()
       const frame=await this.frame(gate),a=parse(frame.assignmentJSON).payload
       if(this.staged(gate)){
         const current=await this.registry.stageContext(sessionID)
         if(typeof current.stageJSON!=="string")nativeUnavailable()
         const stage=parse(current.stageJSON)
         event.system.push({type:"text",text:"Current canonical task stage (producer self-check is not acceptance): "+current.stageJSON})
         if(stage.currentStage===null)event.system.push({type:"text",text:"All task stages have boundary records. Do not begin another coding stage; prepare the exact final result and independent review handoff."})
         this.stageContexts.set(sessionID,hash(current.stageJSON))
       }
      if(a.intendedExecution.template==="reviewer-v1")for(const name of Object.keys(event.tools))
         if(!reviewerToolAllowed(name))delete event.tools[name]
  }
  async admitModel(event:SessionModelRequest){
    const gate=this.gates.get(event.sessionID);if(!gate||this.closed)nativeUnavailable()
    if(event.kind!=="primary"){
      if(!this.auxiliary)nativeUnavailable()
      await this.auxiliary(event)
      return
    }
    const {d,selected}=this.model(gate)
    if(event.kind!=="primary"||!sameModel(event.model,selected)||(event.baseURL??null)!==d.baseURL)nativeUnavailable()
    await this.contextPolicy?.(event.sessionID,gate.original.profileJSON)
    await this.admitTool(event.sessionID)
  }
  async admitTool(sessionID:string,toolName?:string){
    const gate=this.gates.get(sessionID)
    if(!gate||this.closed||gate.closed)nativeUnavailable()
    const complete=await this.packet(gate),frame=await this.frame(gate)
    if(this.gates.get(sessionID)!==gate||this.closed||gate.closed||!complete||!frame.active)nativeUnavailable()
    if(this.staged(gate)){
      const current=await this.registry.stageContext(sessionID)
      if(typeof current.stageJSON!=="string"||this.stageContexts.get(sessionID)!==hash(current.stageJSON))nativeUnavailable()
    }
    if(toolName!==undefined&&parse(frame.assignmentJSON).payload.intendedExecution.template==="reviewer-v1"&&!reviewerToolAllowed(toolName))nativeUnavailable()
  }
  /** Immutable original witness only: safe under the service monitor/HTTP admission. */
  async witness(intentId:string){
    if(!uuidPattern.test(intentId))nativeUnavailable()
    const raw=await this.custody.read("initial-original",intentId)
    if(raw===undefined)return null
    const original=closedObject(parse(raw),["raw","digest","packet","profileJSON","deploymentJSON","epoch"])
    const envelope=parse(original.raw)
    if(hash(original.raw)!==original.digest||envelope.intentId!==intentId||!/^[0-9a-f]{64}$/.test(original.epoch))nativeUnavailable()
    const held=await this.custody.read("initial-held",intentId)
    if(held!==undefined){
      const h=closedObject(parse(held),["digest","messageId","sessionID"])
      if(h.digest!==original.digest||h.messageId!==envelope.messageId||h.sessionID!==envelope.nativeSessionId)nativeUnavailable()
    }
    const prepared=await this.custody.read("initial-prepared",intentId)
    if(prepared!==undefined){
      const p=closedObject(parse(prepared),["digest","messageId","sessionID","packetDigest","profileDigest","epoch"])
      if(p.digest!==original.digest||p.messageId!==envelope.messageId||p.sessionID!==envelope.nativeSessionId||
        p.packetDigest!==hash(original.packet)||p.profileDigest!==hash(original.profileJSON)||p.epoch!==original.epoch)nativeUnavailable()
    }
    return {formatVersion:prepared===undefined?1:2,envelopeJSON:original.raw,envelopeDigest:original.digest,packetDigest:hash(original.packet),epoch:original.epoch,
      heldJSON:held??null,...(prepared===undefined?{}:{preparedJSON:prepared})}
  }
  async release(sessionID:string){
    const gate=this.gates.get(sessionID);if(!gate||this.closed)nativeUnavailable()
    gate.closed=true // invalidates in-flight admissions while original permission release reconciles
    const frame=await this.frame(gate)
    const witness=await this.witness(gate.envelope.intentId)
    if(!frame.active||!await this.packet(gate)||!witness?.preparedJSON)nativeUnavailable()
    const a=parse(frame.assignmentJSON).payload
    const permissions=initialReleasePermissions(this.model(gate).permissions,a.intendedExecution.template)
    const expected=contextJSON({formatVersion:1,sessionID,digest:gate.original.digest,permissionsJSON:contextJSON(permissions)})
    const previous=await this.custody.read("initial-release",gate.envelope.intentId)
    if(previous!==undefined&&previous!==expected)nativeUnavailable()
    const info=await this.native.session.get({sessionID})
    if(info.id!==sessionID)nativeUnavailable()
    if(!same(info.permissions,permissions)){
      // Only a FIRST original transition from the exact passive deny surface may write. A later
      // deny/ask change can be an owner restriction; never erase it just because canonical ACTIVE
      // still permits work. Unknown/lost outcomes reconcile the target, not another update.
      if(previous!==undefined||!same(info.permissions,[{action:"*",resource:"*",effect:"deny"}]))nativeUnavailable()
      if(!await this.custody.retain("initial-release",gate.envelope.intentId,expected))nativeUnavailable()
      if(!(await this.frame(gate)).active)nativeUnavailable()
      const before=await this.native.session.get({sessionID})
      if(this.closed||this.gates.get(sessionID)!==gate||before.id!==sessionID||!same(before.permissions,info.permissions))nativeUnavailable()
      await this.ctx.session.update({sessionID,permissions})
    }else if(previous===undefined){
      // Upgrade/reconciliation of an already exact native target grants no new permission and
      // does not post an update. Retain its original selector for future changed-target detection.
      await this.custody.retain("initial-release",gate.envelope.intentId,expected)
    }
    const actual=await this.native.session.get({sessionID})
    if(actual.id!==sessionID||!same(actual.permissions,permissions))nativeUnavailable()
    if(!(await this.frame(gate)).active||this.closed||this.gates.get(sessionID)!==gate)nativeUnavailable()
    gate.closed=false
  }
  async close(){if(this.closed)return;this.closed=true;for(const gate of this.gates.values()){
    gate.closed=true
  }for(const registration of this.registrations.splice(0).reverse())await registration.dispose()}
}
