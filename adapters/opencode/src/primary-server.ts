// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import { Plugin } from "@opencode/plugin"
import { OpenCode, isSessionNotFoundError } from "@opencode/client"
import { Service } from "@opencode/client/service"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { LinuxWorkRequestCustody } from "./connected-tools.js"
import { NativeRuntimeClient, closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import { createNativeCredentialRegistry } from "./native-host-identity.js"
import {startUnassignedWorkerHost} from "./native-worker-host.js"
import { registerPlannerRegistrationRpc } from "./planner-registration-server.js"
import { registerPrimaryGovernor, registerAutomaticPrimaryGovernor, type AutomaticSessionRuntime } from "./native-primary.js"
import { registerSatelliteRegisteredRuntime } from "./registered-runtime.js"
import { startProtectedNativeRuntime, nativeRuntimeReference, nativeRuntimeForSession, NativeSessionToolRouter, loadCandidateDeliveryBootstrap, resultSubmissionPreflight,type NativeContextRuntime } from "./native-runtime.js"
import { NativeInitialAdapter } from "./native-initial.js"
import {ProtectedNativeBridge} from "./native-bridge.js"
import {ConnectedNativeAdapter} from "./connected-native.js"
import { NativeContextPolicy } from "./native-context-policy.js"
import { NativeOwnerOrder } from "./native-owner-order.js"
import { NativeLaunchAdmission } from "./native-launch-admission.js"
import { NativePassiveWorkers } from "./native-passive-worker.js"
import { LinuxGitWitness, resolveSatelliteGitExecutable } from "./linux-git-witness.js"
import { registerConnectedWorkTools } from "./connected-tools.js"
import { ModelReads } from "./model-read.js"
import { NativeContextSources } from "./native-context-source.js"
import { contextJSON } from "./native-context-codec.js"
import { AutomaticEnrollmentClient, provisionExecutionDeployment } from "./primary-bootstrap.js"
import { exactJSON } from "./strict-json.js"
import { isLosslessNumber } from "lossless-json"
import { nativeContextAdmission } from "./native-context-reference.js"
import { ClientAdmission } from "./primary-rpc.js"
import { NativeSessionCreation, userSessionID } from "./native-session-creation.js"
import { ApprovalDelivery } from "./approval-delivery.js"
import { OrderOpenDelivery, openOrderPanelByTarget } from "./order-open-delivery.js"
import { NativePlannerActivity } from "./native-planner-progress.js"
import {selectedContractSchemas} from "./contract-release.js"
import {ReviewDisplayCustody} from "./review-display-custody.js"
import {Effect,Scope} from "effect"
import {Plugin as EffectPlugin} from "@opencode/plugin/effect"
import {fromPromise} from "@opencode/plugin/promise/adapter"
import contextServer,{registerAutomaticControllerContext} from "./context-server.js"

/** Both SDK APIs share one host-owned plugin scope and module graph. Only the
 * SDK's own adapter bridges Promise registrations; generation stays foreground
 * in the Effect continuation pipeline. Neither part owns a second runtime. */
/** Satellite-serve detection for the automatic installation. A desktop machine runs the desktop
 * app's own managed serve beside the installation's registered native serve, both reading the
 * same WRITHELM_PRIMARY_ROOT. The governed automatic runtime belongs ONLY on the serve the
 * trusted bootstrap's registration names; the version-gated discovery used to make every other
 * serve fail its whole plugin load (and with it the app's own GUI bundle delivery through that
 * serve). A satellite keeps exactly what it had when its load failed — none of the governed
 * runtime — but loads cleanly. The native serve itself is untouched, and a missing, malformed
 * or inconsistent registration is NOT a satellite: the dispatcher's own version, origin and
 * custody checks still refuse it fail-closed. */
export async function automaticSatelliteServe(directory:string):Promise<boolean>{
  const root=process.env.WRITHELM_PRIMARY_ROOT
  if(root===undefined||process.env.WRITHELM_WORKER_ROOT!==undefined||!path.isAbsolute(root))return false
  try{
    const workRoot=await fs.realpath(directory)
    const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[workRoot])
    await bootstrap.initialize()
    const raw=await bootstrap.read("automatic-bootstrap","current")
    if(raw===undefined)return false // manual or worker deployments keep their own dispatch below
    const cfg=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","storeId","serviceOrigin","nativeOrigin",
      "nativeRegistrationFile","enrollmentProof","clientPolicyFile","schemas"])
    if(typeof cfg.nativeRegistrationFile!=="string"||!path.isAbsolute(cfg.nativeRegistrationFile)||
      typeof cfg.nativeOrigin!=="string")return false
    let registration:string
    try{registration=await fs.readFile(cfg.nativeRegistrationFile,"utf8")}
    catch(error){
      // Control-plane-only installation (H1-PLANNER-REGISTRATION-001 A5): the bootstrap names a
      // registration file the service never creates. ENOENT is that installation's own statement
      // that no governed serve exists, so every serve hosts the registered planner surface (the
      // register RPC above plus the session-keyed satellite runtime) — exactly like a desktop
      // satellite. Only ENOENT means this: a present-but-unreadable file is not an absent serve
      // and stays fail-closed through the governed branch below.
      if((error as NodeJS.ErrnoException)?.code==="ENOENT")return true
      return false
    }
    const registrationShape=closedObject(exactJSON(registration,nativeUnavailable),
      ["id","version","url","pid","password"])
    // exactJSON is the byte-preserving custody parser: JSON numbers come back as LosslessNumber,
    // so the registered pid is read through its exact decimal text, never a lossy coercion.
    const pid=registrationShape.pid
    if(typeof registrationShape.url!=="string"||registrationShape.url!==cfg.nativeOrigin||
      !isLosslessNumber(pid)||!/^[1-9][0-9]{0,9}$/.test(pid.value))return false
    return Number(pid.value)!==process.pid
  }catch{return false}
}

