// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import { createHash } from "node:crypto"
import type { OpenCodeClient } from "@opencode/client"
import type { Plugin } from "@opencode/plugin"
import { NativeRuntimeClient, NativeRuntimeReadHold, nativeUnavailable } from "./native-runtime-client.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { createNativeCredentialRegistry } from "./native-host-identity.js"
import { LinuxWorkRequestCustody, registerConnectedWorkTools, type BoundWorkChannel } from "./connected-tools.js"
import { ModelReads } from "./model-read.js"
import { ModelSurfaceFault } from "./model-contracts.js"
import { NativeOwnerOrder, OwnerOrderHold, type OwnerOrderScope } from "./native-owner-order.js"
import { OrderOpenDelivery, openOrderPanelByTarget, readLaunchOrderSummary } from "./order-open-delivery.js"
import { NativeLaunchAdmission } from "./native-launch-admission.js"
import { NativeRoleContinuation,observeNativeContinuationAdmission,NativeContinuationNotSent } from "./native-role-continuation.js"
import {PlannerIncidents} from "./planner-incidents.js"
import {exactLink} from "./link.js"
import { NativePlannerActivity, NativePlannerProgress } from "./native-planner-progress.js"
import { NativePlannerWait } from "./native-planner-wait.js"
import { ProtectedNativeBridge } from "./native-bridge.js"
import { ConnectedNativeAdapter } from "./connected-native.js"
import { listenNativeTransport } from "./native-transport.js"
import { prepareNativePeerProofs } from "./native-bootstrap-secrets.js"
import { NativeContextSources } from "./native-context-source.js"
import { NativePassiveWorkers } from "./native-passive-worker.js"
import { NativeWorkerPreparation, NativeDispatchFrontier,type NativeWorkerPreparer } from "./native-worker-preparation.js"
import {selectNativeWorkerPreparation} from "./native-worker-selection.js"
import {createSplitWorkerPreparationHost,type WorkerRecoveryReport} from "./native-worker-coordinator.js"
import { LinuxGitWitness, resolveSatelliteGitExecutable } from "./linux-git-witness.js"
import { decodeNativeExecutionDeployment } from "./native-initial.js"
import { NativeResultRetention, advanceCandidateDelivery, type RetentionRequest, type CandidateDeliveryProfile,
  type CandidateTestRequest, type CandidateTestOutcome } from "./native-result-retention.js"
import type { CandidateReviewAdapter } from "./native-result-retention.js"
import type { CanonicalCandidateReview } from "./native-result-retention.js"
import { CanonicalDispatchActivation } from "./native-plan-activation.js"
import { CanonicalCandidateActivation,CandidateActivationReadHold } from "./native-candidate-activation.js"
import { NativeCandidateReviewLifecycle } from "./native-candidate-review.js"
import { NativeAutomaticCandidateReview } from "./native-automatic-review.js"
import {retainAndPublishReviewInputs,originalReviewInputJudgment} from "./native-review-inputs.js"
import { NativeProjectChecks, decodeProjectCheckProfile, bindProjectCheckTemplate, type ProjectCheckProfile } from "./native-project-checks.js"
import type { Info as NativeToolInfo, ToolContext as NativeToolCall } from "@opencode/plugin/promise/tool"
import { closedObject, uuidPattern } from "./native-runtime-client.js"
import { exactJSON } from "./strict-json.js"
import { contextJSON } from "./native-context-codec.js"
import type { NativeCredentialRegistry } from "./native-credentials.js"
import { NativeInitialAdapter } from "./native-initial.js"
import { NativeInitialStart,type NativeInitialExecution } from "./native-initial-start.js"
import {sendContext} from "./native-context-protocol.js"
import type { SessionContext,SessionModelRequest,SessionPrompt } from "@opencode/plugin/promise/session"
import { nativeContextAdmission } from "./native-context-reference.js"
import { NativeContextPolicy } from "./native-context-policy.js"
import { provisionHarnessExecutionDeployment } from "./primary-bootstrap.js"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import {ProjectPreparation,ProjectPreparationHold,projectTaskSchema,type PreparationScope} from "./project-preparation.js"
import {prepareProjectChecks,projectCheckRecipes} from "./project-check-preparation.js"

/** Shared by installed runtime and isolated native-tool fixture. No model fields select a session,
 * execution or filesystem path; missing/unknown original custody never dispatches another effect. */
export function resultSubmissionPreflight(registry:NativeCredentialRegistry,custody:LinuxNativeCustody,sourceRoot:string,
  getWorker:()=>NativePassiveWorkers|undefined,getWitness:()=>LinuxGitWitness|undefined) {
  return async(raw:string,fresh:boolean,actual:ToolContext)=>{
    const command=exactJSON(raw,nativeUnavailable),data=command.payload?.data
    const stage=command.operation==="record_checkpoint"
    if(stage){
      const frame=await registry.workerContext(actual.sessionID,actual.signal)
      const checkpoint=frame.checkpointJSON?exactJSON(frame.checkpointJSON,nativeUnavailable):null
      const prior=checkpoint?.payload.stageResults??[],next=data?.stageResults??[]
      if(contextJSON(prior)===contextJSON(next))return // Context checkpoint, not a new boundary.
      if(next.length!==prior.length+1||contextJSON(next.slice(0,prior.length))!==contextJSON(prior)||
        contextJSON(next.at(-1)?.commits)!==contextJSON(data.artifacts))nativeUnavailable()
    }else{
      const outcome=await registry.originalResultReceipt(actual.sessionID,raw,actual.signal)
      if(outcome==="match")return
      // Non-fresh with a missing receipt falls through to the read-only proof reconciliation
      // below (main's pre-ingress refusal handling); it must not be rejected here.
      if(outcome!=="missing")nativeUnavailable()
    }
    const worker=getWorker(),witness=getWitness()
    if(!worker||!witness)nativeUnavailable()
    const binding=await registry.inspect(actual.sessionID)
    if(!["submit_result","record_checkpoint"].includes(command.operation)||binding?.scope!=="assignment"||
      data?.assignment?.assignmentId!==binding.assignmentId||data.assignment.generation?.value!==binding.executionGeneration||
      !Array.isArray(data.artifacts)||data.artifacts.length!==1)nativeUnavailable()
    const snapshot=data.artifacts[0] as RetentionRequest["snapshot"]
    const observation=await worker.resultDiffProof(binding.assignmentId!,binding.executionGeneration!,contextJSON(snapshot),actual.signal)
    if(!observation)nativeUnavailable()
    const job=exactJSON(observation.preparationJSON,nativeUnavailable)
    if(job.intendedExecution?.nativeSessionId!==actual.sessionID||typeof job.intendedExecution?.executionId!=="string")nativeUnavailable()
    const request:RetentionRequest={assignmentId:binding.assignmentId!,generation:binding.executionGeneration!,executionId:job.intendedExecution.executionId,snapshot}
    const effect=new NativeResultRetention(sourceRoot,custody,witness,
      (r,s)=>registry.retentionPermit(actual.sessionID,r,s),
      (r,s)=>worker.resultRetentionWorktree(r.assignmentId,r.generation,r.executionId,contextJSON(r.snapshot),s))
    if(!fresh){
      // A pre-ingress refusal can leave the canonical receipt missing after physical retention
      // already completed. Reconcile that exact positive receipt read-only; never repeat retention
      // merely because the work command itself was not admitted.
      if(!await registry.retentionPermit(actual.sessionID,request,actual.signal))nativeUnavailable()
      if(await effect.proof(request,actual.signal)===null)nativeUnavailable()
      if(!await registry.retentionPermit(actual.sessionID,request,actual.signal))nativeUnavailable()
      return
    }
    await effect.retain(request,actual.signal)
  }
}

export type RuntimeReference=Readonly<{hostId:string;registry:NativeCredentialRegistry;
  sources:NativeContextSources;custody:LinuxNativeCustody;deployment:LinuxNativeCustody;controllerSessionID:string;
  checkContextPolicy(sessionID:string,profileRecordJSON:string):Promise<void>;
  bridge:ProtectedNativeBridge;adapter:ConnectedNativeAdapter;initial:NativeInitialAdapter;
  admitContext(sessionID:string,event?:SessionContext):Promise<void>;admitTool(sessionID:string,toolName?:string):Promise<void>;admitModel(event:SessionModelRequest):Promise<void>;
  admitPrompt(event:SessionPrompt):Promise<void>;
  attachTools?:(target:Plugin.Context)=>Promise<{dispose():Promise<void>}>}>
export type NativeContextRuntime=Pick<RuntimeReference,"hostId"|"registry"|"sources"|"custody"|"deployment"|
  "controllerSessionID"|"checkContextPolicy"|"admitTool">
// The native loader can instantiate this module separately for a controller location and its
// worker worktree. Share ONLY the operational host registry, not planner memory/frontiers/messages.
// Every entry remains exact-root/host/session scoped and every consumer reenters current service
// admission. A missing, conflicting, stale or differently shaped registry still holds.
const runtimeRegistryKey=Symbol.for("dev.writhelm.native-runtime-references.v1")
const existingRuntimeRegistry=Reflect.get(globalThis,runtimeRegistryKey)
if(existingRuntimeRegistry!==undefined&&!(existingRuntimeRegistry instanceof Map))nativeUnavailable()
const runtimeReferences:Map<string,RuntimeReference>=existingRuntimeRegistry??new Map<string,RuntimeReference>()
if(existingRuntimeRegistry===undefined)Object.defineProperty(globalThis,runtimeRegistryKey,{value:runtimeReferences})
export function nativeRuntimeForSession(sessionID:string):Readonly<{root:string;runtime:RuntimeReference}>|undefined {
  const matches=[...runtimeReferences].filter(([,runtime])=>runtime.registry.bound(sessionID))
  if(matches.length>1)nativeUnavailable()
  const selected=matches[0]
  return selected?{root:selected[0],runtime:selected[1]}:undefined
}
/** In-process reference only, never a canonical authority/cache. Missing/reloaded/other-host
 * references HOLD; consumers must still enter the actual adapter's current admission methods. */
export function nativeRuntimeReference(root:string,hostId:string):RuntimeReference|undefined{
  const value=runtimeReferences.get(root)
  return value?.hostId===hostId?value:undefined
}

/** In-memory domain-logic delegate box shared across plugin module hot-swaps. Holds only stateless
 * module functions/factories of the current module generation; never canonical authority, custody
 * bytes, permissions, timers or planner context. Updated at scope activation and module load. */
