// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomUUID } from "node:crypto"
import { NativeOwnerOrder, OwnerOrderHold } from "./native-owner-order.js"
import type { NativeCredentialRegistry } from "./native-credentials.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { nativeUnavailable } from "./native-runtime-client.js"
import { sendContext } from "./native-context-protocol.js"
import type { LinuxNativeCustody } from "./native-runtime-custody.js"
import type { BoundWorkChannel } from "./connected-tools.js"

const parse=(s:string)=>exactJSON(s,nativeUnavailable)
const same=(a:unknown,b:unknown)=>contextJSON(a)===contextJSON(b)
const reference=(raw:string)=>{const r=parse(raw);return contextJSON({family:r.family,key:r.key,
  digest:createHash("sha256").update(contextJSON(r)).digest("hex")})}
const taskRecord=(entry:{taskJSON:string;closedJSON?:string|null})=>
  entry.closedJSON?parse(entry.closedJSON).taskJSON as string:entry.taskJSON
export interface LaunchAdmission {
  plan(planJSON:string,signal?:AbortSignal):Promise<void>
  task(task:unknown,signal:AbortSignal):Promise<void>
  preparation(selection:unknown,signal:AbortSignal,assignmentId?:string):Promise<void>
  assignment(key:unknown,generation:unknown,signal:AbortSignal):Promise<void>
}
/** One production admission object for direct, automatic and recovered launch drivers.
 * Uses fresh controller-authorized service records, never model readiness/started assertions. */
