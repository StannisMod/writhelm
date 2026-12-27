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
import { validateExecutionBaseURL } from "./execution-base-url.js"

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
    !d.nativeOptions.maxTokens||BigInt(d.nativeOptions.maxTokens.value??d.nativeOptions.maxTokens)>BigInt(p.outputReserveTokens.value))
    throw new Error("NATIVE_EXECUTION_PROFILE_MISMATCH: execution deployment model/route/effort/nativeOptions do not match the canonical profile and outputReserveTokens. No execution profile provisioned.")
  validateExecutionBaseURL(d.baseURL)
  const options:Record<string,string|boolean|number>={}
  for(const [key,value]of Object.entries(d.nativeOptions)){
    if(/headers|credentials?|secrets?|api.?key|authorization/i.test(key))nativeUnavailable()
    if(typeof value==='string'||typeof value==='boolean')options[key]=value
    else {const raw=(value as any)?.value;if(typeof raw!=="string"||!/^(0|[1-9][0-9]*)$/.test(raw)||BigInt(raw)>2147483647n)nativeUnavailable();options[key]=Number(raw)}
  }
  if(typeof options.maxTokens!=="number"||options.maxTokens<1)nativeUnavailable()
  const permissions=nativeProfilePermissions(p)
  return {d,p,selected,options,permissions}
}
/** Shared translation of a canonical execution profile's permission rules into native rules.
 * Used by the deployment decode (verification) and by create-time receiver permission
 * definition, so both paths compute the identical set from the identical profile payload.
 * Validation is never weakened: an untranslatable rule refuses rather than degrades. */
export function nativeProfilePermissions(p:unknown):ReadonlyArray<Readonly<{action:string;resource:string;effect:"allow"|"ask"|"deny"}>>{
  const payload=p as {platform?:unknown;permissions?:unknown}|undefined
  if(payload?.platform!=="linux"||!Array.isArray(payload.permissions))nativeUnavailable()
  const actions:Record<string,string>={read:"read",glob:"glob",grep:"grep",shell:"shell",edit:"edit",write:"edit",patch:"edit",execute:"execute",
    question:"question",subagent:"subagent",external_directory:"external_directory"}
  const permissions:Array<{action:string;resource:string;effect:"allow"|"ask"|"deny"}>=[{action:"*",resource:"*",effect:"deny"}]
  for(const rule of payload.permissions){
    if(typeof rule.tool!=="string"||!actions[rule.tool]||!["workspace","*"].includes(rule.scope)||!["allow","ask","deny"].includes(rule.action))
      throw new Error("qualified native permission translation is unavailable; no initial wake")
    permissions.push({action:actions[rule.tool]!,resource:"*",effect:rule.action})
  }
  return permissions
}
/** The exact permission set a receiver session is CREATED with (session permission invariant:
 * determined before start, never mutated after). Canonical work tools are included from the
 * start for every receiver, so no post-start widening is ever needed. */
export function receiverCreatePermissions(profilePayload:unknown,template:string){
  return initialReleasePermissions(nativeProfilePermissions(profilePayload),template,true)
}
/** The same final native policy is used for original release and isolated permission-engine probes.
 * This restricts native actions; it is not an OS sandbox or a qualification assertion. */
export function initialReleasePermissions(permissions:readonly Readonly<{action:string;resource:string;effect:"allow"|"ask"|"deny"}>[],template:string,canonicalWorkTools=false){
  const restricted=[...permissions,...(canonicalWorkTools?
    ["writhelm_work_contract","writhelm_work_read","writhelm_work_command","writhelm_schema"].map(action=>
      ({action,resource:"*",effect:"allow" as const})):[]),
    {action:"external_directory",resource:"*",effect:"deny" as const},{action:"subagent",resource:"*",effect:"deny" as const}]
  if(template==="reviewer-v1")for(const action of ["edit","shell","execute"])restricted.push({action,resource:"*",effect:"deny"})
  return restricted
}
type Original={raw:string;digest:string;packet:string;profileJSON:string;deploymentJSON:string;epoch:string}
type Gate={original:Original;envelope:any;closed:boolean;wait:Promise<void>;resolve:()=>void;reject:(e:Error)=>void;
  held:Promise<void>;heldResolve:()=>void;heldReject:(e:Error)=>void;arming?:Promise<void>}
type Native=Pick<OpenCodeClient,"session">&Partial<Pick<OpenCodeClient,"config"|"model"|"agent">>

