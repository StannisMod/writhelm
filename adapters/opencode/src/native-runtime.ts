// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import { createHash } from "node:crypto"
import type { OpenCodeClient } from "@opencode/client"
import type { Plugin } from "@opencode/plugin"
import { NativeRuntimeClient, NativeRuntimeReadHold, nativeUnavailable } from "./native-runtime-client.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { createNativeCredentialRegistry } from "./native-host-identity.js"
import { LinuxWorkRequestCustody, registerConnectedWorkTools } from "./connected-tools.js"
import { ModelReads } from "./model-read.js"
import { NativeOwnerOrder, OwnerOrderHold } from "./native-owner-order.js"
import { NativeLaunchAdmission } from "./native-launch-admission.js"
import { NativeRoleContinuation } from "./native-role-continuation.js"
import { NativePlannerActivity, NativePlannerProgress } from "./native-planner-progress.js"
import { NativePlannerWait } from "./native-planner-wait.js"
import { ProtectedNativeBridge } from "./native-bridge.js"
import { ConnectedNativeAdapter } from "./connected-native.js"
import { listenNativeTransport } from "./native-transport.js"
import { prepareNativePeerProofs } from "./native-bootstrap-secrets.js"
import { NativeContextSources } from "./native-context-source.js"
import { NativePassiveWorkers } from "./native-passive-worker.js"
import { NativeWorkerPreparation, NativeDispatchFrontier } from "./native-worker-preparation.js"
import { LinuxGitWitness } from "./linux-git-witness.js"
import { NativeResultRetention, advanceCandidateDelivery, type RetentionRequest, type CandidateDeliveryProfile,
  type CandidateTestRequest, type CandidateTestOutcome } from "./native-result-retention.js"
import type { CandidateReviewAdapter } from "./native-result-retention.js"
import type { CanonicalCandidateReview } from "./native-result-retention.js"
import { CanonicalDispatchActivation } from "./native-plan-activation.js"
import { CanonicalCandidateActivation } from "./native-candidate-activation.js"
import { NativeCandidateReviewLifecycle } from "./native-candidate-review.js"
import { NativeAutomaticCandidateReview } from "./native-automatic-review.js"
import { NativeProjectChecks, decodeProjectCheckProfile, bindProjectCheckTemplate, type ProjectCheckProfile } from "./native-project-checks.js"
import type { Info as NativeToolInfo, ToolContext as NativeToolCall } from "@opencode/plugin/promise/tool"
import { closedObject, uuidPattern } from "./native-runtime-client.js"
import { exactJSON } from "./strict-json.js"
import { contextJSON } from "./native-context-codec.js"
import type { NativeCredentialRegistry } from "./native-credentials.js"
import { NativeInitialAdapter } from "./native-initial.js"
import { NativeInitialStart } from "./native-initial-start.js"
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
      if(outcome!=="missing"||!fresh)nativeUnavailable()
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
    await effect.retain(request,actual.signal)
  }
}

export type RuntimeReference=Readonly<{hostId:string;registry:NativeCredentialRegistry;
  sources:NativeContextSources;custody:LinuxNativeCustody;deployment:LinuxNativeCustody;controllerSessionID:string;
  checkContextPolicy(sessionID:string,profileRecordJSON:string):Promise<void>;
  bridge:ProtectedNativeBridge;adapter:ConnectedNativeAdapter;initial:NativeInitialAdapter;
  admitContext(sessionID:string,event?:SessionContext):Promise<void>;admitTool(sessionID:string,toolName?:string):Promise<void>;admitModel(event:SessionModelRequest):Promise<void>;
  admitPrompt(event:SessionPrompt):Promise<void>}>
export type NativeContextRuntime=Pick<RuntimeReference,"hostId"|"registry"|"sources"|"custody"|"deployment"|
  "controllerSessionID"|"checkContextPolicy"|"admitTool">
const runtimeReferences=new Map<string,RuntimeReference>()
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