export class NativeLaunchAdmission implements LaunchAdmission {
  constructor(readonly order:NativeOwnerOrder,private readonly registry:NativeCredentialRegistry,
    private readonly sessionID:string,private readonly projectId:string,
    private readonly provenance?:Pick<LinuxNativeCustody,"scan"|"read">){}
  /** A selected umbrella plan authorizes its mandatory derived review, not unrelated work.
   * Check protected service provenance against the current selected plan; a task name, template
   * or model claim is never enough. Ordinary service boundaries own current readiness/authority.
   * No extra owner choice or worker dispatch grant is introduced. */
  private async derivedSelection(task:unknown,current:any,frame:any,signal:AbortSignal):Promise<any>{
    if(!this.provenance)return undefined
    await this.registry.sourceIdentity(this.sessionID,signal)
    const entries=await this.provenance.scan("candidate-review-automatic")
    if(entries.length>256)nativeUnavailable()
    const matches=[]
    for(const entry of entries){
      const original=parse(entry.raw),selection=parse(original.selectionJSON)
      if(!same(selection.task,task))continue
      const basis=parse(original.ticketBasisJSON)
      if(original.sessionID!==this.sessionID||original.projectId!==this.projectId||
        contextJSON(basis.plan)!==current.selection.planRefJSON)nativeUnavailable()
      const key=contextJSON([basis.assemblyId,basis.checkPlanId])
      if(createHash("sha256").update(key).digest("hex")!==entry.keyDigest)nativeUnavailable()
      // Owner scope is ancestry, not a duplicate preparation/readiness/authority workflow.
      // These are protected original service-produced bytes. Ordinary service reservation/start
      // independently revalidate current inputs, checks, ticket and authority at their boundaries.
      const create=parse(original.taskCommandJSON),pin=parse(original.manifestCommandJSON)
      if(create.operation!=="create_task_revision"||pin.operation!=="pin_input_manifest"||
        !same(create.payload?.key,task)||!same(pin.payload?.data?.task,task)||
        !same(pin.payload?.key,selection.manifest?.key)||!selection.reviewSubjects?.length||
        !same(basis.selected,selection.reviewSubjects))nativeUnavailable()
      const manifest=contextJSON({formatVersion:1,family:"input-manifests",key:pin.payload.key,payload:pin.payload.data})
      if(selection.manifest.family!=="input-manifests"||
        createHash("sha256").update(manifest).digest("hex")!==selection.manifest.digest)nativeUnavailable()
      const dependencies=create.payload.data.dependencies
      if(!Array.isArray(dependencies)||dependencies.length!==frame.entries.length||
        !same(dependencies.map((item:any)=>item.selectedResult),basis.selected)||
        frame.entries.some((item:any)=>!dependencies.some((dependency:any)=>same(dependency.producer,parse(taskRecord(item)).key))))
        nativeUnavailable()
      if(await this.provenance.read("candidate-review-automatic",key)!==entry.raw)nativeUnavailable()
      matches.push(selection)
    }
    if(matches.length>1)nativeUnavailable()
    return matches[0]
  }
  async propose(planId:string,edges:ReadonlyArray<{taskId:string;after:readonly string[]}>,proposalId:string=randomUUID()){
    const frame=await this.registry.dispatchContext(this.sessionID,planId)
    const tasks=frame.entries.map((entry:any)=>{
      const raw=taskRecord(entry),row=parse(raw)
      if(row.family!=="task-revisions"||row.key?.projectId!==this.projectId)nativeUnavailable()
      return {taskJSON:reference(raw),after:edges.find(e=>e.taskId===row.key.taskId)?.after??[]}
    })
    if(edges.some(e=>!tasks.some((t:any)=>parse(t.taskJSON).key.taskId===e.taskId))||
      new Set(edges.map(e=>e.taskId)).size!==edges.length)nativeUnavailable()
    return this.order.propose({proposalId,planRefJSON:reference(frame.planJSON),tasks})
  }
  async plan(planJSON:string,signal?:AbortSignal){
    if(signal?.aborted)nativeUnavailable()
    await this.registry.sourceIdentity(this.sessionID,signal)
    await this.order.admit(reference(planJSON),undefined,async()=>"unknown")
  }
  private async records(family:string,taskId:string|null,signal:AbortSignal){
    const channel=await this.registry.contextChannel(this.sessionID,signal)
    return listWorkRecords(channel,this.projectId,family,taskId,signal)
  }
  async task(task:unknown,signal:AbortSignal){
    if(signal.aborted)nativeUnavailable()
    const current=await this.order.current(),plan=parse(current.selection.planRefJSON)
    const frame=await this.registry.dispatchContext(this.sessionID,plan.key.id,signal)
    if(reference(frame.planJSON)!==current.selection.planRefJSON)throw new OwnerOrderHold("OWNER_ORDER_PLAN_CHANGED")
    const row=frame.entries.find((entry:any)=>same(parse(taskRecord(entry)).key,task))
    if(!row){
      if(!await this.derivedSelection(task,current,frame,signal))throw new OwnerOrderHold("OWNER_ORDER_TASK_NOT_SELECTED")
      await this.order.admit(reference(frame.planJSON),undefined,async()=>"unknown")
      await this.registry.sourceIdentity(this.sessionID,signal)
      return
    }
    // A canonical dependency closure is a governed descendant of the selected task, not a new
    // owner permission checkpoint. Preserve the original task reference/order as its ancestor.
    const ancestor=row.closedJSON&&current.selection.tasks.some((item:any)=>item.taskJSON===reference(row.taskJSON))?
      reference(row.taskJSON):reference(taskRecord(row))
    await this.order.admit(reference(frame.planJSON),ancestor,async prior=>{
      const entry=frame.entries.find((item:any)=>reference(item.taskJSON)===prior||reference(taskRecord(item))===prior)
      const key=entry?parse(taskRecord(entry)).key:parse(prior).key
      const assignments=await this.records("assignments",key.taskId,signal)
      const matching=assignments.filter(a=>same(a.payload?.task,key))
      // A fresh ACTIVE record is sufficient evidence of launch, not completion or acceptance.
      if(matching.some(a=>a.payload.state==="active"))return "started"
      const intents=await this.records("native-intents",key.taskId,signal)
      return intents.some(i=>i.payload?.operation==="start"&&i.payload.outcome==="confirmed"&&
        matching.some(a=>a.key.id===i.payload.assignment?.assignmentId))?"started":
        intents.some(i=>i.payload?.operation==="start"&&i.payload.outcome!=="rejected")?"unknown":"not-started"
    })
    if(signal.aborted)nativeUnavailable()
  }
  async assignment(key:unknown,generation:unknown,signal:AbortSignal){
    const expected=parse(contextJSON(generation))
    if(!/^(0|[1-9][0-9]*)$/.test(expected?.value??""))nativeUnavailable()
    // Admission asks which immutable task owns the CURRENT assignment. It does not change the
    // original command/selector/generation being replayed by a recovered driver.
    const channel=await this.registry.contextChannel(this.sessionID,signal)
    const exact=await sendContext(channel,"reads",contextJSON({formatVersion:2,projectId:this.projectId,
      operation:"read_assignments",subject:{key,generation}}),signal)
    let record:any
    if(exact.kind==="read"&&exact.data?.family==="assignments"&&same(exact.data.key,key))record=exact.data
    else if(exact.kind==="error"&&exact.code==="STALE_GENERATION"){
      const rows=await this.records("assignments",null,signal);record=rows.find(row=>same(row.key,key))
    }else nativeUnavailable()
    if(!record||BigInt(record.payload.generation.value)<BigInt(expected.value))nativeUnavailable()
    const a=record.payload
    await this.preparation({task:a.task,manifest:a.manifest,profile:a.profile,resources:a.requiredResources,
      reviewSubjects:a.reviewSubjects},signal,record.key.id)
  }
  async preparation(selection:unknown,signal:AbortSignal,assignmentId?:string){
    const supplied=parse(contextJSON(selection)),current=await this.order.current(),plan=parse(current.selection.planRefJSON)
    const frame=await this.registry.dispatchContext(this.sessionID,plan.key.id,signal)
    if(reference(frame.planJSON)!==current.selection.planRefJSON)throw new OwnerOrderHold("OWNER_ORDER_PLAN_CHANGED")
    const row=frame.entries.find((entry:any)=>same(parse(taskRecord(entry)).key,supplied.task))
    const projected=row?parse(row.closedJSON?parse(row.closedJSON).selectionJSON:row.selectionJSON):
      await this.derivedSelection(supplied.task,current,frame,signal)
    if(!projected)throw new OwnerOrderHold("OWNER_ORDER_TASK_NOT_SELECTED")
    if(!same(projected,supplied)){
      // Resource generations are reservation preconditions, not immutable task inputs. Acquiring
      // this exact assignment advances them. Only an explicit current canonical owned assignment
      // may reconcile that change; fresh preparation still requires the exact projected selection.
      if(typeof assignmentId!=="string"||!same({...projected,resources:[]},{...supplied,resources:[]}))
        throw new OwnerOrderHold("OWNER_ORDER_INPUTS_CHANGED")
      const actual=(await this.records("assignments",supplied.task.taskId,signal))
        .find(record=>record.key?.id===assignmentId)?.payload
      const resources=(items:any[])=>items.map(item=>item.resource??item)
      // Union seam: a recovered original replays its own reservation-time CAS selectors against
      // an already-acquired assignment whose claims have advanced. Any lifecycle state an owned
      // canonical assignment record can legitimately hold — including the terminal "stopped"
      // reached by a confirmed owner stop — may reconcile that drift, because the immutable
      // decision inputs (task/manifest/profile/reviewSubjects/controller/required resource
      // identities) are still compared exactly, and the original service command's own CAS
      // replay remains enforced by the service, not by this owner-order gate. States outside
      // this family (the foreign "finished" probe) still hold admission.
      if(!actual||!["reserved","bound","active","paused","stopped"].includes(actual.state)||
        !same(actual.task,supplied.task)||!same(actual.manifest,supplied.manifest)||!same(actual.profile,supplied.profile)||
        !same(actual.reviewSubjects,supplied.reviewSubjects)||
        actual.intendedExecution?.controllerId!==parse(frame.planJSON).payload.controllerId||
        !Array.isArray(supplied.resources)||!Array.isArray(projected.resources)||
        !same(actual.requiredResources,resources(supplied.resources))||
        !same(resources(projected.resources),resources(supplied.resources)))
        throw new OwnerOrderHold("OWNER_ORDER_INPUTS_CHANGED")
    }
    await this.task(supplied.task,signal)
  }
}

