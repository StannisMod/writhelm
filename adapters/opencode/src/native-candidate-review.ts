// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto"
import { closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import { exactJSON } from "./strict-json.js"
import { contextJSON } from "./native-context-codec.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import type { NativeCredentialRegistry } from "./native-credentials.js"
import type { CandidateDeliveryProfile, CandidateAssemblyResult } from "./native-result-retention.js"
import {sendContext} from "./native-context-protocol.js"
const parseStart=(raw:string)=>closedObject(exactJSON(raw,nativeUnavailable),
  ["formatVersion","sessionID","projectId","ticketJSON","ticketDigest","selectionJSON","startId"])

/** Uses service-issued exact binding and the existing held initial-start lifecycle, not a second
 * direct model client. Ordinary service tools publish the reviewer's canonical verification report. */
export class NativeCandidateReviewLifecycle {
  // Scheduling memory only: suppress redundant restore calls after this incarnation observed
  // real ACTIVE admission. Report reads and worker hooks still recheck current service authority.
  // A new lifecycle incarnation reconciles the original driver again; no cached authority persists.
  private readonly activeStarts=new Set<string>()
  constructor(private readonly registry:Pick<NativeCredentialRegistry,"issueCandidateReviewTicket"|"candidateReviewReport"|"candidateReviewStatus"> &
      Partial<Pick<NativeCredentialRegistry,"contextChannel">>,
    private readonly initial:Readonly<{runController:(selectionJSON:string,startId:string,signal:AbortSignal)=>Promise<unknown>}>,private readonly custody:LinuxNativeCustody,
    private readonly sessionID:string,private readonly projectId:string,
    private readonly prepareMissing?:(profile:CandidateDeliveryProfile,candidate:CandidateAssemblyResult,selection:string,signal:AbortSignal)=>Promise<Readonly<{phase:string;integrationAllowed:false}>>){}
  async advance(profile:CandidateDeliveryProfile,candidate:CandidateAssemblyResult,selectedJSON:string,signal:AbortSignal){
    if(signal.aborted)nativeUnavailable()
    const matched=[] as Array<{reviewId:string;ticketDigest:string;selectionJSON:string}>
    for(const entry of await this.custody.scan("candidate-review-start")){
      const record=closedObject(exactJSON(entry.raw,nativeUnavailable),["formatVersion","sessionID","projectId","ticketJSON","ticketDigest","selectionJSON","startId"])
      if(record.formatVersion?.value!=="1"||record.sessionID!==this.sessionID||record.projectId!==this.projectId||typeof record.ticketJSON!=="string"||
        typeof record.startId!=="string"||!uuidPattern.test(record.startId)||typeof record.ticketDigest!=="string"||
        createHash("sha256").update(record.ticketJSON).digest("hex")!==record.ticketDigest||
        await this.custody.read("candidate-review-start",record.startId)!==entry.raw)nativeUnavailable()
      const ticket=exactJSON(record.ticketJSON,nativeUnavailable)
      if(ticket.projectId!==this.projectId||ticket.reviewId!==record.startId)nativeUnavailable()
      if(ticket.assemblyId!==profile.operationId||ticket.checkPlanId!==profile.testPlanId||
        contextJSON(ticket.plan)!==contextJSON(exactJSON(profile.planRefJSON,nativeUnavailable)))continue
      if(ticket.candidate?.repositoryId!==profile.head.repositoryId||ticket.candidate?.retainedLocatorId!==profile.candidateId||
        ticket.candidate?.dirtyContentDigest!==null||contextJSON(ticket.candidate?.commit)!==contextJSON(candidate.commit)||contextJSON(ticket.candidate?.tree)!==contextJSON(candidate.tree)||
        contextJSON(ticket.selected)!==contextJSON(exactJSON(selectedJSON,nativeUnavailable)))nativeUnavailable()
      matched.push({reviewId:record.startId,ticketDigest:record.ticketDigest,selectionJSON:record.selectionJSON})
    }
    if(!matched.length)return this.prepareMissing?this.prepareMissing(profile,candidate,selectedJSON,signal):
      {phase:"waiting-for-review-assignment" as const,integrationAllowed:false as const}
    if(matched.length!==1)nativeUnavailable()
    const review=matched[0]!
    const observed=await this.registry.candidateReviewStatus(this.sessionID,review.reviewId,review.ticketDigest,signal)
    if(observed.kind==="pending"){
      const retainedHold=await this.custody.read("candidate-review-start-hold",review.reviewId)
      if(retainedHold!==undefined){
        const hold=closedObject(exactJSON(retainedHold,nativeUnavailable),["formatVersion","reviewId","ticketDigest","phase","reason"])
        if(hold.reviewId!==review.reviewId||hold.ticketDigest!==review.ticketDigest)nativeUnavailable()
        return {phase:"review-start-held" as const,reviewId:review.reviewId,reason:hold.reason,integrationAllowed:false as const}
      }
      // A retained ticket is not proof that initial-start completed. Reconcile only the same
      // original driver/IDs; its native held/unknown protocol prevents a second prompt.
      if(this.activeStarts.has(review.reviewId))return {phase:"review-pending" as const,reviewId:review.reviewId,integrationAllowed:false as const}
      const status=await this.initial.runController(review.selectionJSON,review.reviewId,signal) as any
      if(["active-admission-confirmed","active-admission-restored"].includes(status?.phase))this.activeStarts.add(review.reviewId)
      if(status?.phase==="start-intent-held"&&status.outcome?.kind==="settled"&&status.outcome.outcome?.kind==="rejected"){
        const reason=status.outcome.outcome.code
        if(typeof reason!=="string"||!/^[A-Z_]{1,64}$/.test(reason))nativeUnavailable()
        await this.custody.retain("candidate-review-start-hold",review.reviewId,contextJSON({formatVersion:1,
          reviewId:review.reviewId,ticketDigest:review.ticketDigest,phase:"review-start-held",reason}))
        return {phase:"review-start-held" as const,reviewId:review.reviewId,reason,integrationAllowed:false as const}
      }
      return {phase:"review-pending" as const,reviewId:review.reviewId,integrationAllowed:false as const}
    }
    const row=exactJSON(observed.reportJSON,nativeUnavailable),report=row.payload
    if(!report||!Array.isArray(report.findings)||!Array.isArray(report.limits))nativeUnavailable()
    const phase=report.findings.some((finding:any)=>finding.blocking===true)?"review-blocked" as const:
      report.limits.length?"review-limited" as const:"review-recorded" as const
    return {phase,reviewId:review.reviewId,reportRefJSON:observed.reportRefJSON,reportJSON:observed.reportJSON,integrationAllowed:false as const}
  }
  async start(ticketJSON:string,signal:AbortSignal,assignmentSelectorJSON?:string){
    if(signal.aborted)nativeUnavailable()
    const issued=await this.registry.issueCandidateReviewTicket(this.sessionID,ticketJSON,signal)
    const ticket=exactJSON(issued.ticketJSON,nativeUnavailable)
    if(ticket.projectId!==this.projectId||typeof ticket.reviewId!=="string"||!uuidPattern.test(ticket.reviewId)||
      typeof ticket.contextId!=="string"||!uuidPattern.test(ticket.contextId)||ticket.assignment?.generation?.value!=="0"||
      typeof ticket.assignment?.assignmentId!=="string"||!uuidPattern.test(ticket.assignment.assignmentId)||
      ticket.binding?.family!=="assignment-bindings"||ticket.binding.key?.projectId!==this.projectId||
      ticket.binding.key?.assignmentId!==ticket.assignment.assignmentId||ticket.binding.key?.generation?.value!=="0"||
      createHash("sha256").update(issued.ticketJSON).digest("hex")!==issued.ticketDigest)nativeUnavailable()
    const previous=await this.custody.read("candidate-review-start",ticket.reviewId)
    let assignment:any
    if(previous!==undefined){
      const old=parseStart(previous)
      if(old.ticketJSON!==issued.ticketJSON||old.ticketDigest!==issued.ticketDigest)nativeUnavailable()
      assignment=exactJSON(old.selectionJSON,nativeUnavailable).assignment
    }else if(assignmentSelectorJSON!==undefined)assignment=exactJSON(assignmentSelectorJSON,nativeUnavailable)
    else{
      if(!this.registry.contextChannel)nativeUnavailable()
      const channel=await this.registry.contextChannel(this.sessionID,signal)
      if(channel.scope!=="controller"||channel.projectID!==this.projectId)nativeUnavailable()
      let cursor:string|null=null;const seen=new Set<string>()
      do{
        const page=await sendContext(channel,"reads",contextJSON({formatVersion:2,projectId:this.projectId,
          operation:"list_work_records",subject:{family:"assignments",taskId:null,pageSize:32,cursor}}),signal)
        if(page.kind!=="read"||!Array.isArray(page.data?.items))nativeUnavailable()
        for(const item of page.data.items)if(item.family==="assignments"&&item.key?.projectId===this.projectId&&item.key.id===ticket.assignment.assignmentId){
          if(assignment)nativeUnavailable()
          assignment={family:"assignments",key:item.key,generation:item.generation}
        }
        cursor=page.data.nextCursor
        if(cursor!==null&&(typeof cursor!=="string"||seen.has(cursor)||seen.size>=256))nativeUnavailable()
        if(cursor)seen.add(cursor)
      }while(cursor)
    }
    if(assignment?.family!=="assignments"||assignment.key?.projectId!==this.projectId||
      assignment.key?.id!==ticket.assignment.assignmentId||!/^(0|[1-9][0-9]*)$/.test(assignment.generation?.value??""))nativeUnavailable()
    const selectionJSON=contextJSON({assignment,binding:ticket.binding})
    const original=JSON.stringify({formatVersion:1,sessionID:this.sessionID,projectId:this.projectId,
      ticketJSON:issued.ticketJSON,ticketDigest:issued.ticketDigest,selectionJSON,startId:ticket.reviewId})
    if(previous!==undefined&&previous!==original)nativeUnavailable()
    if(previous===undefined&&!await this.custody.retain("candidate-review-start",ticket.reviewId,original))nativeUnavailable()
    if(signal.aborted)nativeUnavailable()
    // Repeated/unknown starts use precisely the same retained initial driver. That driver rechecks
    // canonical authority and never creates a fresh native prompt after an uncertain original.
    const status=await this.initial.runController(selectionJSON,ticket.reviewId,signal)
    if(["active-admission-confirmed","active-admission-restored"].includes((status as any)?.phase))this.activeStarts.add(ticket.reviewId)
    return {phase:"candidate-review-start",reviewId:ticket.reviewId,ticketDigest:issued.ticketDigest,status,integrationAllowed:false}
  }
  async report(reviewId:string,reportRefJSON:string,signal:AbortSignal){
    if(!uuidPattern.test(reviewId)||signal.aborted)nativeUnavailable()
    const raw=await this.custody.read("candidate-review-start",reviewId)
    if(raw===undefined)nativeUnavailable()
    const original=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","sessionID","projectId","ticketJSON","ticketDigest","selectionJSON","startId"])
    if(original.formatVersion?.value!=="1"||original.sessionID!==this.sessionID||original.projectId!==this.projectId||original.startId!==reviewId||
      typeof original.ticketJSON!=="string"||typeof original.ticketDigest!=="string"||
      createHash("sha256").update(original.ticketJSON).digest("hex")!==original.ticketDigest)nativeUnavailable()
    // Exact canonical report from the scoped service, not a callback's semantic review assertion.
    return this.registry.candidateReviewReport(this.sessionID,reviewId,reportRefJSON,original.ticketDigest,signal)
  }
}