export type NativeRuntimeConfiguration = Readonly<{
  root: string; nativeOrigin: string; serviceOrigin: string; transportOrigin: string
  storeId: string; projectId: string; controllerId: string; hostId: string
  controllerSessionID: string; assignmentSessionIDs: readonly string[]
  serviceProof: Uint8Array; transportProof: Uint8Array
  activationStage?:(stage:string)=>Promise<void>
  ownerOrderRoot?:string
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
  const witness=new LinuxGitWitness({path:pin.path,sha256:pin.sha256})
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
  private async execute(name:string,input:unknown,actual:NativeToolCall){
    if(this.closed)nativeUnavailable()
    const candidates=[] as NativeToolInfo[]
    for(const entry of this.entries){
      const tool=entry.tools.get(name)
      if(tool&&await entry.owns(actual.sessionID))candidates.push(tool)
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

/** Explicit pinned in-process startup composition. Configuration/proofs come from trusted local
 * bootstrap, never ctx.options/tool/RPC/model fields. Existing protected bindings are prerequisites;
 * this function does not enroll, grant, adopt a changed incarnation, install a working profile or
 * wake any session. Missing packet/source/physical qualification continues to hold execution. */
export async function startProtectedNativeRuntime(ctx: Plugin.Context, native: OpenCodeClient, config: NativeRuntimeConfiguration) {
  if (process.platform !== "linux" || !["2.2.5","2.4.2"].includes(ctx.app.version) || config.serviceProof.length !== 32
    || config.transportProof.length !== 32 || !path.isAbsolute(config.root)
    || config.assignmentSessionIDs.length > 256 || new Set(config.assignmentSessionIDs).size !== config.assignmentSessionIDs.length
    || config.assignmentSessionIDs.includes(config.controllerSessionID)||runtimeReferences.has(config.root)) nativeUnavailable()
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
  const launchAdmission=new NativeLaunchAdmission(new NativeOwnerOrder(orderCustody,{
    storeId:config.storeId,projectId:config.projectId,controllerId:config.controllerId,sessionID:config.controllerSessionID}),
    registry,config.controllerSessionID,config.projectId)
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
      return launchAdmission.assignment(a.key,a.generation,new AbortController().signal)})
  const initialStart=new NativeInitialStart(registry,initial,custody,deployment,config.controllerSessionID,config.projectId,launchAdmission)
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
  let workers:NativePassiveWorkers|undefined,preparations:NativeWorkerPreparation|undefined,dispatch:NativeDispatchFrontier|undefined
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
  let plannerWait:NativePlannerWait|undefined
  let roleHook:{dispose():Promise<void>}|undefined
  const roles=new NativeRoleContinuation(custody,async sessionID=>{
    if(sessionID===config.controllerSessionID){
      if(plannerWait&&!await plannerWait.permitted())nativeUnavailable()
      return plannerProgress.observe(new AbortController().signal)
    }
    if((await registry.inspect(sessionID))?.scope!=="assignment")return
    const frame=await registry.workerContext(sessionID)
    if(frame.nativeReady&&!frame.finishedHandoff)
      await launchAdmission.assignment({projectId:config.projectId,id:frame.assignmentId},BigInt(frame.recordGeneration),
        new AbortController().signal)
    return {assignmentId:frame.assignmentId,executionGeneration:frame.executionGeneration,bindingJSON:frame.bindingJSON,
      nativeReady:frame.nativeReady,finishedHandoff:frame.finishedHandoff,planJSON:frame.planJSON,checkpointJSON:frame.checkpointJSON}
  },async input=>{
    if(input.sessionID===config.controllerSessionID){
      if(plannerWait&&!await plannerWait.permitted())nativeUnavailable()
      if(!await registry.controllerPlanningAdmission(input.sessionID,new AbortController().signal))nativeUnavailable()
    }
    return ctx.session.synthetic(input)
  })
  plannerWait=new NativePlannerWait(plannerStore,plannerActivity.scope,controller.workRoot,async()=>{
    const binding=await registry.inspect(config.controllerSessionID)
    if(binding?.scope!=="controller")nativeUnavailable()
    const actual=await native.session.get({sessionID:config.controllerSessionID})
    return {id:actual.id,directory:actual.location.directory,busy:actual.time.busy,idle:actual.time.idle,outcome:actual.outcome,
      archived:actual.time.archived!==undefined,reverted:actual.revert!==undefined,
      binding:contextJSON({hostId:binding.hostId,epoch:binding.epoch,sessionID:binding.sessionID,controllerId:config.controllerId})}
  },roles)
  let orderTimer:ReturnType<typeof setInterval>|undefined,orderWork:Promise<void>|undefined,orderClosed=false
  const orderAbort=new AbortController()
  let orderStatus="waiting-owner-order"
  const closeOrder=async()=>{orderClosed=true;if(orderTimer)clearInterval(orderTimer);orderAbort.abort();await orderWork}
  let preparationTool:{dispose():Promise<void>}|undefined,tools:{dispose():Promise<void>}|undefined
  try {
  const passiveRaw=await deployment.read("passive-profile","current")
  if(passiveRaw!==undefined){
    const p=closedObject(exactJSON(passiveRaw,nativeUnavailable),["formatVersion","repositoryId","worktreeParent","git","agents"])
    const git=closedObject(p.git,["path","sha256"]),agents=closedObject(p.agents,["executor-v1","reviewer-v1"])
    if(p.formatVersion?.value!=="1"||typeof p.worktreeParent!=="string"||!path.isAbsolute(p.worktreeParent)||
      typeof p.repositoryId!=="string"||typeof git.path!=="string"||typeof git.sha256!=="string"||
      [agents["executor-v1"],agents["reviewer-v1"]].some(s=>typeof s!=="string"||!s.length))nativeUnavailable()
    const witness=new LinuxGitWitness({path:git.path,sha256:git.sha256})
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
        await provisionHarnessExecutionDeployment({root:config.root,projectId:config.projectId,
          forbiddenAreas:[controller.workRoot,p.worktreeParent],sessionID:config.controllerSessionID,
           workRoot:controller.workRoot,profileRecordJSON},native)
       },(assignment,signal)=>{
         const selector=closedObject(assignment,["key","generation"])
         return launchAdmission.assignment(selector.key,selector.generation,signal)
       })
    // This instance supplies only immutable proof. Effect dispatch is bound to the actual worker
    // below and still requires a separately qualified service permit, denied by default.
    retentionProof=new NativeResultRetention(controller.workRoot,custody,witness,async()=>false,async()=>false)
    preparations=new NativeWorkerPreparation(registry,workers,custody,config.controllerSessionID,
      {projectId:config.projectId,controllerId:config.controllerId,hostId:config.hostId,worktreeParent:p.worktreeParent},launchAdmission)
    automaticReview=new NativeAutomaticCandidateReview(registry,preparations,candidateReview,custody,config.controllerSessionID,config.projectId)
    canonicalDispatch=new CanonicalDispatchActivation(custody,config.projectId,config.controllerSessionID,
      async(planId,signal)=>{
        const frame=await registry.dispatchContext(config.controllerSessionID,planId,signal)
        if(typeof frame.planJSON!=="string")nativeUnavailable()
        return {planJSON:frame.planJSON}
      },
      planId=>new NativeDispatchFrontier(registry,preparations!,initialStart,custody,config.controllerSessionID,planId,4,1000,launchAdmission),launchAdmission)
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
        const projectChecks=selectedChecks?new NativeProjectChecks(native,custody,witness,selectedChecks,async(job,signal)=>{
          if(!await projectPolicyCurrent())nativeUnavailable()
          const original=await custody.read("candidate-operation",profile.operationId)
          if(original===undefined)nativeUnavailable()
          return registry.candidateTestPermit(config.controllerSessionID,original,profile.planRefJSON,JSON.stringify(job),signal)
        }):undefined
        return startCandidateDeliveryLoop(controller.workRoot,custody,witness,registry,config.controllerSessionID,
        {profile,pollMillis:1000,canonicalReview:(selected,candidate,selection,signal)=>candidateReview.advance(selected,candidate,selection,signal),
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
      undefined,retentionProof,importOriginals,importCleanup,importGit,importOwnership,ctx.app.version)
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
      const intentSchema={type:"object",additionalProperties:false,required:["intentId"],
        properties:{intentId:{type:"string",minLength:1,maxLength:128}}}
      editor.add({name:"writhelm_prepare_project",
        description:"Observe and pin this chat's clean source base and actual selected native model settings; create its canonical unqualified profile and prepare deployment where current configuration allows. No owner key, model wake or launch. Dirty source holds without staging/committing it. Retry identical intentId.",
        input:intentSchema,execute:async(input,actual)=>{
          closedObject(input,["intentId"])
          const {work,preparation}=await preparationCaller(actual)
          return {content:contextJSON(await preparation.prepare((input as any).intentId,work,actual.signal))}
        },options:{codemode:false}})
      for(const staged of [false,true])editor.add({name:staged?"writhelm_prepare_staged_task":"writhelm_prepare_task",
        description:"Prepare one exact executable implementation task from this chat's project preparation and complete approved request packets. Pins knowledge/applicability/verification/input manifests and publishes its task head. Semantic scope/closure remain planner obligations; no execution or owner approval is inferred. Use existing taskId and a new revision to finalize a retained draft. Retry identical intentId.",
        input:projectTaskSchema(staged),execute:async(input,actual)=>{
          const {work,preparation}=await preparationCaller(actual)
          const knowledge=await registry.planningKnowledgeChannel(actual)
          const result=await preparation.task(input,work,knowledge,actual.signal)
          return {content:contextJSON(result)}
        },options:{codemode:false}})
      editor.add({name:"writhelm_prepare_checks",
        description:"Select fixed trusted test/build recipes for this project within the agreed technical design. No arbitrary paths, argv, secrets, dependency installation or test execution. An empty project may select its future test recipe. Existing conflicting policy holds; this never authorizes model/worker launch.",
        input:{type:"object",additionalProperties:false,required:["intentId","recipes"],properties:{
          intentId:{type:"string",minLength:1,maxLength:128},recipes:{type:"array",minItems:1,maxItems:projectCheckRecipes.length,
            uniqueItems:true,items:{type:"string",enum:[...projectCheckRecipes]}}}},
        execute:async(input,actual)=>{
          const value=closedObject(input,["intentId","recipes"])
          const {scope}=await preparationCaller(actual)
          const result=await prepareProjectChecks(scope,deployment,custody,value.intentId,value.recipes,ctx.location.project.id,
            {signal:actual.signal,authorize:async()=>{await preparationCaller(actual)}})
          await registry.sourceIdentity(actual.sessionID,actual.signal)
          await refreshProjectChecks()
          return {content:contextJSON(result)}
        },options:{codemode:false}})
      editor.add({name:"writhelm_prepare_dispatch",
        description:"Record this chat's exact prepared-task graph and bounded candidate-check plan. Generates original preparation/start/resource identities; no worker, reservation, owner choice or model call. safeRepeat is an explicit planner assessment, not inferred from a test name. Then show the graph and request native launch-order selection.",
        input:{type:"object",additionalProperties:false,required:["intentId","taskIntentIds","checks"],properties:{
          intentId:{type:"string",minLength:1,maxLength:128},
          taskIntentIds:{type:"array",minItems:1,maxItems:128,uniqueItems:true,items:{type:"string",minLength:1,maxLength:128}},
          checks:{type:"array",minItems:1,maxItems:128,items:{type:"object",additionalProperties:false,required:["id","safeRepeat","after"],
            properties:{id:{type:"string",minLength:1,maxLength:128},safeRepeat:{type:"boolean"},
              after:{type:"array",maxItems:128,uniqueItems:true,items:{type:"string",minLength:1,maxLength:128}}}}}}},
        execute:async(input,actual)=>{
          const value=closedObject(input,["intentId","taskIntentIds","checks"])
          const {preparation}=await preparationCaller(actual)
          await refreshProjectChecks()
          const allowed=[...new Set([...projectCheckRecipes,...(projectCheckProfile?.checks.map(c=>c.id)??[])])]
          const channel=await registry.dispatchPlanChannel(actual.sessionID)
          const result=await preparation.plan(value.intentId,value.taskIntentIds,value.checks,allowed,channel,actual.signal)
          return {content:contextJSON({...result,verificationConfigured:value.checks.every((c:any)=>projectCheckProfile?.checks.some(p=>p.id===c.id))})}
        },options:{codemode:false}})
      editor.add({name:"writhelm_request_launch_order",
        description:"Propose the exact dispatch plan/task graph for native owner selection; this cannot authorize launch. Empty edges preserve ready-task parallelism; explicit after edges wait for predecessor launch, not result acceptance.",
        input:{type:"object",additionalProperties:false,required:["planId","edges"],properties:{
          planId:{type:"string",maxLength:36},edges:{type:"array",maxItems:128,items:{
            type:"object",additionalProperties:false,required:["taskId","after"],properties:{
              taskId:{type:"string",maxLength:36},after:{type:"array",maxItems:128,items:{type:"string",maxLength:36}}}}}}},
        execute:async(input,actual)=>{
          if(actual.sessionID!==config.controllerSessionID)nativeUnavailable()
          await registry.sourceIdentity(actual.sessionID,actual.signal)
          const value=closedObject(input,["planId","edges"])
          if(!uuidPattern.test(value.planId)||!Array.isArray(value.edges))nativeUnavailable()
          for(const edge of value.edges){closedObject(edge,["taskId","after"])
            if(!uuidPattern.test(edge.taskId)||!Array.isArray(edge.after)||edge.after.some((id:unknown)=>typeof id!=="string"||!uuidPattern.test(id)))nativeUnavailable()}
          const call=createHash("sha256").update(contextJSON([config.controllerSessionID,actual.messageID,actual.id])).digest("hex").slice(0,32)
          const proposalId=`${call.slice(0,8)}-${call.slice(8,12)}-${call.slice(12,16)}-${call.slice(16,20)}-${call.slice(20)}`
          const proposal=await launchAdmission.propose(value.planId,value.edges,proposalId)
          return {content:`Launch-order proposal ${proposal.proposalId} awaits explicit native owner selection. No launch authorized.`}
        },options:{codemode:false}})
      editor.add({name:"writhelm_project_checks",description:"List the protected approved project-check IDs available to this controller. Plan project-check-v1 with exactly one listed ID; do not invent executables or arguments. Missing profile is an explicit hold, not permission for arbitrary shell execution.",
        input:{type:"object",additionalProperties:false,properties:{}},execute:async(input,actual)=>{
          closedObject(input,[])
          const caller=await registry.resolve(actual)
          if(caller?.scope!=="controller"||actual.sessionID!==config.controllerSessionID)nativeUnavailable()
          await registry.sourceIdentity(actual.sessionID,actual.signal)
          await refreshProjectChecks()
          return {content:contextJSON({available:projectCheckProfile!==undefined,profileDigest:projectCheckProfileDigest,
            checks:projectCheckProfile?.checks.map(check=>({id:check.id,timeoutMillis:check.timeoutMillis,outputBytes:check.outputBytes}))??[]})}
        },options:{codemode:false}})
      editor.add({name:"writhelm_start_candidate_review",description:"Issue an exact service-bound final candidate review ticket and start its fresh reviewer through the held native lifecycle. Use candidate activation profile/status for assemblyId, checkPlanId, candidate, selectedJSON, excludedPrincipals and tests.results receipt digests; use canonical reviewer assignment/binding/execution for reviewer identity. No qualification or independence is inferred from supplied fields. Retry the original ticket only.",
        input:{type:"object",additionalProperties:false,required:["ticketJSON"],properties:{ticketJSON:{type:"string",maxLength:262144}}},
        execute:async(input,actual)=>{
          const value=closedObject(input,["ticketJSON"])
          if(typeof value.ticketJSON!=="string"||Buffer.byteLength(value.ticketJSON)>262144)nativeUnavailable()
          const caller=await registry.resolve(actual)
          if(caller?.scope!=="controller"||actual.sessionID!==config.controllerSessionID)nativeUnavailable()
          return {content:contextJSON(await candidateReview.start(value.ticketJSON,actual.signal))}
        },options:{codemode:false}})
      editor.add({name:"writhelm_candidate_review_report",description:"Read an exact already-published canonical verification report for a retained final candidate review. Validates service ticket, reviewer/source-cut/candidate/subjects and current access. Never grants acceptance or integration.",
        input:{type:"object",additionalProperties:false,required:["reviewId","reportRefJSON"],properties:{reviewId:{type:"string",maxLength:36},reportRefJSON:{type:"string",maxLength:4096}}},
        execute:async(input,actual)=>{
          const value=closedObject(input,["reviewId","reportRefJSON"])
          if(typeof value.reviewId!=="string"||!uuidPattern.test(value.reviewId)||typeof value.reportRefJSON!=="string"||Buffer.byteLength(value.reportRefJSON)>4096)nativeUnavailable()
          const caller=await registry.resolve(actual)
          if(caller?.scope!=="controller"||actual.sessionID!==config.controllerSessionID)nativeUnavailable()
          return {content:contextJSON(await candidateReview.report(value.reviewId,value.reportRefJSON,actual.signal))}
        },options:{codemode:false}})
      editor.add({name:"writhelm_activate_candidate",description:"Activate candidate assembly and the complete mandatory check plan from an exact canonical dispatch-plan reference. Input is reference JSON only, never a caller-selected result/check subset. Missing results wait; unsupported checks hold. No acceptance or integration authority.",
        input:{type:"object",additionalProperties:false,required:["planRefJSON"],properties:{planRefJSON:{type:"string",maxLength:4096}}},
        execute:async(input,actual)=>{
          const value=closedObject(input,["planRefJSON"])
          if(typeof value.planRefJSON!=="string"||Buffer.byteLength(value.planRefJSON)>4096)nativeUnavailable()
          const caller=await registry.resolve(actual)
          if(caller?.scope!=="controller"||actual.sessionID!==config.controllerSessionID||!canonicalCandidate||config.candidateDelivery)nativeUnavailable()
          return {content:contextJSON(await canonicalCandidate.activate(value.planRefJSON,actual.signal))}
        },options:{codemode:false}})
      editor.add({name:"writhelm_activate_dispatch",description:"Activate automatic reconciliation of an existing canonical dispatch plan for this controller chat. No readiness assertion; service qualification gates still apply. Repeated activation/resume reuses the original plan.",
        input:{type:"object",additionalProperties:false,required:["planId"],properties:{planId:{type:"string",maxLength:36}}},
        execute:async(input,actual)=>{
          const value=closedObject(input,["planId"])
          if(typeof value.planId!=="string"||!uuidPattern.test(value.planId))nativeUnavailable()
          try {
            const caller=await registry.resolve(actual)
            if(caller?.scope!=="controller"||actual.sessionID!==config.controllerSessionID||!canonicalDispatch||dispatch)nativeUnavailable()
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
    await canonicalCandidate?.restore()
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
      orderTimer=setInterval(wake,1000);orderTimer.unref();wake()
    }
    plannerWait.start()
    return Object.freeze({ registry, bridge, sources, workers, preparations, initial, initialStart, initialRecovery, dispatch,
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