export function nativePrimaryPlugin(primary:Plugin.Plugin,
  continuation:(ctx:EffectPlugin.Context)=>Effect.Effect<void,never,Scope.Scope>,
  beforePrimary?:(ctx:EffectPlugin.Context)=>Effect.Effect<void,never,Scope.Scope>){
  const adapted=fromPromise(primary)
  return EffectPlugin.define({id:primary.id,effect:ctx=>Effect.gen(function*(){
    // Human-interface planner registration (H1-PLANNER-REGISTRATION-001): the register RPC
    // must exist on every non-worker serve carrying this plugin — the desktop satellite and
    // TUI serves included — because the interface surfaces call it on their own serve. Its
    // absence degrades to an unavailable interface, never to a failed plugin load.
    yield* registerPlannerRegistrationRpc(ctx)
    if(yield* Effect.tryPromise({try:()=>automaticSatelliteServe(ctx.location.directory),
      catch:()=>new Error("native serve identity unavailable")}).pipe(Effect.orDie)){
      // A satellite hosts no governed runtime. Chats registered through the human interface
      // (H1-PLANNER-REGISTRATION-001) still need the planner surface on their own serve: one
      // session-keyed layer exposes writhelm_* only to chats with an active registration
      // binding and delivers the planner role instructions to exactly those chats, while
      // ordinary chats keep their ordinary tools and rights (goodwill, owner decisions 3/6) —
      // the interim directory-keyed fence that removed every tool is replaced by this gate.
      // Every fallible step degrades to "no gating/tools on this serve", never to a failed
      // plugin load — breaking this load would break the app's GUI bundle delivery.
      yield* registerSatelliteRegisteredRuntime(ctx)
      return
    }
    if(beforePrimary)yield* beforePrimary(ctx)
    yield* adapted.effect(ctx)
    yield* continuation(ctx)
  })})
}

const workerContextRuntimes=new Map<string,NativeContextRuntime>()
const workerContextKey=(root:string,workRoot:string,sessionID:string)=>JSON.stringify([root,workRoot,sessionID])
/** Per-location infrastructure only. Canonical/current admission remains mandatory. */
export function automaticWorkerContextReference(root:string,hostId:string,workRoot:string,sessionID:string){
  const current=workerContextRuntimes.get(workerContextKey(root,workRoot,sessionID))
  return current?.hostId===hostId?current:undefined
}

/** Protected installation locator, not an execution grant or a cross-chat planner.
 * Worker locations restore their own registry/admission instead of depending on
 * another plugin instance's module cache. No listener, enrollment or prompt. */
export async function retainAutomaticWorkerRuntime(bootstrap:LinuxNativeCustody,value:Readonly<{
  storeId:string;projectId:string;controllerId:string;hostId:string;root:string;controllerSessionID:string;
  sourceRoot:string;nativeOrigin:string;serviceOrigin:string;serviceProof:string;ownerOrderRoot:string
}>){
  const raw=contextJSON({formatVersion:1,...value}),key=value.controllerId
  const before=await bootstrap.read("automatic-worker-runtime",key)
  if(before===undefined)await bootstrap.retain("automatic-worker-runtime",key,raw)
  else if(before!==raw)await bootstrap.replace("automatic-worker-runtime",key,createHash("sha256").update(before).digest("hex"),raw)
}