type NativeRuntimeDomainDelegates=Readonly<{
  prepareProjectChecks:typeof prepareProjectChecks
  createProjectChecks:(...args:ConstructorParameters<typeof NativeProjectChecks>)=>NativeProjectChecks
  provisionHarnessExecutionDeployment:typeof provisionHarnessExecutionDeployment
  decodeNativeExecutionDeployment:typeof decodeNativeExecutionDeployment
}>
const runtimeDomainDelegatesKey=Symbol.for("dev.writhelm.native-runtime-domain-delegates-v1")
const localRuntimeDomainDelegates=():NativeRuntimeDomainDelegates=>({
  prepareProjectChecks,
  createProjectChecks:(...args)=>new NativeProjectChecks(...args),
  provisionHarnessExecutionDeployment,
  decodeNativeExecutionDeployment,
})
const runtimeDomainDelegateSlot=():{current:NativeRuntimeDomainDelegates|undefined}=>{
  const global=globalThis as unknown as Record<symbol,{current:NativeRuntimeDomainDelegates|undefined}|undefined>
  if(global[runtimeDomainDelegatesKey]===undefined)Object.defineProperty(globalThis,runtimeDomainDelegatesKey,{value:{current:undefined}})
  return global[runtimeDomainDelegatesKey]!
}
const currentRuntimeDomainDelegates=():NativeRuntimeDomainDelegates=>{
  const slot=runtimeDomainDelegateSlot()
  if(slot.current===undefined)slot.current=localRuntimeDomainDelegates()
  return slot.current
}
const publishRuntimeDomainDelegates=():void=>{runtimeDomainDelegateSlot().current=localRuntimeDomainDelegates()}
publishRuntimeDomainDelegates()

export type NativeRuntimeConfiguration = Readonly<{
  root: string; nativeOrigin: string; serviceOrigin: string; transportOrigin: string
  storeId: string; projectId: string; controllerId: string; hostId: string
  controllerSessionID: string; assignmentSessionIDs: readonly string[]
  serviceProof: Uint8Array; transportProof: Uint8Array
  activationStage?:(stage:string)=>Promise<void>
  ownerOrderRoot?:string
  attachTools?:(target:Plugin.Context)=>Promise<{dispose():Promise<void>}>
  /** Trusted bootstrap-selected candidate/check execution adapter. No default command runner or
   * implicit platform qualification; absent profile leaves delivery unavailable. */
  candidateDelivery?:Readonly<{profile:CandidateDeliveryProfile;pollMillis:number;
     execute:(request:CandidateTestRequest,signal:AbortSignal)=>Promise<CandidateTestOutcome>;review?:CandidateReviewAdapter;canonicalReview?:CanonicalCandidateReview;
     checkAdmission?:(request:CandidateTestRequest,signal:AbortSignal)=>Promise<boolean>}>
}>

/** Protected bootstrap selection. This adapter supports immutable Git-byte checks only; general
 * command execution/containment is deliberately unavailable until a separate adapter is qualified. */
export async function loadCandidateDeliveryBootstrap(bootstrap:LinuxNativeCustody,source:string){
  const raw=await bootstrap.read("candidate-delivery-bootstrap","current")
  if(raw===undefined)return undefined
  const value=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","profile","pollMillis","executor"])
  const profile=closedObject(value.profile,["planRefJSON","operationId","candidateId","head","time","testPlanId","capacity"])
  const executor=closedObject(value.executor,["kind","git"]),pin=closedObject(executor.git,["path","sha256"])
  const pollMillis=Number(value.pollMillis?.value),capacity=Number(profile.capacity?.value)
  if(value.formatVersion?.value!=="1"||process.platform!=="linux"||executor.kind!=="linux-immutable-git-v1"||
    ![profile.operationId,profile.candidateId,profile.testPlanId].every(id=>typeof id==="string"&&uuidPattern.test(id))||
    typeof profile.planRefJSON!=="string"||typeof profile.time!=="string"||!/^\d{10} \+0000$/.test(profile.time)||
    !Number.isInteger(pollMillis)||pollMillis<1000||pollMillis>60000||!Number.isInteger(capacity)||capacity<1||capacity>64||
    typeof pin.path!=="string"||!path.isAbsolute(pin.path)||typeof pin.sha256!=="string"||!/^[0-9a-f]{64}$/.test(pin.sha256))nativeUnavailable()
  const selected=JSON.parse(contextJSON(profile)) as CandidateDeliveryProfile
  const witness=new LinuxGitWitness(await resolveSatelliteGitExecutable({path:pin.path,sha256:pin.sha256},AbortSignal.timeout(15000)))
  return {profile:selected,pollMillis,execute:async(job:CandidateTestRequest,signal:AbortSignal):Promise<CandidateTestOutcome>=>{
    if(job.command[0]!=="immutable-git-file-sha256-v1"||job.command.length!==3)return {outcome:"unavailable",output:"Selected executor does not support this planned check"}
    try {return await witness.checkCandidateFile(source,{...selected.head,...job.candidate},job.command[1]!,job.command[2]!,signal)}
    catch {return {outcome:signal.aborted?"cancelled":"unavailable",output:"Immutable candidate/check observation unavailable"}}
  }}
}

export function startCandidateDeliveryLoop(source:string,custody:LinuxNativeCustody,witness:LinuxGitWitness,
  registry:NativeCredentialRegistry,sessionID:string,selected:NonNullable<NativeRuntimeConfiguration["candidateDelivery"]>){
  if(!Number.isInteger(selected.pollMillis)||selected.pollMillis<1000||selected.pollMillis>60000)nativeUnavailable()
  const abort=new AbortController()
  let work:Promise<void>|undefined,status:unknown,first=true
  let resolveFirst!:(value:Awaited<ReturnType<typeof advanceCandidateDelivery>>)=>void,rejectFirst!:(error:unknown)=>void
  const initial=new Promise<Awaited<ReturnType<typeof advanceCandidateDelivery>>>((resolve,reject)=>{resolveFirst=resolve;rejectFirst=reject})
  void initial.catch(()=>{}) // status retains a fail-closed hold even if bootstrap doesn't await the first tick
  const tick=()=>{
    if(work||abort.signal.aborted)return
    work=advanceCandidateDelivery(source,custody,witness,registry,sessionID,selected.profile,selected.execute,abort.signal,selected.review,selected.canonicalReview,selected.checkAdmission)
      .then(async value=>{
        // Public tool/status framing cannot serialize Map or expose every retained test log.
        const tests="tests" in value?value.tests:undefined
        const results=tests?await Promise.all([...tests.results].map(async([checkId,run])=>{
          const receipt=await custody.read("candidate-test-result",run.runId)
          if(receipt===undefined)nativeUnavailable()
          return {checkId,runId:run.runId,outcome:run.result.outcome,receiptDigest:createHash("sha256").update(receipt).digest("hex")}
        })):[]
        status=tests?{...value,tests:{ready:tests.ready,held:tests.held,results}}:value
        if(first){first=false;resolveFirst(value)}
      }).catch(error=>{
        status={phase:"delivery-held"};if(first){first=false;rejectFirst(error)}
      }).finally(()=>{work=undefined})
  }
  const timer=setInterval(tick,selected.pollMillis);timer.unref();tick()
  return {initial,get status(){return status},async close(){clearInterval(timer);abort.abort();await work}}
}

/** Shared tool names are dispatched by CURRENT native session ownership, never by registration
 * order. Even an old captured tool snapshot calls this router, not another controller's closure.
 * Scoped contexts otherwise retain the real SDK hooks/native APIs; no synthetic model executor. */
export class NativeSessionToolRouter {
  private readonly entries=new Set<{owner:string;owns:(sessionID:string)=>Promise<boolean>;tools:Map<string,NativeToolInfo>}>()
  private closed=false
  constructor(private readonly ctx:Plugin.Context){}
  /** Attach original executable handlers, never metadata-only tools or planner state. Every call
   * still routes by its actual native session and rechecks its current canonical service scope. */
  async attach(target:Plugin.Context){
    if(this.closed)nativeUnavailable()
    const router=this
    const registration=await target.tool.transform(editor=>{
      const definitions=new Map<string,NativeToolInfo>()
      for(const entry of router.entries)for(const [name,definition] of entry.tools)definitions.set(name,definition)
      for(const [name,definition] of definitions)editor.add({...definition,
        execute:(input,actual)=>router.execute(name,input,actual)})
    })
    await target.tool.reload()
    return registration
  }
  private async execute(name:string,input:unknown,actual:NativeToolCall){
    if(this.closed)nativeUnavailable()
    const candidates=[] as NativeToolInfo[]
    try{
      for(const entry of this.entries){
        const tool=entry.tools.get(name)
        if(tool&&await entry.owns(actual.sessionID))candidates.push(tool)
      }
    }catch(error){
      if(!(error instanceof NativeRuntimeReadHold))throw error
      return {content:contextJSON({phase:"native-tool-admission-held",httpStatus:error.status,
        reason:"native-service-read-unavailable",effectsAsserted:false,handlerDispatched:false})}
    }
    if(this.closed||candidates.length!==1)nativeUnavailable()
    return candidates[0]!.execute(input,actual)
  }
  context(owner:string,owns:(sessionID:string)=>Promise<boolean>):Plugin.Context {
    if(this.closed||!owner.startsWith("ses_"))nativeUnavailable()
    const router=this
    const tool=new Proxy(this.ctx.tool,{get(target,property){
      if(property==="hook")return (name:unknown,callback:(event:{sessionID:string})=>Promise<void>)=>
        target.hook(name as never,async(event:{sessionID:string})=>{if(await owns(event.sessionID))await callback(event)})
      if(property!=="transform")return Reflect.get(target,property)
      return async(callback:Parameters<Plugin.Context["tool"]["transform"]>[0])=>{
        if(router.closed)nativeUnavailable()
        const entry={owner,owns,tools:new Map<string,NativeToolInfo>()}
        router.entries.add(entry)
        let registration:{dispose():Promise<void>}|undefined
        try {
          registration=await target.transform(editor=>callback(new Proxy(editor,{get(original,key){
            if(key!=="add")return Reflect.get(original,key)
            return (definition:NativeToolInfo)=>{
              const metadata=JSON.stringify({...definition,execute:undefined})
              for(const other of router.entries){
                const existing=other.tools.get(definition.name)
                if(existing&&other!==entry&&JSON.stringify({...existing,execute:undefined})!==metadata)
                  throw Error("Incompatible Writhelm tool definitions across session runtimes")
              }
              entry.tools.set(definition.name,definition)
              original.add({...definition,execute:(input,actual)=>router.execute(definition.name,input,actual)})
            }
          }})))
        }catch(error){router.entries.delete(entry);await registration?.dispose();throw error}
        return {async dispose(){router.entries.delete(entry);await registration!.dispose()}}
      }
    }})
    const session=new Proxy(this.ctx.session,{get(target,property){
      if(property!=="hook")return Reflect.get(target,property)
      return (name:unknown,callback:(event:{sessionID:string})=>Promise<void>)=>
        target.hook(name as never,async(event:{sessionID:string})=>{if(await owns(event.sessionID))await callback(event)})
    }})
    const permission=new Proxy(this.ctx.permission,{get(target,property){
      if(property!=="hook")return Reflect.get(target,property)
      return (name:unknown,callback:(event:{sessionID:string})=>Promise<void>)=>
        target.hook(name as never,async(event:{sessionID:string})=>{if(await owns(event.sessionID))await callback(event)})
    }})
    return new Proxy(this.ctx,{get(target,property){
      if(property==="tool")return tool
      if(property==="session")return session
      if(property==="permission")return permission
      return Reflect.get(target,property)
    }})
  }
  close(){this.closed=true;this.entries.clear()}
}