/** Distinct initial NORMAL prompt protocol. It never fabricates a continuation or treats an inbox
 * match/ack/native idle as completed work. Canonical ACTIVE plus the observed held boundary opens
 * admission; every later use still checks current bindings/mandatory packet/service policy. */
export class NativeInitialAdapter {
  private readonly gates=new Map<string,Gate>()
  private closed=false
  private registered=false
  /** Merge seam (import-docs single-shot idempotence x I3 split-host per-location targets):
   * each distinct plugin location context registers this adapter's hooks exactly once; a
   * repeat registration on the SAME target is still refused (feature's hardening), while a
   * different location target of the same split host registers its own hook set (main's
   * I3 contract). Admission/dispose stay adapter-wide. */
  private readonly registeredTargets=new Set<Plugin.Context>()
  private readonly registrations:Array<{dispose():Promise<void>}>=[]
  private readonly stageContexts=new Map<string,string>()
  constructor(private readonly ctx:Plugin.Context,private readonly native:Native,private readonly registry:NativeCredentialRegistry,
    private readonly custody:LinuxNativeCustody,private readonly deployment:LinuxNativeCustody,private readonly controllerSessionID:string,
    private readonly connected:(sessionID:string)=>boolean=()=>false,
    private readonly auxiliary?:(event:SessionModelRequest)=>Promise<void>,
    private readonly contextPolicy?:(sessionID:string,profileRecordJSON:string)=>Promise<void>,
    private readonly cooperativeResume?:(sessionID:string,bindingJSON:string)=>Promise<boolean>,
    private readonly continuedPacket?:(sessionID:string,bindingJSON:string)=>Promise<boolean>,
    private readonly launchAdmission?:(assignment:unknown)=>Promise<void>,
    private readonly reconcileHeld?:(sessionID:string)=>Promise<void>,
    private readonly armBeforeDispatch=false,
    private readonly assignedReceiver=false){}
  /** On a split host the controller issues the canonical start and calls the private host port.
   * The receiver observes only its own exact pending intent; it gets no manager/dispatch grant.
   * ACTIVE is still independently required before model/tool execution. */
  private dispatchable(frame:any){
    if(!this.assignedReceiver)return frame.dispatch===true
    const a=parse(frame.assignmentJSON),i=parse(frame.intentJSON),e=parse(frame.envelopeJSON)
    return a.payload?.state==="bound"&&a.payload?.currentIntent?.id===e.intentId&&
      i.key?.id===e.intentId&&i.payload?.operation==="start"&&i.payload?.outcome==="pending"&&
      i.payload?.assignment?.assignmentId===e.assignmentId&&
      contextJSON(a.payload?.binding)===contextJSON(e.binding)
  }
  private async protocol(original:Original,intentId:string){
    const raw=await this.custody.read("initial-protocol",intentId)
    if(raw===undefined)return undefined // historical operations never silently change protocol
    const value=closedObject(parse(raw),["formatVersion","digest","packetDigest","epoch"])
    if(value.formatVersion?.value!=="2"||value.digest!==original.digest||value.packetDigest!==hash(original.packet)||
      value.epoch!==original.epoch)nativeUnavailable()
    return raw
  }
  private armingTarget(gate:Gate){
    return contextJSON({formatVersion:2,digest:gate.original.digest,packetDigest:hash(gate.original.packet),
      sessionID:gate.envelope.nativeSessionId,
      permissionsJSON:contextJSON(initialReleasePermissions(this.model(gate).permissions,
        parse(gate.original.packet).filter((entry:any)=>entry.key.startsWith("writhelm-record-"))
          .map((entry:any)=>parse(entry.value)).find((row:any)=>row.family==="assignment-bindings"&&
            row.key?.assignmentId===gate.envelope.assignmentId)?.payload?.intendedExecution?.template,true))})
  }
  private async arm(gate:Gate){
    if(!await this.protocol(gate.original,gate.envelope.intentId))return
    if(gate.arming)return gate.arming
    gate.arming=(async()=>{
      const e=gate.envelope,target=this.armingTarget(gate),permissions=parse(parse(target).permissionsJSON)
      if(this.closed||!gate.closed||!this.dispatchable(await this.frame(gate))||!await this.packet(gate))nativeUnavailable()
      await this.launchAdmission?.({key:{projectId:e.projectId,id:e.assignmentId},generation:parse((await this.frame(gate)).assignmentJSON).payload.generation})
      const prior=await this.custody.read("initial-arming",e.intentId)
      const info=await this.native.session.get({sessionID:e.nativeSessionId})
      if(info.id!==e.nativeSessionId)nativeUnavailable()
      if(prior!==undefined&&prior!==target)nativeUnavailable()
      if(prior===undefined){
        const [messages,inbox]=await Promise.all([this.native.session.context({sessionID:e.nativeSessionId}),
          this.native.session.inbox.list({sessionID:e.nativeSessionId})])
        // Session permission invariant: the receiver is CREATED with the exact intended set and
        // the adapter never writes permissions post-start. A deny-all receiver is a pre-v3
        // legacy session; it fails closed here and stays held until its generation reconciles.
        if(messages.length||inbox.length||info.cost!==0||!same(info.permissions,permissions))nativeUnavailable()
        if(!await this.custody.retain("initial-arming",e.intentId,target))nativeUnavailable()
        if(this.closed||!gate.closed||!this.dispatchable(await this.frame(gate))||!await this.packet(gate))nativeUnavailable()
      }else if(!same(info.permissions,permissions))nativeUnavailable() // unknown original is never repeated
      const after=await this.native.session.get({sessionID:e.nativeSessionId})
      if(this.closed||!gate.closed||after.id!==e.nativeSessionId||!same(after.permissions,permissions)||
         !this.dispatchable(await this.frame(gate))||!await this.packet(gate))nativeUnavailable()
      await this.custody.retain("initial-arming-confirmed",e.intentId,target)
    })()
    return gate.arming
  }
  managed(sessionID:string){return this.gates.has(sessionID)}
  /** Local restoration cursor only; callers still enter current admission. */
  released(sessionID:string){return !this.closed&&this.gates.get(sessionID)?.closed===false}
  private staged(gate:Gate){
    return parse(gate.original.packet).some((entry:any)=>typeof entry.key==="string"&&entry.key.startsWith("writhelm-task-stage-"))
  }
  /** Same-incarnation plugin reload only. Rebuild closed local gates from protected ORIGINAL
   * records, then re-enter the existing canonical ACTIVE release protocol. Never dispatch a prompt
   * or infer a new host incarnation/adoption from retained metadata, native idle or inbox presence. */
  async restore(onlySessionID?:string,strict=false):Promise<ReadonlyArray<Readonly<{sessionID:string;intentId:string;phase:"active-admission-restored"|"initial-held"}>>> {
    if(this.closed)nativeUnavailable()
    // Re-observation may fail before prepare/release is reached. Never leave an old positive
    // in-memory gate usable while a credential/binding is being reconstructed or refused.
    for(const [sessionID,gate] of this.gates)
      if(!this.assignedReceiver||sessionID===this.controllerSessionID)gate.closed=true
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
      if(this.assignedReceiver&&e.nativeSessionId!==this.controllerSessionID)continue
      // Validate the immutable original/held witness even when the current receiver cannot be
      // adopted. Malformed protected records are corruption, never a reason to forget a session.
      await this.witness(e.intentId)
      let phase:"active-admission-restored"|"initial-held"="initial-held"
      try{
      const binding=await this.registry.inspect(e.nativeSessionId)
      if(binding?.scope==="assignment"&&binding.assignmentId===e.assignmentId&&binding.executionGeneration===e.executionGeneration&&
        binding.bindingJSON===contextJSON(e.binding)){
          const gate=await this.prepare({assignmentId:e.assignmentId,executionGeneration:e.executionGeneration,bindingJSON:binding.bindingJSON},e.intentId)
          if((await this.frame(gate)).active){await this.release(e.nativeSessionId);phase="active-admission-restored"}
      }
      }catch(error){
          if(strict)throw error
          // Current revocation, source/profile change, pending/unknown outcome or missing held
          // boundary keeps this receiver held. It cannot disable independent primary planning.
      }
      restored.push(Object.freeze({sessionID:e.nativeSessionId,intentId:e.intentId,phase}))
    }
    return Object.freeze(restored)
  }
  private applies(sessionID:string){return this.managed(sessionID)&&!this.connected(sessionID)}
  private async frame(gate:Gate){
    const e=gate.envelope
    if(this.closed||this.gates.get(e.nativeSessionId)!==gate)nativeUnavailable()
    const receiver=await this.registry.inspect(e.nativeSessionId)
    if(this.closed||this.gates.get(e.nativeSessionId)!==gate||receiver?.scope!=="assignment"||
      receiver.assignmentId!==e.assignmentId||receiver.executionGeneration!==e.executionGeneration||
      receiver.bindingJSON!==contextJSON(e.binding)||receiver.epoch!==gate.original.epoch)nativeUnavailable()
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
  async register(target=this.ctx){
    if(this.closed||this.registeredTargets.has(target)||process.platform!=="linux"||
      !["2.2.5","2.4.2"].includes(target.app.version))nativeUnavailable()
    this.registeredTargets.add(target)
    const registrations=this.registrations
    registrations.push(await target.session.hook("prompt",async event=>{
      if(!this.applies(event.sessionID))return
      await this.admitPrompt(event)
    }))
    registrations.push(await target.session.hook("context",async event=>{if(this.applies(event.sessionID))await this.admitContext(event.sessionID,event)}))
    registrations.push(await target.tool.hook("execute.before",async event=>{if(this.applies(event.sessionID))await this.admitTool(event.sessionID,event.tool)}))
    registrations.push(await target.session.hook("model.request",async event=>{
      if(!this.applies(event.sessionID))return
      await this.admitModel(event)
    }))
    this.registered=true
    return {async dispose(){for(const registration of registrations.splice(0).reverse())await registration.dispose()}}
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
    // This private observation is called while the service owns captured H. Restoring assignment
    // authority here would call back into that same service and deadlock. Use immutable scoped
    // enrollment metadata; current authority/binding are independently checked by service admission.
    const receiver=this.registry.scopeForPrivateProof(r.sessionID)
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
    const version2=original!==undefined?await this.protocol(original,parse(original.raw).intentId):undefined
    if(version2!==undefined&&original!==undefined){
      const e=parse(original.raw),arming=await this.custody.read("initial-arming",e.intentId)
      const confirmed=await this.custody.read("initial-arming-confirmed",e.intentId)
      const target=contextJSON({formatVersion:2,digest:original.digest,packetDigest:hash(original.packet),
        sessionID:r.sessionID,permissionsJSON:contextJSON(initialReleasePermissions(profile.permissions,
          parse(original.packet).filter((v:any)=>v.key.startsWith("writhelm-record-")).map((v:any)=>parse(v.value))
            .find((v:any)=>v.family==="assignment-bindings"&&v.key?.assignmentId===subject.assignmentId)?.payload?.intendedExecution?.template,true))})
      if(arming!==undefined&&arming!==target||confirmed!==undefined&&confirmed!==arming)nativeUnavailable()
      // Merge seam (import-docs pre-dispatch launch witness x main post-protocol arming gate):
      // on main the v2 protocol record is retained inside deliver(), where arm() follows within
      // the same operation, so protocol-without-arming exists only for milliseconds. import-docs
      // added the protected launch-readiness witness (prepareLaunch) BEFORE the original prompt
      // dispatch; from that witness on, protocol-without-arming is a legitimate long-lived state,
      // and a probe in that window answers exactly like main's pre-protocol state: pristine
      // receiver with its create-time set, packet installed, nothing dispatched. Every strict
      // check below still applies once arming, its confirmation or the dispatch itself exists
      // (a mid-arm interruption stays fail-closed).
      const preArm=arming===undefined&&confirmed===undefined&&await this.custody.read("initial-dispatch",e.intentId)===undefined
      const pendingDeny=r.purpose==="bound-access"&&confirmed===undefined&&same(info.permissions,denyAll)
      if(!pendingDeny&&!same(info.permissions,parse(parse(target).permissionsJSON)))nativeUnavailable()
      if(!preArm&&!pendingDeny&&arming!==target)nativeUnavailable()
      if(!preArm&&r.purpose!=="bound-access"&&confirmed!==target)nativeUnavailable()
      if(arming!==undefined||r.purpose!=="bound-access"){
        const entries=parse(original.packet),installed=await this.ctx.session.instructions.entry.list({sessionID:r.sessionID})
        if(!entries.every((entry:any)=>installed.some(value=>value.key===entry.key&&value.value===entry.value)))nativeUnavailable()
      }
    }else if(r.purpose==="bound-access"&&original!==undefined){
      // An original initial call is still held behind native deny-all and registered hooks.
      // This read grants neither ACTIVE nor permission to repeat its pending/unknown dispatch.
      if(!same(info.permissions,denyAll)||await this.custody.read("initial-release",parse(original.raw).intentId)!==undefined)nativeUnavailable()
    }else if(r.purpose==="start"||original===undefined){
      // v3 receivers are CREATED with their intended set; legacy receivers were created deny-all.
      // This read-only pristine proof accepts either shape; the exact template is still verified
      // at the packet boundary (arm/release/admitTool), which fails closed on any mismatch.
      const created=["executor-v1","reviewer-v1"].map(template=>initialReleasePermissions(profile.permissions,template,true))
      if(!["start","bound-access"].includes(r.purpose)||info.cost!==0||
        (!same(info.permissions,denyAll)&&!created.some(set=>same(info.permissions,set))))nativeUnavailable()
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
      // v3: verify against the identical create-time set (canonical work tools included).
      const permissions=initialReleasePermissions(profile.permissions,template,true)
      const releaseId=parse(original.raw).intentId
      const release=await this.custody.read("initial-release",releaseId)
      const confirmed=await this.custody.read("initial-release-confirmed",releaseId)
      if(confirmed!==undefined&&confirmed!==release)nativeUnavailable()
      // The original intent is retained BEFORE the permission update. Read-only current-H access
      // must survive that interval, or its own guard blocks the first update. This never authorizes
      // a repeated write: release() still refuses a retained unknown deny-all outcome, and its gate
      // remains closed. Once an exact target was observed/confirmed, later deny-all is an owner hold.
      if(!same(info.permissions,permissions)&&!(r.purpose==="access"&&confirmed===undefined&&same(info.permissions,denyAll)))nativeUnavailable()
      const installed=await this.ctx.session.instructions.entry.list({sessionID:r.sessionID})
      if(!entries.every((v:any)=>installed.some(p=>p.key===v.key&&p.value===v.value))&&
        await this.continuedPacket?.(r.sessionID,subject.bindingJSON)!==true)nativeUnavailable()
    }
    const after=await this.native.session.get({sessionID:r.sessionID})
    if(r.purpose==="resume"&&await this.cooperativeResume?.(r.sessionID,subject.bindingJSON)!==true)nativeUnavailable()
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
    // A4 goodwill (owner decision 3): owner controller chats are born ordinary with no session-level
    // permission overrides; pre-A4 chats legitimately carry their pre-start primaryPermissionRules
    // deny tail. Neither shape may be mutated after start, and any other session rule set holds.
    const permissions=before.permissions
    const ordinaryBirth=permissions==null||permissions.length===0
    const legacyDenyBirth=Array.isArray(permissions)&&permissions.length>=primaryPermissionRules.length&&
      same(permissions.slice(-primaryPermissionRules.length),primaryPermissionRules)
    if(before.id!==r.sessionID||before.parentID||before.fork||before.revert||before.location.directory!==receiver.workRoot||
      !await selected(before)||(!ordinaryBirth&&!legacyDenyBirth))nativeUnavailable()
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
    if(event.messageID===gate.envelope.messageId){
      this.checkPrompt(event,gate)
      if(!this.dispatchable(await this.frame(gate)))nativeUnavailable()
    }else{
      // Exact envelope matching belongs to the initial dispatch, not every subsequent native
      // user input. A follow-up cannot arrive before the original dispatch or replace launch.
      const dispatched=await this.custody.read("initial-dispatch",gate.envelope.intentId)
      if(dispatched!==contextJSON({digest:gate.original.digest,messageId:gate.envelope.messageId}))nativeUnavailable()
      // A follow-up on a still-closed gate gets one bounded per-session reconciliation before
      // failing closed (the governed connected lane's own discipline): a load-time recovery
      // may have measured the service's active admission while the controller's serve record
      // was still the pre-restart one, so its restore legitimately held this receiver. The
      // reconciliation re-runs exactly this session's restore against current records and
      // stays fail-closed — a receiver the service still does not report active keeps its
      // gate closed. Opt-in: the governed constructions never pass a reconciler.
      if(gate.closed&&this.reconcileHeld!==undefined){
        await this.reconcileHeld(event.sessionID)
        if(this.closed)nativeUnavailable()
        const current=this.gates.get(event.sessionID)
        if(current!==gate||current.closed)nativeUnavailable()
      }
      await this.admitTool(event.sessionID)
    }
  }
  async prepare(subject:NativeSubject,intentId:string){
    if(this.closed||!uuidPattern.test(intentId)||typeof subject.executionGeneration!=="string"||
      !/^(0|[1-9][0-9]*)$/.test(subject.executionGeneration)||BigInt(subject.executionGeneration)>9223372036854775807n)nativeUnavailable()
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
    if(retained===undefined&&!this.dispatchable(frame))nativeUnavailable()
    if(retained!==undefined&&retained!==serialized)nativeUnavailable()
    let gate=this.gates.get(e.nativeSessionId)
    if(gate){if(gate.original.digest!==original.digest)nativeUnavailable()}
    else {
      if(this.gates.size>=256)nativeUnavailable()
      let resolve!:()=>void,reject!:(e:Error)=>void
      const wait=new Promise<void>((yes,no)=>{resolve=yes;reject=no});void wait.catch(()=>{})
      let heldResolve!:()=>void,heldReject!:(e:Error)=>void
      const held=new Promise<void>((yes,no)=>{heldResolve=yes;heldReject=no});void held.catch(()=>{})
      gate={original,envelope:e,closed:true,wait,resolve,reject,held,heldResolve,heldReject};this.gates.set(e.nativeSessionId,gate)
    }
    const profile=this.model(gate)
    await this.contextPolicy?.(e.nativeSessionId,gate.original.profileJSON)
    const info=await this.native.session.get({sessionID:e.nativeSessionId})
    if(info.id!==e.nativeSessionId||info.parentID||info.fork||info.revert||info.location.directory!==receiver.workRoot||
      !sameModel(info.model,profile.selected))nativeUnavailable()
    if(retained===undefined){
      const [context,inbox]=await Promise.all([this.native.session.context({sessionID:e.nativeSessionId}),this.native.session.inbox.list({sessionID:e.nativeSessionId})])
      // Pristine receiver check against the create-time permission set (never deny-all under v3;
      // a deny-all receiver is a legacy session and fails closed, never upgraded post-start).
      if(context.length||inbox.length||info.cost!==0||
        !same(info.permissions,parse(parse(this.armingTarget(gate)).permissionsJSON)))nativeUnavailable()
      if(this.armBeforeDispatch)await this.custody.retain("initial-protocol",intentId,contextJSON({
        formatVersion:2,digest:original.digest,packetDigest:hash(original.packet),epoch:original.epoch}))
      await this.custody.retain("initial-original",intentId,serialized)
    }
    const entries=parse(original.packet)
    if(!Array.isArray(entries)||!entries.length||entries.length>256)nativeUnavailable()
    const old=await this.ctx.session.instructions.entry.list({sessionID:e.nativeSessionId})
    if(old.filter(p=>p.key.startsWith("writhelm-")).some(p=>!entries.some(v=>v.key===p.key&&v.value===p.value)))nativeUnavailable()
    for(const entry of entries){
      if(old.some(p=>p.key===entry.key&&p.value===entry.value))continue
      const current=await this.frame(gate)
       if(!this.dispatchable(current)&&!current.active)nativeUnavailable()
      await this.ctx.session.instructions.entry.put({sessionID:e.nativeSessionId,key:entry.key,value:entry.value})
    }
    if(!await this.packet(gate))nativeUnavailable()
    return gate
  }
  /** No inbox admission or native request while preparing. The service may
   * confirm launch readiness from this protected, same-incarnation witness. */
  async prepareLaunch(subject:NativeSubject,intentId:string):Promise<Readonly<{preparedJSON:string|null}>|null>{
    const gate=await this.prepare(subject,intentId),e=gate.envelope
    const value=contextJSON({digest:gate.original.digest,messageId:e.messageId,sessionID:e.nativeSessionId,
      packetDigest:hash(gate.original.packet),profileDigest:hash(gate.original.profileJSON),epoch:gate.original.epoch})
    const previous=await this.custody.read("initial-prepared",intentId)
    if(previous!==undefined){if(previous!==value)nativeUnavailable();return this.launchWitness(intentId)}
    if(await this.custody.read("initial-dispatch",intentId)!==undefined)nativeUnavailable()
    const before=await this.native.session.get({sessionID:e.nativeSessionId})
    const [context,inbox]=await Promise.all([this.native.session.context({sessionID:e.nativeSessionId}),
      this.native.session.inbox.list({sessionID:e.nativeSessionId})])
    const frame=await this.frame(gate)
    const template=parse(frame.assignmentJSON).payload.intendedExecution.template
    // Session permission invariant (v3): the receiver is CREATED with the exact intended set.
    // Verify it read-only here; a deny-all receiver is a pre-v3 legacy session and fails closed.
    if(context.length||inbox.length||before.cost!==0||
      !same(before.permissions,initialReleasePermissions(this.model(gate).permissions,template,true)))nativeUnavailable()
    if(!await this.packet(gate)||!this.dispatchable(frame)||
       sessionAdmissionIdentity(before)!==sessionAdmissionIdentity(await this.native.session.get({sessionID:e.nativeSessionId})))nativeUnavailable()
    await this.custody.retain("initial-prepared",intentId,value)
    return this.launchWitness(intentId)
  }
  /** Normalized readiness witness for the launch protocol: exactly the retained
   * preparation record, or null when no original exists. */
  private async launchWitness(intentId:string):Promise<Readonly<{preparedJSON:string|null}>|null>{
    const witness=await this.witness(intentId)
    return witness===null?null:{preparedJSON:witness.preparedJSON??null}
  }
  async deliver(subject:NativeSubject,intentId:string){
    const gate=await this.prepare(subject,intentId),e=gate.envelope
    const dispatch=contextJSON({digest:gate.original.digest,messageId:e.messageId})
    const previous=await this.custody.read("initial-dispatch",intentId)
    if(previous!==undefined){if(previous!==dispatch)nativeUnavailable();return this.witness(intentId)}
    const preInfo=await this.native.session.get({sessionID:e.nativeSessionId})
    const preTemplate=parse((await this.frame(gate)).assignmentJSON).payload.intendedExecution.template
    // v3: verify the create-time set read-only before dispatch; a legacy deny-all receiver fails closed.
    // (The service's prepareLaunch witness, when used, additionally confirmed the same boundary.)
    if(!same(preInfo.permissions,initialReleasePermissions(this.model(gate).permissions,preTemplate,true)))nativeUnavailable()
    await this.arm(gate)
    if(!this.dispatchable(await this.frame(gate)))nativeUnavailable()
    if(!await this.custody.retain("initial-dispatch",intentId,dispatch))return this.witness(intentId)
    if(!this.dispatchable(await this.frame(gate))||this.closed||this.gates.get(e.nativeSessionId)!==gate||!gate.closed)nativeUnavailable()
    try{
      const output=await this.ctx.session.prompt({sessionID:e.nativeSessionId,id:e.messageId,text:e.text,metadata:e.metadata,delivery:"queue",resume:true})
      if(!this.matches(output,gate,true))throw new Error("conflicting original initial prompt reply")
      await this.custody.retain("initial-returned",intentId,contextJSON({digest:gate.original.digest,messageId:e.messageId}))
    }catch(error){
      // One bounded location-only diagnostic for the ORIGINAL uncertain dispatch. Never retain
      // exception payloads, prompts, credentials, or treat a diagnostic as permission to retry.
      const frames=error instanceof Error?error.stack?.split("\n")
        .filter(line=>/^\s+at /.test(line)&&!line.includes("http")).slice(0,12)??[]:[]
      await this.custody.retain("initial-dispatch-code-locations",intentId,contextJSON({frames}))
      await this.custody.retain("initial-unknown",intentId,contextJSON({digest:gate.original.digest,messageId:e.messageId}))
    }
    return this.witness(intentId)
  }
  async admitContext(sessionID:string,event?:SessionContext){
    const gate=this.gates.get(sessionID);if(!gate||this.closed)nativeUnavailable()
    if(event)await this.configure(event)
    if(!await this.packet(gate))nativeUnavailable()
    if(gate.closed){
      const context=await this.native.session.context({sessionID})
      if(!context.some(message=>this.matches(message,gate)))nativeUnavailable()
      await this.custody.retain("initial-held",gate.envelope.intentId,contextJSON({digest:gate.original.digest,messageId:gate.envelope.messageId,sessionID}))
      gate.heldResolve()
      await gate.wait
    }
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
      if(gate.closed&&await this.protocol(gate.original,gate.envelope.intentId))nativeUnavailable()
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
  async awaitBoundary(sessionID:string,signal:AbortSignal){
    const gate=this.gates.get(sessionID);if(!gate||this.closed||signal.aborted)nativeUnavailable()
    await new Promise<void>((resolve,reject)=>{
      const abort=()=>finish(new Error("initial boundary wait cancelled; reconcile original dispatch"))
      const timeout=setTimeout(()=>finish(new Error("initial boundary outcome unknown; retain original dispatch")),30000)
      const finish=(error?:Error)=>{clearTimeout(timeout);signal.removeEventListener("abort",abort);error?reject(error):resolve()}
      signal.addEventListener("abort",abort,{once:true})
      if(signal.aborted)abort()
      gate.held.then(()=>finish(),()=>finish(new Error("initial boundary unavailable")))
    })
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
    const protocol=await this.protocol(original as Original,intentId)
    const prepared=await this.custody.read("initial-prepared",intentId)
    if(prepared!==undefined){
      const p=closedObject(parse(prepared),["digest","messageId","sessionID","packetDigest","profileDigest","epoch"])
      if(p.digest!==original.digest||p.messageId!==envelope.messageId||p.sessionID!==envelope.nativeSessionId||
        p.packetDigest!==hash(original.packet)||p.profileDigest!==hash(original.profileJSON)||p.epoch!==original.epoch)nativeUnavailable()
    }
    const version=protocol===undefined&&prepared===undefined?1:2
    return {formatVersion:version,envelopeJSON:original.raw,envelopeDigest:original.digest,packetDigest:hash(original.packet),epoch:original.epoch,
      heldJSON:held??null,...(version===2?{protocolJSON:protocol??null,
        armingJSON:await this.custody.read("initial-arming",intentId)??null,
        armingConfirmedJSON:await this.custody.read("initial-arming-confirmed",intentId)??null,
        preparedJSON:prepared??null}:{})}
  }
  async release(sessionID:string){
    const gate=this.gates.get(sessionID);if(!gate||this.closed)nativeUnavailable()
    gate.closed=true // invalidates in-flight admissions while original permission release reconciles
    const frame=await this.frame(gate)
    const witness=await this.witness(gate.envelope.intentId)
    if(!frame.active||!await this.packet(gate)||!witness?.heldJSON)nativeUnavailable()
    const a=parse(frame.assignmentJSON).payload
    const armed=await this.protocol(gate.original,gate.envelope.intentId)
    // v3: receivers are created with the canonical work-tool surface included, so both the armed
    // and the legacy release path verify the identical create-time set. No path widens it.
    const permissions=initialReleasePermissions(this.model(gate).permissions,a.intendedExecution.template,true)
    if(armed){
      const target=this.armingTarget(gate),actual=await this.native.session.get({sessionID})
      if(await this.custody.read("initial-arming-confirmed",gate.envelope.intentId)!==target||
        actual.id!==sessionID||!same(actual.permissions,permissions)||this.closed||
        !(await this.frame(gate)).active||!await this.packet(gate))nativeUnavailable()
      await this.custody.retain("initial-armed-gate-open",gate.envelope.intentId,target)
      if(this.closed||this.gates.get(sessionID)!==gate||!(await this.frame(gate)).active)nativeUnavailable()
      gate.closed=false;gate.resolve();return
    }
    const expected=contextJSON({formatVersion:1,sessionID,digest:gate.original.digest,permissionsJSON:contextJSON(permissions)})
    const previous=await this.custody.read("initial-release",gate.envelope.intentId)
    if(previous!==undefined&&previous!==expected)nativeUnavailable()
    const info=await this.native.session.get({sessionID})
    if(info.id!==sessionID)nativeUnavailable()
    // Session permission invariant: the receiver set was defined at create and is NEVER written
    // post-start. Any mismatch — a pre-v3 legacy deny-all receiver or a later owner restriction —
    // fails closed; the gate stays closed and the original dispatch is never repeated.
    if(!same(info.permissions,permissions))nativeUnavailable()
    if(previous===undefined){
      // Retain the exact selector for future changed-target detection; this grants no permission.
      await this.custody.retain("initial-release",gate.envelope.intentId,expected)
    }
    const actual=await this.native.session.get({sessionID})
    if(actual.id!==sessionID||!same(actual.permissions,permissions))nativeUnavailable()
    if(!(await this.frame(gate)).active||this.closed||this.gates.get(sessionID)!==gate)nativeUnavailable()
    await this.custody.retain("initial-release-confirmed",gate.envelope.intentId,expected)
    if(!(await this.frame(gate)).active||this.closed||this.gates.get(sessionID)!==gate)nativeUnavailable()
    gate.closed=false;gate.resolve()
  }
  async close(){if(this.closed)return;this.closed=true;for(const gate of this.gates.values()){
    const error=new Error("initial native admission closed; reconcile original effects");gate.reject(error);gate.heldReject(error)
  }for(const registration of this.registrations.splice(0).reverse())await registration.dispose()}
}