export function automaticWorkerLocationResolver(ctx:Plugin.Context,native:ReturnType<typeof OpenCode.make>,
  root:string,bootstrap:LinuxNativeCustody,storeId:string,nativeOrigin:string,serviceOrigin:string){
  const loaded=new Map<string,AutomaticSessionRuntime>(),pending=new Map<string,Promise<AutomaticSessionRuntime|undefined>>()
  let closed=false
  const load=async(sessionID:string):Promise<AutomaticSessionRuntime|undefined>=>{
    if(closed||!/^ses_[A-Za-z0-9_-]{1,240}$/.test(sessionID))nativeUnavailable()
    const previous=loaded.get(sessionID)
    if(previous){await previous.current();return previous}
    if(loaded.size>=256)nativeUnavailable()
    const candidates=await bootstrap.scan("automatic-worker-runtime")
    if(candidates.length>256)nativeUnavailable()
    let matched=false,result:AutomaticSessionRuntime|undefined
    try{for(const row of candidates){
      const c=closedObject(exactJSON(row.raw,nativeUnavailable),["formatVersion","storeId","projectId","controllerId","hostId",
        "root","controllerSessionID","sourceRoot","nativeOrigin","serviceOrigin","serviceProof","ownerOrderRoot"])
      if(typeof c.sourceRoot!=="string"||!path.isAbsolute(c.sourceRoot))nativeUnavailable()
      if(ctx.location.directory===c.sourceRoot||ctx.location.project.canonical!==c.sourceRoot)continue
      matched=true
      if(c.formatVersion?.value!=="1"||c.storeId!==storeId||
        ![c.projectId,c.controllerId,c.hostId].every(v=>typeof v==="string"&&uuidPattern.test(v))||
        createHash("sha256").update(c.controllerId).digest("hex")!==row.keyDigest||
        typeof c.root!=="string"||!path.isAbsolute(c.root)||path.relative(root,c.root).split(path.sep).includes("..")||
        c.ownerOrderRoot!==root||typeof c.sourceRoot!=="string"||!path.isAbsolute(c.sourceRoot)||
        typeof c.controllerSessionID!=="string"||!/^ses_[A-Za-z0-9_-]{1,240}$/.test(c.controllerSessionID)||
        typeof c.serviceProof!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(c.serviceProof))nativeUnavailable()
      // Only the actual parent native project may resolve this locator. A fresh
      // source-root chat still follows ordinary controller enrollment.
      const forbidden=[ctx.location.directory,c.sourceRoot]
      if(await fs.realpath(c.root)!==c.root)nativeUnavailable()
      const custody=new LinuxNativeCustody(path.join(c.root,"native"),forbidden);await custody.initialize()
      if(await custody.read("session",sessionID)===undefined)continue
      if(c.nativeOrigin!==nativeOrigin||c.serviceOrigin!==serviceOrigin)nativeUnavailable()
      const registry=await createNativeCredentialRegistry(ctx,native,nativeOrigin,custody,
        new NativeRuntimeClient(serviceOrigin,c.serviceProof,storeId,c.projectId,c.controllerId,c.hostId),serviceOrigin,
        new LinuxWorkRequestCustody(path.join(c.root,"requests"),forbidden))
      if(!await registry.restore(c.controllerSessionID)||!await registry.restore(sessionID))nativeUnavailable()
      const binding=await registry.inspect(sessionID)
      if(!binding)continue // Passive creation can precede credential binding.
      if(binding.scope!=="assignment"||binding.workRoot!==ctx.location.directory||binding.hostId!==c.hostId)nativeUnavailable()
      if(result)nativeUnavailable() // Ambiguous ownership never chooses a timestamp/latest entry.
      const deployment=new LinuxNativeCustody(path.join(c.root,"bootstrap"),forbidden);await deployment.initialize()
      const policy=new NativeContextPolicy(native,deployment)
      const orderStore=new LinuxNativeCustody(path.join(root,"owner-orders"),forbidden);await orderStore.initialize()
      const launch=new NativeLaunchAdmission(new NativeOwnerOrder(orderStore,{storeId,projectId:c.projectId,
        controllerId:c.controllerId,sessionID:c.controllerSessionID}),registry,c.controllerSessionID,c.projectId)
      let stopped=false
      let restoring=false
      const bridge=new ProtectedNativeBridge(registry,custody,c.controllerSessionID,c.hostId,async id=>{
        if(id!==sessionID)nativeUnavailable()
        const frame=await registry.workerContext(id)
        await launch.assignment({projectId:c.projectId,id:frame.assignmentId},BigInt(frame.recordGeneration),new AbortController().signal)
      })
      const connected=new ConnectedNativeAdapter(ctx,native.session,bridge,c.hostId)
      const current=async()=>{
        if(closed||stopped||await bootstrap.read("automatic-worker-runtime",c.controllerId)!==row.raw)nativeUnavailable()
        const now=await registry.inspect(sessionID),info=await ctx.session.get({sessionID})
        if(now?.scope!=="assignment"||now.bindingJSON!==binding.bindingJSON||info.id!==sessionID||
          info.location.directory!==binding.workRoot||info.fork||info.revert||info.parentID)nativeUnavailable()
        await registry.sourceIdentity(sessionID)
        // A passive receiver may have been discovered before the source wrote
        // its initial preparation. Reconcile that original at the live boundary;
        // never cache "no initial gate yet" as a permanently initialized worker.
        if(!restoring){
          restoring=true
          try{
            // Reconstruct only a currently ACTIVE original cooperative delivery.
            // This never prepares/delivers a notice or repeats an initial prompt.
            const inventory=await bridge.recoveryInventory(sessionID)
            if(inventory.connected&&!await connected.restoreActive(sessionID,inventory.envelopeKeys))nativeUnavailable()
            if(!initial.released(sessionID))await initial.restore(sessionID,!connected.owns(sessionID))
          }finally{restoring=false}
        }
      }
      const checkPolicy=async(id:string,profile:string)=>{
        if(id!==sessionID)nativeUnavailable()
        await current();await policy.check(id,binding.workRoot,profile);await current()
      }
      const initial=new NativeInitialAdapter(ctx,native,registry,custody,deployment,c.controllerSessionID,
        id=>connected.owns(id),async event=>{await current();await nativeContextAdmission(c.root,c.hostId,binding.workRoot).request(event)},
        checkPolicy,(id,binding)=>connected.sameBindingCooperativelyPaused(id,binding),
        (id,binding)=>connected.continuedPacketMatches(id,binding),
        assignment=>{const a=assignment as {key:unknown;generation:unknown}
          return launch.assignment(a.key,a.generation,new AbortController().signal)})
      let workers:NativePassiveWorkers|undefined,witness:LinuxGitWitness|undefined
      const passive=await deployment.read("passive-profile","current")
      if(passive!==undefined){
        const p=closedObject(exactJSON(passive,nativeUnavailable),["formatVersion","repositoryId","worktreeParent","git","agents"])
        const git=closedObject(p.git,["path","sha256"]),agents=closedObject(p.agents,["executor-v1","reviewer-v1"])
        if(p.formatVersion?.value!=="1"||typeof p.repositoryId!=="string"||!uuidPattern.test(p.repositoryId)||
          typeof p.worktreeParent!=="string"||!path.isAbsolute(p.worktreeParent)||
          typeof git.path!=="string"||typeof git.sha256!=="string"||
          Object.values(agents).some(v=>typeof v!=="string"||!v.length))nativeUnavailable()
        witness=new LinuxGitWitness(await resolveSatelliteGitExecutable({path:git.path,sha256:git.sha256},AbortSignal.timeout(15000)))
        workers=new NativePassiveWorkers(native,registry,custody,c.controllerSessionID,{sourceRoot:c.sourceRoot,
          worktreeParent:p.worktreeParent,nativeProjectId:ctx.location.project.id,repositoryId:p.repositoryId,
          controllerId:c.controllerId,hostId:c.hostId,agents:agents as Record<"executor-v1"|"reviewer-v1",string>},witness)
      }
      const reads=new ModelReads(new LinuxNativeCustody(path.join(c.root,"read-references"),forbidden));await reads.initialize()
      let tools:Awaited<ReturnType<typeof registerConnectedWorkTools>>|undefined
      let contextRuntime:NativeContextRuntime|undefined
       const contextKey=workerContextKey(c.root,binding.workRoot,sessionID)
      try{
        await initial.register();await bridge.manage(sessionID)
        await connected.register(id=>id===sessionID&&(connected.owns(id)||!initial.managed(id)))
        await current()
        tools=await registerConnectedWorkTools(ctx,registry,resultSubmissionPreflight(registry,custody,c.sourceRoot,
          ()=>workers,()=>witness),reads)
        result={sessionID,projectId:c.projectId,workRoot:binding.workRoot,role:"assignment",current,
          admitPrompt:async event=>{await current();await initial.admitPrompt(event as never)},
          admitContext:async event=>{await current();
            if(connected.owns(sessionID)){if(initial.managed(sessionID))await initial.configure(event as never);await connected.admitContext(sessionID)}
            else await initial.admitContext(sessionID,event as never)},
          admitTool:async(_id,tool)=>{await current();
            if(connected.owns(sessionID))await connected.admitTool(sessionID,tool);else await initial.admitTool(sessionID,tool)},
          admitModel:async event=>{await current();
            if((event as {kind?:string}).kind==="primary"){
              if(connected.owns(sessionID))await connected.admitTool(sessionID);else await initial.admitModel(event as never)
            }
            else await nativeContextAdmission(c.root,c.hostId,binding.workRoot).request(event as never)},
          admitGenerate:async event=>{await current();await nativeContextAdmission(c.root,c.hostId,binding.workRoot).generate(event as never)},
          admitCompaction:async event=>{await current();await nativeContextAdmission(c.root,c.hostId,binding.workRoot).compaction(event as never)},
          close:async()=>{if(stopped)return;stopped=true;
            if(workerContextRuntimes.get(contextKey)===contextRuntime)workerContextRuntimes.delete(contextKey)
            await tools?.dispose();await initial.close();await connected.close(true);await bridge.close()}}
        contextRuntime={hostId:c.hostId,registry,sources:new NativeContextSources(registry,custody),custody,deployment,
          controllerSessionID:c.controllerSessionID,checkContextPolicy:checkPolicy,
          admitTool:async(id,tool)=>{if(id!==sessionID)nativeUnavailable();await result!.admitTool(id,tool)}}
        if(workerContextRuntimes.has(contextKey))nativeUnavailable()
        workerContextRuntimes.set(contextKey,contextRuntime)
        await current()
      }catch(error){if(workerContextRuntimes.get(contextKey)===contextRuntime)workerContextRuntimes.delete(contextKey);
        await tools?.dispose();await initial.close();await connected.close(true);await bridge.close();throw error}
    }}catch(error){await result?.close();throw error}
    if(!result&&matched)throw new Error("Worker location is not yet canonically bound; controller enrollment is forbidden")
    if(result)loaded.set(sessionID,result)
    return result
  }
  const resolve=async(sessionID:string)=>{
    const existing=pending.get(sessionID);if(existing)return existing
    if(pending.size>=256)nativeUnavailable()
    const operation=load(sessionID).finally(()=>{if(pending.get(sessionID)===operation)pending.delete(sessionID)})
    pending.set(sessionID,operation);return operation
  }
  return {resolve,async close(){if(closed)return;closed=true;await Promise.allSettled([...pending.values()]);
    for(const item of loaded.values())await item.close();loaded.clear()}}
}

