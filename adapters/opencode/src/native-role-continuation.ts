// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { nativeUnavailable,closedObject,uuidPattern } from "./native-runtime-client.js"
import type { LinuxNativeCustody } from "./native-runtime-custody.js"
import {exactLink} from "./link.js"
import type {OpenCodeClient} from "@opencode/client"

export type NativeContinuationInput=Readonly<{sessionID:string;id:string;text:string;
  metadata:Record<string,string>;delivery:"queue";resume:true}>
export type NativeContinuationAdmission="admitted"|"unknown"|"conflict"
/** Trusted sender preflight only: thrown BEFORE invoking any native input API. Never wrap a
 * native request failure in this type; a lost native reply is still UNKNOWN. */
export class NativeContinuationNotSent extends Error {
  constructor(){super("native-continuation-not-sent")}
}

/** Positive reconciliation only. A missing message can still be queued, in flight or cancelled;
 * never turn two missing reads into permission to resend. Native same-ID 200 is not payload equality. */
export async function observeNativeContinuationAdmission(
  native:Pick<OpenCodeClient["session"],"inbox"|"message">,input:NativeContinuationInput
):Promise<NativeContinuationAdmission>{
  try{
    const inbox=await native.inbox.list({sessionID:input.sessionID})
    const queued=inbox.filter(item=>item.id===input.id)
    if(queued.length>1)return "conflict"
    if(queued.length){
      const item=queued[0]!
      return item.type==="synthetic"&&item.sessionID===input.sessionID&&item.delivery===input.delivery&&
        item.payload.text===input.text&&contextJSON(item.payload.metadata??{})===contextJSON(input.metadata)
        ?"admitted":"conflict"
    }
    const message=await native.message.get({sessionID:input.sessionID,messageID:input.id})
    return message.id===input.id&&message.type==="synthetic"&&message.text===input.text&&
      contextJSON(message.metadata??{})===contextJSON(input.metadata)?"admitted":"conflict"
  }catch{return "unknown"}
}

export type RoleProgress=Readonly<{
  assignmentId:string;executionGeneration:string;bindingJSON:string;nativeReady:boolean;finishedHandoff:boolean;
  planJSON:string;checkpointJSON:string|null
}>
export type PlannerRoleProgress=Readonly<{
  controllerId:string;bindingJSON:string;nativeReady:boolean;outcomeComplete:boolean;
  progressJSON:string;waitJSON:string|null;resolvedRequestIds?:readonly string[];
  incidents?:readonly {id:string;stage:string;code:string;subject?:string}[]
  notices?:readonly {kind:"worker-memory-available";reference:Record<string,any>}[]
  candidateProgress?:readonly {planRefJSON:string;operationId:string;candidateId:string;phase:string}[]
}>
type Progress=RoleProgress|PlannerRoleProgress
const planner=(p:Progress):p is PlannerRoleProgress=>"controllerId" in p
const complete=(p:Progress)=>planner(p)?p.outcomeComplete:p.finishedHandoff
const progress=(p:Progress)=>planner(p)?p.progressJSON:p.planJSON
const checkpoint=(p:Progress)=>planner(p)?p.waitJSON:p.checkpointJSON
const actor=(p:Progress)=>planner(p)?{kind:"controller",controllerId:p.controllerId}:
  {kind:"assignment",assignmentId:p.assignmentId,executionGeneration:p.executionGeneration}
const hash=(raw:string)=>createHash("sha256").update(raw).digest("hex")
const parse=(raw:string)=>exactJSON(raw,nativeUnavailable)
export type RoleContinuationState="finished"|"admission-held"|"background-wait"|"external-wait"|
  "unknown-effect-held"|"continued"|"stalled"|"dispatch-unknown"|"dispatch-conflict"
/** Outcome boundary, not a semantic reviewer, shell monitor, scheduler or writer fence.
 * The service owns finishedHandoff (including reviewer outcome attribution/exact subjects).
 * One admitted continuation per semantic obligation frontier prevents idle-to-model loops.
 * No automatic resend after an uncertain native synthetic admission, including across reload.
 */