type CycleToolEditor = Parameters<Parameters<Plugin.Context["tool"]["transform"]>[0]>[0]

export interface PlannerCycleCallContext {
  readonly controllerSessionID: string
  readonly nativeProjectId: string
  readonly candidateDelivery: unknown
  readonly dispatch: unknown
  readonly registry: NativeCredentialRegistry
  readonly custody: LinuxNativeCustody
  readonly deployment: LinuxNativeCustody
  readonly launchAdmission: NativeLaunchAdmission
  readonly canonicalDispatch: CanonicalDispatchActivation | undefined
  readonly canonicalCandidate: CanonicalCandidateActivation | undefined
  readonly candidateReview: NativeCandidateReviewLifecycle
  readonly roles: NativeRoleContinuation
  readonly plannerWait: NativePlannerWait | undefined
  readonly refreshProjectChecks: () => Promise<void>
  readonly projectCheckProfile: ProjectCheckProfile | undefined
  readonly projectCheckProfileDigest: string | null
  readonly workerRecoveryState: string
  readonly workerRecoveryStage: string
  readonly workerReconstruction: unknown
  readonly orderCustody?: LinuxNativeCustody
  readonly orderOpenCustody?: LinuxNativeCustody
  readonly orderScope?: OwnerOrderScope
  readonly orderStatus?: string
  readonly preparationHeldReason?: string
}

export interface PlannerCycleToolDeps {
  preparationCaller: (actual: ToolContext) => Promise<{
    work: BoundWorkChannel
    preparation: ProjectPreparation
    scope: PreparationScope
  }>
  recordReviewInputs: (value: any, actual: ToolContext, resume: boolean) => Promise<{ content: string }>
  getContext: (actual: ToolContext) => Promise<PlannerCycleCallContext>
  prepareProjectChecks?: typeof prepareProjectChecks
}

