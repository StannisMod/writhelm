// SPDX-License-Identifier: AGPL-3.0-only
import { isLosslessNumber } from "lossless-json"
import { exactJSON, exactLoopback } from "./strict-json.js"
import { setTimeout as wait } from "node:timers/promises"
import { contextJSON } from "./native-context-codec.js"
import { createHash } from "node:crypto"
import path from "node:path"

export function nativeUnavailable(): never { throw new Error("native runtime unavailable or forbidden") }
/** Known read admission/unavailability, not revoked/missing authority and never an effect receipt.
 * Contains only an allowlisted status, not a response body, credential or provider payload. */
export class NativeRuntimeReadHold extends Error {
  constructor(readonly status:429|503){super(`native runtime read held (${status})`);this.name="NativeRuntimeReadHold"}
}
/** Closed cross-table with the service wire mapping (backend HttpAdapter.refusalWire, pinned by
 * HttpAdapterRefusalWirePinTest): these 429 body codes mean the ingress holds leases or reply
 * budget — not a spreadable one-second RATE window — so a client must not re-enter it in a
 * sub-second spread. RATE_LIMIT and unreadable legacy bodies keep the historical spread. */
const admissionHeldRefusalCodes = new Set(["ADMISSION_TOTAL","ADMISSION_STATEFUL","ADMISSION_CONTROL","ADMISSION_BYTES"])
/** Bounded refusal-body classification. Never returns a body, credential or provider payload. */
async function admissionRefusalHeld(response: Response): Promise<boolean> {
  try {
    if (!response.body) return false
    const reader = response.body.getReader(), parts: Uint8Array[] = []; let size = 0
    try {
      while (true) {
        const next = await reader.read(); if (next.done) break
        size += next.value.byteLength
        if (size > 4096) { await reader.cancel(); return false }
        parts.push(next.value)
      }
    } finally { reader.releaseLock() }
    const value = exactJSON(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)), nativeUnavailable)
    return typeof value.code === "string" && admissionHeldRefusalCodes.has(value.code)
  } catch { return false }
}
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export function closedObject(value: unknown, names: readonly string[]): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).sort().join(",") !== [...names].sort().join(",")) nativeUnavailable()
  return value as Record<string, any>
}
export type NativeIdentity = Readonly<{
  storeId: string; projectId: string; controllerId: string; principalId: string; credentialId: string
  scope: "controller" | "assignment"; delegationId: string | null; assignmentId: string | null; executionGeneration: string | null
}>
export type NativeStatus = Readonly<{
  active: boolean; prepare: boolean; dispatch: boolean; pause: boolean; delivery: boolean; quiescent: boolean
  freshEnvelope: boolean; freshPause: boolean
  bindingJSON: string | null; nativeHostId: string | null; nativeSessionId: string | null
  intentId: string | null; intentOperation: string | null; attemptId: string | null; envelopeDigest: string | null
}>
export type NativeSubject = Readonly<{ assignmentId: string; executionGeneration: string; bindingJSON: string }>
export type NativeWorkerHostProfile=Readonly<{formatVersion:1;kind:"worker-host-profile-v1";
  storeId:string;projectId:string;controllerId:string;originHostId:string;originSessionID:string;originEpoch:string;
  workRoot:string;root:string;hostId:string;transportOrigin:string;serviceProof:string;transportProof:string}>

/** Real bounded HTTP private-host projection. The private host proof is not a work permission:
 * the service reauthenticates the actual scoped token at current H for every request. */