/** Automatic-mode entrypoint shared with model-free boundary tests. Activation resolves only after
 * the real native runtime, tools and service connect handshake, not after credential issuance. */
export async function startAutomaticPrimaryServer(ctx:Plugin.Context,root:string,bootstrap:LinuxNativeCustody,raw:string){
  const cfg=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","storeId","serviceOrigin","nativeOrigin","nativeRegistrationFile","enrollmentProof","clientPolicyFile","schemas"])
  if(cfg.formatVersion?.value!=="1"||typeof cfg.storeId!=="string"||!uuidPattern.test(cfg.storeId)||
    typeof cfg.nativeRegistrationFile!=="string"||!path.isAbsolute(cfg.nativeRegistrationFile)||typeof cfg.clientPolicyFile!=="string"||!path.isAbsolute(cfg.clientPolicyFile)||
    typeof cfg.enrollmentProof!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(cfg.enrollmentProof)||
    !cfg.schemas||typeof cfg.schemas!=="object"||!Object.keys(cfg.schemas).length||Object.values(cfg.schemas).some(value=>typeof value!=="string"||Buffer.byteLength(value)>512*1024))nativeUnavailable()
  cfg.schemas=await selectedContractSchemas(bootstrap,raw)
  const proof=Buffer.from(cfg.enrollmentProof,"base64url")
  const enrollment=new AutomaticEnrollmentClient(cfg.serviceOrigin,proof,cfg.storeId);proof.fill(0)
  if(!["2.2.5","2.4.2"].includes(ctx.app.version))nativeUnavailable()
  const endpoint=await Service.discover({file:cfg.nativeRegistrationFile,version:ctx.app.version})
  if(!endpoint||endpoint.url!==cfg.nativeOrigin)nativeUnavailable()
  const native=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
  const workerLocations=automaticWorkerLocationResolver(ctx,native,root,bootstrap,cfg.storeId,cfg.nativeOrigin,cfg.serviceOrigin)
  const tools=new NativeSessionToolRouter(ctx)
  const workerToolAttachments=new Map<string,Promise<{dispose():Promise<void>}>>()
  const closeWorkerTools=async()=>{for(const attached of workerToolAttachments.values()){
    try{await (await attached).dispose()}catch{/* failed attachment remains unavailable */}
  }workerToolAttachments.clear()}
  const deliveryCustody=new LinuxNativeCustody(path.join(root,"approval-delivery"),[ctx.location.directory])
  await deliveryCustody.initialize()
  const approvalDelivery=new ApprovalDelivery(deliveryCustody)
  const displayStorage=new LinuxNativeCustody(path.join(root,"review-display"),[ctx.location.directory])
  await displayStorage.initialize()
  const reviewDisplay={storeId:cfg.storeId as string,custody:new ReviewDisplayCustody(displayStorage)}
  // Desktop advertisement fence for a governed automatic location. Skills are host/global
  // configuration; without this their system-prompt advertisement reaches the planner even though
  // the context hook already filters skill execution out of the model-visible tool list. Removal
  // is presentation only: it grants nothing and its absence (older host without a skill domain)
  // never weakens the policy, journal or permission checks below.
  const domainTransforms:Array<{dispose():Promise<void>}>=[]
  type SkillRemovalEditor={list():readonly {id:string}[];remove(id:string):void}
  try{
    const skills=(ctx as unknown as {skill?:{transform?:(callback:(editor:SkillRemovalEditor)=>void)=>Promise<{dispose():Promise<void>}>}}).skill
    if(skills?.transform)domainTransforms.push(await skills.transform(editor=>{
      for(const skill of editor.list())editor.remove(skill.id)
    }))
  }catch{/* advertisement stays; execution is still policy/hook filtered */}
  // Client-issued creations (the UI's own session.create, H1-PLANNER-REGISTRATION-001) have no
  // server-side reconcile; the journal below is constructed before the governor can activate a
  // binding, and observed() writes the watched birth read-only — it never adopts a foreign or
  // derived chat, and its loss never blocks admission. The chat's own rights are not a journal
  // concern (goodwill, owner decision 3): the planner surface is supplied per request by the
  // governor's context hook, never by a creation-time deny set or agent pin.
  let creation:NativeSessionCreation|undefined
  const governor=await registerAutomaticPrimaryGovernor(ctx,bootstrap,enrollment,async binding=>{
    // Diagnostics are not authority or immutable recovery intent. Keep one bounded cursor per
    // session OUTSIDE bootstrap inventory, and never make progress logging a condition of admission.
    const diagnostics=new LinuxNativeCustody(path.join(root,"diagnostics"),[binding.workRoot])
    let diagnosticsReady=false
    try{await diagnostics.initialize();diagnosticsReady=true}catch{/* canonical admission still checks its own custody */}
    const stage=async(name:string)=>{
      if(!diagnosticsReady)return
      try{
        const raw=JSON.stringify({stage:name,pid:process.pid}),old=await diagnostics.read("activation",binding.sessionID)
        if(old===undefined)await diagnostics.retain("activation",binding.sessionID,raw)
        else await diagnostics.replace("activation",binding.sessionID,createHash("sha256").update(old).digest("hex"),raw)
      }catch{/* diagnostic loss neither grants nor revokes canonical/runtime authority */}
    }
    // Client-issued creations (the UI's own session.create, H1-PLANNER-REGISTRATION-001) have no
    // server-side reconcile; journal the watched birth before activation runs, so the exact
    // original intent stays observable. Observation is read-only and self-filtering: it never
    // adopts a foreign or derived chat, and its loss never blocks admission.
    await creation?.observed(binding.sessionID)
    await stage("activation-requested")
    const selected=await enrollment.activateSession(binding)
    await stage("activation-issued")
    if(path.relative(root,selected.root).split(path.sep).includes("..")||await fs.realpath(selected.root)!==selected.root)nativeUnavailable()
    const custody=new LinuxNativeCustody(path.join(selected.root,"native"),[binding.workRoot])
    await custody.initialize()
    await custody.retain("credential",binding.credentialId,JSON.stringify({formatVersion:1,kind:"native-scoped-key-v1",storeId:cfg.storeId,
      projectId:binding.projectId,principalId:binding.principalId,credentialId:binding.credentialId,token:binding.token}))
    const requests=new LinuxWorkRequestCustody(path.join(selected.root,"requests"),[binding.workRoot])
    await stage("credential-retained")
    const service=new NativeRuntimeClient(cfg.serviceOrigin,selected.serviceProof,cfg.storeId,binding.projectId,binding.controllerId,selected.hostId)
    const registry=await createNativeCredentialRegistry(ctx,native,cfg.nativeOrigin,custody,service,cfg.serviceOrigin,requests)
    await stage("host-verified")
    try{await registry.restoreAll()}catch(error){await stage("registry-restore-held");throw error}
    await stage("registry-restored")
    let runtime:Awaited<ReturnType<typeof startProtectedNativeRuntime>>|undefined
    await stage("scoped-context-requested")
    const scoped=tools.context(binding.sessionID,async sessionID=>sessionID===binding.sessionID||registry.bound(sessionID)||runtime?.registry.bound(sessionID)===true)
    await stage("scoped-context-created")
    const deployment=new LinuxNativeCustody(path.join(selected.root,"bootstrap"),[binding.workRoot]);await deployment.initialize()
    const plannerStore=new LinuxNativeCustody(path.join(selected.root,"planner-state"),[binding.workRoot]);await plannerStore.initialize()
    const plannerActivity=new NativePlannerActivity(plannerStore,{storeId:cfg.storeId,projectId:binding.projectId,
      controllerId:binding.controllerId,sessionID:binding.sessionID})
    const executionPolicies=await bootstrap.read("automatic-execution-deployments","current")
    if(executionPolicies!==undefined){
      const policies=closedObject(exactJSON(executionPolicies,nativeUnavailable),["formatVersion","deployments"])
      if(policies.formatVersion?.value!=="1"||!Array.isArray(policies.deployments)||policies.deployments.length>32)nativeUnavailable()
      for(const value of policies.deployments){
        const policy=closedObject(value,["profileRecordJSON","executionJSON","contextPolicyJSON"])
        if(exactJSON(policy.profileRecordJSON,nativeUnavailable).key?.projectId===binding.projectId)
          await provisionExecutionDeployment({profileRecordJSON:policy.profileRecordJSON,executionJSON:policy.executionJSON,
            contextPolicyJSON:policy.contextPolicyJSON,root:selected.root,projectId:binding.projectId,forbiddenAreas:[binding.workRoot]})
      }
    }
     await stage("deployment-initialized")
     await retainAutomaticWorkerRuntime(bootstrap,{storeId:cfg.storeId,projectId:binding.projectId,controllerId:binding.controllerId,
       hostId:selected.hostId,root:selected.root,controllerSessionID:binding.sessionID,sourceRoot:binding.workRoot,
       nativeOrigin:cfg.nativeOrigin,serviceOrigin:cfg.serviceOrigin,serviceProof:selected.serviceProof,ownerOrderRoot:root})
    const serviceProof=Buffer.from(selected.serviceProof,"base64url"),transportProof=Buffer.from(selected.transportProof,"base64url")
    let primary:Awaited<ReturnType<typeof registerPrimaryGovernor>>|undefined
    try {
      primary=await registerPrimaryGovernor(scoped,registry,deployment,{workRoot:binding.workRoot,controllerId:binding.controllerId,
        controllerCredentialId:binding.credentialId,projectId:binding.projectId,schemas:cfg.schemas,clientPolicyFile:cfg.clientPolicyFile,admissionHooks:false,activationStage:stage,approvalDelivery,
         plannerActivity:()=>plannerActivity,reviewDisplay,orderOpen:(()=>{
          const orderCustody=new LinuxNativeCustody(path.join(root,"owner-orders"),[binding.workRoot])
          const orderOpen=new OrderOpenDelivery(new LinuxNativeCustody(path.join(root,"order-open-delivery"),[binding.workRoot]))
          return (sessionID:string,targetId:string)=>sessionID!==binding.sessionID?Promise.resolve(undefined):
            openOrderPanelByTarget(orderCustody,orderOpen,{storeId:cfg.storeId,projectId:binding.projectId,
              controllerId:binding.controllerId,sessionID:binding.sessionID},targetId)
        })()},async sessionID=>{
        await stage("native-runtime-requested")
        runtime=await startProtectedNativeRuntime(scoped,native,{root:selected.root,nativeOrigin:cfg.nativeOrigin,serviceOrigin:cfg.serviceOrigin,transportOrigin:selected.transportOrigin,
          storeId:cfg.storeId,projectId:binding.projectId,controllerId:binding.controllerId,hostId:selected.hostId,controllerSessionID:sessionID,ownerOrderRoot:root,
          assignmentSessionIDs:[],serviceProof,transportProof,candidateDelivery:await loadCandidateDeliveryBootstrap(deployment,binding.workRoot),
          attachTools:target=>tools.attach(target),activationStage:stage})
        await stage("native-runtime-started")
         const connected=await registry.connectRuntime(sessionID)
         await stage(connected?"service-connected":"service-held")
         // Worker reconstruction needs the actual primary transport AND the service's current
         // connected-primary observation. Calling it during runtime construction is circular.
         if(connected)await runtime.recoverWorkers()
      })
      await stage("governor-registered")
      await primary.selected(binding.sessionID,true)
      const current=async()=>{await primary!.selected(binding.sessionID)}
      const context=()=>nativeContextAdmission(selected.root,selected.hostId,binding.workRoot)
       return {sessionID:binding.sessionID,projectId:binding.projectId,workRoot:binding.workRoot,role:"controller" as const,current,
         primaryMode:()=>registry.importMode(binding.sessionID),
         admitPrompt:async()=>{await current();await primary!.requireRole(binding.sessionID)},
         admitContext:async()=>{await current();await primary!.requireRole(binding.sessionID)},
         admitTool:async(sessionID:string,tool?:string)=>{await current();await primary!.requireRole(sessionID,tool)},
         admitModel:async(event:unknown)=>{await current();await primary!.requireRole(binding.sessionID);if((event as {kind:string}).kind!=="primary")await context().request(event as never)},
         admitGenerate:async(event:unknown)=>{await current();await primary!.requireRole(binding.sessionID);await context().generate(event as never)},
         admitCompaction:async(event:unknown)=>{await current();await primary!.requireRole(binding.sessionID);await context().compaction(event as never)},
        close:async()=>{await primary!.close();await runtime?.close();serviceProof.fill(0);transportProof.fill(0)}}
    }catch(error){
      // Retain code locations only: exception messages/transport payloads may contain credentials.
      const frames=error instanceof Error?error.stack?.split("\n").filter(line=>/^\s+at /.test(line)&&!line.includes("http")).slice(0,12):[]
      await custody.retain("activation-code-locations",binding.sessionID,JSON.stringify({frames}))
      await stage("primary-activation-failed");await primary?.close();await runtime?.close();serviceProof.fill(0);transportProof.fill(0);throw error
    }
  },async sessionID=>{
    const local=await workerLocations.resolve(sessionID)
    if(local)return local
    const found=nativeRuntimeForSession(sessionID)
    if(!found)return undefined
    const ref=found.runtime,binding=await ref.registry.inspect(sessionID)
    if(binding?.scope!=="assignment")return undefined
    if(!ref.attachTools)nativeUnavailable()
    let attached=workerToolAttachments.get(found.root)
    if(!attached){attached=ref.attachTools(ctx);workerToolAttachments.set(found.root,attached)}
    await attached
    const identity=await ref.registry.sourceIdentity(sessionID)
    const current=async()=>{await ref.registry.sourceIdentity(sessionID)}
    const context=()=>nativeContextAdmission(found.root,ref.hostId,binding.workRoot)
    return {sessionID,projectId:identity.projectId,workRoot:binding.workRoot,role:"assignment" as const,current,
      admitPrompt:async event=>{await ref.admitPrompt(event as never)},admitContext:async event=>{await ref.admitContext(sessionID,event as never)},
      admitTool:async(_sessionID:string,toolName?:string)=>{await ref.admitTool(sessionID,toolName)},admitModel:async event=>{await ref.admitModel(event as never)},
      admitGenerate:async event=>{await current();await ref.admitTool(sessionID);await context().generate(event as never)},
      admitCompaction:async event=>{await current();await ref.admitTool(sessionID);await context().compaction(event as never)},close:async()=>{}} satisfies AutomaticSessionRuntime
  })
  try{
    const admissionDiagnostics=new LinuxNativeCustody(path.join(root,"diagnostics"),[ctx.location.directory])
    let admissionDiagnosticsReady=false
    try{await admissionDiagnostics.initialize();admissionDiagnosticsReady=true}catch{/* not authority */}
    creation=new NativeSessionCreation(new LinuxNativeCustody(path.join(root,"session-creations"),[ctx.location.directory]),ctx.location.directory,{
      observe:async sessionID=>{
        // Use the generated HTTP error contract here. The in-process domain throws a different
        // Session.NotFoundError; treating arbitrary exceptions as absence would be unsafe.
        try{return await native.session.get({sessionID})}
        catch(error){if(isSessionNotFoundError(error)&&error.sessionID===sessionID)return undefined;throw error}
      }})
    await creation!.initialize()
    const sessionInput=(input:unknown)=>{
      if(!input||typeof input!=="object"||Object.keys(input).join(",")!=="sessionID")nativeUnavailable()
      const sessionID=(input as {sessionID:unknown}).sessionID
      if(!userSessionID(sessionID))nativeUnavailable()
      return sessionID
    }
    const admit=async(sessionID:string)=>{
      const runtime=await governor.ensure(sessionID)
      if(runtime.role!=="controller")nativeUnavailable()
      await runtime.current()
      if(admissionDiagnosticsReady)try{
        const raw=JSON.stringify({stage:"controller-admitted",pid:process.pid,observedAt:Date.now()}),
          old=await admissionDiagnostics.read("ui-admission",sessionID)
        if(old===undefined)await admissionDiagnostics.retain("ui-admission",sessionID,raw)
        else await admissionDiagnostics.replace("ui-admission",sessionID,createHash("sha256").update(old).digest("hex"),raw)
      }catch{/* observational cursor loss never grants or revokes authority */}
      return {kind:"governed-planning",role:"controller",sessionID:runtime.sessionID,projectId:runtime.projectId}
    }
    const admission=await ctx.rpc.register(ClientAdmission,{
      admitController:async(input:unknown)=>admit(sessionInput(input)),
    })
    // A native session may have been created before the original UI saw its reply/event. Restore
    // only exact retained chat requests, never arbitrary native history or a last-used directory.
    const recovering=creation!.recover().then(sessions=>Promise.allSettled(sessions.map(session=>governor.ensure(session.id))))
    void recovering.catch(()=>{/* actual admission remains guarded by exact native/current checks */})
    return async()=>{await admission.dispose();await creation!.close();await recovering.catch(()=>{});await governor.close();await closeWorkerTools();await workerLocations.close();tools.close();
      for(const registration of domainTransforms.reverse())await registration.dispose().catch(()=>{})}
  }catch(error){await governor.close();await closeWorkerTools();await workerLocations.close();tools.close();
    for(const registration of domainTransforms.reverse())await registration.dispose().catch(()=>{});throw error}
}