/** Shared exact paging discipline for controller-authorized work records (assignments, native
 * intents): list pages then read each exact record, refusing any shape drift. Reused by launch
 * admission and the owner-facing implementation status so both observe the same canonical bytes;
 * it never infers a state the service did not record. */
export async function listWorkRecords(channel:BoundWorkChannel,projectId:string,
  family:string,taskId:string|null,signal:AbortSignal):Promise<any[]>{
  let cursor:string|null=null;const visited=new Set<string>(),rows:any[]=[]
  do{
    const page=await sendContext(channel,"reads",contextJSON({formatVersion:2,projectId,
      operation:"list_work_records",subject:{family,taskId,pageSize:32,cursor}}),signal)
    if(page.kind!=="read"||!Array.isArray(page.data?.items)||typeof page.data.complete!=="boolean"||
      page.data.complete!==(page.data.nextCursor===null))nativeUnavailable()
    for(const item of page.data.items){
      if(rows.length>=8192||item.family!==family||item.key?.projectId!==projectId)nativeUnavailable()
      const record=await sendContext(channel,"reads",contextJSON({formatVersion:2,projectId,
        operation:"read_"+family.replaceAll("-","_"),subject:{key:item.key,
          ...(item.generation!==undefined?{generation:item.generation}:{digest:item.digest})}}),signal)
      if(record.kind!=="read"||record.data?.family!==family||!same(record.data.key,item.key))nativeUnavailable()
      rows.push(record.data)
    }
    cursor=page.data.nextCursor
    if(cursor!==null&&(typeof cursor!=="string"||visited.has(cursor)))nativeUnavailable()
    if(cursor)visited.add(cursor)
  }while(cursor)
  return rows
}