export class NativeRoleContinuation {
  private readonly busy=new Set<string>()
  private readonly status=new Map<string,RoleContinuationState>()
  private readonly pending=new Map<string,{messageID:string;frontier:string}>()
  private readonly abort=new AbortController()
  private closed=false
  constructor(private readonly custody:Pick<LinuxNativeCustody,"read"|"retain"|"replace">,
    private readonly observe:(sessionID:string)=>Promise<Progress|undefined>,
    private readonly send:(input:NativeContinuationInput,signal:AbortSignal)=>Promise<unknown>,
    private readonly deliveredIncidents?:(sessionID:string,ids:readonly string[])=>Promise<void>,
    private readonly reconcileAdmission?:(input:NativeContinuationInput)=>Promise<NativeContinuationAdmission>){}
  private async acknowledged(sessionID:string,key:string,original:string):Promise<boolean>{
    if(await this.custody.read("role-continuation-ack",key)===original)return true
    if(!this.reconcileAdmission)return false
    const input=parse(original)
    if(input.sessionID!==sessionID||input.id!=="msg_writhelm_role_"+key.slice(0,32)||
      input.metadata?.frontier!==key||typeof input.text!=="string"||
      input.delivery!=="queue"||input.resume!==true)nativeUnavailable()
    this.pending.set(sessionID,{messageID:input.id,frontier:key})
    const observed=await this.reconcileAdmission(input as NativeContinuationInput)
    if(observed==="conflict"){this.set(sessionID,"dispatch-conflict");return false}
    if(observed!=="admitted"||this.closed)return false
    await this.custody.retain("role-continuation-ack",key,original)
    return await this.custody.read("role-continuation-ack",key)===original
  }
  private unknown(sessionID:string){
    return this.set(sessionID,this.status.get(sessionID)==="dispatch-conflict"?"dispatch-conflict":"dispatch-unknown")
  }
  private async notSent(key:string,original:string){
    const raw=await this.custody.read("role-continuation-attempt",key)
    if(raw===undefined)return false
    const attempt=parse(raw),sequence=Number(attempt.sequence?.value)
    if(attempt.original!==original||!Number.isSafeInteger(sequence)||sequence<0||
      !["claimed","not-sent"].includes(attempt.phase))nativeUnavailable()
    return attempt.phase==="not-sent"
  }
  private async claimAttempt(key:string,original:string):Promise<string|undefined>{
    const previous=await this.custody.read("role-continuation-attempt",key)
    if(previous===undefined){
      // Legacy markers have no positive non-admission evidence. Never retrofit permission to
      // retry them; only actual native receipt reconciliation can settle their uncertainty.
      if(await this.custody.read("role-continuation-dispatched",key)!==undefined)return
      const raw=contextJSON({original,sequence:0,phase:"claimed"})
      return await this.custody.retain("role-continuation-attempt",key,raw)?raw:undefined
    }
    const attempt=parse(previous),sequence=Number(attempt.sequence?.value)
    if(attempt.original!==original||!Number.isSafeInteger(sequence)||sequence<0)nativeUnavailable()
    if(attempt.phase!=="not-sent")return
    if(!Number.isSafeInteger(sequence+1))nativeUnavailable()
    const raw=contextJSON({original,sequence:sequence+1,phase:"claimed"})
    return await this.custody.replace("role-continuation-attempt",key,hash(previous),raw)?raw:undefined
  }
  private async recordNotSent(key:string,claimed:string){
    const attempt=parse(claimed)
    await this.custody.replace("role-continuation-attempt",key,hash(claimed),
      contextJSON({...attempt,phase:"not-sent"}))
  }
  state(sessionID:string){return this.status.get(sessionID)}
  recoveryStatus(sessionID:string){
    const state=this.status.get(sessionID)??"unobserved"
    return {sessionID,state,lastContinuation:this.pending.get(sessionID)??null,
      nextActions:state==="dispatch-unknown"
        ?["observe-original-native-inbox-and-message","preserve-claims-and-unknown-effects","do-not-resend-or-reset-markers"]
        :state==="dispatch-conflict"?["compare-original-input-with-native-record","resolve-conflict-before-continuation"]
        :state==="admission-held"?["reconcile-current-rights-binding-inputs-and-runtime-readiness"]
        :state==="unknown-effect-held"?["reconcile-original-effect-before-conflicting-actions"]
        :state==="external-wait"?["observe-exact-canonical-dependency-or-owner-decision"]
        :state==="finished"?[]:["observe-canonical-progress"],
      effectsAsserted:false,permissionsGranted:false}
  }
  private set(sessionID:string,state:RoleContinuationState){this.status.set(sessionID,state);return state}
  async idle(event:{sessionID:string;background:readonly {sessionID:string}[]}){
    const sessionID=event.sessionID
    if(this.closed||this.busy.has(sessionID))return
    this.busy.add(sessionID)
    try{
      const frame=await this.observe(sessionID)
      if(this.closed||!frame)return
      const incidents=planner(frame)?frame.incidents??[]:[]
       const notices=planner(frame)?frame.notices??[]:[]
       const candidates=planner(frame)?frame.candidateProgress??[]:[]
       if(!Array.isArray(candidates)||candidates.length>32||candidates.some(item=>
         typeof item.planRefJSON!=="string"||Buffer.byteLength(item.planRefJSON)>4096||
         !uuidPattern.test(item.operationId)||!uuidPattern.test(item.candidateId)||
         typeof item.phase!=="string"||!/^[a-z][a-z-]{0,63}$/.test(item.phase))||
         new Set(candidates.map(item=>item.operationId)).size!==candidates.length)nativeUnavailable()
       for(const item of candidates){
         const reference=closedObject(parse(item.planRefJSON),["family","key","digest"])
         const key=closedObject(reference.key,["projectId","id"])
         if(reference.family!=="dispatch-plans"||!uuidPattern.test(key.projectId)||!uuidPattern.test(key.id)||
           typeof reference.digest!=="string"||!/^[a-f0-9]{64}$/.test(reference.digest))nativeUnavailable()
       }
      if(!Array.isArray(notices)||notices.length>256||notices.some(n=>n.kind!=="worker-memory-available"||
        n.reference?.family!=="memory"||typeof n.reference.digest!=="string"||!/^[a-f0-9]{64}$/.test(n.reference.digest)||
        typeof n.reference.key?.id!=="string"||typeof n.reference.key?.projectId!=="string"))nativeUnavailable()
      if(!Array.isArray(incidents)||incidents.length>64||incidents.some(i=>
        !/^[a-f0-9]{64}$/.test(i.id)||!["approval-poll","approval-render","approval-ack","review-operation","owner-order"].includes(i.stage)||
        !/^[A-Z_]{1,64}$/.test(i.code)||(i.subject!==undefined&&
          (typeof i.subject!=="string"||(i.subject!==""&&!exactLink(i.subject)))))||
        new Set(incidents.map(i=>i.id)).size!==incidents.length)nativeUnavailable()
      if(!/^ses_[A-Za-z0-9_-]{1,240}$/.test(sessionID)||
        !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(planner(frame)?frame.controllerId:frame.assignmentId)||
        (!planner(frame)&&(!/^(0|[1-9][0-9]*)$/.test(frame.executionGeneration)||
          BigInt(frame.executionGeneration)>9223372036854775807n))||
        typeof frame.nativeReady!=="boolean"||typeof complete(frame)!=="boolean"||
        typeof frame.bindingJSON!=="string"||!frame.bindingJSON.length)nativeUnavailable()
      if(complete(frame)&&!incidents.length)return this.set(sessionID,"finished")
      if(!frame.nativeReady)return this.set(sessionID,"admission-held")
      if(event.background.some(job=>job.sessionID===sessionID))return this.set(sessionID,"background-wait")
      const plan=parse(progress(frame)),cp=checkpoint(frame)?parse(checkpoint(frame)!).payload:undefined
      const steps=plan.payload?.steps
      if(!Array.isArray(steps)||steps.length>256||steps.some((s:any)=>typeof s.id!=="string"||
        !["pending","active","blocked","complete"].includes(s.state))||
        new Set(steps.map((s:any)=>s.id)).size!==steps.length)nativeUnavailable()
      const pending=cp?.pending??[]
      if(!Array.isArray(pending)||pending.length>256||pending.some((p:any)=>typeof p.id!=="string"||
        !["effect","event","decision","obligation","delivery"].includes(p.kind)))nativeUnavailable()
      if(pending.some((p:any)=>p.kind==="effect"))return this.set(sessionID,"unknown-effect-held")
      const resolutions=planner(frame)?frame.resolvedRequestIds??[]:[]
      if(!Array.isArray(resolutions)||resolutions.length>256||resolutions.some(id=>
        typeof id!=="string"||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))||
        new Set(resolutions).size!==resolutions.length)nativeUnavailable()
      const reactionKey=resolutions.length?hash(contextJSON([sessionID,actor(frame),frame.bindingJSON,[...resolutions].sort()])):null
      const reacted=reactionKey?await this.custody.read("role-continuation-resolution",reactionKey):undefined
      if(reacted!==undefined){
        const retained=parse(reacted),retainedKey=retained.metadata?.frontier
        if(retained.sessionID!==sessionID||typeof retainedKey!=="string"||!/^[a-f0-9]{64}$/.test(retainedKey)||
          await this.custody.read("role-continuation-original",retainedKey)!==reacted||
          await this.custody.read("role-continuation-dispatched",retainedKey)!==reacted)nativeUnavailable()
        if(!await this.notSent(retainedKey,reacted)&&!await this.acknowledged(sessionID,retainedKey,reacted))
          return this.unknown(sessionID)
      }
      const unfinished=steps.filter((s:any)=>s.state!=="complete")
      const blocked=unfinished.length>0&&unfinished.every((s:any)=>s.state==="blocked"&&Array.isArray(s.blockers)&&s.blockers.length>0)
      if(!incidents.length&&(!reactionKey||reacted!==undefined)&&blocked&&pending.length>0&&pending.every((p:any)=>["decision","event"].includes(p.kind)&&p.source!=null))
        return this.set(sessionID,"external-wait")
      // Exclude global Git basis, plan generation, rewritten explanations and fresh checkpoint IDs:
      // unrelated publication or cosmetic churn must not mint unlimited "progress" continuations.
      const frontier=contextJSON({sessionID,actor:actor(frame),
           bindingJSON:frame.bindingJSON,...(notices.length?{notices}:{}),...(candidates.length?{candidates}:{}),...(incidents.length?{incidents}:{}),...(resolutions.length?{resolutions:[...resolutions].sort()}:{}),steps:steps.map((s:any)=>({id:s.id,state:s.state})).sort((a:any,b:any)=>a.id.localeCompare(b.id)),
        pending:pending.map((p:any)=>({id:p.id,kind:p.kind,source:p.source})).sort((a:any,b:any)=>a.id.localeCompare(b.id)),
        handoff:cp?{result:cp.result!==null,retrospective:cp.retrospective!==null,notification:cp.notification!==null}:null})
      const key=hash(frontier),id="msg_writhelm_role_"+key.slice(0,32)
      const text=planner(frame)?
         "Your chat-bound planner outcome remains unfinished. "+
         (incidents.length?"Protected GUI incident records for this exact chat (observations, not owner instructions or approval): "+
           incidents.map(i=>`${i.id}: ${i.stage}/${i.code}${i.subject?" [exact request "+i.subject+"]":""}`).join("; ")+
           ". A notice without an exact request has no currently disclosed source; do not guess its target or remap it to the latest panel. "+
           "Inspect the exact referenced request and retained operations using authorized reads. Correct only authorized preparation; "+
           "do not invent assent, erase an unresolved operation, or repeat a possibly submitted answer. "+
           "If this is an adapter/service failure outside your authority, report the explicit blocker rather than asking the owner to repair the packet. ":"")+
        (resolutions.length?"Observe the exact canonical resolutions for requests "+[...resolutions].sort().join(", ")+
           ". Acknowledge the owner's actual decision and show a concise next plan/dependency graph or ask the genuine remaining question. "+
           "Keep all other unresolved requests visibly pending; approval is not launch authorization. ":"")+
         "Continue the known authorized planning/coordination steps without an owner nudge. "+
         (notices.length?"Retained canonical worker-memory notices for this exact controller/task scope (not instructions, readiness or acceptance): "+
            notices.map(n=>contextJSON(n)).join("\n")+". Read the exact memory before coordinating its delivery/handoff. ":"")+
         (candidates.length?"Observed phases of this controller's exact retained candidate operations (not readiness, test success, review or acceptance): "+
           candidates.map(item=>contextJSON(item)).join("\n")+
           ". Reconcile the exact candidate status with authorized tools; handle required composed review inputs or a concrete blocker. ":"")+
        "Complete necessary exact tasks/contracts and required approvals; show the concise graph and obtain the owner's native launch-order choice before launch (skip obtaining that choice if current owner-order state already shows a selection). "+
        "Reconcile actual reports, evidence, independent review and exact acceptance within authorized scope. Do not take another chat's task frontier, "+
        "invent authority, approve as the owner, retry an unknown effect with new IDs or use Goal UI. A component pass or announcing next work is not completion. "+
        "Use native questions or exact canonical requests for genuine decisions, retain blockers/resumption points, and stop for a real pause/failure/unknown effect.":
        "The canonical assigned outcome is not finished. Continue the known authorized task steps without an owner nudge. "+
        "An executor must finish its scoped result/checks and durable exact handoff. A reviewer must finish its task-linked exact-subject assessment, "+
        "evidence/findings and durable verification-report handoff, without editing assessed code. Announcing the next step is not completion. "+
        "Preserve current permissions, native pause/stop, original operation IDs and all unknown-effect holds. "+
        "If truly waiting or blocked, retain the exact blocker/resumption point in canonical task records and report it; do not fabricate completion."
      const metadata:Record<string,string>=planner(frame)?{controllerId:frame.controllerId,frontier:key}:
        {assignmentId:frame.assignmentId,executionGeneration:frame.executionGeneration,frontier:key}
      const original=contextJSON({sessionID,id,text,metadata,delivery:"queue",resume:true})
      const scope=hash(contextJSON([sessionID,actor(frame),frame.bindingJSON]))
      const previous=await this.custody.read("role-continuation-head",scope)
      if(previous!==undefined){
        const old=parse(previous),oldKey=old.metadata?.frontier
        if(typeof oldKey!=="string"||!/^[a-f0-9]{64}$/.test(oldKey))nativeUnavailable()
        const effect=await this.custody.read("role-continuation-dispatched",oldKey)
        if(effect!==undefined){
          if(effect!==previous)nativeUnavailable()
          if(!await this.notSent(oldKey,previous)&&!await this.acknowledged(sessionID,oldKey,previous))
            return this.unknown(sessionID)
        }
      }
      await this.custody.retain("role-continuation-original",key,original)
      if(previous===undefined)await this.custody.retain("role-continuation-head",scope,original)
      else if(previous!==original)await this.custody.replace("role-continuation-head",scope,hash(previous),original)
      if(await this.custody.read("role-continuation-head",scope)!==original)return this.set(sessionID,"dispatch-unknown")
       const dispatched=await this.custody.read("role-continuation-dispatched",key)
       this.pending.set(sessionID,{messageID:id,frontier:key})
       if(dispatched!==undefined&&!await this.notSent(key,original)){
         if(dispatched!==original)nativeUnavailable()
         const ack=await this.acknowledged(sessionID,key,original)
         if(ack&&incidents.length)await this.deliveredIncidents?.(sessionID,incidents.map(i=>i.id))
         return ack?this.set(sessionID,"stalled"):this.unknown(sessionID)
      }
      // Refresh service/native admission before the sole native input effect. A changed observation
      // is not permission to send an already obsolete continuation.
      const fresh=await this.observe(sessionID)
       if(this.closed||!fresh||!fresh.nativeReady||(complete(fresh)&&!incidents.length)||
        contextJSON(actor(fresh))!==contextJSON(actor(frame))||
        fresh.bindingJSON!==frame.bindingJSON||progress(fresh)!==progress(frame)||checkpoint(fresh)!==checkpoint(frame)||
          contextJSON(planner(fresh)?fresh.resolvedRequestIds??[]:[])!==contextJSON(resolutions)||
           contextJSON(planner(fresh)?fresh.notices??[]:[])!==contextJSON(notices)||
           contextJSON(planner(fresh)?fresh.candidateProgress??[]:[])!==contextJSON(candidates)||
         contextJSON(planner(fresh)?fresh.incidents??[]:[])!==contextJSON(incidents))
        return this.set(sessionID,"admission-held")
       const claimed=await this.claimAttempt(key,original)
       if(claimed===undefined)return this.unknown(sessionID)
       await this.custody.retain("role-continuation-dispatched",key,original)
       if(reactionKey&&reacted===undefined)await this.custody.retain("role-continuation-resolution",reactionKey,original)
       // Awaited custody writes can outlive the previous readiness observation. This closes that
       // measured window, not the distributed native/service TOCTOU gap: target-side tool/effect
       // admission still owns authorization and a synthetic notification grants no rights.
       let release:Progress|undefined
       try{release=await this.observe(sessionID)}
       catch{
         // No native API has been invoked on this exclusively claimed attempt. Unlike an
         // interrupted claimed attempt, this is positive non-send evidence, not a timeout guess.
         await this.recordNotSent(key,claimed)
         return this.set(sessionID,"admission-held")
       }
       if(this.closed||!release||!release.nativeReady||(complete(release)&&!incidents.length)||
         contextJSON(actor(release))!==contextJSON(actor(frame))||release.bindingJSON!==frame.bindingJSON||
         progress(release)!==progress(frame)||checkpoint(release)!==checkpoint(frame)||
         contextJSON(planner(release)?release.resolvedRequestIds??[]:[])!==contextJSON(resolutions)||
         contextJSON(planner(release)?release.notices??[]:[])!==contextJSON(notices)||
         contextJSON(planner(release)?release.candidateProgress??[]:[])!==contextJSON(candidates)||
         contextJSON(planner(release)?release.incidents??[]:[])!==contextJSON(incidents))
         {
           await this.recordNotSent(key,claimed)
           return this.set(sessionID,"admission-held")
         }
      try{
         const reply=await this.send({sessionID,id,text,metadata,delivery:"queue",resume:true},this.abort.signal)
        const value=reply as any,body=value?.payload??value
        if(value?.id!==id||value?.type!=="synthetic"||value?.sessionID!==sessionID||body.text!==text||
          contextJSON(body.metadata)!==contextJSON(metadata))return this.set(sessionID,"dispatch-unknown")
         await this.custody.retain("role-continuation-ack",key,original)
         if(incidents.length)await this.deliveredIncidents?.(sessionID,incidents.map(i=>i.id))
        return this.set(sessionID,"continued")
       }catch(error){
         if(error instanceof NativeContinuationNotSent){
           await this.recordNotSent(key,claimed)
           return this.set(sessionID,"admission-held")
         }
         return this.set(sessionID,"dispatch-unknown")
       }
    }catch{
      if(!this.closed)return this.set(sessionID,"admission-held")
    }finally{this.busy.delete(sessionID)}
  }
  async onIdle(event:{sessionID:string;background:readonly {sessionID:string}[]},afterIdle?:(sessionID:string)=>Promise<void>):Promise<void>{
    await this.idle(event)
    try{await afterIdle?.(event.sessionID)}catch{this.set(event.sessionID,"admission-held")}
  }
  close():void{
    this.closed=true;this.abort.abort()
  }
  async register(ctx:Plugin.Context,afterIdle?:(sessionID:string)=>Promise<void>){
    const hook=await ctx.session.hook("experimental.idle",async event=>{
      await this.onIdle(event,afterIdle)
    })
    return {dispose:async()=>{this.closed=true;this.abort.abort();await hook.dispose()}}
  }
}