/** Real server entrypoint. Enabling the package without a trusted protected bootstrap refuses;
 * there is no GUI-only success followed by ordinary unrestricted coding. No ctx.options token,
 * discovery of the user's existing service, owner-profile import or synthetic ready task. */
export const promisePrimaryServer=Plugin.define({id:"writhelm-opencode",async setup(ctx){
  const workerRoot=process.env.WRITHELM_WORKER_ROOT
  if(workerRoot!==undefined){
    if(process.env.WRITHELM_PRIMARY_ROOT!==undefined)nativeUnavailable()
    return startUnassignedWorkerHost(ctx,workerRoot)
  }
  const root=process.env.WRITHELM_PRIMARY_ROOT
  if(process.platform!=="linux"||!["2.2.5","2.4.2"].includes(ctx.app.version)||!root||!path.isAbsolute(root)||await fs.realpath(root)!==root)nativeUnavailable()
  const workRoot=await fs.realpath(ctx.location.directory)
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[workRoot])
  await bootstrap.initialize()
  const automatic=await bootstrap.read("automatic-bootstrap","current")
  if(automatic!==undefined)return startAutomaticPrimaryServer(ctx,root,bootstrap,automatic)
  const raw=await bootstrap.read("primary-bootstrap","current")
  if(!raw)nativeUnavailable()
  const cfg=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","storeId","projectId","controllerId","hostId","controllerCredentialId",
    "workRoot","serviceOrigin","nativeOrigin","nativeRegistrationFile","transportOrigin","serviceProof","transportProof","schemas"])
  if(cfg.formatVersion?.value!=="1"||![cfg.storeId,cfg.projectId,cfg.controllerId,cfg.hostId,cfg.controllerCredentialId].every(v=>typeof v==="string"&&uuidPattern.test(v)))nativeUnavailable()
  const context=()=>nativeContextAdmission(root,cfg.hostId,workRoot)
  // Desktop first loads its default location too. A configured governed stand must not silently
  // become ordinary coding there. Keep the GUI available, but hold that location's execution until
  // its project has an explicit controller binding; never repoint the configured primary.
  if(cfg.workRoot!==workRoot){
    const belongs=async(sessionID:string)=>(await ctx.session.get({sessionID})).location.directory===workRoot
    const receiver=async(sessionID:string)=>{
      const runtime=nativeRuntimeReference(root,cfg.hostId)
      const binding=await runtime?.registry.inspect(sessionID)
      if(!runtime||binding?.scope!=="assignment"||binding.workRoot!==workRoot||binding.hostId!==cfg.hostId)
        throw new Error("Writhelm location is not a bound worker; open the configured governed project before starting work")
      await runtime.registry.sourceIdentity(sessionID)
      return runtime
    }
    await ctx.session.hook("prompt",async event=>{if(await belongs(event.sessionID)){const runtime=await receiver(event.sessionID);await runtime.admitPrompt(event)}})
    await ctx.session.hook("context",async event=>{if(await belongs(event.sessionID)){const runtime=await receiver(event.sessionID);await runtime.admitContext(event.sessionID,event)}})
    await ctx.session.hook("model.request",async event=>{if(await belongs(event.sessionID)){
      const runtime=await receiver(event.sessionID)
      if(event.kind!=="primary")await context().request(event)
      else await runtime.admitModel(event)
    }})
    await ctx.session.hook("title",async event=>{if(await belongs(event.sessionID))event.result="Writhelm — bounded session"})
    await ctx.session.hook("generate",async event=>{if(await belongs(event.sessionID)){await receiver(event.sessionID);await context().generate(event)}})
    await ctx.session.hook("compaction",async event=>{if(await belongs(event.sessionID)){await receiver(event.sessionID);await context().compaction(event)}})
    await ctx.tool.hook("execute.before",async event=>{if(await belongs(event.sessionID)){const runtime=await receiver(event.sessionID);await runtime.admitTool(event.sessionID,event.tool)}})
    await ctx.permission.hook("evaluate",async event=>{if(await belongs(event.sessionID)){
      try{const runtime=await receiver(event.sessionID);await runtime.admitTool(event.sessionID)}
      catch{event.effect="deny";event.message="Unenrolled/unreconciled Writhelm worker location is held"}
    }})
    return
  }
  const proof=(value:unknown)=>{
    if(typeof value!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(value))nativeUnavailable()
    const bytes=Buffer.from(value,"base64url")
    if(bytes.length!==32||bytes.toString("base64url")!==value)nativeUnavailable()
    return bytes
  }
  const serviceProof=proof(cfg.serviceProof),transportProof=proof(cfg.transportProof)
  if(typeof cfg.nativeRegistrationFile!=="string"||!path.isAbsolute(cfg.nativeRegistrationFile))nativeUnavailable()
  const endpoint=await Service.discover({file:cfg.nativeRegistrationFile,version:ctx.app.version})
  if(!endpoint||endpoint.url!==cfg.nativeOrigin)nativeUnavailable()
  const native=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
  const custody=new LinuxNativeCustody(path.join(root,"native"),[workRoot])
  const requests=new LinuxWorkRequestCustody(path.join(root,"requests"),[workRoot])
  const service=new NativeRuntimeClient(cfg.serviceOrigin,cfg.serviceProof,cfg.storeId,cfg.projectId,cfg.controllerId,cfg.hostId)
  const registry=await createNativeCredentialRegistry(ctx,native,cfg.nativeOrigin,custody,service,cfg.serviceOrigin,requests)
  await registry.restoreAll()
  let runtime:Awaited<ReturnType<typeof startProtectedNativeRuntime>>|undefined
  const plannerStore=new LinuxNativeCustody(path.join(root,"planner-state"),[workRoot]);await plannerStore.initialize()
  const governor=await registerPrimaryGovernor(ctx,registry,bootstrap,{workRoot,controllerId:cfg.controllerId,
    controllerCredentialId:cfg.controllerCredentialId,projectId:cfg.projectId,schemas:cfg.schemas,
    plannerActivity:sessionID=>new NativePlannerActivity(plannerStore,{storeId:cfg.storeId,projectId:cfg.projectId,
      controllerId:cfg.controllerId,sessionID})},async sessionID=>{
    const candidateDelivery=await loadCandidateDeliveryBootstrap(bootstrap,workRoot)
    runtime=await startProtectedNativeRuntime(ctx,native,{root,nativeOrigin:cfg.nativeOrigin,serviceOrigin:cfg.serviceOrigin,transportOrigin:cfg.transportOrigin,
      storeId:cfg.storeId,projectId:cfg.projectId,controllerId:cfg.controllerId,hostId:cfg.hostId,
      controllerSessionID:sessionID,assignmentSessionIDs:[],serviceProof,transportProof,candidateDelivery})
    await registry.connectRuntime(sessionID)
  },context)
  return async()=>{await governor.close();await runtime?.close();serviceProof.fill(0);transportProof.fill(0)}
}})

export default nativePrimaryPlugin(promisePrimaryServer,ctx=>{
  // Unassigned worker-host locations run only their own host setup (see the dispatch above);
  // the location context server belongs to the configured governed primary.
  if(process.env.WRITHELM_WORKER_ROOT!==undefined&&process.env.WRITHELM_PRIMARY_ROOT===undefined)return Effect.void
  return contextServer.effect(ctx)
},ctx=>{
  const root=process.env.WRITHELM_PRIMARY_ROOT
  if(!root){
    if(process.env.WRITHELM_WORKER_ROOT!==undefined)return Effect.void
    nativeUnavailable()
  }
  return registerAutomaticControllerContext(ctx,root).pipe(Effect.orDie)
})