export class NativeRuntimeClient {
  /** Private trusted bootstrap only. No model tool, new planner, provider call or start permit. */
  async workerHostProfile(token:string,originSessionID:string,workRoot:string,signal?:AbortSignal):Promise<NativeWorkerHostProfile>{
    if(!/^ses_[A-Za-z0-9_-]{1,128}$/.test(originSessionID)||!path.isAbsolute(workRoot))nativeUnavailable()
    const value=closedObject(await this.request(token,{operation:"worker-host-profile"},signal),
      ["formatVersion","kind","storeId","projectId","controllerId","originHostId","originSessionID","originEpoch",
        "workRoot","root","hostId","transportOrigin","serviceProof","transportProof"])
    if(value.formatVersion?.value!=="1"||value.kind!=="worker-host-profile-v1"||value.storeId!==this.storeId||
      value.projectId!==this.projectId||value.controllerId!==this.controllerId||value.originHostId!==this.hostId||
      value.originSessionID!==originSessionID||typeof value.originEpoch!=="string"||!/^[a-f0-9]{64}$/.test(value.originEpoch)||
      value.workRoot!==workRoot||typeof value.root!=="string"||!path.isAbsolute(value.root)||path.normalize(value.root)!==value.root||
      value.root===workRoot||value.root.startsWith(workRoot+path.sep)||workRoot.startsWith(value.root+path.sep)||
      typeof value.hostId!=="string"||!uuidPattern.test(value.hostId)||value.hostId===this.hostId||
      typeof value.transportOrigin!=="string")nativeUnavailable()
    exactLoopback(value.transportOrigin,nativeUnavailable)
    const proof=(raw:unknown):raw is string=>typeof raw==="string"&&/^[A-Za-z0-9_-]{43}$/.test(raw)&&
      Buffer.from(raw,"base64url").toString("base64url")===raw&&raw!==this.#proof
    if(!proof(value.serviceProof)||!proof(value.transportProof)||value.serviceProof===value.transportProof)nativeUnavailable()
    return Object.freeze({...value,formatVersion:1}) as NativeWorkerHostProfile
  }
  async candidateReviewInputPreparation(token:string,planRefJSON:string,assemblyId:string,checkPlanId:string,rationale:string,signal?:AbortSignal){
    if(!uuidPattern.test(assemblyId)||!uuidPattern.test(checkPlanId)||!rationale.trim()||Buffer.byteLength(rationale)>65536)nativeUnavailable()
    const value=closedObject(await this.request(token,{operation:"candidate-review-inputs",planRefJSON,assemblyId,checkPlanId,rationale},signal,4*1024*1024),
      ["formatVersion","kind","planRefJSON","assemblyId","checkPlanId","selectedJSON","assessmentCommandJSON","knowledgeCommandJSON","applicabilityCommandJSON"])
    if(value.kind!=="candidate-review-inputs"||value.planRefJSON!==planRefJSON||value.assemblyId!==assemblyId||value.checkPlanId!==checkPlanId||
      ![value.selectedJSON,value.assessmentCommandJSON,value.knowledgeCommandJSON,value.applicabilityCommandJSON].every(v=>typeof v==="string"))nativeUnavailable()
    return {selectedJSON:value.selectedJSON as string,assessmentCommandJSON:value.assessmentCommandJSON as string,
      knowledgeCommandJSON:value.knowledgeCommandJSON as string,applicabilityCommandJSON:value.applicabilityCommandJSON as string}
  }
  async candidateReviewPreparation(token:string,planRefJSON:string,assemblyId:string,checkPlanId:string,signal?:AbortSignal){
    if(!uuidPattern.test(assemblyId)||!uuidPattern.test(checkPlanId))nativeUnavailable()
    const value=closedObject(await this.request(token,{operation:"candidate-review-preparation",planRefJSON,assemblyId,checkPlanId},signal,4*1024*1024),
      ["formatVersion","kind","taskCommandJSON","manifestCommandJSON","selectionJSON","preparationId","ticketBasisJSON"])
    if(value.kind!=="candidate-review-preparation"||![value.taskCommandJSON,value.manifestCommandJSON,value.selectionJSON,value.ticketBasisJSON].every(v=>typeof v==="string")||
      typeof value.preparationId!=="string"||!uuidPattern.test(value.preparationId))nativeUnavailable()
    const basis=exactJSON(value.ticketBasisJSON,nativeUnavailable),selection=exactJSON(value.selectionJSON,nativeUnavailable)
    if(basis.projectId!==this.projectId||basis.controllerId!==this.controllerId||basis.assemblyId!==assemblyId||basis.checkPlanId!==checkPlanId||
      contextJSON(basis.plan)!==contextJSON(exactJSON(planRefJSON,nativeUnavailable))||
      selection.task?.projectId!==this.projectId||!Array.isArray(selection.reviewSubjects)||!selection.reviewSubjects.length||
      contextJSON(selection.reviewSubjects)!==contextJSON(basis.selected))nativeUnavailable()
    return {taskCommandJSON:value.taskCommandJSON as string,manifestCommandJSON:value.manifestCommandJSON as string,
      selectionJSON:value.selectionJSON as string,preparationId:value.preparationId as string,ticketBasisJSON:value.ticketBasisJSON as string}
  }
  async candidateReviewStatus(token:string,reviewId:string,ticketDigest:string,signal?:AbortSignal){
    if(!uuidPattern.test(reviewId)||!/^[0-9a-f]{64}$/.test(ticketDigest))nativeUnavailable()
    const value=await this.request(token,{operation:"candidate-review-status",reviewId},signal,4*1024*1024)
    if(value.kind==="candidate-review-pending"){
      closedObject(value,["formatVersion","kind","ticketDigest"])
      if(value.ticketDigest!==ticketDigest)nativeUnavailable()
      return {kind:"pending" as const}
    }
    closedObject(value,["formatVersion","kind","ticketDigest","reportJSON","integrationAllowed","reportRefJSON"])
    if(value.kind!=="candidate-review-report"||value.ticketDigest!==ticketDigest||value.integrationAllowed!==false||typeof value.reportRefJSON!=="string")nativeUnavailable()
    const report=await this.candidateReviewReport(token,reviewId,value.reportRefJSON,ticketDigest,signal)
    if(report.reportJSON!==value.reportJSON)nativeUnavailable()
    return {kind:"report" as const,...report,reportRefJSON:value.reportRefJSON as string}
  }
  async candidateReviewReport(token:string,reviewId:string,reportRefJSON:string,ticketDigest:string,signal?:AbortSignal){
    if(!uuidPattern.test(reviewId)||!/^[0-9a-f]{64}$/.test(ticketDigest))nativeUnavailable()
    const reference=exactJSON(reportRefJSON,nativeUnavailable)
    if(reference.family!=="verification-reports")nativeUnavailable()
    const value=closedObject(await this.request(token,{operation:"candidate-review-report",reviewId,reportRefJSON},signal,4*1024*1024),
      ["formatVersion","kind","ticketDigest","reportJSON","integrationAllowed"])
    if(value.kind!=="candidate-review-report"||value.ticketDigest!==ticketDigest||value.integrationAllowed!==false||typeof value.reportJSON!=="string")nativeUnavailable()
    const report=exactJSON(value.reportJSON,nativeUnavailable)
    if(report.family!==reference.family||contextJSON(report.key)!==contextJSON(reference.key)||
      createHash("sha256").update(value.reportJSON,"utf8").digest("hex")!==reference.digest)nativeUnavailable()
    return {reportJSON:value.reportJSON as string,integrationAllowed:false as const}
  }
  async issueCandidateReviewTicket(token:string,ticketJSON:string,signal?:AbortSignal){
    if(Buffer.byteLength(ticketJSON)>262144)nativeUnavailable()
    const expected=exactJSON(ticketJSON,nativeUnavailable)
    const value=closedObject(await this.request(token,{operation:"candidate-review-ticket",ticketJSON},signal,1024*1024),
      ["formatVersion","kind","ticketJSON","ticketDigest"])
    if(value.kind!=="candidate-review-ticket"||typeof value.ticketJSON!=="string"||Buffer.byteLength(value.ticketJSON)>262144||
      value.ticketDigest!==createHash("sha256").update(value.ticketJSON,"utf8").digest("hex")||
      contextJSON(exactJSON(value.ticketJSON,nativeUnavailable))!==contextJSON(expected))nativeUnavailable()
    return {ticketJSON:value.ticketJSON as string,ticketDigest:value.ticketDigest as string}
  }
  async candidateDelivery(token:string,planRefJSON:string,signal?:AbortSignal){
    const raw=await this.request(token,{operation:"candidate-delivery",planRefJSON},signal,4*1024*1024)
    if(raw.kind==="pending"){closedObject(raw,["formatVersion","kind"]);return null}
    const value=closedObject(raw,["formatVersion","kind","selectedJSON","inputsJSON","excludedReviewersJSON"])
    if(value.kind!=="ready"||typeof value.selectedJSON!=="string"||typeof value.inputsJSON!=="string")nativeUnavailable()
    const selected=exactJSON(value.selectedJSON,nativeUnavailable),inputs=exactJSON(value.inputsJSON,nativeUnavailable)
    if(!Array.isArray(selected)||!selected.length||!Array.isArray(inputs)||selected.length!==inputs.length)nativeUnavailable()
    const excludedReviewers=exactJSON(value.excludedReviewersJSON,nativeUnavailable)
    if(!Array.isArray(excludedReviewers)||!excludedReviewers.length||excludedReviewers.some(id=>typeof id!=="string"||!uuidPattern.test(id)))nativeUnavailable()
    return {selectedJSON:value.selectedJSON,inputs,excludedReviewers}
  }
  async candidateTestPlan(token:string,planRefJSON:string,signal?:AbortSignal){
    const value=closedObject(await this.request(token,{operation:"candidate-test-plan",planRefJSON},signal,4*1024*1024),["formatVersion","basis","planJSON"])
    const ref=exactJSON(planRefJSON,nativeUnavailable),plan=exactJSON(value.planJSON,nativeUnavailable)
    if(ref.family!=="dispatch-plans"||plan.family!==ref.family||contextJSON(plan.key)!==contextJSON(ref.key)||
      createHash("sha256").update(value.planJSON,"utf8").digest("hex")!==ref.digest||!Array.isArray(plan.payload?.candidateChecks)||!plan.payload.candidateChecks.length)nativeUnavailable()
    return plan.payload.candidateChecks as Array<{checkId:string;command:string[];safeRepeat:boolean;dependencies:string[]}>
  }
  async importCleanupPlan(token:string,intentId:string,signal?:AbortSignal){
    if(!uuidPattern.test(intentId))nativeUnavailable()
    const p=closedObject(await this.request(token,{operation:"import-cleanup-plan",intentId},signal,3*1024*1024),
      ["formatVersion","intentId","requestBase64","fenceBase64"])
    if(p.intentId!==intentId)nativeUnavailable()
    const bytes=(v:unknown)=>{
      if(typeof v!=="string"||v.length>1900000)nativeUnavailable()
      const b=Buffer.from(v,"base64");if(b.toString("base64")!==v)nativeUnavailable();return b
    }
    return {request:bytes(p.requestBase64),fence:bytes(p.fenceBase64)}
  }
  async importEnrollment(token:string,signal?:AbortSignal){
    const p=closedObject(await this.request(token,{operation:"import-enrollment"},signal),
      ["formatVersion","rootBinding","sessionId","generation","sourceRoot"])
    if(typeof p.rootBinding!=="string"||!/^[0-9a-f]{64}$/.test(p.rootBinding)||
      typeof p.sessionId!=="string"||!p.sessionId.startsWith("ses")||
      typeof p.generation!=="string"||!/^(0|[1-9][0-9]{0,18})$/.test(p.generation)||
      typeof p.sourceRoot!=="string"||!p.sourceRoot.length)nativeUnavailable()
    return p as {rootBinding:string;sessionId:string;generation:string;sourceRoot:string}
  }
  async importGitPlan(token:string,importId:string,signal?:AbortSignal){
    if(!uuidPattern.test(importId))nativeUnavailable()
    const p=closedObject(await this.request(token,{operation:"import-git-plan",importId},signal,4*1024*1024),
      ["formatVersion","projectId","importId","rootBinding","cleanupPlan","sources"])
    if(p.projectId!==this.projectId||p.importId!==importId||!Array.isArray(p.sources))nativeUnavailable()
    return {formatVersion:1,projectId:p.projectId,importId:p.importId,rootBinding:p.rootBinding,cleanupPlan:p.cleanupPlan,sources:p.sources} as import("./native-import-git.js").ImportGitPlan
  }
  async importOwnershipPlan(token:string,importId:string,transferId:string,signal?:AbortSignal){
    if(!uuidPattern.test(importId)||!uuidPattern.test(transferId))nativeUnavailable()
    const p=closedObject(await this.request(token,{operation:"import-ownership-plan",importId,transferId},signal,65536),
      ["formatVersion","importId","transferId","requests"])
    if(p.importId!==importId||p.transferId!==transferId||!Array.isArray(p.requests))nativeUnavailable()
    return {formatVersion:1,importId,transferId,requests:p.requests} as import("./native-import-ownership.js").ImportOwnershipPlan
  }
  async importMode(token:string,signal?:AbortSignal){
    const p=closedObject(await this.request(token,{operation:"import-mode"},signal),
      ["formatVersion","importId","phase","version","generation","role","onboardingEligible"])
    if(!["planner","importer","awaiting-consent","held"].includes(p.role)||
      p.importId!==null&&(typeof p.importId!=="string"||!uuidPattern.test(p.importId)))nativeUnavailable()
    return p as {role:"planner"|"importer"|"awaiting-consent"|"held";importId:string|null;
      phase:string|null;version:string|null;generation:string|null;onboardingEligible:boolean}
  }
  async candidateTestPermit(token:string,assemblyJSON:string,planRefJSON:string,jobJSON:string,signal?:AbortSignal){
    const value=closedObject(await this.request(token,{operation:"candidate-test-permit",assemblyJSON,planRefJSON,jobJSON},signal),
      ["formatVersion","kind","jobDigest","planDigest","assemblyDigest"])
    if(value.kind!=="candidate-test-permit"||value.jobDigest!==createHash("sha256").update(jobJSON).digest("hex")||
      value.assemblyDigest!==createHash("sha256").update(assemblyJSON).digest("hex")||value.planDigest!==exactJSON(planRefJSON,nativeUnavailable).digest)nativeUnavailable()
    return true
  }
  async candidateAssemblyPermit(token:string,requestJSON:string,signal?:AbortSignal):Promise<boolean>{
    const result=closedObject(await this.request(token,{operation:"candidate-assembly-permit",requestJSON},signal),
      ["formatVersion","basis","requestDigest","kind"])
    if(result.kind!=="candidate-assembly-permit"||result.requestDigest!==createHash("sha256").update(requestJSON,"utf8").digest("hex"))nativeUnavailable()
    return true
  }
  readonly #origin: string
  readonly #proof: string
  readonly #fetcher: typeof fetch
  constructor(origin: string, proof: string, readonly storeId: string,
    readonly projectId: string, readonly controllerId: string, readonly hostId: string,
    fetcher: typeof fetch = fetch) {
    this.#origin = origin; this.#proof = proof; this.#fetcher = fetcher
    exactLoopback(origin, nativeUnavailable)
    if (![storeId, projectId, controllerId, hostId].every(s => uuidPattern.test(s))
      || !/^[A-Za-z0-9_-]{43}$/.test(proof) || Buffer.from(proof, "base64url").toString("base64url") !== proof) nativeUnavailable()
  }
  private async request(token: string, value: Record<string, unknown>, signal?: AbortSignal, maximum = 16384) {
    if (!new RegExp(`^wh1\\.${this.storeId}\\.[0-9a-f-]{36}\\.[A-Za-z0-9_-]{43}$`).test(token)) nativeUnavailable()
    const body = JSON.stringify({ formatVersion: 1, projectId: this.projectId, ...value })
    const receipt=value.operation==="original-result-receipt"
    const candidate=typeof value.operation==="string"&&value.operation.startsWith("candidate-")
    if (Buffer.byteLength(body) > (receipt ? 4*1024*1024+16384 : candidate?4*1024*1024:16384)) nativeUnavailable()
    const deadline = signal ? AbortSignal.any([signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000)
    const send = () => this.#fetcher(this.#origin + (receipt?"/internal/native/receipt/v1":candidate?"/internal/native/candidate/v1":"/internal/native/v1"), { method: "POST", redirect: "error", credentials: "omit",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token, "X-Writhelm-Native-Proof": this.#proof },
      body, signal: deadline })
    // This endpoint contains read projections, coalesced hints, and exact retained bootstrap-profile
    // preparation (which never starts a host/session or grants authority). An ingress
    // refusal may be recaptured at fresh H; never retry synthetic/interrupt/work commands here.
    // Connection refusal is explicit non-execution exactly like an ingress 429, so an ordinary
    // service restart is ridden out with the SAME request bytes inside the one finite budget.
    let response: Response
    let heldRefusals = 0
    let attempts = 0
    for (let retry = 0; ; retry++) {
      try { response = await send(); attempts++ }
      catch (error) {
        if (deadline.aborted || !(error instanceof TypeError) || retry >= 48) throw error
        await wait(Math.min(250*(retry+1),1000)+Math.floor(Math.random()*250), undefined, { signal: deadline })
        continue
      }
      if (response.status !== 429 || retry >= 48) break
      // ADMISSION_TOTAL/STATEFUL/CONTROL/BYTES: the ingress holds leases/budget (measured
      // 2026-12-29 incident: a sub-second re-entry spread fed a self-sustaining saturation
      // loop for over an hour). One bounded second-scale recheck, then a read-only hold.
      if (await admissionRefusalHeld(response)) {
        if (++heldRefusals > 1) break
        await wait(2000, undefined, { signal: deadline })
        continue
      }
      // RATE_LIMIT (or an unreadable legacy body): read-only ingress refusal has no external
      // effect. Spread competing readers rather than synchronizing all worker identities on
      // the same fixed retry boundary; keep one deadline.
      await wait(Math.min(250*(retry+1),1000)+Math.floor(Math.random()*250), undefined, { signal: deadline })
    }
    if (!response.ok) {
      if(response.status===409&&value.operation==="candidate-review-preparation"&&response.body){
        const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0
        try{
          while(true){
            const next=await reader.read();if(next.done)break
            size+=next.value.byteLength
            if(size>4096){await reader.cancel();nativeUnavailable()}
            parts.push(next.value)
          }
        }finally{reader.releaseLock()}
        const failure=closedObject(exactJSON(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts)),nativeUnavailable),
          ["formatVersion","kind","code"])
        if(failure.formatVersion?.value==="1"&&failure.kind==="error"&&failure.code==="REVIEW_COMPATIBILITY_ASSESSMENT_REQUIRED")
          throw new ReviewCompatibilityAssessmentRequired()
        nativeUnavailable()
      }
      await response.body?.cancel()
      if(response.status===429||response.status===503){
        // P1c: one bounded, redacted stderr line at final read-hold exhaustion — the measured
        // 2026-12-29 loop was invisible everywhere, including the plugin's own stderr.
        try{process.stderr.write(`Writhelm native ingress read held (${response.status}) after ${attempts} attempt(s); the read stopped pending admission recovery\n`)}
        catch{/* best-effort visibility only; never mask the thrown hold */}
        throw new NativeRuntimeReadHold(response.status)
      }
      nativeUnavailable()
    }
    if (!response.body) nativeUnavailable()
    const parts: Uint8Array[] = []; let bytes = 0
    const reader = response.body.getReader()
    try {
      while (true) { const next = await reader.read(); if (next.done) break
        bytes += next.value.byteLength
        if (bytes > maximum) { await reader.cancel(); nativeUnavailable() }
        parts.push(next.value)
      }
    } finally { reader.releaseLock() }
    const valueJSON = exactJSON(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)), nativeUnavailable)
    if (!isLosslessNumber(valueJSON.formatVersion) ||
      !(valueJSON.formatVersion.value==="1" || valueJSON.formatVersion.value==="2"&&
        ["planner-task-progress","worker-context","assignment-context"].includes(String(value.operation)))) nativeUnavailable()
    return valueJSON
  }
  async identity(token: string, signal?: AbortSignal, sourceRead = false): Promise<NativeIdentity> {
    const value = closedObject(await this.request(token, { operation: sourceRead ? "source-identity" : "identity" }, signal),
      ["formatVersion", "storeId", "projectId", "controllerId", "nativeHostId", "principalId", "credentialId", "scope", "delegationId", "assignmentId", "executionGeneration"])
    if (value.storeId !== this.storeId || value.projectId !== this.projectId || value.controllerId !== this.controllerId
      || value.nativeHostId !== this.hostId || !uuidPattern.test(value.principalId) || !uuidPattern.test(value.credentialId)
      || token.split(".")[2] !== value.credentialId || !["controller", "assignment"].includes(value.scope)) nativeUnavailable()
    if (value.scope === "controller" ? value.delegationId !== null || value.assignmentId !== null || value.executionGeneration !== null
      : !uuidPattern.test(value.delegationId) || !uuidPattern.test(value.assignmentId) || !/^(0|[1-9][0-9]{0,18})$/.test(value.executionGeneration)
        || BigInt(value.executionGeneration) > 9223372036854775807n) nativeUnavailable()
    return Object.freeze({ storeId: value.storeId, projectId: value.projectId, controllerId: value.controllerId,
      principalId: value.principalId, credentialId: value.credentialId, scope: value.scope,
      delegationId: value.delegationId, assignmentId: value.assignmentId, executionGeneration: value.executionGeneration })
  }
  async controllerPlanningAdmission(token:string,signal:AbortSignal){
    const value=closedObject(await this.request(token,{operation:"controller-planning-admission"},signal),
      ["formatVersion","basis","controllerId","canContinue"])
    if(value.controllerId!==this.controllerId||typeof value.canContinue!=="boolean")nativeUnavailable()
    return value.canContinue as boolean
  }
  async plannerTaskProgress(token:string,taskReferenceJSON:string,signal:AbortSignal){
    const raw=await this.request(token,{operation:"planner-task-progress",taskReferenceJSON},signal,4*1024*1024)
    const version=(raw as any)?.formatVersion?.value
    const value=closedObject(raw,
      version==="2"?["formatVersion","basis","controllerId","taskReferenceJSON","plans","integrationStates","notices"]:
        ["formatVersion","basis","controllerId","taskReferenceJSON","plans","integrationStates"])
    if(!["1","2"].includes(version))nativeUnavailable()
    if(value.controllerId!==this.controllerId||contextJSON(exactJSON(value.taskReferenceJSON,nativeUnavailable))!==
      contextJSON(exactJSON(taskReferenceJSON,nativeUnavailable))||!Array.isArray(value.plans)||value.plans.length>256||
      !Array.isArray(value.integrationStates)||value.integrationStates.length>256)nativeUnavailable()
    const notices=version==="2"?value.notices:[]
    if(!Array.isArray(notices)||notices.length>256||notices.some(n=>n.kind!=="worker-memory-available"||
      Object.keys(n).sort().join(",")!=="kind,reference"||n.reference?.family!=="memory"||
      Object.keys(n.reference??{}).sort().join(",")!=="digest,family,key"||
      Object.keys(n.reference?.key??{}).sort().join(",")!=="id,projectId,revision"||
      n.reference?.key?.projectId!==this.projectId||!uuidPattern.test(n.reference?.key?.id)||
      !/^(0|[1-9][0-9]{0,18})$/.test(n.reference?.key?.revision?.value??"")||
      BigInt(n.reference.key.revision.value)>9223372036854775807n||
      !/^[a-f0-9]{64}$/.test(n.reference?.digest)))nativeUnavailable()
    return {...value,plans:value.plans,integrationStates:value.integrationStates,notices}
  }
  async reservationRetryEligibility(token:string,reservationJSON:string,signal?:AbortSignal):Promise<"definitive-refusal"|"hold"> {
    if(typeof reservationJSON!=="string"||Buffer.byteLength(reservationJSON)>8192)nativeUnavailable()
    const value=closedObject(await this.request(token,{operation:"reservation-retry",reservationJSON},signal),["formatVersion","kind"])
    if(value.kind!=="definitive-refusal"&&value.kind!=="hold")nativeUnavailable()
    return value.kind
  }
  /** Missing is only a current-head observation, never permission for a new effect or retry. */
  async originalResultReceipt(token:string,commandJSON:string,signal?:AbortSignal):Promise<"match"|"missing"|"hold"> {
    if(typeof commandJSON!=="string"||Buffer.byteLength(commandJSON)>2*1024*1024)nativeUnavailable()
    const value=closedObject(await this.request(token,{operation:"original-result-receipt",commandJSON},signal),["formatVersion","kind"])
    if(value.kind!=="match"&&value.kind!=="missing"&&value.kind!=="hold")nativeUnavailable()
    return value.kind
  }
  async status(token: string, subject: NativeSubject, continuationId: string | null = null, signal?: AbortSignal): Promise<NativeStatus> {
    if (!uuidPattern.test(subject.assignmentId) || !/^(0|[1-9][0-9]{0,18})$/.test(subject.executionGeneration)
      || BigInt(subject.executionGeneration) > 9223372036854775807n
      || continuationId !== null && !uuidPattern.test(continuationId)) nativeUnavailable()
    const value = closedObject(await this.request(token, { operation: "status", ...subject, continuationId }, signal),
      ["formatVersion", "basis", "active", "prepare", "dispatch", "pause", "delivery", "quiescent", "freshEnvelope", "freshPause", "bindingJSON", "nativeHostId", "nativeSessionId",
        "intentId", "intentOperation", "attemptId", "envelopeDigest"])
    for (const name of ["active", "prepare", "dispatch", "pause", "delivery", "quiescent", "freshEnvelope", "freshPause"]) if (typeof value[name] !== "boolean") nativeUnavailable()
    if (value.quiescent && (value.active || !value.prepare && !value.dispatch)) nativeUnavailable()
    if (value.freshEnvelope && !value.prepare || value.freshPause && value.intentId !== null) nativeUnavailable()
    if (value.bindingJSON === null) {
      if (value.nativeHostId !== null || value.nativeSessionId !== null
        || [value.active, value.prepare, value.dispatch, value.pause, value.delivery, value.quiescent, value.freshEnvelope, value.freshPause].some(Boolean)) nativeUnavailable()
    } else if (value.nativeHostId !== this.hostId || typeof value.bindingJSON !== "string" || !value.bindingJSON.length
      || value.bindingJSON !== subject.bindingJSON || typeof value.nativeSessionId !== "string"
      || !/^ses_[A-Za-z0-9_-]{1,128}$/.test(value.nativeSessionId)) nativeUnavailable()
    if (value.intentOperation !== null && !["start", "resume", "pause"].includes(value.intentOperation)
      || (value.intentId === null) !== (value.intentOperation === null)) nativeUnavailable()
    for (const name of ["intentId", "attemptId"]) if (value[name] !== null && !uuidPattern.test(value[name])) nativeUnavailable()
    if (value.envelopeDigest !== null && !/^[0-9a-f]{64}$/.test(value.envelopeDigest)) nativeUnavailable()
    return Object.freeze(value) as NativeStatus
  }
  async packet(token: string, subject: NativeSubject, continuationId: string) {
    if (!uuidPattern.test(continuationId)) nativeUnavailable()
    const value = closedObject(await this.request(token, { operation: "packet", ...subject, continuationId }, undefined, 4 * 1024 * 1024),
      ["formatVersion", "envelopeDigest", "bindingJSON", "nativeHostId", "nativeSessionId", "freshEnvelope", "instructions"])
    if (value.bindingJSON !== subject.bindingJSON || value.nativeHostId !== this.hostId
      || typeof value.nativeSessionId !== "string" || !/^ses_[A-Za-z0-9_-]{1,128}$/.test(value.nativeSessionId)
      || !/^[0-9a-f]{64}$/.test(value.envelopeDigest) || typeof value.freshEnvelope !== "boolean" || !Array.isArray(value.instructions)
      || value.instructions.length < 1 || value.instructions.length > 256) nativeUnavailable()
    const instructions: Array<Readonly<{ key: string; value: string }>> = []
    let bytes = 0
    for (const item of value.instructions) {
      const entry = closedObject(item, ["key", "value"])
      if (typeof entry.key !== "string" || !/^writhelm-[a-z0-9-]+$/.test(entry.key) || typeof entry.value !== "string"
        || Buffer.byteLength(JSON.stringify(entry.value)) > 256 * 1024) nativeUnavailable()
      bytes += Buffer.byteLength(JSON.stringify(entry.value))
      instructions.push(Object.freeze({ key: entry.key, value: entry.value }))
    }
    if (bytes > 2 * 1024 * 1024 || new Set(instructions.map(i => i.key)).size !== instructions.length) nativeUnavailable()
    return Object.freeze({ envelopeDigest: value.envelopeDigest as string, bindingJSON: value.bindingJSON as string,
      nativeHostId: value.nativeHostId as string, nativeSessionId: value.nativeSessionId as string,
      freshEnvelope: value.freshEnvelope as boolean, instructions: Object.freeze(instructions) })
  }
  async hint(token: string, subject: NativeSubject, signal: AbortSignal) {
    const value = closedObject(await this.request(token, { operation: "hint", ...subject, continuationId: null }, signal), ["formatVersion", "kind"])
    if (value.kind !== "native-hint") nativeUnavailable()
  }
  async workerContext(token: string, signal?: AbortSignal) {
    const raw=await this.request(token, { operation: "worker-context" }, signal, 4 * 1024 * 1024)
    const version=(raw as any)?.formatVersion?.value
    const fields=["formatVersion", "basis", "nativeReady", "finishedHandoff", "assignmentId", "executionGeneration", "recordGeneration", "bindingJSON", "taskJSON", "manifestJSON",
         "profileJSON", "profileRecordJSON", "planJSON", "loadedViewJSON", "memoryJSON", "checkpointJSON", "checkpointReferenceJSON",
         "checkpointMemoryJSON", "checkpointSourceJSON", "safeContextAccess", "reusableBodies", "obligationIds", "packet",
         ...((raw as any).stageJSON===undefined?[]:["stageJSON"])]
    if(!["1","2"].includes(version))nativeUnavailable()
    const value=closedObject(raw,version==="2"?[...fields,"handoffDeliveries"]:fields)
    const deliveries=version==="2"?value.handoffDeliveries:[]
    this.validateHandoffDeliveries(deliveries)
    return Object.assign(value,{handoffDeliveries:deliveries})
  }
  private validateHandoffDeliveries(deliveries:any){
    if(!Array.isArray(deliveries)||deliveries.length>256)nativeUnavailable()
    for(const row of deliveries){
      closedObject(row,["keyJSON","sourceCutId","contentDigest"])
      if(typeof row.keyJSON!=="string"||!uuidPattern.test(row.sourceCutId)||!/^[a-f0-9]{64}$/.test(row.contentDigest))nativeUnavailable()
      const key=closedObject(exactJSON(row.keyJSON,nativeUnavailable),["projectId","id"])
      if(key.projectId!==this.projectId||!uuidPattern.test(key.id))nativeUnavailable()
    }
  }
  async stageContext(token:string,signal?:AbortSignal){
    return closedObject(await this.request(token,{operation:"stage-context"},signal,2*1024*1024),
      ["formatVersion","stageJSON"])
  }
  async retentionPermit(token:string,request:{assignmentId:string;generation:string;executionId:string;snapshot:unknown},signal?:AbortSignal):Promise<boolean>{
    const value=closedObject(await this.request(token,{operation:"retention-permit",assignmentId:request.assignmentId,
      executionGeneration:request.generation,executionId:request.executionId,snapshotJSON:contextJSON(request.snapshot)},signal),["formatVersion","kind","basis"])
    return value.kind==="retention-permitted"
  }
  /** Exact current-H read only; readiness and claim acquisition remain service transitions. */
  async dispatchContext(token:string,planId:string,signal?:AbortSignal) {
    if(!uuidPattern.test(planId))nativeUnavailable()
    const value=closedObject(await this.request(token,{operation:"dispatch-context",planId},signal,4*1024*1024),
      ["formatVersion","basis","planJSON","entries","activeAssignments","attemptsJSON"])
    if(typeof value.planJSON!=="string"||!Array.isArray(value.entries)||value.entries.length<1||value.entries.length>256||
      !Array.isArray(value.activeAssignments)||value.activeAssignments.length>256||value.activeAssignments.some((v:unknown)=>typeof v!=="string")||
      !Array.isArray(value.attemptsJSON)||value.attemptsJSON.length>1024||value.attemptsJSON.some((v:unknown)=>typeof v!=="string"))nativeUnavailable()
    const plan=exactJSON(value.planJSON,nativeUnavailable)
    if(plan.family!=="dispatch-plans"||plan.key?.projectId!==this.projectId||plan.key?.id!==planId||
      plan.payload?.projectId!==this.projectId||plan.payload?.planId!==planId||plan.payload?.controllerId!==this.controllerId||
      !Array.isArray(plan.payload.entries)||plan.payload.entries.length!==value.entries.length)nativeUnavailable()
    const seen=new Set<string>()
    for(const raw of value.entries){
      const entry=closedObject(raw,["preparationId","startId","taskJSON","selectionJSON","closedJSON","futureReady","claimsAvailable"])
      if(!uuidPattern.test(entry.preparationId)||!uuidPattern.test(entry.startId)||seen.has(entry.preparationId)||seen.has(entry.startId)||
        entry.preparationId===entry.startId||typeof entry.taskJSON!=="string"||typeof entry.selectionJSON!=="string"||typeof entry.futureReady!=="boolean"||
        typeof entry.claimsAvailable!=="boolean")nativeUnavailable()
      seen.add(entry.preparationId);seen.add(entry.startId)
      const matches=plan.payload.entries.filter((p:any)=>p.preparationId===entry.preparationId&&p.startId===entry.startId)
      if(matches.length!==1)nativeUnavailable()
      const declared=matches[0],task=exactJSON(entry.taskJSON,nativeUnavailable),selection=exactJSON(entry.selectionJSON,nativeUnavailable)
      if(task.family!=="task-revisions"||contextJSON(task.key)!==contextJSON(declared.task)||
        contextJSON(selection.task)!==contextJSON(declared.task)||contextJSON(selection.manifest)!==contextJSON(declared.manifest)||
        contextJSON(selection.profile)!==contextJSON(declared.profile)||!Array.isArray(selection.resources)||!Array.isArray(declared.resources)||
        contextJSON(selection.resources.map((r:any)=>r.resource))!==contextJSON(declared.resources)||
        !Array.isArray(selection.reviewSubjects)||selection.reviewSubjects.length!==0)nativeUnavailable()
      if(entry.closedJSON!==null){
        if(typeof entry.closedJSON!=="string"||!Array.isArray(declared.futureDependencies)||declared.futureDependencies.length===0)nativeUnavailable()
        const closed=closedObject(exactJSON(entry.closedJSON,nativeUnavailable),["materializationJSON","closureJSON","taskJSON","manifestJSON","selectionJSON"])
        if(Object.values(closed).some(v=>typeof v!=="string"))nativeUnavailable()
        const materialization=exactJSON(closed.materializationJSON,nativeUnavailable),closure=exactJSON(closed.closureJSON,nativeUnavailable)
        const nextTask=exactJSON(closed.taskJSON,nativeUnavailable),manifest=exactJSON(closed.manifestJSON,nativeUnavailable)
        const next=exactJSON(closed.selectionJSON,nativeUnavailable),m=materialization.payload,c=closure.payload?.command
        const reference=(family:string,key:unknown,bytes:string)=>({family,key,digest:createHash("sha256").update(bytes,"utf8").digest("hex")})
        const planRef=reference("dispatch-plans",plan.key,value.planJSON)
        if(materialization.family!=="dispatch-materializations"||closure.family!=="dispatch-closures"||
          materialization.key?.projectId!==this.projectId||closure.key?.projectId!==this.projectId||
          m?.operation!=="materialize_dispatch_dependency"||m.requestKey!==materialization.key?.id||
          contextJSON(m.payload?.plan)!==contextJSON(planRef)||contextJSON(m.payload?.task)!==contextJSON(declared.task)||
          c?.operation!=="close_dispatch_inputs"||c.requestKey!==closure.key?.id||
          contextJSON(c.payload?.materialization)!==contextJSON(reference("dispatch-materializations",materialization.key,closed.materializationJSON))||
          contextJSON(c.payload?.manifest)!==contextJSON(manifest.key)||manifest.family!=="input-manifests"||
          nextTask.family!=="task-revisions"||contextJSON(nextTask.key)!==contextJSON(m.payload?.newTask)||
          contextJSON(next.task)!==contextJSON(nextTask.key)||contextJSON(next.manifest)!==contextJSON(reference("input-manifests",manifest.key,closed.manifestJSON))||
          contextJSON(manifest.payload?.task)!==contextJSON(nextTask.key)||!Array.isArray(manifest.payload?.knownGaps)||manifest.payload.knownGaps.length!==0||
          contextJSON(next.profile)!==contextJSON(declared.profile)||!Array.isArray(next.resources)||
          contextJSON(next.resources.map((r:any)=>r.resource))!==contextJSON(declared.resources)||!Array.isArray(next.reviewSubjects)||next.reviewSubjects.length!==0)
          nativeUnavailable()
      }
    }
    const attempts=new Set<string>()
    const planDigest=createHash("sha256").update(value.planJSON,"utf8").digest("hex")
    for(const raw of value.attemptsJSON){
      const row=exactJSON(raw,nativeUnavailable),a=row.payload
      if(row.family!=="dispatch-attempts"||row.key?.projectId!==this.projectId||!uuidPattern.test(row.key?.id)||
        attempts.has(row.key.id)||a?.preparationId!==row.key.id||a?.plan?.family!=="dispatch-plans"||
        a.plan.key?.projectId!==this.projectId||a.plan.key?.id!==planId||a.plan.digest!==planDigest)nativeUnavailable()
      attempts.add(row.key.id)
    }
    return value
  }
  async controllerContext(token: string, profileJSON: string, signal?: AbortSignal) {
    const frame = closedObject(await this.request(token, { operation: "controller-context", profileJSON }, signal, 4 * 1024 * 1024),
      ["formatVersion", "basis", "controllerId", "nativeReady", "profileJSON", "profileRecordJSON", "frontierJSON", "plansJSON",
        "previousJSON", "previousReferenceJSON", "reusableBodies", "obligationIds", "packet"])
    if (frame.controllerId !== this.controllerId || frame.profileJSON !== profileJSON || typeof frame.nativeReady !== "boolean") nativeUnavailable()
    return frame
  }
  async connectRuntime(token: string, signal?: AbortSignal) {
    const value=closedObject(await this.request(token,{operation:"connect"},signal),["formatVersion","kind"])
    if(!["runtime-connected","runtime-held"].includes(value.kind))nativeUnavailable()
    return value.kind==="runtime-connected"
  }
  async connectWorkerPreparation(token:string,signal?:AbortSignal){
    const value=closedObject(await this.request(token,{operation:"connect-worker-preparation"},signal),["formatVersion","kind"])
    if(value.kind!=="passive-preparation-connected")nativeUnavailable()
  }
  async connectWorkerExecution(token:string,signal?:AbortSignal){
    const value=closedObject(await this.request(token,{operation:"connect-worker-execution"},signal),["formatVersion","kind"])
    if(value.kind!=="assignment-execution-connected")nativeUnavailable()
  }
  async preparationContext(token:string,assignmentId:string,executionGeneration:string,signal?:AbortSignal){
    if(!uuidPattern.test(assignmentId)||!/^(0|[1-9][0-9]{0,18})$/.test(executionGeneration)||BigInt(executionGeneration)>9223372036854775807n)nativeUnavailable()
    return closedObject(await this.request(token,{operation:"preparation-context",assignmentId,executionGeneration},signal,4*1024*1024),
      ["formatVersion","basis","assignmentJSON","intentJSON","taskJSON","profileJSON","manifestJSON"])
  }
  async initialContext(token:string,subject:NativeSubject,intentId:string,signal?:AbortSignal){
    if(!uuidPattern.test(intentId)||!uuidPattern.test(subject.assignmentId)||!/^(0|[1-9][0-9]{0,18})$/.test(subject.executionGeneration)||
      BigInt(subject.executionGeneration)>9223372036854775807n)nativeUnavailable()
    const frame=closedObject(await this.request(token,{operation:"initial-context",...subject,intentId},signal,4*1024*1024),
      ["formatVersion","basis","envelopeJSON","envelopeDigest","packetJSON","profileJSON","assignmentJSON","intentJSON","dispatch","active"])
    if(typeof frame.dispatch!=="boolean"||typeof frame.active!=="boolean"||!/^[0-9a-f]{64}$/.test(frame.envelopeDigest))nativeUnavailable()
    return frame
  }
  async assignmentContext(token:string,signal?:AbortSignal){
    const raw=await this.request(token,{operation:"assignment-context"},signal,4*1024*1024)
    const version=(raw as any)?.formatVersion?.value
    if(!["1","2"].includes(version))nativeUnavailable()
    const fields=["formatVersion","basis","assignmentId","executionGeneration","bindingJSON","profileRecordJSON","packet"]
    const frame=closedObject(raw,version==="2"?[...fields,"recordGeneration","handoffDeliveries"]:fields)
    if(!uuidPattern.test(frame.assignmentId)||typeof frame.executionGeneration!=="string"||
      !/^(0|[1-9][0-9]{0,18})$/.test(frame.executionGeneration)||BigInt(frame.executionGeneration)>9223372036854775807n||
      [frame.bindingJSON,frame.profileRecordJSON,frame.packet].some(v=>typeof v!=="string"))nativeUnavailable()
    if(version==="2"){
      if(typeof frame.recordGeneration!=="string"||!/^(0|[1-9][0-9]{0,18})$/.test(frame.recordGeneration)||
        BigInt(frame.recordGeneration)>9223372036854775807n)nativeUnavailable()
      this.validateHandoffDeliveries(frame.handoffDeliveries)
    }
    return frame
  }
}

/** Safe allowlisted diagnostic, never server prose, credentials or an execution authorization. */
export class ReviewCompatibilityAssessmentRequired extends Error {
  constructor(){super("REVIEW_COMPATIBILITY_ASSESSMENT_REQUIRED");this.name="ReviewCompatibilityAssessmentRequired"}
}