export function addPlannerCycleTools(editor: CycleToolEditor, deps: PlannerCycleToolDeps): void {
  publishRuntimeDomainDelegates()
  const { preparationCaller, recordReviewInputs, getContext } = deps
      const intentSchema={type:"object",additionalProperties:false,required:["intentId"],
        properties:{intentId:{type:"string",minLength:1,maxLength:128}}}
      const reviewInputProperties={planRefJSON:{type:"string",minLength:1,maxLength:8192},
        assemblyId:{type:"string",pattern:"^[0-9a-f-]{36}$"},checkPlanId:{type:"string",pattern:"^[0-9a-f-]{36}$"}}
      editor.add({name:"writhelm_prepare_project",
        description:"Observe and pin this chat's clean source base and actual selected native model settings; create its canonical unqualified profile and prepare deployment where current configuration allows. No owner key, model wake or launch. Dirty source holds without staging/committing it. Retry identical intentId.",
        input:intentSchema,execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          closedObject(input,["intentId"])
          const {work,preparation}=await preparationCaller(actual)
          return {content:contextJSON(await preparation.prepare((input as any).intentId,work,actual.signal))}
        },options:{codemode:false}})
      for(const staged of [false,true])editor.add({name:staged?"writhelm_prepare_staged_task":"writhelm_prepare_task",
        description:"Prepare one exact executable task with contract-coverage-v1: criterion-specific approved packet/clause selectors, finite cases with contract-derived expected results, check IDs, method/boundary/stage, justified context-only clauses, test-adequacy review scope and planner acceptance rationale. Full mandatory input closure is retained separately. No blanket coverage or invented execution evidence. Correct existing tasks with a successor revision/new intent; resume retained originals with writhelm_resume_task. The staged variant retains an unfinished draft task: finalize it with the existing taskId and a successor revision. Retry identical intentId.",
        input:projectTaskSchema(staged),execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          const {work,preparation}=await preparationCaller(actual)
          const knowledge=await registry.planningKnowledgeChannel(actual)
          const result=await preparation.task(input,work,knowledge,actual.signal)
          return {content:contextJSON(result)}
        },options:{codemode:false}})
      editor.add({name:"writhelm_prepare_review_inputs",
        description:"Record your attributed compatibility assessment for ALL service-selected producer results of an exact checked candidate. Preserve every producer's inputs/provenance in a new review-owned basis. Missing/uncertain/conflicting meaning must be escalated, never guessed from IDs or hashes. Uses ordinary canonical commands; does not start a reviewer, approve, accept or integrate.",
        input:{type:"object",additionalProperties:false,required:["planRefJSON","assemblyId","checkPlanId","rationale"],properties:{
          ...reviewInputProperties,rationale:{type:"string",minLength:1,maxLength:65536}}},
        execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          const value=closedObject(input,["planRefJSON","assemblyId","checkPlanId","rationale"])
          return recordReviewInputs(value,actual,false)
        },options:{codemode:false}})
      editor.add({name:"writhelm_resume_review_inputs",
        description:"Recover this exact chat's retained composed-review assessment and original command bytes after lost acknowledgement/restart. Supply only the original plan/assembly/check IDs; never invent a replacement rationale or fresh operation. Current authority and the complete exact selection are rechecked. No reviewer start, acceptance or integration.",
        input:{type:"object",additionalProperties:false,required:["planRefJSON","assemblyId","checkPlanId"],properties:reviewInputProperties},
        execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          const value=closedObject(input,["planRefJSON","assemblyId","checkPlanId"])
          return recordReviewInputs(value,actual,true)
        },options:{codemode:false}})
      editor.add({name:"writhelm_resume_task",
        description:"Recover this exact chat's already retained task preparation by original intentId only, including historical legacy terms. Never creates a new legacy task, retargets inputs or upgrades old coverage/commands. Missing original refuses; corrections require a successor task revision and new intent.",
        input:intentSchema,execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          const value=closedObject(input,["intentId"])
          const {work,preparation}=await preparationCaller(actual)
          const knowledge=await registry.planningKnowledgeChannel(actual)
          return {content:contextJSON(await preparation.resumeTask(value.intentId,work,knowledge,actual.signal))}
        },options:{codemode:false}})
      editor.add({name:"writhelm_prepare_checks",
        description:"Select fixed trusted test/build recipes for this project within the agreed technical design. No arbitrary paths, argv, secrets, dependency installation or test execution. An empty project may select its future test recipe. Existing conflicting policy holds; this never authorizes model/worker launch.",
        input:{type:"object",additionalProperties:false,required:["intentId","recipes"],properties:{
          intentId:{type:"string",minLength:1,maxLength:128},recipes:{type:"array",minItems:1,maxItems:projectCheckRecipes.length,
            uniqueItems:true,items:{type:"string",enum:[...projectCheckRecipes]}}}},
        execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          const value=closedObject(input,["intentId","recipes"])
          const {scope}=await preparationCaller(actual)
          const runPrepareChecks=deps.prepareProjectChecks??currentRuntimeDomainDelegates().prepareProjectChecks
          const result=await runPrepareChecks(scope,deployment,custody,value.intentId,value.recipes,nativeProjectId,
            {signal:actual.signal,authorize:async()=>{await preparationCaller(actual)}})
          await registry.sourceIdentity(actual.sessionID,actual.signal)
          await refreshProjectChecks()
          return {content:contextJSON(result)}
        },options:{codemode:false}})
      editor.add({name:"writhelm_prepare_dispatch",
        description:"Record this chat's exact prepared-task graph and bounded candidate-check plan. Generates original preparation/start/resource identities; no worker, reservation, owner choice or model call. safeRepeat is an explicit planner assessment, not inferred from a test name. checks[].after orders checks only: each entry must be another check id from the same checks list (a single check uses after:[]); task ordering is expressed by the task graph and launch-order edges. Then show the graph and request native launch-order selection.",
        input:{type:"object",additionalProperties:false,required:["intentId","taskIntentIds","checks"],properties:{
          intentId:{type:"string",minLength:1,maxLength:128},
          taskIntentIds:{type:"array",minItems:1,maxItems:128,uniqueItems:true,items:{type:"string",minLength:1,maxLength:128}},
          checks:{type:"array",minItems:1,maxItems:128,items:{type:"object",additionalProperties:false,required:["id","safeRepeat","after"],
            properties:{id:{type:"string",minLength:1,maxLength:128},safeRepeat:{type:"boolean"},
              after:{type:"array",maxItems:128,uniqueItems:true,items:{type:"string",minLength:1,maxLength:128}}}}}}},
        execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          const value=closedObject(input,["intentId","taskIntentIds","checks"])
          const {preparation}=await preparationCaller(actual)
          await refreshProjectChecks()
          const allowed=[...new Set([...projectCheckRecipes,...(c.projectCheckProfile?.checks.map(c=>c.id)??[])])]
          const channel=await registry.dispatchPlanChannel(actual.sessionID)
          const result=await preparation.plan(value.intentId,value.taskIntentIds,value.checks,allowed,channel,actual.signal)
          return {content:contextJSON({...result,verificationConfigured:value.checks.every((check:any)=>c.projectCheckProfile?.checks.some(p=>p.id===check.id))})}
        },options:{codemode:false}})
      editor.add({name:"writhelm_request_launch_order",
        description:"Propose the exact dispatch plan/task graph for native owner selection; this cannot authorize launch. Empty edges preserve ready-task parallelism; explicit after edges wait for predecessor launch, not result acceptance. With openOnly=true (planId/edges not needed) opens this chat's existing launch-order panel without creating a new proposal and reports whether the owner already selected it. Supply the recorded plan's planId together with edges, or openOnly:true; an empty input is not a valid call.",
        input:{type:"object",additionalProperties:false,required:[],properties:{
          planId:{type:"string",maxLength:36},openOnly:{type:"boolean"},edges:{type:"array",maxItems:128,items:{
            type:"object",additionalProperties:false,required:["taskId","after"],properties:{
              taskId:{type:"string",maxLength:36},after:{type:"array",maxItems:128,items:{type:"string",maxLength:36}}}}}}},
        execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          if(actual.sessionID!==controllerSessionID)nativeUnavailable()
          await registry.sourceIdentity(actual.sessionID,actual.signal)
          if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!["planId","edges","openOnly"].includes(k)))nativeUnavailable()
          const value=input as {planId?:unknown;edges?:unknown;openOnly?:unknown}
          if(value.openOnly!==undefined&&typeof value.openOnly!=="boolean")nativeUnavailable()
          if(value.openOnly===true){
            if(!launchAdmission.order)nativeUnavailable()
            const summary=await readLaunchOrderSummary(launchAdmission.order)
            if(!summary.proposalId&&!summary.selectedProposalId)
              return {content:contextJSON({openRequested:false,reason:"NO_LAUNCH_ORDER_PROPOSAL",message:"No launch-order proposal exists yet for this chat. Propose the plan first with writhelm_request_launch_order (planId and edges)."})}
            if(!c.orderCustody||!c.orderOpenCustody||!c.orderScope)nativeUnavailable()
            const opened=await openOrderPanelByTarget(c.orderCustody,new OrderOpenDelivery(c.orderOpenCustody),c.orderScope,"launch-order")
            if(!opened)return {content:contextJSON({openRequested:false,reason:"NO_LAUNCH_ORDER_PROPOSAL"})}
            return {content:contextJSON({openRequested:true,proposalId:opened.proposalId,orderSelected:opened.selected})+"\n"+
              (opened.selected
                ?"The owner has ALREADY selected this launch order. Do NOT ask the owner to choose again and do NOT claim the choice is missing. The panel only displays the recorded choice. Inspect writhelm_recovery_status dispatchFrontiers for actual execution holds."
                :"Owner selection is still pending in the native panel. Await the owner's choice; never submit it yourself.")}
          }
          if(typeof value.planId!=="string"||!uuidPattern.test(value.planId)||!Array.isArray(value.edges))
            throw new ModelSurfaceFault("LAUNCH_ORDER_INPUT","supply planId (the uuid returned by writhelm_prepare_dispatch) together with edges, or openOnly:true to reopen this chat's existing launch-order panel; an empty call is not valid")
          const planId=value.planId,edges=value.edges
          for(const [index,edge] of edges.entries()){closedObject(edge,["taskId","after"])
            if(!uuidPattern.test(edge.taskId)||!Array.isArray(edge.after)||edge.after.some((id:unknown)=>typeof id!=="string"||!uuidPattern.test(id)))
              throw new ModelSurfaceFault("LAUNCH_ORDER_EDGE",`edges[${index}] needs a prepared task uuid as taskId and task uuids as after entries`)}
          const call=createHash("sha256").update(contextJSON([controllerSessionID,actual.messageID,actual.id])).digest("hex").slice(0,32)
          const proposalId=`${call.slice(0,8)}-${call.slice(8,12)}-${call.slice(12,16)}-${call.slice(16,20)}-${call.slice(20)}`
          const proposal=await launchAdmission.propose(planId,edges,proposalId)
          const orderInfo=launchAdmission.order?await readLaunchOrderSummary(launchAdmission.order).catch(()=>null):null
          return {content:`Launch-order proposal ${proposal.proposalId} awaits explicit native owner selection. No launch authorized.\n`+
            contextJSON({proposalId:proposal.proposalId,launchOrder:orderInfo})+
            (orderInfo?.selected?"\nIMPORTANT: launchOrder.selected is ALREADY TRUE — the owner already selected this proposal. Do not ask the owner to choose again.":"")}
        },options:{codemode:false}})
      editor.add({name:"writhelm_project_checks",description:"List the protected approved project-check IDs available to this controller. Plan project-check-v1 with exactly one listed ID; do not invent executables or arguments. Missing profile is an explicit hold, not permission for arbitrary shell execution.",
        input:{type:"object",additionalProperties:false,properties:{}},execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          closedObject(input,[])
          const caller=await registry.resolve(actual)
          if(caller?.scope!=="controller"||actual.sessionID!==controllerSessionID)nativeUnavailable()
          await registry.sourceIdentity(actual.sessionID,actual.signal)
          await refreshProjectChecks()
          return {content:contextJSON({available:c.projectCheckProfile!==undefined,profileDigest:c.projectCheckProfileDigest,
            checks:c.projectCheckProfile?.checks.map(check=>({id:check.id,timeoutMillis:check.timeoutMillis,outputBytes:check.outputBytes}))??[]})}
        },options:{codemode:false}})
      editor.add({name:"writhelm_recovery_status",description:"Read this original planner session's operational recovery state, launch-order selection state (launchOrder.selected), active dispatch-frontier holds (dispatchFrontiers), exact last continuation selector and safe reconciliation actions. Read-only: does not resend, reset markers, release claims, grant permissions or assert completion.",
        input:{type:"object",additionalProperties:false,properties:{}},execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          closedObject(input,[])
          const caller=await registry.resolve(actual)
          if(caller?.scope!=="controller"||actual.sessionID!==controllerSessionID)nativeUnavailable()
          await registry.sourceIdentity(actual.sessionID,actual.signal)
          let launchOrder=null
          try{launchOrder=launchAdmission.order?await readLaunchOrderSummary(launchAdmission.order):null}catch{launchOrder=null}
          const dispatchFrontiers:Array<{planId:string;held:boolean;code?:string;message:string;note?:string;
            failureCount?:number;lastFailureAt?:string;heldTasks?:Array<{taskId:string;code:string|null;at:string}>}>=[]
          let activeFrontierCount=0
          const activeFrontierPlans=new Set<string>()
          const custodyHolds=async()=>{
            const preparationHeldRecords:Array<{preparationId:string;phase:string;code:string|null;at:string}>=[]
            const frontierTaskHolds:Array<{taskId:string;code:string|null;at:string}>=[]
            const dispatchRestoreHolds:Array<{planId:string}>=[]
            try{
              for(const entry of (await custody.scan("preparation-held")).slice(-32)){
                const record=closedObject(exactJSON(entry.raw,nativeUnavailable),["formatVersion","preparationId","phase","kind","outcomeKind","code","at"])
                preparationHeldRecords.push({preparationId:String(record.preparationId),phase:String(record.phase),
                  code:typeof record.code==="string"?record.code:null,at:String(record.at)})
              }
              for(const entry of (await custody.scan("frontier-task-hold")).slice(-32)){
                const record=closedObject(exactJSON(entry.raw,nativeUnavailable),["formatVersion","taskId","planId","consecutiveFailures","code","at","message"])
                frontierTaskHolds.push({taskId:String(record.taskId),code:typeof record.code==="string"?record.code:null,at:String(record.at)})
              }
              for(const entry of (await custody.scan("dispatch-restore-hold")).slice(-32)){
                const record=closedObject(exactJSON(entry.raw,nativeUnavailable),["formatVersion","projectId","controllerSessionID","planId","state","stage"])
                if(!activeFrontierPlans.has(String(record.planId)))dispatchRestoreHolds.push({planId:String(record.planId)})
              }
            }catch{/* best-effort operational observation; never fail the status read */}
            return {preparationHeldRecords,frontierTaskHolds,dispatchRestoreHolds}
          }
          try{
            const active=(canonicalDispatch as unknown as {active?:unknown}|undefined)?.active
            if(active instanceof Map){
              activeFrontierCount=active.size
              for(const [planId,frontier] of [...active.entries()].slice(0,32)){
                activeFrontierPlans.add(String(planId))
                let failure:unknown
                try{failure=(frontier as {lastFailure?:unknown}|undefined)?.lastFailure??(frontier as {failure?:unknown}|undefined)?.failure}
                catch{failure=undefined}
                const observation=(frontier as {observation?:{failureCount?:unknown;lastFailureAt?:unknown;heldTasks?:unknown}}|undefined)?.observation
                const observedHeldTasks=Array.isArray(observation?.heldTasks)
                  ?(observation!.heldTasks as Array<{taskId?:unknown;code?:unknown;at?:unknown}>)
                    .filter(hold=>typeof hold?.taskId==="string")
                    .map(hold=>({taskId:String(hold.taskId),code:typeof hold.code==="string"?hold.code:null,
                      at:new Date(typeof hold.at==="number"?hold.at:Date.now()).toISOString()})):[]
                const failureCount=typeof observation?.failureCount==="number"?observation.failureCount:undefined
                const lastFailureAt=typeof observation?.lastFailureAt==="number"?new Date(observation.lastFailureAt).toISOString():undefined
                if((failure===undefined||failure===null)&&!observedHeldTasks.length&&failureCount===undefined)continue
                const rawMessage=failure instanceof Error?failure.message:String(failure??"held tasks after consecutive failed preparations")
                const cleanMessage=rawMessage.replace(/wh1\.[A-Za-z0-9._-]+/g,"[redacted]").replace(/[\r\n\t]+/g," ").slice(0,220)
                const rawCode=(failure as {code?:unknown}|null)?.code
                const code=typeof rawCode==="string"&&/^[A-Z][A-Z0-9_]{1,63}$/.test(rawCode)?rawCode:undefined
                const generic=failure!==undefined&&failure!==null&&rawMessage==="native runtime unavailable or forbidden"
                dispatchFrontiers.push({planId:String(planId),held:true,...(code?{code}:{}),message:cleanMessage,
                  ...(failureCount!==undefined?{failureCount}:{}),...(lastFailureAt!==undefined?{lastFailureAt}:{}),
                  ...(observedHeldTasks.length?{heldTasks:observedHeldTasks}:{}),
                  ...(generic?{note:"Adapter generic nativeUnavailable() refusal in worker launch before native session creation. It is NOT an owner launch-order choice refusal; reconcile execution deployment provisioning (provider baseURL format: http: or https: URL without credentials, query or fragment, and exact match with the model request baseURL; model/profile/compaction policy match) and check prerequisites via authorized reads."}:{})})
              }
            }
          }catch{/* best-effort operational observation; never fail the status read */}
          const holds=await custodyHolds()
          const launchOrderMessage=!launchOrder
            ?"Launch-order selection state unavailable; do not assume the owner has or has not chosen without further authorized reads."
            :launchOrder.selected
              ?"The owner ALREADY selected the current launch-order proposal. Do NOT ask the owner to choose again. Worker execution, if not started, is held by canonical dispatch/deployment gates (see dispatchFrontiers), not by a missing owner choice."
              :"The current launch-order proposal is not selected by the owner yet. Never submit a choice yourself; if the owner asks to open the panel, use writhelm_open_approval with its proposalId."
          return {content:contextJSON({continuation:roles.recoveryStatus(actual.sessionID),
            launchOrder,launchOrderMessage,orderStatus:c.orderStatus??null,activeFrontierCount,dispatchFrontiers,
            preparationHeldRecords:holds.preparationHeldRecords,frontierTaskHolds:holds.frontierTaskHolds,
            dispatchRestoreHolds:holds.dispatchRestoreHolds,
            preparationHeldReason:c.preparationHeldReason??null,
            selectedWorkerObservation:c.workerRecoveryState,plannerWaitHold:plannerWait?.lastFailure??null,
            workerRecoveryStage:c.workerRecoveryStage,
            lastWorkerReconstruction:c.workerReconstruction??null,
            candidateProgress:canonicalCandidate?.plannerProgress()??[],
            message:"Operational observations only. Reconcile current rights and original effects; do not treat a hold or observed host as successful recovery."})}
        },options:{codemode:false}})
      editor.add({name:"writhelm_start_candidate_review",description:"Issue an exact service-bound final candidate review ticket and start its fresh reviewer through the held native lifecycle. Use candidate activation profile/status for assemblyId, checkPlanId, candidate, selectedJSON, excludedPrincipals and tests.results receipt digests; use canonical reviewer assignment/binding/execution for reviewer identity. No qualification or independence is inferred from supplied fields. Retry the original ticket only.",
        input:{type:"object",additionalProperties:false,required:["ticketJSON"],properties:{ticketJSON:{type:"string",maxLength:262144}}},
        execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          const value=closedObject(input,["ticketJSON"])
          if(typeof value.ticketJSON!=="string"||Buffer.byteLength(value.ticketJSON)>262144)nativeUnavailable()
          const caller=await registry.resolve(actual)
          if(caller?.scope!=="controller"||actual.sessionID!==controllerSessionID)nativeUnavailable()
          return {content:contextJSON(await candidateReview.start(value.ticketJSON,actual.signal))}
        },options:{codemode:false}})
      editor.add({name:"writhelm_candidate_review_report",description:"Read an exact already-published canonical verification report for a retained final candidate review. Validates service ticket, reviewer/source-cut/candidate/subjects and current access. Never grants acceptance or integration.",
        input:{type:"object",additionalProperties:false,required:["reviewId","reportRefJSON"],properties:{reviewId:{type:"string",maxLength:36},reportRefJSON:{type:"string",maxLength:4096}}},
        execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          const value=closedObject(input,["reviewId","reportRefJSON"])
          if(typeof value.reviewId!=="string"||!uuidPattern.test(value.reviewId)||typeof value.reportRefJSON!=="string"||Buffer.byteLength(value.reportRefJSON)>4096)nativeUnavailable()
          const caller=await registry.resolve(actual)
          if(caller?.scope!=="controller"||actual.sessionID!==controllerSessionID)nativeUnavailable()
          return {content:contextJSON(await candidateReview.report(value.reviewId,value.reportRefJSON,actual.signal))}
        },options:{codemode:false}})
      editor.add({name:"writhelm_activate_candidate",description:"Activate candidate assembly and the complete mandatory check plan from an exact canonical dispatch-plan reference. Input is reference JSON only, never a caller-selected result/check subset. Missing results wait; unsupported checks hold. No acceptance or integration authority.",
        input:{type:"object",additionalProperties:false,required:["planRefJSON"],properties:{planRefJSON:{type:"string",maxLength:4096}}},
        execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          const value=closedObject(input,["planRefJSON"])
          if(typeof value.planRefJSON!=="string"||Buffer.byteLength(value.planRefJSON)>4096)nativeUnavailable()
          try{
            const caller=await registry.resolve(actual)
            if(caller?.scope!=="controller"||actual.sessionID!==controllerSessionID||!canonicalCandidate||candidateDelivery)nativeUnavailable()
            return {content:contextJSON(await canonicalCandidate.activate(value.planRefJSON,actual.signal))}
          }catch(error){
            const status=error instanceof NativeRuntimeReadHold?error.status:
              error instanceof CandidateActivationReadHold?error.status:undefined
            if(status===undefined)throw error
            return {content:contextJSON({phase:"candidate-delivery-held",httpStatus:status,
              reason:status===429?"native-service-read-admission-limit":"native-service-read-unavailable",
              message:"Reconcile the same exact plan under current authority; do not create a new candidate operation.",
              effectsAsserted:false})}
          }
        },options:{codemode:false}})
      editor.add({name:"writhelm_activate_dispatch",description:"Activate automatic reconciliation of an existing canonical dispatch plan for this controller chat. No readiness assertion; service qualification gates still apply. Repeated activation/resume reuses the original plan.",
        input:{type:"object",additionalProperties:false,required:["planId"],properties:{planId:{type:"string",maxLength:36}}},
        execute:async(input,actual)=>{
          const c = await getContext(actual)
          const { controllerSessionID, nativeProjectId, candidateDelivery, dispatch, registry, custody, deployment, launchAdmission, canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait, refreshProjectChecks } = c
          const value=closedObject(input,["planId"])
          if(typeof value.planId!=="string"||!uuidPattern.test(value.planId))nativeUnavailable()
          try {
            const caller=await registry.resolve(actual)
            if(caller?.scope!=="controller"||actual.sessionID!==controllerSessionID||!canonicalDispatch||dispatch)nativeUnavailable()
            await canonicalDispatch.activate(value.planId,actual.signal)
            return {content:contextJSON({phase:"dispatch-activated",planId:value.planId})}
            }catch(error){
            if(!(error instanceof NativeRuntimeReadHold))throw error
            return {content:contextJSON({phase:"dispatch-held",planId:value.planId,httpStatus:error.status,
              reason:error.status===429?"native-service-read-admission-limit":"native-service-read-unavailable",
              message:error.status===429?"Native service read admission limit reached; retry the same plan under current authority.":
                "Native service read unavailable; retry the same plan under current authority.",effectsAsserted:false})}
          }
        },options:{codemode:false}})
}

/** Explicit pinned in-process startup composition. Configuration/proofs come from trusted local
 * bootstrap, never ctx.options/tool/RPC/model fields. Existing protected bindings are prerequisites;
 * this function does not enroll, grant, adopt a changed incarnation, install a working profile or
 * wake any session. Missing packet/source/physical qualification continues to hold execution. */
export async function startProtectedNativeRuntime(ctx: Plugin.Context, native: OpenCodeClient, config: NativeRuntimeConfiguration) {
  if (process.platform !== "linux" || !["2.2.5","2.4.2"].includes(ctx.app.version) || config.serviceProof.length !== 32
    || config.transportProof.length !== 32 || !path.isAbsolute(config.root)
    || config.assignmentSessionIDs.length > 256 || new Set(config.assignmentSessionIDs).size !== config.assignmentSessionIDs.length
    || config.assignmentSessionIDs.includes(config.controllerSessionID)||runtimeReferences.has(config.root)) nativeUnavailable()
  publishRuntimeDomainDelegates()
  // Derive excluded coding locations from actual SDK sessions, not caller-asserted work roots.
  await config.activationStage?.("runtime-sessions-requested")
  const actual = await Promise.all([config.controllerSessionID, ...config.assignmentSessionIDs].map(async sessionID => {
    const value = await ctx.session.get({ sessionID })
    if (value.id !== sessionID || value.revert) nativeUnavailable()
    return value.location.directory
  }))
  await config.activationStage?.("runtime-sessions-observed")
  const forbidden = [...new Set([ctx.location.directory, ...actual])]
  const custody = new LinuxNativeCustody(path.join(config.root, "native"), forbidden)
  const requests = new LinuxWorkRequestCustody(path.join(config.root, "requests"), forbidden)
  const service = new NativeRuntimeClient(config.serviceOrigin, Buffer.from(config.serviceProof).toString("base64url"),
    config.storeId, config.projectId, config.controllerId, config.hostId)
  await config.activationStage?.("runtime-host-requested")
  const registry = await createNativeCredentialRegistry(ctx, native, config.nativeOrigin, custody, service, config.serviceOrigin, requests)
  await config.activationStage?.("runtime-host-verified")
  const restored = await registry.restoreAll()
  await config.activationStage?.("runtime-registry-restored")
  const proofs = await prepareNativePeerProofs(custody, config)
  proofs.serviceProof.fill(0); proofs.transportProof.fill(0)
  const controller = await registry.inspect(config.controllerSessionID)
  if (!controller || controller.scope !== "controller") nativeUnavailable()
  await config.activationStage?.("runtime-controller-inspected")
  const orderCustody=new LinuxNativeCustody(path.join(config.ownerOrderRoot??config.root,"owner-orders"),forbidden)
  await orderCustody.initialize()
  const orderOpenCustody=new LinuxNativeCustody(path.join(config.ownerOrderRoot??config.root,"order-open-delivery"),forbidden)
  await orderOpenCustody.initialize()
  const launchAdmission=new NativeLaunchAdmission(new NativeOwnerOrder(orderCustody,{
    storeId:config.storeId,projectId:config.projectId,controllerId:config.controllerId,sessionID:config.controllerSessionID}),
    registry,config.controllerSessionID,config.projectId,custody)
  const bridge = new ProtectedNativeBridge(registry, custody, config.controllerSessionID, config.hostId,async sessionID=>{
    const frame=await registry.workerContext(sessionID)
    await launchAdmission.assignment({projectId:config.projectId,id:frame.assignmentId},BigInt(frame.recordGeneration),
      new AbortController().signal)
  })
  const sources = new NativeContextSources(registry, custody)
  await Promise.all([...new Set([...restored, ...config.assignmentSessionIDs])].map(sessionID => bridge.manage(sessionID)))
  const adapter = new ConnectedNativeAdapter(ctx, native.session, bridge, config.hostId)
  const deployment=new LinuxNativeCustody(path.join(config.root,"bootstrap"),forbidden);await deployment.initialize()
  const contextPolicy=new NativeContextPolicy(native,deployment)
  const checkContextPolicy=async(sessionID:string,profileRecordJSON:string)=>{
    const bound=await registry.inspect(sessionID);if(!bound)nativeUnavailable()
    await registry.sourceIdentity(sessionID)
    await contextPolicy.check(sessionID,bound.workRoot,profileRecordJSON)
    await registry.sourceIdentity(sessionID)
  }
  const initial=new NativeInitialAdapter(ctx,native,registry,custody,deployment,config.controllerSessionID,sid=>adapter.owns(sid),async event=>{
    const binding=await registry.inspect(event.sessionID);if(!binding)nativeUnavailable()
    await nativeContextAdmission(config.root,config.hostId,binding.workRoot).request(event)
  },checkContextPolicy,(sessionID,bindingJSON)=>adapter.sameBindingCooperativelyPaused(sessionID,bindingJSON),
    (sessionID,bindingJSON)=>adapter.continuedPacketMatches(sessionID,bindingJSON),
    assignment=>{const a=assignment as {key:unknown;generation:unknown}
       return launchAdmission.assignment(a.key,a.generation,new AbortController().signal)},undefined,true)
  ;(initial as unknown as {deploymentModel?:(profileJSON:string,deploymentJSON:string)=>unknown}).deploymentModel=
    (profileJSON,deploymentJSON)=>currentRuntimeDomainDelegates().decodeNativeExecutionDeployment(profileJSON,deploymentJSON)
   let selectInitialExecution:((bindingJSON:string,signal:AbortSignal)=>Promise<NativeInitialExecution|undefined>)|undefined
   const initialStart=new NativeInitialStart(registry,initial,custody,deployment,config.controllerSessionID,config.projectId,launchAdmission,
     (bindingJSON,signal)=>selectInitialExecution?.(bindingJSON,signal)??Promise.resolve(undefined))
  let automaticReview:NativeAutomaticCandidateReview|undefined
  const candidateReview=new NativeCandidateReviewLifecycle(registry,initialStart,custody,config.controllerSessionID,config.projectId,
    (profile,candidate,selection,signal)=>{
      if(!automaticReview)nativeUnavailable()
      return automaticReview.prepare(profile,candidate,selection,signal)
    })
  await adapter.register(sid=>adapter.owns(sid)||!initial.managed(sid))
  await config.activationStage?.("runtime-adapter-registered")
  await initial.register()
  await config.activationStage?.("runtime-initial-registered")
  let workers:NativePassiveWorkers|undefined,preparations:NativeWorkerPreparer|undefined,dispatch:NativeDispatchFrontier|undefined
  let canonicalDispatch:CanonicalDispatchActivation|undefined
  let canonicalCandidate:CanonicalCandidateActivation|undefined
  let retentionProof:NativeResultRetention|undefined
  let retentionWitness:LinuxGitWitness|undefined
  let projectCheckProfile:ProjectCheckProfile|undefined,projectCheckProfileDigest:string|null=null
  let projectPreparation:ProjectPreparation|undefined,preparationScope:PreparationScope|undefined
  let refreshProjectChecks:()=>Promise<void>=async()=>{}
  let deliveryLoop:ReturnType<typeof startCandidateDeliveryLoop>|undefined
  const closeDelivery=async()=>{await deliveryLoop?.close()}
  let reference:RuntimeReference|undefined
  let transport: Awaited<ReturnType<typeof listenNativeTransport>> | undefined
  const plannerStore=new LinuxNativeCustody(path.join(config.root,"planner-state"),forbidden);await plannerStore.initialize()
  const plannerActivity=new NativePlannerActivity(plannerStore,{storeId:config.storeId,projectId:config.projectId,
    controllerId:config.controllerId,sessionID:config.controllerSessionID})
  const plannerProgress=new NativePlannerProgress(plannerActivity,registry,launchAdmission.order)
  const incidentCustody=new LinuxNativeCustody(path.join(config.ownerOrderRoot??config.root,"planner-incidents"),forbidden)
  await incidentCustody.initialize()
  const incidents=new PlannerIncidents(incidentCustody)
  const incidentScope={storeId:config.storeId,projectId:config.projectId,controllerId:config.controllerId,
    sessionID:config.controllerSessionID}
  let plannerWait:NativePlannerWait|undefined
  let roleHook:{dispose():Promise<void>}|undefined
  const roles=new NativeRoleContinuation(custody,async sessionID=>{
    if(sessionID===config.controllerSessionID){
      if(plannerWait&&!await plannerWait.permitted())nativeUnavailable()
       const frame=await plannerProgress.observe(new AbortController().signal)
        if(!frame)return
        const pending=await incidents.pending(incidentScope),visible=[]
        for(const incident of pending){
          let subject=""
          if(incident.subject){
            const ref=exactLink(incident.subject);if(!ref||ref.project!==config.projectId)nativeUnavailable()
            const signal=new AbortController().signal
            const channel=await registry.planningKnowledgeContextChannel(sessionID,signal)
            const response=exactJSON(await channel.send("reads",contextJSON({formatVersion:1,projectId:config.projectId,
              operation:"read_request",subject:{id:ref.requestId}}),signal),nativeUnavailable)
            const record=response.data?.record
            if(response.kind==="read"&&record?.payload?.requestDigest===ref.requestDigest&&
              record?.payload?.packetDigest===ref.packetDigest)subject=incident.subject
            else if(response.kind!=="error")nativeUnavailable()
          }
          visible.push({...incident,subject})
        }
         return {...frame,incidents:visible,candidateProgress:canonicalCandidate?.plannerProgress()??[]}
    }
    if((await registry.inspect(sessionID))?.scope!=="assignment")return
    const frame=await registry.workerContext(sessionID)
    if(frame.nativeReady&&!frame.finishedHandoff)
      await launchAdmission.assignment({projectId:config.projectId,id:frame.assignmentId},BigInt(frame.recordGeneration),
        new AbortController().signal)
    return {assignmentId:frame.assignmentId,executionGeneration:frame.executionGeneration,bindingJSON:frame.bindingJSON,
      nativeReady:frame.nativeReady,finishedHandoff:frame.finishedHandoff,planJSON:frame.planJSON,checkpointJSON:frame.checkpointJSON}
  },async(input,signal)=>{
    try{
    if(input.sessionID===config.controllerSessionID){
      if(plannerWait&&!await plannerWait.permitted())nativeUnavailable()
      if(!await registry.controllerPlanningAdmission(input.sessionID,signal))nativeUnavailable()
    }
    if(signal.aborted)nativeUnavailable()
    }catch{
      // Only the read-only preflight is inside this catch. The native API below is deliberately
      // outside: transport failure after dispatch must remain UNKNOWN.
      throw new NativeContinuationNotSent()
    }
    return ctx.session.synthetic(input,{signal})
   },async(sessionID,ids)=>{
     if(sessionID!==config.controllerSessionID||
       !await registry.controllerPlanningAdmission(sessionID,new AbortController().signal))nativeUnavailable()
      await incidents.acknowledge(incidentScope,ids)
    },input=>observeNativeContinuationAdmission(native.session,input))
  plannerWait=new NativePlannerWait(plannerStore,plannerActivity.scope,controller.workRoot,async()=>{
    const binding=await registry.inspect(config.controllerSessionID)
    if(binding?.scope!=="controller")nativeUnavailable()
    const actual=await native.session.get({sessionID:config.controllerSessionID})
    return {id:actual.id,directory:actual.location.directory,busy:actual.time.busy,idle:actual.time.idle,outcome:actual.outcome,
      archived:actual.time.archived!==undefined,reverted:actual.revert!==undefined,
      binding:contextJSON({hostId:binding.hostId,epoch:binding.epoch,sessionID:binding.sessionID,controllerId:config.controllerId})}
   },roles,async()=> (await incidents.pending(incidentScope)).length>0)
  let orderTimer:ReturnType<typeof setInterval>|undefined,orderWork:Promise<void>|undefined,orderClosed=false
  const orderAbort=new AbortController()
  let orderStatus="waiting-owner-order"
  const closeOrder=async()=>{orderClosed=true;if(orderTimer)clearInterval(orderTimer);orderAbort.abort();await orderWork}
  let preparationTool:{dispose():Promise<void>}|undefined,tools:{dispose():Promise<void>}|undefined
  let workerRecoveryState:"unobserved"|"not-selected"|"observed"|"held"="unobserved"
  let workerReconstruction:WorkerRecoveryReport|undefined
  let workerRecoveryStage="unobserved"
  let recoverWorkers:()=>Promise<void>=async()=>{}
  try {
  const passiveRaw=await deployment.read("passive-profile","current")
  if(passiveRaw!==undefined){
    const p=closedObject(exactJSON(passiveRaw,nativeUnavailable),["formatVersion","repositoryId","worktreeParent","git","agents"])
    const git=closedObject(p.git,["path","sha256"]),agents=closedObject(p.agents,["executor-v1","reviewer-v1"])
    if(p.formatVersion?.value!=="1"||typeof p.worktreeParent!=="string"||!path.isAbsolute(p.worktreeParent)||
      typeof p.repositoryId!=="string"||typeof git.path!=="string"||typeof git.sha256!=="string"||
      [agents["executor-v1"],agents["reviewer-v1"]].some(s=>typeof s!=="string"||!s.length))nativeUnavailable()
    const witness=new LinuxGitWitness(await resolveSatelliteGitExecutable({path:git.path,sha256:git.sha256},orderAbort.signal))
    preparationScope={storeId:config.storeId,projectId:config.projectId,controllerId:config.controllerId,sessionID:config.controllerSessionID,root:config.root,
      workRoot:controller.workRoot,worktreeParent:p.worktreeParent,repositoryId:p.repositoryId}
    projectPreparation=new ProjectPreparation(preparationScope,custody,witness,native,plannerActivity)
    retentionWitness=witness
    workers=new NativePassiveWorkers(native,registry,custody,config.controllerSessionID,{sourceRoot:controller.workRoot,
      worktreeParent:p.worktreeParent,nativeProjectId:ctx.location.project.id,repositoryId:p.repositoryId,
      controllerId:config.controllerId,hostId:config.hostId,agents:agents as Record<"executor-v1"|"reviewer-v1",string>},
      witness,async profileRecordJSON=>{
        const profileKeyJSON=contextJSON(exactJSON(profileRecordJSON,nativeUnavailable).key)
        if(await deployment.read("execution-profile",profileKeyJSON)!==undefined)return
        await currentRuntimeDomainDelegates().provisionHarnessExecutionDeployment({root:config.root,projectId:config.projectId,
          forbiddenAreas:[controller.workRoot,p.worktreeParent],sessionID:config.controllerSessionID,
           workRoot:controller.workRoot,profileRecordJSON},native)
        },(selection,signal,assignmentId)=>launchAdmission.preparation(selection,signal,assignmentId))
    // This instance supplies only immutable proof. Effect dispatch is bound to the actual worker
    // below and still requires a separately qualified service permit, denied by default.
    retentionProof=new NativeResultRetention(controller.workRoot,custody,witness,async()=>false,async()=>false)
     const legacyPreparation=new NativeWorkerPreparation(registry,workers,custody,config.controllerSessionID,
       {projectId:config.projectId,controllerId:config.controllerId,hostId:config.hostId,worktreeParent:p.worktreeParent},launchAdmission)
     let selectedWorkerJSON:string|undefined,splitPreparation:Promise<Readonly<{hostId:string;driver:NativeWorkerPreparer;
       initialExecution:(sessionID:string,signal:AbortSignal)=>NativeInitialExecution}>>|undefined
      const selectedSplit=async()=>{
        workerRecoveryStage="retained-worker-selection"
       const raw=await deployment.read("worker-host-selection","current")
       if(raw===undefined){if(selectedWorkerJSON!==undefined)nativeUnavailable();return undefined}
       if(selectedWorkerJSON!==undefined&&selectedWorkerJSON!==raw)nativeUnavailable()
       const selection=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","kind","workerProfileJSON"])
       if(selection.formatVersion?.value!=="1"||selection.kind!=="split-worker-selection-v1"||typeof selection.workerProfileJSON!=="string")nativeUnavailable()
        workerRecoveryStage="current-worker-profile"
        const profile=await registry.workerHostProfile(config.controllerSessionID,orderAbort.signal)
        workerRecoveryStage="worker-profile-identity"
       if(contextJSON(exactJSON(selection.workerProfileJSON,nativeUnavailable))!==contextJSON(profile))nativeUnavailable()
       selectedWorkerJSON=raw
       if(!splitPreparation)splitPreparation=(async()=>{
         const split=await createSplitWorkerPreparationHost(ctx,registry,profile,{worktreeParent:p.worktreeParent,
            repositoryId:p.repositoryId,git:witness,passiveProfileJSON:passiveRaw,agents:agents as Record<"executor-v1"|"reviewer-v1",string>,
            admit:(selected,signal,assignmentId)=>launchAdmission.preparation(selected,signal,assignmentId),
            recoveryStage:stage=>{workerRecoveryStage=stage}},orderAbort.signal)
         workerReconstruction=split.recovery
         const driver=new NativeWorkerPreparation(registry,split.passive,custody,config.controllerSessionID,
           {projectId:config.projectId,controllerId:config.controllerId,hostId:split.hostId,worktreeParent:p.worktreeParent},
           launchAdmission,split.executionHost)
         return {hostId:split.hostId,driver,initialExecution:split.initialExecution}
       })()
       const original=splitPreparation
       try{return await original}catch(error){if(splitPreparation===original)splitPreparation=undefined;throw error}
     }
     preparations=selectNativeWorkerPreparation(custody,{projectId:config.projectId,controllerId:config.controllerId,
       controllerSessionID:config.controllerSessionID,legacyHostId:config.hostId},legacyPreparation,selectedSplit)
     // A selected split host must reconnect even when every assignment is already bound/active;
     // otherwise dispatch has no new preparation operation to reconstruct its observation graph.
     recoverWorkers=async()=>{
       if(await deployment.read("worker-host-selection","current")===undefined){workerRecoveryState="not-selected";return}
        try{await selectedSplit();workerRecoveryState="observed";workerRecoveryStage="observed"}
       catch{
         workerRecoveryState="held"
         // An unavailable/revoked worker is a scoped recovery hold, not a reason to disable its
         // original independent planner. Later governed preparation can retry current observation.
         await custody.retain("worker-recovery-hold",config.controllerSessionID,JSON.stringify({
            sessionID:config.controllerSessionID,stage:"selected-host-reconnection",boundary:workerRecoveryStage,state:"held"}))
       }
     }
     selectInitialExecution=async(bindingJSON,signal)=>{
       const ref=exactJSON(bindingJSON,nativeUnavailable)
       const channel=await registry.contextChannel(config.controllerSessionID,signal)
       const response=await sendContext(channel,"reads",contextJSON({formatVersion:2,projectId:config.projectId,
         operation:"read_assignment_bindings",subject:{key:ref.key,digest:ref.digest}}),signal)
       const record=response.data,execution=record?.payload?.execution
       if(response.kind!=="read"||record.family!=="assignment-bindings"||
         contextJSON(record.key)!==contextJSON(ref.key)||!execution||typeof execution.nativeSessionId!=="string")nativeUnavailable()
       if(execution.nativeHostId===config.hostId)return undefined
       const split=await selectedSplit()
       if(!split||split.hostId!==execution.nativeHostId)nativeUnavailable()
       return split.initialExecution(execution.nativeSessionId,signal)
     }
    automaticReview=new NativeAutomaticCandidateReview(registry,preparations,candidateReview,custody,config.controllerSessionID,config.projectId)
    canonicalDispatch=new CanonicalDispatchActivation(custody,config.projectId,config.controllerSessionID,
      async(planId,signal)=>{
        const frame=await registry.dispatchContext(config.controllerSessionID,planId,signal)
        if(typeof frame.planJSON!=="string")nativeUnavailable()
        return {planJSON:frame.planJSON}
      },
      planId=>new NativeDispatchFrontier(registry,preparations!,initialStart,custody,config.controllerSessionID,planId,4,5000,launchAdmission),launchAdmission)
    const explicitChecks=await deployment.read("project-check-profile","current"),templateChecks=await deployment.read("project-check-template","current")
    if(explicitChecks!==undefined&&templateChecks!==undefined)nativeUnavailable()
    const projectChecksRaw=templateChecks??explicitChecks
    projectCheckProfile=templateChecks!==undefined?bindProjectCheckTemplate(templateChecks,ctx.location.project.id):
      explicitChecks===undefined?undefined:decodeProjectCheckProfile(explicitChecks)
    projectCheckProfileDigest=projectChecksRaw===undefined?null:createHash("sha256").update(projectChecksRaw).digest("hex")
    if(projectCheckProfile&&(projectCheckProfile.sourceRoot!==controller.workRoot||projectCheckProfile.worktreeParent!==p.worktreeParent||
      projectCheckProfile.nativeProjectId!==ctx.location.project.id))nativeUnavailable()
    refreshProjectChecks=async()=>{
      const explicit=await deployment.read("project-check-profile","current"),template=await deployment.read("project-check-template","current")
      if(explicit!==undefined&&template!==undefined)nativeUnavailable()
      const raw=template??explicit
      const selected=template!==undefined?bindProjectCheckTemplate(template,ctx.location.project.id):
        explicit===undefined?undefined:decodeProjectCheckProfile(explicit)
      if(selected&&(selected.sourceRoot!==controller.workRoot||selected.worktreeParent!==p.worktreeParent||
        selected.nativeProjectId!==ctx.location.project.id))nativeUnavailable()
      projectCheckProfile=selected
      projectCheckProfileDigest=raw===undefined?null:createHash("sha256").update(raw).digest("hex")
    }
    canonicalCandidate=new CanonicalCandidateActivation(custody,config.projectId,config.controllerSessionID,
      (reference,signal)=>registry.candidateDelivery(config.controllerSessionID,reference,signal),
      (reference,signal)=>registry.candidateTestPlan(config.controllerSessionID,reference,signal),
       profile=>{
        const selectedChecks=projectCheckProfile,selectedDigest=projectCheckProfileDigest
        const projectPolicyCurrent=async()=>{
          const explicit=await deployment.read("project-check-profile","current"),template=await deployment.read("project-check-template","current")
          if(explicit!==undefined&&template!==undefined)return false
          const raw=template??explicit
          return (raw===undefined?null:createHash("sha256").update(raw).digest("hex"))===selectedDigest
        }
        const projectChecks=selectedChecks?currentRuntimeDomainDelegates().createProjectChecks(native,custody,witness,selectedChecks,async(job,signal)=>{
          if(!await projectPolicyCurrent())nativeUnavailable()
          const original=await custody.read("candidate-operation",profile.operationId)
          if(original===undefined)nativeUnavailable()
          return registry.candidateTestPermit(config.controllerSessionID,original,profile.planRefJSON,JSON.stringify(job),signal)
        }):undefined
        return startCandidateDeliveryLoop(controller.workRoot,custody,witness,registry,config.controllerSessionID,
        {profile,pollMillis:5000,canonicalReview:(selected,candidate,selection,signal)=>candidateReview.advance(selected,candidate,selection,signal),
          checkAdmission:async(job)=>job.command[0]!=="project-check-v1"||Boolean(projectChecks&&
            await projectPolicyCurrent()&&await projectChecks.current(job,profile.head)),execute:async(job,signal)=>{
          if(job.command[0]==="project-check-v1")return projectChecks?projectChecks.run(job,profile.head,signal):
            {outcome:"unavailable",output:"Protected project-check execution profile unavailable"}
          if(job.command[0]!=="immutable-git-file-sha256-v1"||job.command.length!==3)return {outcome:"unavailable",output:"Selected executor does not support this planned check"}
          try{return await witness.checkCandidateFile(controller.workRoot,{...profile.head,...job.candidate},job.command[1]!,job.command[2]!,signal)}
          catch{return {outcome:signal.aborted?"cancelled":"unavailable",output:"Immutable candidate/check observation unavailable"}}
        }})
      })
  }
    const {NativeImportObservations}=await import("./native-import-observations.js")
    const {loadNativeImportCleanup,loadImportCustody}=await import("./native-import-cleanup.js")
    const {NativeImportGit}=await import("./native-import-git.js")
    const {NativeImportOwnership}=await import("./native-import-ownership.js")
    const importCustody=await loadImportCustody(deployment,custody,controller.workRoot)
    const importOriginals=new NativeImportObservations(importCustody,{projectId:config.projectId,
      controllerId:config.controllerId,sessionID:config.controllerSessionID})
    const importGit=new NativeImportGit(controller.workRoot,config.projectId,importCustody,path.join(path.dirname(importCustody.root),"import-git"),
      importId=>registry.importGitPlan(config.controllerSessionID,importId,AbortSignal.timeout(7000)))
    const importCleanup=await loadNativeImportCleanup(deployment,importCustody,controller.workRoot,
      intentId=>registry.importCleanupPlan(config.controllerSessionID,intentId,AbortSignal.timeout(7000)),importGit)
    const importOwnership=importCleanup?new NativeImportOwnership(importCleanup,importGit,
      (importId,transferId)=>registry.importOwnershipPlan(config.controllerSessionID,importId,transferId,AbortSignal.timeout(7000))):undefined
    transport = await listenNativeTransport(config.transportOrigin, config.transportProof, bridge, adapter, sources,workers,initial,
      undefined,retentionProof,importOriginals,importCleanup,importGit,importOwnership,ctx.app.version,async(requestJSON,signal)=>{
        if(!projectPreparation)nativeUnavailable()
        const request=closedObject(exactJSON(requestJSON,nativeUnavailable),["formatVersion","storeId","projectId",
          "controllerId","hostId","sessionID","epoch","basis","commandDigest","taskJSON","snapshotJSON"])
        const current=registry.scopeForPrivateProof(config.controllerSessionID) // no SDK/service reentry
        if(!current||current.scope!=="controller"||current.hostId!==config.hostId||
          request.formatVersion?.value!=="1"||request.storeId!==config.storeId||request.projectId!==config.projectId||
          request.controllerId!==config.controllerId||request.hostId!==config.hostId||request.sessionID!==config.controllerSessionID||
          request.epoch!==current.epoch||typeof request.snapshotJSON!=="string"||typeof request.taskJSON!=="string"||
          !/^[0-9a-f]{64}$/.test(request.commandDigest))nativeUnavailable()
        const task=closedObject(exactJSON(request.taskJSON,nativeUnavailable),["projectId","taskId","revision"])
        const basis=closedObject(request.basis,["algorithm","hex"])
        if(task.projectId!==config.projectId||!uuidPattern.test(task.taskId)||
          !/^(0|[1-9][0-9]{0,18})$/.test(task.revision?.value??"")||
          BigInt(task.revision.value)>9223372036854775807n||!["sha1","sha256"].includes(basis.algorithm)||
          !new RegExp(`^[0-9a-f]{${basis.algorithm==="sha1"?40:64}}$`).test(basis.hex))nativeUnavailable()
        const snapshotJSON=await projectPreparation.preparedSourceProof(request.snapshotJSON,signal)
        return {formatVersion:1,requestJSON,snapshotJSON}
      })
    await config.activationStage?.("runtime-transport-listening")
    const initialRecovery=await initial.restore() // no model wake, canonical transition or incarnation adoption
    await config.activationStage?.("runtime-initial-restored")
    roleHook=await roles.register(ctx,sessionID=>plannerWait!.afterIdle(sessionID))
    const modelReads=new ModelReads(new LinuxNativeCustody(path.join(config.root,"read-references"),forbidden))
    await modelReads.initialize()
    tools = await registerConnectedWorkTools(ctx, registry,resultSubmissionPreflight(registry,custody,controller.workRoot,()=>workers,()=>retentionWitness),modelReads,
      async(raw,actual)=>{
        const command=exactJSON(raw,nativeUnavailable),p=command.payload
        const assignmentOps=["bind_assignment","rebind_assignment","replace_isolated_assignment"]
        if(command.operation==="reserve_assignment"){
          if(actual.sessionID!==config.controllerSessionID)nativeUnavailable()
          await launchAdmission.preparation({task:p.task,manifest:p.manifest,profile:p.profile,resources:p.resources,
            reviewSubjects:p.reviewSubjects},actual.signal)
        }else if(assignmentOps.includes(command.operation)||
          command.operation==="request_native_transition"&&["start","resume"].includes(p.transition)){
          if(actual.sessionID!==config.controllerSessionID)nativeUnavailable()
          await launchAdmission.assignment({projectId:config.projectId,id:p.assignmentId},p.expectedGeneration,actual.signal)
        }
        if(actual.sessionID===config.controllerSessionID)await plannerActivity.before(raw)
      },async(raw,reply,actual)=>{
        if(actual.sessionID===config.controllerSessionID)await plannerActivity.after(raw,reply)
      })
    await config.activationStage?.("runtime-work-tools-registered")
    preparationTool=await ctx.tool.transform(editor=>{
      const preparationCaller=async(actual:ToolContext)=>{
        if(actual.sessionID!==config.controllerSessionID||!await registry.controllerPlanningAdmission(actual.sessionID,actual.signal))nativeUnavailable()
        const work=await registry.resolve(actual)
        if(work?.scope!=="controller")nativeUnavailable()
        if(!projectPreparation||!preparationScope)throw new ProjectPreparationHold("PROJECT_REPOSITORY_ADAPTER_UNAVAILABLE")
        return {work:work!,preparation:projectPreparation!,scope:preparationScope!}
      }
      const recordReviewInputs=async(value:any,actual:ToolContext,resume:boolean)=>{
        const {work}=await preparationCaller(actual)
        const knowledge=await registry.planningKnowledgeChannel(actual)
        const scope={projectId:config.projectId,sessionID:actual.sessionID,
          planRefJSON:value.planRefJSON,assemblyId:value.assemblyId,checkPlanId:value.checkPlanId}
        const rationale=resume?await originalReviewInputJudgment(scope,custody):value.rationale
        const proposal=await registry.candidateReviewInputPreparation(actual.sessionID,value.planRefJSON,value.assemblyId,value.checkPlanId,rationale,actual.signal)
        return {content:contextJSON(await retainAndPublishReviewInputs(scope,rationale,proposal,custody,work,knowledge,actual.signal))}
      }
      addPlannerCycleTools(editor, { preparationCaller, recordReviewInputs, getContext: async (_actual) => ({
        controllerSessionID: config.controllerSessionID,
        nativeProjectId: ctx.location.project.id,
        candidateDelivery: config.candidateDelivery,
        dispatch,
        registry, custody, deployment, launchAdmission,
        canonicalDispatch, canonicalCandidate, candidateReview, roles, plannerWait,
        refreshProjectChecks,
        get projectCheckProfile() { return projectCheckProfile },
        get projectCheckProfileDigest() { return projectCheckProfileDigest },
        get workerRecoveryState() { return workerRecoveryState },
        get workerRecoveryStage() { return workerRecoveryStage },
        get workerReconstruction() { return workerReconstruction },
        orderCustody, orderOpenCustody,
        orderScope: { storeId: config.storeId, projectId: config.projectId, controllerId: config.controllerId, sessionID: config.controllerSessionID },
        get orderStatus() { return orderStatus },
      }) })
      editor.add({name:"writhelm_prepare_worker",
       description:"Reserve an exact ready task, create a passive native receiver, enroll its bounded credential and bind. No model wake/start. Input JSON: task key, manifest reference, profile key, resources, reviewSubjects. Retry original preparationId after uncertain reply; never create a new identity to bypass a refusal.",
       input:{type:"object",additionalProperties:false,required:["json"],properties:{json:{type:"string",maxLength:16384},preparationId:{type:"string",maxLength:36}}},
      execute:async(input,actual)=>{
         if(!input||typeof input!=="object"||Object.keys(input).some(k=>!["json","preparationId"].includes(k)))nativeUnavailable()
         const i=input as {json:unknown;preparationId?:unknown}
         if(typeof i.json!=="string"||Buffer.byteLength(i.json)>16384||i.preparationId!==undefined&&typeof i.preparationId!=="string")nativeUnavailable()
        const caller=await registry.resolve(actual)
        if(caller?.scope!=="controller"||actual.sessionID!==config.controllerSessionID)nativeUnavailable()
        await registry.sourceIdentity(actual.sessionID,actual.signal)
         if(!preparations)return {content:contextJSON({phase:"preparation-held",reason:"No passive deployment profile is configured; service/native qualification is not inferred"})}
        return {content:contextJSON(await preparations.run(i.json,actual,i.preparationId as string|undefined))}
      },options:{codemode:false}})
      editor.add({name:"writhelm_start_worker",description:"Prepare an exact bound assignment without waking it, confirm canonical ACTIVE and final permissions, then send its single initial normal prompt. Does not assert completion/fencing. JSON: assignment selector and exact binding reference. Retry original startId after uncertainty, never new native IDs.",
        input:{type:"object",additionalProperties:false,required:["json"],properties:{json:{type:"string",maxLength:16384},startId:{type:"string",maxLength:36}}},
        execute:async(input,actual)=>{
          if(!input||typeof input!=="object"||Object.keys(input).some(k=>!["json","startId"].includes(k)))nativeUnavailable()
          const i=input as {json:unknown;startId?:unknown}
          if(typeof i.json!=="string"||Buffer.byteLength(i.json)>16384||i.startId!==undefined&&typeof i.startId!=="string")nativeUnavailable()
          return {content:contextJSON(await initialStart.run(i.json,actual,i.startId as string|undefined))}
        },options:{codemode:false}})
    })
    await config.activationStage?.("runtime-preparation-tools-registered")
    await ctx.tool.reload()
    await config.activationStage?.("runtime-tools-reloaded")
    reference=Object.freeze({hostId:config.hostId,registry,bridge,adapter,initial,sources,custody,deployment,
      attachTools:config.attachTools,
      controllerSessionID:config.controllerSessionID,checkContextPolicy,
      async admitContext(sessionID:string,event?:SessionContext){
        if(adapter.owns(sessionID)){if(event&&initial.managed(sessionID))await initial.configure(event);await adapter.admitContext(sessionID)}
        else await initial.admitContext(sessionID,event)
      },
      async admitTool(sessionID:string,toolName?:string){if(adapter.owns(sessionID))await adapter.admitTool(sessionID,toolName);else await initial.admitTool(sessionID,toolName)},
      async admitModel(event:SessionModelRequest){if(initial.managed(event.sessionID))await initial.admitModel(event);
        if(adapter.owns(event.sessionID))await adapter.admitTool(event.sessionID);else await initial.admitTool(event.sessionID)},
      async admitPrompt(event:SessionPrompt){if(adapter.owns(event.sessionID))await adapter.admitTool(event.sessionID);else await initial.admitPrompt(event)}
    })
    runtimeReferences.set(config.root,reference)
    if(config.candidateDelivery&&(await custody.scan("candidate-activation")).length)nativeUnavailable()
    // Candidate restore depends on current service/native observations and is invoked through
    // recoverWorkers() only after the primary connect handshake (including legacy single-host).
    const dispatchRaw=await deployment.read("dispatch-profile","current")
    // Legacy single-plan deployment and chat-bound activation must not create competing frontiers.
    // Preserve both original records and require an explicit migration rather than guessing owner.
    if(dispatchRaw!==undefined&&(await custody.scan("dispatch-activation")).length)nativeUnavailable()
    await canonicalDispatch?.restore()
    if(dispatchRaw!==undefined){
      const d=closedObject(exactJSON(dispatchRaw,nativeUnavailable),["formatVersion","planId","capacity","pollMillis"])
      if(d.formatVersion?.value!=="1"||!preparations||typeof d.planId!=="string"||
        !/^(?:[1-9]|[12][0-9]|3[0-2])$/.test(d.capacity?.value??"")||
        !/^(?:[1-9][0-9]{2,4})$/.test(d.pollMillis?.value??""))nativeUnavailable()
      dispatch=new NativeDispatchFrontier(registry,preparations,initialStart,custody,config.controllerSessionID,d.planId,Number(d.capacity.value),Number(d.pollMillis.value),launchAdmission)
      dispatch.start()
    }
    if(config.candidateDelivery){
      const selected=config.candidateDelivery
      if(!retentionWitness)nativeUnavailable()
      deliveryLoop=startCandidateDeliveryLoop(controller.workRoot,custody,retentionWitness,registry,config.controllerSessionID,selected)
    }
    if(canonicalDispatch&&dispatchRaw===undefined){
      const wake=()=>{
        if(orderClosed||orderWork)return
        orderWork=(async()=>{
          try{
            const current=await launchAdmission.order.current()
            if(orderClosed)return
            const plan=exactJSON(current.selection.planRefJSON,nativeUnavailable)
            await canonicalDispatch!.activate(plan.key.id,orderAbort.signal)
            orderStatus="selected-plan-activated"
          }catch(error){orderStatus=error instanceof OwnerOrderHold?error.code:"owner-order-admission-held"}
        })().finally(()=>{orderWork=undefined})
      }
      orderTimer=setInterval(wake,5000);orderTimer.unref();wake()
    }
    plannerWait.start()
    return Object.freeze({ registry, bridge, sources, workers, preparations, initial, initialStart, initialRecovery, dispatch,
      async recoverWorkers(){
        await recoverWorkers()
        try{await canonicalCandidate?.restore()}
        catch{
          await custody.retain("candidate-recovery-hold",config.controllerSessionID,JSON.stringify({
            sessionID:config.controllerSessionID,stage:"retained-candidate-reconciliation",state:"held"}))
        }
      },
      roleContinuationState:(sessionID:string)=>roles.state(sessionID),
      get plannerWaitHold(){return plannerWait?.lastFailure},
      get ownerOrderStatus(){return orderStatus},get candidateDeliveryStatus(){return deliveryLoop?.status},async close() {
       await roleHook?.dispose()
       await plannerWait?.close()
       await closeOrder()
      if(runtimeReferences.get(config.root)===reference)runtimeReferences.delete(config.root)
      await dispatch?.close()
      await canonicalDispatch?.close()
      await canonicalCandidate?.close()
      await closeDelivery()
      await transport!.close()
      await preparationTool?.dispose()
      await tools?.dispose()
      await initial.close()
      await adapter.close() // managed sessions keep fail-closed admission hooks
      await bridge.close()
    } })
  } catch (error) {
    await roleHook?.dispose()
    await plannerWait?.close()
    await closeOrder()
    await closeDelivery()
    await dispatch?.close()
    await canonicalDispatch?.close()
    await canonicalCandidate?.close()
    if(reference&&runtimeReferences.get(config.root)===reference)runtimeReferences.delete(config.root)
    if (transport) await transport.close()
    await preparationTool?.dispose()
    await tools?.dispose()
    await initial.close()
    await adapter.close()
    await bridge.close()
    throw error
  }
}
