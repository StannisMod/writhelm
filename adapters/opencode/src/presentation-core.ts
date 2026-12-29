// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import * as fs from "node:fs/promises"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { Schema } from "effect"
import type { Caller, Ipc, IpcImpl, IpcSpec } from "@opencode/plugin/gui"
import { Review, ReviewDrafts, DraftInputs, ApprovalPresentation, PresentationRequest, PresentationShown, OwnerOrderPresentation, OwnerOrderInputs, OwnerOrderOpenShown, PlannerRegistrationIpc, PlannerRegistrationInput, PlannerRegistrationAvailability, PlannerProjectInput, PlannerServiceIpc, PlannerServiceStatusInput, PlannerServiceActionInput, Inputs, reply, Fault, requireThat, BridgeEnvelope, BridgeMethods, RegistrationState, type Session, type Reply, type Input, type RegistrationStateValue, type Code } from "./contracts.js"
import { OrderOpenDelivery } from "./order-open-delivery.js"
import { Controller } from "./controller.js"
import { openProtected } from "./protected.js"
import { prepareSetup, PublicSetupRunner, type JavaRuntime } from "./helper.js"
import { AutomaticApprovalClients } from "./automatic-approval.js"
import { ApprovalDelivery } from "./approval-delivery.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { NativeOwnerOrder, OwnerOrderHold } from "./native-owner-order.js"
import { NativeOwnerModelSelection, OwnerModelHold, buildOwnerModelPanelState, applyOwnerModelPreference,
  selectOwnerModelPreference, type OwnerModelPorts } from "./owner-model-selection.js"
import { exactJSON } from "./strict-json.js"
import { contextJSON } from "./native-context-codec.js"
import { ReviewDraftStore } from "./review-drafts.js"
import { ReviewDisplayCustody } from "./review-display-custody.js"
import {selectReviewDisplay,ReviewDisplayPending} from "./review-display.js"
import {PlannerIncident,PlannerIncidentInput} from "./contracts.js"
import {PlannerIncidents} from "./planner-incidents.js"
import {exactLink} from "./link.js"
import {ImportPresentation,ImportInputs} from "./contracts.js"
import {ClientAdmission,OwnerOrderRpc} from "./primary-rpc.js"
import {controlPlaneOnlyInstallation} from "./planner-registration-server.js"
import {PlannerRegistration,rpcFailure,isRpcUnavailable,type RefusalCode} from "./planner-registration.js"
import {closedObject} from "./native-runtime-client.js"
import type { PresentationPorts } from "./presentation-ports.js"
import { PlannerContinuation } from "./planner-continuation.js"

/** H1-TUI-PARITY-001 T1 (owner-approved design §1): the transport-agnostic presentation core.
 * Everything the former monolithic desktop entry ran — all 35 bridge handler rows of the eight
 * families (Review, ReviewDrafts, ApprovalPresentation, OwnerOrderPresentation,
 * ImportPresentation, PlannerIncident, PlannerRegistrationIpc, PlannerServiceIpc), both watch
 * drivers (the session.created redemption watch and the project.updated first-open retention
 * watch), the P1 control-plane-only import gate, the P2 registration-state projection and the
 * service health/CLI surface — lives here, statement-for-statement as the desktop entry ran it.
 * The core imports no electron and no host context: everything the former main.ts took from ctx
 * or the environment arrives through the explicit ports of presentation-ports.ts, so the desktop
 * composes it over the electron host and a terminal entry composes the same core over its own
 * adapters. */
export interface PresentationCore {
  /** The single E-g-1 bridge channel's dispatch — exactly what the composing entry hands to
   * ctx.provide(Bridge). */
  call: (envelope: BridgeEnvelope, caller: Caller) => Promise<Reply>
  /** The former main entry's setup cleanup. */
  dispose: () => Promise<void>
}

export const createPresentationCore = (ports: PresentationPorts): PresentationCore => {
  const { client: getClient, storage, serveDiscovery, caller, filePicker, log, env, lifecycle } = ports
  const verify = caller.verify
  const projects = async (s: Session) => [...new Set([s.directory, s.projectRoot, ...(await getClient().project.list()).flatMap(p => [p.canonical, ...p.sandboxes])])]
  const controller = new Controller({ verify })
  /** E-g-1: the single bridge channel's registration table. Each row is a former per-contract
   * ctx.provide impl, byte-for-byte; only the wiring collapsed — one ctx.provide(Bridge) by the
   * composing entry dispatches every envelope by its method string and validates the payload
   * against the same BridgeMethods row the gui-side wrapper used. A handler without a table row
   * (or a duplicate) fails this startup loudly, before any window can call anything. */
  type BridgeHandler = (input: unknown, caller: Caller) => Promise<Reply>
  const bridgeHandlers = new Map<string, BridgeHandler>()
  const provideBridge = <S extends IpcSpec>(contract: Ipc<S>, impl: IpcImpl<S>): void => {
    const token = contract.id.replace(/^writhelm-opencode\./, "")
    for (const [name, run] of Object.entries(impl)) {
      const method = token + "." + name
      requireThat(bridgeHandlers.has(method) === false && BridgeMethods[method] !== undefined, "INVALID_INPUT")
      bridgeHandlers.set(method, run as unknown as BridgeHandler)
    }
  }
  const automaticRoot=env.primaryRoot
  if(automaticRoot!==undefined)requireThat(path.isAbsolute(automaticRoot),"PROTECTION_FAILED")
  const automatic=automaticRoot?new AutomaticApprovalClients(automaticRoot,{verify},projects):undefined
  const display=async(s:Session)=>{
    requireThat(automaticRoot,"UNCONFIGURED")
    const custody=new LinuxNativeCustody(path.join(automaticRoot,"review-display"),await projects(s))
    await custody.initialize();return new ReviewDisplayCustody(custody)
  }
  const delivery=async(s:Session)=>{
    requireThat(automaticRoot,"UNCONFIGURED")
    const custody=new LinuxNativeCustody(path.join(automaticRoot,"approval-delivery"),await projects(s))
    await custody.initialize()
    return new ApprovalDelivery(custody)
  }
  const orderOpen=async(s:Session)=>{
    requireThat(automaticRoot,"UNCONFIGURED")
    const custody=new LinuxNativeCustody(path.join(automaticRoot,"order-open-delivery"),await projects(s))
    await custody.initialize()
    return new OrderOpenDelivery(custody)
  }
  /** H1-PLANNER-RESOLUTION-CONTINUATION-001 (owner-approved design v1): automatic planner wake
   * after a confirmed owner decision settle or a retained planner incident. Lives in the shared
   * core so the desktop bridge and the terminal composition's in-process call (the T3 seam) share
   * one trigger, one client getter and one custody routing. Absent without a primary root. */
  const continuation = automaticRoot !== undefined ? new PlannerContinuation({
    client: getClient, primaryRoot: automaticRoot, forbidden: projects, log,
  }) : undefined
  provideBridge(PlannerIncident,{
    report:async(i,c)=>{
      let phase="input"
      try{
        Schema.decodeUnknownSync(PlannerIncidentInput)(i)
        phase="session"
        await verify(i.session,c.window)
        requireThat(automatic&&automaticRoot,"UNCONFIGURED")
        phase="enrollment"
        const client=await automatic.get(i.session,c.window)
        phase="source"
        if(i.reference){
          const ref=exactLink(i.reference);requireThat(ref&&ref.project===client.projectId,"FORBIDDEN")
          await client.controller.authorizeDisplay({session:i.session,requestId:ref.requestId,
            requestDigest:ref.requestDigest,packetDigest:ref.packetDigest},c)
        }
        const custody=new LinuxNativeCustody(path.join(automaticRoot,"planner-incidents"),await projects(i.session))
        phase="custody"
        await custody.initialize()
        phase="retention"
        const scope={storeId:client.storeId,projectId:client.projectId,
          controllerId:client.controllerId,sessionID:i.session.id}
        const incidentId=await new PlannerIncidents(custody).retain(scope,i.stage,i.code,i.reference??"")
        continuation?.incidentRecorded(i.session,scope,incidentId,i.stage,i.code,i.reference??"")
        return reply()
      }catch(e){return reply(e instanceof Fault?e.code:"UNAVAILABLE",{
        pageJSON:JSON.stringify({kind:"incident-delivery-error",phase})})}
    },
  })
  const rawRuntime: unknown = ports.javaRuntime
  let runtime: JavaRuntime | undefined
  if (rawRuntime !== undefined) {
    requireThat(rawRuntime !== null && typeof rawRuntime === "object" && !Array.isArray(rawRuntime))
    const value = rawRuntime as Record<string, unknown>
    requireThat(Object.keys(value).sort().join(",") === "classpath,executable" && typeof value.executable === "string" && Array.isArray(value.classpath) && value.classpath.length <= 32 && value.classpath.every(p => typeof p === "string"))
    runtime = { executable: value.executable, classpath: value.classpath }
  }
  const runner = new PublicSetupRunner(runtime)
  const saved = storage.store("profile-location", { schema: Schema.Struct({ root: Schema.String }), initial: { root: "" } })
  let connected = false
  const ensure = async (s: Session) => {
    if (!connected && saved.value.root) { await controller.attach(await openProtected(saved.value.root, await projects(s))); connected = true }
  }
  const safe = async (body: () => Promise<Reply>) => { try { return await body() } catch (e) { return reply(e instanceof Fault ? e.code : "UNAVAILABLE") } }
  /** P1 (H1-PLANNER-REGISTRATION-001, owner approval 2026-12-20): the control-plane-only
   * marker of this installation, computed once per process from the trusted bootstrap.
   * Conservative by construction — only a valid bootstrap whose named native registration
   * file is exactly ENOENT answers true — so a full installation or any read failure keeps
   * today's bounded-retry behavior. */
  let controlPlaneOnlyChecked:Promise<boolean>|undefined
  const controlPlaneOnly=(serveDirectory:string)=>controlPlaneOnlyChecked??=(async()=>{
    if(automaticRoot===undefined)return false
    try{return await controlPlaneOnlyInstallation(automaticRoot,serveDirectory)}
    catch{return false}
  })()
  const importOwner=async(session:Session,window:number)=>{
    requireThat(automatic,"UNCONFIGURED")
    // P1 (owner approval 2026-12-20): a control-plane-only installation (A5) never hosts the
    // governed admission RPC on any of its serves — the bootstrap names a native
    // registration file the service never creates. The import owner surface settles
    // honestly instead of hammering an RPC that cannot appear: one bounded check, one
    // settled refusal, no admission loop, no bridge-down poisoning of every other surface.
    if(await controlPlaneOnly(session.directory))throw new Fault("UNAVAILABLE")
    const bound=await automatic.get(session,window) // Verify actual caller and protected chat before RPC.
    // A restored chat need not have issued a prompt/tool or a new session event. Bring up
    // its existing model-free native runtime before owner fencing; this is not role/effect admission.
    // OpenCode 2.4.2 can serve the first location-scoped request before the server plugin
    // registered its admission RPC; retry the identical call until the settled host registers
    // it or the bounded deadline refuses. Any other error stays a hard admission failure.
    const deadline=Date.now()+30000
    let admitted:ReturnType<typeof closedObject>
    for(;;){
      try{
        admitted=closedObject(await getClient().rpc(ClientAdmission).admitController({sessionID:session.id},
          {location:{directory:session.directory},signal:AbortSignal.timeout(30000)}),
          ["kind","role","sessionID","projectId"])
        break
      }catch(error){
        if(Date.now()>=deadline||!isRpcUnavailable(error))throw error
        await new Promise(resolve=>setTimeout(resolve,250))
      }
    }
    requireThat(admitted.kind==="governed-planning"&&admitted.role==="controller"&&
      admitted.sessionID===session.id&&admitted.projectId===bound.projectId,"UNAVAILABLE")
    return automatic.importer(session,window) // Recheck binding after the asynchronous native boundary.
  }
  provideBridge(ImportPresentation,{
    view:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(ImportInputs.view)(i);requireThat(automatic,"UNCONFIGURED")
      return reply("OK",{pageJSON:contextJSON(await (await importOwner(i.session,c.window)).view())})
    }),
    start:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(ImportInputs.start)(i);requireThat(automatic,"UNCONFIGURED")
      return reply("OK",{pageJSON:contextJSON(await (await importOwner(i.session,c.window))
        .start(i.intentId,i.warningDigest,i.editorsClosed))})
    }),
    answer:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(ImportInputs.answer)(i);requireThat(automatic,"UNCONFIGURED")
      return reply("OK",{pageJSON:contextJSON(await (await importOwner(i.session,c.window))
        .answer(i.requestKey,i.importId,i.version,i.generation,i.questionId,i.subject,i.answer))})
    }),
    cleanup:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(ImportInputs.cleanup)(i);requireThat(automatic,"UNCONFIGURED")
      return reply("OK",{pageJSON:contextJSON(await (await importOwner(i.session,c.window))
        .cleanup(i.sourceId,i.version,i.recover))})
    }),
    checkpoint:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(ImportInputs.checkpoint)(i);requireThat(automatic,"UNCONFIGURED")
      return reply("OK",{pageJSON:contextJSON(await (await importOwner(i.session,c.window)).checkpoint(i.version))})
    }),
    recoverCheckpoint:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(ImportInputs.checkpoint)(i);requireThat(automatic,"UNCONFIGURED")
      return reply("OK",{pageJSON:contextJSON(await (await importOwner(i.session,c.window)).checkpoint(i.version,true))})
    }),
    decline:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(ImportInputs.decline)(i);requireThat(automatic,"UNCONFIGURED")
      return reply("OK",{pageJSON:contextJSON(await (await importOwner(i.session,c.window)).decline(i.warningDigest,i.version))})
    }),
    freeze:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(ImportInputs.freeze)(i);requireThat(automatic,"UNCONFIGURED")
      return reply("OK",{pageJSON:contextJSON(await (await importOwner(i.session,c.window))
        .freeze(i.version,i.targetControllerId,i.targetSessionId,i.hostId))})
    }),
    activate:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(ImportInputs.activate)(i);requireThat(automatic,"UNCONFIGURED")
      return reply("OK",{pageJSON:contextJSON(await (await importOwner(i.session,c.window)).activate(i.version))})
    }),
  })
  // (H1-TUI-PARITY-001 T1) Two former locals of this body moved behind ports: the
  // enrollment-custody binding reader (nativeSessionBindingRecord) is shared by every
  // caller-port implementation in presentation-ports.ts, and the desktop serve discovery
  // (sidecarRegistrationServe) is the composing entry's serveDiscovery port.
  /** One draft-first project RPC hop to this app's own serve, which holds the service proof
   * channel. OpenCode 2.4.2 can serve the first location-scoped request before the location's
   * server plugin registered its RPC; the identical call is retried until the settled host
   * registers it or the bounded deadline refuses (the same discipline the session
   * registration hop uses). Any other error stays a hard failure. */
  /** A planner-registration RPC refusal, rethrown structurally so the Ipc handlers answer
   * with its code and reason instead of a generic unavailable. */
  class PlannerProjectRefusal extends Error {
    constructor(readonly code:RefusalCode,message:string){super(message)}
  }
  const projectRpc=async(method:"projectStatus"|"projectInit",directory:string):Promise<Record<string,any>>=>{
    requireThat(automaticRoot!==undefined,"UNCONFIGURED")
    const deadline=Date.now()+30000
    for(;;){
      try{
        const result:unknown=await getClient().rpc(PlannerRegistration)[method]({directory},
          {location:{directory},signal:AbortSignal.timeout(30000)})
        requireThat(result!==null&&typeof result==="object"&&!Array.isArray(result),"UNAVAILABLE")
        return result as Record<string,any>
      }catch(error){
        const failure=rpcFailure(error)
        if(failure.kind==="refused")throw new PlannerProjectRefusal(failure.code,failure.message)
        if(Date.now()>=deadline||!isRpcUnavailable(error))throw error
        await new Promise(resolve=>setTimeout(resolve,250))
      }
    }
  }
  provideBridge(PlannerRegistrationIpc,{
    availability:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerRegistrationAvailability)(i)
      requireThat(caller.ownsWindow(c.window),"FORBIDDEN")
      // One-shot context probe for the new-chat offer: this installation can register the app's
      // own serve only when the trusted automatic root exists AND this process can fill that
      // serve's Basic credentials itself. No serve URL, credential or session crosses to the
      // window — only the resulting yes/no, so the offer stays honest without leaking anything.
      const available=automaticRoot!==undefined&&serveDiscovery()!==undefined
      return reply("OK",{pageJSON:contextJSON({kind:"planner-registration-availability",available})})
    }),
    register:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerRegistrationInput)(i)
      requireThat(caller.ownsWindow(c.window),"FORBIDDEN")
      const serve=serveDiscovery()
      if(!serve)return reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"planner-registration-unavailable",
        reason:"no-sidecar-serve-credentials"})})
      // OpenCode 2.4.2 can serve the first location-scoped request before the location's server
      // plugin registered its registration RPC; retry the identical call until the settled host
      // registers it or the bounded deadline refuses. Any other error stays a hard registration
      // failure — the service's own serve re-read is the only thing that can write a binding.
      const deadline=Date.now()+30000
      let registered:ReturnType<typeof closedObject>
      for(;;){
        try{
          registered=closedObject(await getClient().rpc(PlannerRegistration).register(
            {serve,session:{id:i.session.id,directory:i.session.directory}},
            {location:{directory:i.session.directory},signal:AbortSignal.timeout(30000)}),
            ["kind","sessionID","projectId","directory"])
          break
        }catch(error){
          // E-g-7a: the refusal is the service's settled honest answer — it surfaces with its
          // machine code and reason, never as a generic unavailable and never retried.
          const failure=rpcFailure(error)
          if(failure.kind==="refused")
            return reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"planner-registration-refused",
              code:failure.code,reason:failure.message.slice(0,200)})})
          if(Date.now()>=deadline||!isRpcUnavailable(error))throw error
          await new Promise(resolve=>setTimeout(resolve,250))
        }
      }
      requireThat(registered.kind==="planner-registered"&&registered.sessionID===i.session.id&&
        typeof registered.projectId==="string"&&registered.projectId.length>0&&
        registered.directory===i.session.directory,"UNAVAILABLE")
      // E-g-7: an explicitly registered session is a settled planner outcome — the same ledger
      // the watch and the explicit retry write, so the interface's status surface answers
      // planner for this chat the moment the registration succeeded.
      recordRedemptionOutcome(i.session.id,{kind:"ok"})
      redeemedSessions.set(i.session.id,Date.now())
      return reply("OK",{pageJSON:JSON.stringify({kind:"planner-registered",sessionID:registered.sessionID,
        projectId:registered.projectId,directory:registered.directory})})
    }),
    /** Draft-first project surfaces (Task E): the project-window sensor and the registration-
     * offer consent. Both hop to this app's own serve — the process holding the service proof
     * channel — naming only a directory; the RPC can be momentarily unavailable while the
     * location's server plugin registers, so the identical call is retried on the same bounded
     * budget the session registration uses. No serve credential is involved or crosses here:
     * project registration never observes a serve. */
    projectOpen:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerProjectInput)(i)
      requireThat(caller.ownsWindow(c.window),"FORBIDDEN")
      requireThat(path.isAbsolute(i.directory),"INVALID_INPUT")
      try{
        const status=closedObject(await projectRpc("projectStatus",i.directory),
          ["kind","registered","directory","projectId"])
        requireThat(status.kind==="project-status"&&typeof status.registered==="boolean"&&
          typeof status.directory==="string"&&path.isAbsolute(status.directory)&&
          (status.registered?typeof status.projectId==="string":status.projectId===null),"UNAVAILABLE")
        if(status.registered===true)
          return reply("OK",{pageJSON:JSON.stringify({kind:"project-open",registered:true,initialized:false,
            directory:status.directory,projectId:status.projectId})})
        // E2: an unregistered project is silently retained only when its CANONICAL directory —
        // the one registration would actually cover, not merely the one opened — is empty. A
        // non-empty canonical directory (a cloned repository, a populated folder) is never
        // initialized without the explicit offer; an unreadable canonical directory stays an
        // honest refusal, never a silent init.
        let empty=false
        try{empty=(await fs.readdir(status.directory)).length===0}catch{throw new Fault("UNAVAILABLE")}
        if(!empty)return reply("OK",{pageJSON:JSON.stringify({kind:"project-open",registered:false,
          initialized:false,directory:status.directory})})
        const init=closedObject(await projectRpc("projectInit",status.directory),["kind","projectId","directory"])
        requireThat(init.kind==="project-registered"&&typeof init.projectId==="string"&&init.projectId.length>0&&
          typeof init.directory==="string"&&path.isAbsolute(init.directory),"UNAVAILABLE")
        return reply("OK",{pageJSON:JSON.stringify({kind:"project-open",registered:true,initialized:true,
          directory:init.directory,projectId:init.projectId})})
      }catch(error){
        // E-g-7a: the service's settled refusal answers with its machine code and reason.
        if(error instanceof PlannerProjectRefusal)
          return reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"planner-registration-refused",
            code:error.code,reason:error.message.slice(0,200)})})
        throw error
      }
    }),
    projectRegister:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerProjectInput)(i)
      requireThat(caller.ownsWindow(c.window),"FORBIDDEN")
      requireThat(path.isAbsolute(i.directory),"INVALID_INPUT")
      // The explicit consent of the registration offer: the human act that retains the
      // project. The service still resolves the canonical directory independently, so the
      // consent covers exactly the project this directory belongs to.
      try{
        const init=closedObject(await projectRpc("projectInit",i.directory),["kind","projectId","directory"])
        requireThat(init.kind==="project-registered"&&typeof init.projectId==="string"&&init.projectId.length>0&&
          typeof init.directory==="string"&&path.isAbsolute(init.directory),"UNAVAILABLE")
        return reply("OK",{pageJSON:JSON.stringify({kind:"project-registered",projectId:init.projectId,
          directory:init.directory})})
      }catch(error){
        // E-g-7a: the service's settled refusal answers with its machine code and reason.
        if(error instanceof PlannerProjectRefusal)
          return reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"planner-registration-refused",
            code:error.code,reason:error.message.slice(0,200)})})
        throw error
      }
    }),
    /** E-g-7 Layer B: one chat's persistent registration status, read by the interface's
     * choice surfaces. Main-local bookkeeping of the watch's, the explicit retry's and the
     * explicit registration's outcomes — no service hop, no credential crosses. A session
     * with no outcome that is not mid-attempt reports never-attempted (a restarted process's
     * honest answer), never a silent ordinary; an unregistered project is named for what it
     * is — the interface decides whether that chat was informed (the offer) or needs the
     * persistent choice. */
    sessionStatus:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerRegistrationInput)(i)
      requireThat(caller.ownsWindow(c.window),"FORBIDDEN")
      if(automaticRoot===undefined||serveDiscovery()===undefined)
        return reply("OK",{pageJSON:JSON.stringify({kind:"planner-session-status",state:"unavailable"})})
      const outcome=redemptionOutcomes.get(i.session.id)
      if(outcome===undefined)
        return reply("OK",{pageJSON:JSON.stringify({kind:"planner-session-status",
          state:redeemedSessions.has(i.session.id)?"unknown":"unknown-missed"})})
      const state= outcome.kind==="ok"?"planner"
        : outcome.kind==="unavailable"?"unavailable"
        : outcome.kind==="race-exhausted"||outcome.code!=="PROJECT_UNREGISTERED"?"error-unresolved"
        : "unregistered"
      return reply("OK",{pageJSON:JSON.stringify({kind:"planner-session-status",state,
        reason:outcome.kind==="refused"?outcome.message.slice(0,200):undefined})})
    }),
    /** E-g-7 Layer B: the [Повторить] affordance — the window's explicit retry re-drives the
     * same redemption path the watch used, race window included, and returns the settled
     * outcome so the surface updates honestly. A success marks the session handled exactly
     * like the watch's own success. */
    redeemRetry:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerRegistrationInput)(i)
      requireThat(caller.ownsWindow(c.window),"FORBIDDEN")
      const serve=serveDiscovery()
      if(serve===undefined||automaticRoot===undefined)
        return reply("OK",{pageJSON:JSON.stringify({kind:"planner-redeem-retry",state:"unavailable"})})
      let real=i.session.directory
      try{real=await fs.realpath(i.session.directory)}catch{/* the service resolves canonically anyway */}
      const outcome=await redeemWithRaceWindow(serve,{id:i.session.id,directory:real},i.session.directory)
      recordRedemptionOutcome(i.session.id,
        outcome.kind==="refused"?{kind:"refused",code:outcome.code,message:outcome.message}:outcome)
      if(outcome.kind==="ok")redeemedSessions.set(i.session.id,Date.now())
      const state= outcome.kind==="ok"?"planner"
        : outcome.kind==="refused"&&outcome.code==="PROJECT_UNREGISTERED"?"unregistered"
        : "error-unresolved"
      return reply("OK",{pageJSON:JSON.stringify({kind:"planner-redeem-retry",state,
        reason:outcome.kind==="refused"?outcome.message.slice(0,200):undefined})})
    }),
  })
  /** Task E3 redemption hop (E-d): the app's main boundary is the only credentialed caller on
   * this side. It watches its own server for primary sessions being created and, for each one
   * exactly once, asks that session's location to redeem it: the serve holds the service proof
   * channel, and the service's redeem endpoint binds only into an interface-registered
   * project. The planner gate's context hook on the serve waits bounded for the redemption
   * this hop drives (measured on a scratch 2.4.2 serve: session.created reaches the serve
   * 25-72ms before the session's first context assembly). E-g-7: the service re-reads a
   * not-yet-visible session with its own bounded retry, and this side keeps a race window on
   * SESSION_UNCONFIRMED — a session that exhausts the window is never marked handled, so a
   * visibility race can never settle as a permanent refusal. Other refusals are logged once:
   * the honest fallbacks — the offer paths and the E5 command — remain. */
  const redeemedSessions=new Map<string,number>()
  /** E-g-7 race window (owner directive 2026-12-17: a redemption refused by the session's
   * not-yet-visible race must never settle a chat as ordinary). session.created can reach
   * this boundary before the serve exposes the session to the service's re-read — measured
   * live; the service's bounded re-read is the first level, this window is the second.
   * Identical attempts spaced by the retry delay until the window closes; a session that
   * exhausts the window is reported to the caller as race-exhausted (and never left marked
   * handled). The window and delay accept explicit positive overrides for bounded
   * deployments and tests.
   * E-g-7a (measured live 2026-12-19): the refusal semantics are structural. The serve
   * fails the redeem RPC with the declared REFUSED error, so the rejection arrives as
   * {type:"REFUSED",data:{code,...}} — the race window keys on code==="SESSION_UNCONFIRMED"
   * and every classification on the code, never on message text (which the 2.4.2 host
   * swallows into an opaque "RPC call failed"). The first-request transport race keeps its
   * own bounded budget on the host's structural rpc.unavailable signal. */
  const positiveIntOr=(value:string|undefined,fallback:number)=>{
    const parsed=Number.parseInt(value??"",10)
    return Number.isFinite(parsed)&&parsed>0?parsed:fallback
  }
  const sessionRaceWindowMillis=positiveIntOr(env.redemptionRaceWindow,10000)
  const sessionRaceRetryDelayMillis=positiveIntOr(env.redemptionRaceDelay,1500)
  const redeemWithRaceWindow=async(serve:{url:string;password:string},session:{id:string,directory:string},
    locationDirectory:string):Promise<{kind:"ok"}|{kind:"race-exhausted"}|{kind:"refused",code:RefusalCode,message:string}>=>{
    const raceDeadline=Date.now()+sessionRaceWindowMillis
    const transportDeadline=Date.now()+30000
    for(;;){
      try{
        await getClient().rpc(PlannerRegistration).redeem({serve,session},
          {location:{directory:locationDirectory},signal:AbortSignal.timeout(30000)})
        return {kind:"ok"}
      }catch(error){
        const failure=rpcFailure(error)
        if(failure.kind==="refused"&&failure.code==="SESSION_UNCONFIRMED"){
          if(Date.now()>=raceDeadline)return {kind:"race-exhausted"}
          await new Promise(resolve=>setTimeout(resolve,sessionRaceRetryDelayMillis))
          continue
        }
        if(failure.kind==="refused")return {kind:"refused",code:failure.code,message:failure.message}
        if(failure.kind==="system"&&failure.type==="rpc.unavailable"&&Date.now()<transportDeadline){
          await new Promise(resolve=>setTimeout(resolve,250))
          continue
        }
        // An undeclared host failure or a persistently unreachable serve is an honest
        // refused outcome — never a silent ordinary chat, never an unbounded wait.
        return {kind:"refused",code:"SERVICE_UNAVAILABLE",
          message:failure.message.length>0?failure.message:"сервис Writhelm недоступен"}
      }
    }
  }
  /** E-g-7 Layer B bookkeeping: the watch's and the explicit retry's redemption outcomes, read
   * by the interface's persistent status surface. Bounded like the handled-sessions map; a
   * restarted process starts it empty, and a session with no outcome that is not mid-attempt
   * reports as never-attempted rather than silently ordinary. */
  type RedemptionOutcome={kind:"ok"}|{kind:"race-exhausted"}|{kind:"refused",code:RefusalCode,message:string}|{kind:"unavailable"}
  const redemptionOutcomes=new Map<string,RedemptionOutcome>()
  /** P2 (owner approval 2026-12-20): the settled registration state of one chat, projected
   * into the session's own plugin storage (key `registration.<sessionID>`) at the moment
   * the outcome is recorded — the same states the former status polling window surfaced.
   * The opencode server's storage is the delivery vehicle: the window's store for the same
   * key reacts without polling, and the bridge stays a channel for actions. A projection
   * failure never changes the outcome itself; the ledger and the command paths stay honest. */
  const registrationStores=new Map<string,{set(next:{state:RegistrationStateValue}):void}>()
  const projectRegistrationState=(sessionID:string,state:Exclude<RegistrationStateValue,"unknown">)=>{
    try{
      let store=registrationStores.get(sessionID)
      if(store===undefined){
        store=storage.store("registration."+sessionID,{schema:RegistrationState,initial:{state:"unknown"}})
        registrationStores.set(sessionID,store)
      }
      store.set({state})
    }catch{/* the projection never changes the redemption outcome itself */}
    while(registrationStores.size>4096){
      const oldest=registrationStores.keys().next().value
      if(oldest===undefined)break
      registrationStores.delete(oldest)
    }
  }
  const recordRedemptionOutcome=(sessionID:string,outcome:RedemptionOutcome)=>{
    redemptionOutcomes.set(sessionID,outcome)
    while(redemptionOutcomes.size>4096){
      const oldest=redemptionOutcomes.keys().next().value
      if(oldest===undefined)break
      redemptionOutcomes.delete(oldest)
    }
    projectRegistrationState(sessionID,outcome.kind==="ok"?"planner"
      :outcome.kind==="unavailable"?"unavailable"
      :outcome.kind==="race-exhausted"||outcome.code!=="PROJECT_UNREGISTERED"?"error-unresolved"
      :"unregistered")
  }
  /** The watch's own logging is best-effort: a background observer must never break the
   * process (or a test's partial context) because a log sink is missing or rejects. */
  const note=(level:"debug"|"warn",message:string,data:Record<string,unknown>)=>{
    try{log?.write(level,message,data)}catch{/* never fatal */}
  }
  void (async()=>{
    try{
      for await (const event of getClient().event.subscribe<"session.created">({types:["session.created"]})){
        if(event.type!=="session.created")continue
        const sessionID=event.data.sessionID
        const directory=event.data.location?.directory
        if(event.data.parentID!==undefined||typeof sessionID!=="string"||typeof directory!=="string")continue
        // A restarted main boundary re-reads a durable stream: never redeem a session older
        // than this process could have watched being created.
        if(typeof event.created==="number"&&Date.now()-event.created>120000)continue
        if(redeemedSessions.has(sessionID))continue
        redeemedSessions.set(sessionID,Date.now())
        while(redeemedSessions.size>4096){
          const oldest=redeemedSessions.keys().next().value
          if(oldest===undefined)break
          redeemedSessions.delete(oldest)
        }
        // One event's failure never ends the watch: the next session starts fresh.
        try{
          const serve=serveDiscovery()
          if(serve===undefined||automaticRoot===undefined){
            // E-g-7: an unavailable window is a recorded outcome and an unmarked session — a
            // later attempt once the context returns is the honest path, never a silent
            // ordinary chat.
            recordRedemptionOutcome(sessionID,{kind:"unavailable"})
            redeemedSessions.delete(sessionID)
            continue
          }
          let real=directory
          try{real=await fs.realpath(directory)}catch{/* the service resolves canonically anyway */}
          const outcome=await redeemWithRaceWindow(serve,{id:sessionID,directory:real},directory)
          recordRedemptionOutcome(sessionID,
            outcome.kind==="refused"?{kind:"refused",code:outcome.code,message:outcome.message}:outcome)
          if(outcome.kind==="race-exhausted"){
            // E-g-7: a visibility race must never settle as a permanent refusal. The session
            // leaves the handled map, so a durable redelivery or the interface's retry
            // affordance attempts it again; nothing else ever marks it handled.
            redeemedSessions.delete(sessionID)
            note("warn","planner session redemption visibility race unresolved",
              {session:sessionID,windowMillis:sessionRaceWindowMillis})
          }else if(outcome.kind==="refused"){
            // An unregistered project is the ordinary answer for chats outside Writhelm, not a
            // fault; everything else is a real failure this installation should show.
            const ordinary=outcome.code==="PROJECT_UNREGISTERED"
            note(ordinary?"debug":"warn","planner session redemption refused",
              {session:sessionID,code:outcome.code,error:outcome.message.slice(0,200)})
          }
        }catch(error){
          // E-g-7a: a throw past redeemWithRaceWindow is an unexpected host-level failure —
          // read structurally what the rejection carries, never by text.
          const failure=rpcFailure(error)
          recordRedemptionOutcome(sessionID,{kind:"refused",code:"SERVICE_UNAVAILABLE",
            message:failure.message.length>0?failure.message:"сервис Writhelm недоступен"})
          note("warn","planner session redemption refused",
            {session:sessionID,code:"SERVICE_UNAVAILABLE",error:failure.message.slice(0,200)})
        }
      }
    }catch(error){
      note("warn","planner session redemption watch ended",
        {error:String((error as {message?:unknown})?.message??error).slice(0,200)})
    }
  })()
  /** Task E2 first-open retention (E-c, owner decision B 2026-12-16): the app's serve learns a
   * project the moment a window opens it — the open calls location.get, which creates the
   * project and emits project.updated before any session exists (measured on a scratch 2.4.2
   * serve; a repeated location.get of an existing directory stays silent). Watching that
   * stream lets this boundary retain an EMPTY unregistered project before its first chat
   * starts, which is exactly what makes that chat a planner from its first message: the
   * serve's redemption pre-check reads the project status at session.created. A non-empty
   * project is never touched here — its registration is the offer's explicit consent, shown
   * per first session by the window that owns the chat (rule B). The baseline this process
   * observes at subscribe time plus the event age bound keep a restarted main boundary from
   * re-reading the durable stream as fresh openings — the serve's own boot project is
   * baseline by construction. Availability is the same honest gate as register; failures are
   * logged once per project and never retried by this watch. */
  const seenProjects=new Map<string,number>()
  void (async()=>{
    try{
      const baseline=new Set<string>()
      try{
        for(const project of await getClient().project.list())
          if(project&&typeof project.id==="string")baseline.add(project.id)
      }catch{/* an unreadable baseline never retains anything: no silent init on uncertain ground */}
      for await (const event of getClient().event.subscribe<"project.updated">({types:["project.updated"]})){
        if(event.type!=="project.updated")continue
        const projectID=event.data.id,canonical=event.data.canonical
        if(typeof projectID!=="string"||typeof canonical!=="string"||!path.isAbsolute(canonical))continue
        // A restarted main boundary re-reads a durable stream: never treat a project older
        // than this process could have watched being opened as a fresh opening.
        if(typeof event.created==="number"&&Date.now()-event.created>120000)continue
        if(baseline.has(projectID)||seenProjects.has(projectID))continue
        seenProjects.set(projectID,Date.now())
        while(seenProjects.size>1024){
          const oldest=seenProjects.keys().next().value
          if(oldest===undefined)break
          seenProjects.delete(oldest)
        }
        if(automaticRoot===undefined||serveDiscovery()===undefined)continue
        // The watch's business is only EMPTY projects, so the emptiness of the event's canonical
        // directory — the same git-discovery canonical the service resolves (measured: the
        // serve's location.get resolves subdirectories to the repository root exactly like the
        // service's registration) — is checked on the local filesystem BEFORE any service hop.
        // A non-empty project never asks the service anything from this watch: its registration
        // is the offer's explicit consent, and the projects a busy installation opens must not
        // pay a service round trip each.
        let empty=false
        try{empty=(await fs.readdir(canonical)).length===0}catch{continue}
        if(!empty)continue
        // One event's failure never ends the watch: the next project opens fresh. The project
        // hop names only a directory; no serve credential is involved or crosses here.
        try{
          const status=closedObject(await projectRpc("projectStatus",canonical),
            ["kind","registered","directory","projectId"])
          requireThat(status.kind==="project-status"&&typeof status.registered==="boolean"&&
            typeof status.directory==="string"&&path.isAbsolute(status.directory)&&
            (status.registered?typeof status.projectId==="string":status.projectId===null),"UNAVAILABLE")
          if(status.registered===true)continue
          // E2: only an EMPTY canonical directory — the one registration would actually cover —
          // is retained silently, re-checked against the service's own resolution. An unreadable
          // canonical directory stays untouched, exactly like the window-driven projectOpen:
          // never a silent init on uncertain ground.
          let canonicalEmpty=false
          try{canonicalEmpty=(await fs.readdir(status.directory)).length===0}catch{continue}
          if(!canonicalEmpty)continue
          const init=closedObject(await projectRpc("projectInit",status.directory),["kind","projectId","directory"])
          requireThat(init.kind==="project-registered"&&typeof init.projectId==="string"&&init.projectId.length>0&&
            typeof init.directory==="string"&&path.isAbsolute(init.directory),"UNAVAILABLE")
          note("debug","planner project retained before its first session",
            {project:projectID,directory:init.directory})
        }catch(error){
          note("warn","planner project retention refused",
            {project:projectID,error:String((error as {message?:unknown})?.message??error).slice(0,200)})
        }
      }
    }catch(error){
      note("warn","planner project watch ended",
        {error:String((error as {message?:unknown})?.message??error).slice(0,200)})
    }
  })()
  const drafts=async(input:Input<"open">,caller:Parameters<Controller["dispatch"]>[2],writing=false)=>{
    await verify(input.session,caller.window);requireThat(automatic&&automaticRoot,"UNCONFIGURED")
    const client=await automatic.get(input.session,caller.window)
    const items=await client.controller.authorizeDraft(input,caller,writing)
    const custody=new LinuxNativeCustody(path.join(automaticRoot,"review-drafts"),await projects(input.session))
    await custody.initialize()
    return {store:new ReviewDraftStore(custody),items,scope:{storeId:client.storeId,projectId:client.projectId,
      controllerId:client.controllerId,sessionID:input.session.id,requestId:input.requestId,
      requestDigest:input.requestDigest,packetDigest:input.packetDigest}}
  }
  provideBridge(ReviewDrafts,{
    load:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(DraftInputs.load)(i)
      const d=await drafts(i,c)
      return reply("OK",{pageJSON:contextJSON(await d.store.load(d.scope,d.items))})
    }),
    save:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(DraftInputs.save)(i)
      // Native draft gate receives only its exact read selector, not write-only IPC fields.
      const d=await drafts({session:i.session,requestId:i.requestId,requestDigest:i.requestDigest,packetDigest:i.packetDigest},c,true)
      return reply("OK",{pageJSON:contextJSON(await d.store.save(d.scope,i.expectedDigest,{comments:i.comments,reason:i.reason},d.items))})
    }),
  })
  const orderView=async(session:Session,caller:Parameters<Controller["dispatch"]>[2])=>{
    await verify(session,caller.window);requireThat(automatic&&automaticRoot,"UNCONFIGURED")
    const client=await automatic.get(session,caller.window)
    const custody=new LinuxNativeCustody(path.join(automaticRoot,"owner-orders"),await projects(session))
    await custody.initialize()
    const order=new NativeOwnerOrder(custody,{storeId:client.storeId,projectId:client.projectId,controllerId:client.controllerId,sessionID:session.id})
    const pending=await order.pending()
    const records:string[]=[]
    if(pending)for(const task of pending.selection.tasks){
      const ref=exactJSON(task.taskJSON,()=>{throw new Fault("INTEGRITY")})
      const result=await client.controller.dispatch("workOpen",{session,family:"task-revisions",
        keyJSON:contextJSON(ref.key),digest:ref.digest,generation:""},caller)
      if(!result.ok){
        // Controller BUSY or transient read unavailability is an availability hold, never proof
        // that the owner-facing proposal changed. Only other refusal codes imply stale references.
        if(result.code==="BUSY"||result.code==="UNAVAILABLE")throw new Fault("UNAVAILABLE")
        throw new Fault("STALE_VIEW")
      }
      requireThat(!!result.bundleJSON,"STALE_VIEW")
      records.push(result.bundleJSON)
    }
    return {order,pending,records,client}
  }
  const ownerModelSelectionStore=async(session:Session,client:{storeId:string;projectId:string;controllerId:string})=>{
    const custody=new LinuxNativeCustody(path.join(automaticRoot!,"owner-model-selection"),await projects(session))
    await custody.initialize()
    return new NativeOwnerModelSelection(custody,{storeId:client.storeId,projectId:client.projectId,
      controllerId:client.controllerId,sessionID:session.id})
  }
  const ownerModelCommandStore=async(session:Session)=>{
    const custody=new LinuxNativeCustody(path.join(automaticRoot!,"owner-model-commands"),await projects(session))
    await custody.initialize()
    return custody
  }
  const modelHoldReply=(e:OwnerModelHold)=>reply(e.stale?"STALE_VIEW":"DOMAIN_REJECTED",
    e.stale?{}:{resultJSON:contextJSON({reasonCode:e.code,message:e.message,...(e.detailCode?{detailCode:e.detailCode}:{})})})
  /** P72 control refusals map onto the existing closed code set: a serve INVALID_TRANSITION
   * means the rendered task state is no longer current, which is exactly STALE_VIEW; unknown
   * or transient serve codes stay UNAVAILABLE and never claim a wrong reason. */
  const controlFailureCode=(code:unknown):Code=>{
    if(code==="FORBIDDEN")return "FORBIDDEN"
    if(code==="INVALID_INPUT")return "INVALID_INPUT"
    if(code==="STALE_SESSION"||code==="STALE_VIEW"||code==="EXPIRED_VIEW"||code==="INVALID_TRANSITION")return "STALE_VIEW"
    return "UNAVAILABLE"
  }
  const orderViewTails=new Map<string,Promise<unknown>>()
  provideBridge(OwnerOrderPresentation,{
    view:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.view)(i)
      await verify(i.session,c.window);requireThat(automatic,"UNCONFIGURED")
      if(!await automatic.ifEnrolled(i.session,c.window))return reply("OK",{pageJSON:""})
      // Both gui.ts auto-open and the panel timer poll owner-order.view. Serialize per session so
      // overlapping poll bursts do not collide at the service's single-flight read lanes. Each queued
      // turn runs orderView afresh (its own verify, fresh custody and task reads); nothing is shared.
      const key=i.session.key
      const prev=orderViewTails.get(key)??Promise.resolve()
      const run=prev.catch(()=>{}).then(async()=>{
        const view=await orderView(i.session,c)
        if(!view.pending)return ""
        // Model enrichment is read-only and strictly optional: environments without native model
        // inventory still render the exact owner-order view.
        let modelState:unknown
        try{
          const selectionStore=await ownerModelSelectionStore(i.session,view.client)
          let modelContext:Promise<{origin:string;token:string}>|undefined
          modelState=await buildOwnerModelPanelState({
            native:getClient(),selectionStore,workRoot:i.session.directory,sessionID:i.session.id,
            projectId:view.client.projectId,
            contextProvider:()=>modelContext??=(async()=>{
              const info=await automatic!.ownerModelContext(i.session,c.window)
              return {origin:info.origin,token:info.token}
            })(),
          },view.order,view.pending,view.records)
        }catch{modelState=undefined}
        return contextJSON({...view.pending,records:view.records,...(modelState!==undefined?{modelState}:{})})
      })
      const tail=run.then(()=>{},()=>{})
      orderViewTails.set(key,tail)
      try{return reply("OK",{pageJSON:await run})}
      finally{if(orderViewTails.get(key)===tail)orderViewTails.delete(key)}
    }),
    selectModel:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.selectModel)(i)
      await verify(i.session,c.window);requireThat(automatic,"UNCONFIGURED")
      try{
        const client=await automatic.get(i.session,c.window)
        const selectionStore=await ownerModelSelectionStore(i.session,client)
        const orderCustody=new LinuxNativeCustody(path.join(automaticRoot!,"owner-orders"),await projects(i.session))
        await orderCustody.initialize()
        const order=new NativeOwnerOrder(orderCustody,
          {storeId:client.storeId,projectId:client.projectId,controllerId:client.controllerId,sessionID:i.session.id})
        const pending=await order.pending()
        await selectOwnerModelPreference({native:getClient(),selectionStore,workRoot:i.session.directory,sessionID:i.session.id},
          pending,{proposalDigest:i.proposalDigest,expectedModelDigest:i.expectedModelDigest,scope:i.scope,
            ...(i.taskId!==undefined?{taskId:i.taskId}:{}),model:i.model,...(i.requireVision!==undefined?{requireVision:i.requireVision}:{})})
        return reply()
      }catch(e){
        if(e instanceof OwnerModelHold)return modelHoldReply(e)
        if(e instanceof Fault)throw e
        throw new Fault("UNAVAILABLE")
      }
    }),
    select:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.select)(i)
      // Fresh exact reads on selection as well as rendering: an inaccessible task never becomes
      // launch-authorized through an old native view. The server separately rechecks plan currency.
      const view=await orderView(i.session,c),pending=view.pending
      requireThat(pending&&pending.selection.proposalId===i.proposalId&&pending.proposalDigest===i.proposalDigest&&
        (pending.expectedDecision??"")===i.expectedDecision,"STALE_VIEW")
      const modelStore=await ownerModelSelectionStore(i.session,view.client)
      let result:{decisionDigest:string}
      let derived:Extract<Awaited<ReturnType<typeof applyOwnerModelPreference>>,{mode:"derived"}>|undefined
      let modelUsed=false
      try{
        // Only owner-saved model preferences engage model derivation. Chats that never touched
        // model selectors keep the exact historical owner-order select path with zero new writes.
        if(await modelStore.read()===undefined){
          result=await view.order.select(i.proposalId,i.proposalDigest,i.expectedDecision||null)
        }else{
          modelUsed=true
          let info:Awaited<ReturnType<NonNullable<typeof automatic>["ownerModelContext"]>>
          try{info=await automatic!.ownerModelContext(i.session,c.window)}
          catch{throw new OwnerModelHold("MODEL_RUNTIME_UNAVAILABLE")}
          const modelPorts:OwnerModelPorts={
            native:getClient(),selectionStore:modelStore,commandStore:await ownerModelCommandStore(i.session),
            storeId:view.client.storeId,projectId:view.client.projectId,controllerId:view.client.controllerId,
            sessionID:i.session.id,workRoot:i.session.directory,origin:info.origin,token:info.token,
            deploymentRoot:info.deploymentRoot,service:info.service,forbidden:info.forbidden,
          }
          const plan=await applyOwnerModelPreference(modelPorts,view.order,pending,view.records,c.signal)
          if(plan.mode==="direct")result=await view.order.select(i.proposalId,i.proposalDigest,i.expectedDecision||null)
          else{
            result=await view.order.select(plan.proposalId,plan.proposalDigest,plan.expectedDecision)
            derived=plan
          }
        }
      }catch(e){
        if(e instanceof OwnerModelHold)return modelHoldReply(e)
        if(e instanceof OwnerOrderHold&&(e.code==="OWNER_ORDER_PROPOSAL_CHANGED"||e.code==="OWNER_ORDER_SELECTION_STALE"||e.code==="OWNER_ORDER_PLAN_CHANGED"))
          throw new Fault("STALE_VIEW")
        throw e
      }
      if(derived)try{
        const next=derived
        await modelStore.updatePreference(current=>({global:current?.global??next.global,tasks:next.taskPreferences}))
      }catch{/* derived task profiles already match the applied choice */}
      if(modelUsed)try{await modelStore.markApplied(result.decisionDigest)}catch{/* owner-order decision is already durable */}
      return reply()
    }),
    /** P71 owner service-launch request: the only window-reachable way to ask the service to
     * start the already-selected plan. The window pins the exact rendered proposal; this
     * boundary re-reads the fresh order view with select's discipline (an inaccessible task
     * never becomes launch-authorized through an old view), requires the recorded owner
     * decision to already cover that exact proposal, then hands one bounded wake to the
     * serve-side owner-order RPC — the same native-authenticated service path the TUI uses.
     * It is a nudge, never authority: the serve re-validates session/binding and its own
     * launch admission (preparations, dispatch activation, frontier capacity) before any
     * worker starts, and a refusal changes nothing. No model tool exposes this path. */
    launch:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.launch)(i)
      await verify(i.session,c.window);requireThat(automatic,"UNCONFIGURED")
      requireThat(await automatic.ifEnrolled(i.session,c.window),"FORBIDDEN")
      const view=await orderView(i.session,c),pending=view.pending
      requireThat(pending&&pending.selection.proposalId===i.proposalId&&pending.proposalDigest===i.proposalDigest,"STALE_VIEW")
      requireThat(pending.selected===true,"STALE_VIEW")
      const result=closedObject(await getClient().rpc(OwnerOrderRpc).wake({sessionID:i.session.id},
        {location:{directory:i.session.directory},signal:AbortSignal.timeout(30000)}),["ok","code"])
      if(result.ok!==true){
        const code=result.code==="FORBIDDEN"?"FORBIDDEN":result.code==="INVALID_INPUT"?"INVALID_INPUT":
          result.code==="STALE_SESSION"||result.code==="STALE_VIEW"||result.code==="EXPIRED_VIEW"?"STALE_VIEW":"UNAVAILABLE"
        return reply(code)
      }
      return reply()
    }),
    /** P72 implementation status: the window's read-only poll of the same serve-side owner-order
     * RPC. No authority crosses — the projection is counts, identities and event times the
     * service already recorded, and an unenrolled chat degrades to an empty status exactly like
     * the read-only requested projection. */
    status:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.status)(i)
      await verify(i.session,c.window);requireThat(automatic,"UNCONFIGURED")
      if(!await automatic.ifEnrolled(i.session,c.window))return reply("OK",{resultJSON:""})
      const result=closedObject(await getClient().rpc(OwnerOrderRpc).status({sessionID:i.session.id},
        {location:{directory:i.session.directory},signal:AbortSignal.timeout(30000)}),["ok","code","statusJSON"])
      if(result.ok!==true||typeof result.statusJSON!=="string"){
        const code=result.code==="FORBIDDEN"?"FORBIDDEN":result.code==="INVALID_INPUT"?"INVALID_INPUT":
          result.code==="STALE_SESSION"||result.code==="STALE_VIEW"||result.code==="EXPIRED_VIEW"?"STALE_VIEW":"UNAVAILABLE"
        return reply(code)
      }
      return reply("OK",{resultJSON:result.statusJSON})
    }),
    /** P72 dispatch hold/release and assignment control share the launch discipline: the window
     * pins only its rendered decision digest (and, for control, the task); this boundary
     * verifies enrollment, and the serve-side owner-order RPC re-validates the binding, the CAS
     * and — for control — the canonical prior-state machine before anything is issued. A
     * refusal never changes the recorded order, the hold state or any assignment. */
    hold:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.hold)(i)
      await verify(i.session,c.window);requireThat(automatic,"UNCONFIGURED")
      requireThat(await automatic.ifEnrolled(i.session,c.window),"FORBIDDEN")
      const result=closedObject(await getClient().rpc(OwnerOrderRpc).hold({sessionID:i.session.id,expectedDecision:i.expectedDecision},
        {location:{directory:i.session.directory},signal:AbortSignal.timeout(30000)}),["ok","code"])
      if(result.ok!==true)return reply(controlFailureCode(result.code))
      return reply()
    }),
    release:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.release)(i)
      await verify(i.session,c.window);requireThat(automatic,"UNCONFIGURED")
      requireThat(await automatic.ifEnrolled(i.session,c.window),"FORBIDDEN")
      const result=closedObject(await getClient().rpc(OwnerOrderRpc).release({sessionID:i.session.id,expectedDecision:i.expectedDecision},
        {location:{directory:i.session.directory},signal:AbortSignal.timeout(30000)}),["ok","code"])
      if(result.ok!==true)return reply(controlFailureCode(result.code))
      return reply()
    }),
    control:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.control)(i)
      await verify(i.session,c.window);requireThat(automatic,"UNCONFIGURED")
      requireThat(await automatic.ifEnrolled(i.session,c.window),"FORBIDDEN")
      const result=closedObject(await getClient().rpc(OwnerOrderRpc).control({sessionID:i.session.id,
        expectedDecision:i.expectedDecision,taskId:i.taskId,transition:i.transition},
        {location:{directory:i.session.directory},signal:AbortSignal.timeout(30000)}),["ok","code"])
      if(result.ok!==true)return reply(controlFailureCode(result.code))
      return reply()
    }),
    requested:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.view)(i)
      await verify(i.session,c.window);requireThat(automatic,"UNCONFIGURED")
      if(!await automatic.ifEnrolled(i.session,c.window))return reply("OK",{pageJSON:""})
      const pending=await (await orderOpen(i.session)).pending(i.session.id)
      return reply("OK",{pageJSON:pending?contextJSON(pending):""})
    }),
    shown:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderOpenShown)(i)
      await verify(i.session,c.window);requireThat(automatic,"UNCONFIGURED")
      requireThat(await automatic.ifEnrolled(i.session,c.window),"FORBIDDEN")
      await (await orderOpen(i.session)).acknowledge(i.session.id,i.token)
      return reply()
    }),
  })
  const dispatch=async<K extends keyof typeof Inputs>(name:K,input:Input<K>,caller:Parameters<Controller["dispatch"]>[2])=>safe(async()=>{
    await verify(input.session,caller.window)
    const target=automatic?(await automatic.get(input.session,caller.window)).controller:controller
    if(!automatic)await ensure(input.session)
    const result=await target.dispatch(name,input,caller)
    // H1-PLANNER-RESOLUTION-CONTINUATION-001: target.dispatch returned, so Controller.dispatch's
    // finally already released its reservation. decisionSettled only starts a background wake and
    // is never awaited: the panel reply and every later command never wait on native input I/O.
    if(continuation&&(name==="answer"||name==="reconcile"))
      continuation.decisionSettled(input.session,name==="answer"?(input as Input<"answer">).choice:undefined,result)
    if(name==="open"&&result.ok&&automatic){
      const client=await automatic.get(input.session,caller.window),i=input as Input<"open">
      const raw=await (await display(i.session)).sourceLanguage({storeId:client.storeId,projectId:client.projectId,
        sessionID:i.session.id,requestId:i.requestId,requestDigest:i.requestDigest,packetDigest:i.packetDigest})
      return {...result,pageJSON:raw??""}
    }
    return result
  })
  provideBridge(ApprovalPresentation,{
    requested:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PresentationRequest)(i);await verify(i.session,c.window)
      requireThat(automatic,"UNCONFIGURED")
      const journal=await delivery(i.session)
      const client=await (await journal.hasSelection(i.session.id)?
        automatic.get(i.session,c.window):automatic.ifEnrolled(i.session,c.window))
      if(!client)return reply("OK",{pageJSON:""}) // No request and enrollment not complete: no owner action.
      if(i.language)await (await display(i.session)).rememberInterface(client.storeId,client.projectId,i.session.id,i.language)
      const ref=await journal.selected(i.session.id,client.projectId)
      if(ref&&!await journal.shown(i.session.id,ref)&&i.language){
        const bundle=await client.controller.authorizeDisplay({session:i.session,requestId:ref.requestId,
          requestDigest:ref.requestDigest,packetDigest:ref.packetDigest},c)
        if(!bundle.actionable&&!bundle.resolution)return reply("INCOMPLETE",{pageJSON:JSON.stringify({
          kind:"approval-preparation-error",requestId:ref.requestId,reference:ref,blockers:bundle.blockers??[]})})
        const source=await (await display(i.session)).sourceLanguage({storeId:client.storeId,projectId:client.projectId,
          sessionID:i.session.id,requestId:ref.requestId,requestDigest:ref.requestDigest,packetDigest:ref.packetDigest})
        try{selectReviewDisplay(bundle.request.payload.packet,i.language,source?JSON.parse(source).language:undefined)}
        catch(error){if(error instanceof ReviewDisplayPending)return reply("INCOMPLETE",{pageJSON:JSON.stringify({
          kind:"approval-preparation-error",requestId:ref.requestId,reference:ref,blockers:["DISPLAY_PREPARATION_REQUIRED"]})});throw error}
      }
      return reply("OK",{pageJSON:ref&&!await journal.shown(i.session.id,ref)?JSON.stringify(ref):""})
    }),
    shown:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PresentationShown)(i);await verify(i.session,c.window)
      requireThat(automatic,"UNCONFIGURED")
      const client=await automatic.get(i.session,c.window),journal=await delivery(i.session)
      const bundle=await client.controller.authorizeDisplay({session:i.session,requestId:i.requestId,
        requestDigest:i.requestDigest,packetDigest:i.packetDigest},c)
      requireThat(bundle.actionable===true||!!bundle.resolution,"INCOMPLETE")
      const source=await (await display(i.session)).sourceLanguage({storeId:client.storeId,projectId:client.projectId,
        sessionID:i.session.id,requestId:i.requestId,requestDigest:i.requestDigest,packetDigest:i.packetDigest})
      selectReviewDisplay(bundle.request.payload.packet,i.language,source?JSON.parse(source).language:undefined)
      await journal.acknowledge(i.session.id,{project:client.projectId,requestId:i.requestId,requestDigest:i.requestDigest,packetDigest:i.packetDigest})
      return reply()
    }),
  })
  provideBridge(Review, {
    status: (i, c) => dispatch("status",i,c),
    connect: (i, c) => safe(async () => {
      Schema.decodeUnknownSync(Inputs.connect)(i); await verify(i.session, c.window);requireThat(!automatic,"FORBIDDEN")
      const picked = await filePicker.openFile(c.window, { title: "Выберите защищённый файл профиля Writhelm (profile.json)", filters: [{ name: "Профиль Writhelm", extensions: ["json"] }] })
      if (picked.canceled) return reply("UNCONFIGURED")
      requireThat(path.basename(picked.filePaths[0]) === "profile.json", "PROTECTION_FAILED")
      const root = path.dirname(picked.filePaths[0]); await controller.attach(await openProtected(root, await projects(i.session)))
      saved.set({ root }); connected = true; return controller.dispatch("status", i, c)
    }),
    setup: (i, c) => safe(async () => {
      Schema.decodeUnknownSync(Inputs.setup)(i); await verify(i.session, c.window);requireThat(!automatic,"FORBIDDEN")
      const clientDir = await filePicker.openDirectory(c.window, "Папка для нового каталога подключения Writhelm (вне папок проектов)")
      if (clientDir.canceled) return reply("UNCONFIGURED")
      const storeDir = await filePicker.openDirectory(c.window, "Папка для нового хранилища Writhelm (не существующее хранилище)")
      if (storeDir.canceled) return reply("UNCONFIGURED")
      const root = path.join(clientDir.filePaths[0], "writhelm-client-" + randomUUID())
      const store = path.join(storeDir.filePaths[0], "writhelm-store-" + randomUUID())
      const forbidden = await projects(i.session)
      for (const project of forbidden) { const relative = path.relative(path.resolve(project), store); requireThat(relative !== "" && (relative.startsWith(".." + path.sep) || path.isAbsolute(relative)), "PROTECTION_FAILED") }
      const files = await openProtected(root, forbidden, true)
      let handedOff = false
      try {
        const profile = prepareSetup(i.origin, i.session, store)
        await files.write(profile); await files.writeAgent(profile)
        handedOff = true; await controller.attach(files) // attach owns disposal, including refusal
      } finally { if (!handedOff) await files.close() }
      saved.set({ root }); connected = true
      return controller.finishSetup(runner, false)
    }),
    pending: (i, c) => dispatch("pending", i, c), open: (i, c) => dispatch("open", i, c),
    answer: (i, c) => dispatch("answer", i, c),
    reconcile: (i, c) => automatic?dispatch("reconcile",i,c):controller.retry(i,c,runner),
    rotate: (i, c) => automatic?Promise.resolve(reply("FORBIDDEN")):dispatch("rotate", i, c),
    dismiss: (i, c) => dispatch("dismiss", i, c),
    workList: (i,c) => dispatch("workList",i,c),
    workOpen: (i,c) => dispatch("workOpen",i,c),
    workBody: (i,c) => dispatch("workBody",i,c),
  })
  /** E-g-6 (owner-approved 2026-12-18): the lifecycle surface's main-side authority. Only this
   * process may reach the installation's management CLI: the pinned executable path comes from
   * the installation's own environment manifest (WRITHELM_SERVICE_CLI — set by the installer,
   * never by a window), the argv is exactly one fixed flag out of the closed action set, the
   * spawn carries no shell, and every call is logged with its outcome — the mitigations the
   * approved design demands for this new trusted surface. The renderer only ever sends the
   * enum; it cannot name an executable, a path or an argument. */
  const serviceCli=env.serviceCli
  if(serviceCli!==undefined)requireThat(path.isAbsolute(serviceCli),"PROTECTION_FAILED")
  const serviceCliFlags:Readonly<Record<"status"|"stop"|"retry"|"recover",string>>={
    status:"--service-status",stop:"--stop-service",retry:"--retry-service",recover:"--recover-service"}
  interface ServiceCliOutcome{readonly ok:boolean;readonly stdout:string;readonly exit:string}
  const serviceCliCall=async(action:"status"|"stop"|"retry"|"recover"):Promise<ServiceCliOutcome>=>{
    requireThat(serviceCli!==undefined,"UNCONFIGURED")
    const started=Date.now()
    const outcome=await new Promise<ServiceCliOutcome>(resolve=>{
      let stdout="",settled=false
      const settle=(result:ServiceCliOutcome)=>{if(!settled){settled=true;clearTimeout(timer);resolve(result)}}
      let child:ReturnType<typeof spawn>
      try{child=spawn(serviceCli,[serviceCliFlags[action]],{
        stdio:["ignore","pipe","pipe"],env:{PATH:process.env.PATH??"/usr/bin:/bin"}})}
      catch{resolve({ok:false,stdout:"",exit:"spawn-error"});return}
      const timer=setTimeout(()=>{child.kill();settle({ok:false,stdout:"",exit:"timeout"})},
        action==="stop"?180000:60000)
      child.on("error",()=>settle({ok:false,stdout:"",exit:"spawn-error"}))
      child.stdout?.on("data",(chunk:Buffer)=>{
        if(stdout.length+chunk.length>4097){child.kill();settle({ok:false,stdout:"",exit:"overflow"});return}
        stdout+=chunk.toString("utf8")})
      child.stderr?.on("data",()=>{/* service-side diagnostics never surface across the boundary */})
      child.on("close",code=>settle({ok:code===0,stdout,exit:String(code??"signal")}))
    })
    // Every call is logged — the measurable audit trail of the trusted surface.
    console.info("[writhelm-service] action="+action+" exit="+outcome.exit+" ok="+outcome.ok+
      " ms="+(Date.now()-started))
    if(!outcome.ok)log?.write("warn","service-cli-call-failed",{action,exit:outcome.exit})
    return outcome
  }
  /** E-g-2 health over this app's own serve, with the same first-request retry budget the other
   * location-scoped RPC hops use. Health never carries credential material. */
  const serviceHealth=async(directory:string):Promise<{state:string;causeClass?:string}>=>{
    const deadline=Date.now()+30000
    for(;;){
      try{
        const result:unknown=await getClient().rpc(PlannerRegistration).health({},
          {location:{directory},signal:AbortSignal.timeout(30000)})
        requireThat(result!==null&&typeof result==="object"&&!Array.isArray(result),"UNAVAILABLE")
        const value=result as Record<string,unknown>
        requireThat(value.kind==="service-health"&&(value.state==="healthy"||value.state==="unhealthy"||value.state==="unknown"),"UNAVAILABLE")
        requireThat(value.causeClass===undefined||typeof value.causeClass==="string","UNAVAILABLE")
        return {state:value.state as string,causeClass:typeof value.causeClass==="string"?value.causeClass:undefined}
      }catch(error){
        if(Date.now()>=deadline||!isRpcUnavailable(error))
          return {state:"unknown",causeClass:"channel-unavailable"}
        await new Promise(resolve=>setTimeout(resolve,250))
      }
    }
  }
  provideBridge(PlannerServiceIpc,{
    status:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerServiceStatusInput)(i)
      requireThat(caller.ownsWindow(c.window),"FORBIDDEN")
      requireThat(path.isAbsolute(i.directory),"INVALID_INPUT")
      const health=await serviceHealth(i.directory)
      // One instance today (the installation's primary service); the shape keeps the id and
      // kind fields the dedicated-assignment model will grow, never a guessed second row.
      const instance:{id:string;kind:string;health:string;healthCause:string|null;cliConfigured:boolean;
        phase:string;stage:string|null;attempt:number|null;problem:string|null;resourcesPending:boolean|null}=
        {id:"primary",kind:"primary",health:health.state,healthCause:health.causeClass??null,
        cliConfigured:serviceCli!==undefined,phase:"unknown",stage:null,attempt:null,problem:null,resourcesPending:null}
      if(serviceCli!==undefined){
        const outcome=await serviceCliCall("status")
        if(outcome.ok){
          const parsed:unknown=JSON.parse(outcome.stdout)
          requireThat(parsed!==null&&typeof parsed==="object"&&!Array.isArray(parsed),"UNAVAILABLE")
          const value=parsed as Record<string,unknown>
          requireThat(value.formatVersion===1&&(value.phase==="IDLE"||value.phase==="STARTING"||
            value.phase==="READY"||value.phase==="FAILED"||value.phase==="STOPPING"||value.phase==="CLOSED")&&
            typeof value.stage==="string"&&typeof value.attempt==="number"&&
            (value.problem===null||typeof value.problem==="string")&&typeof value.resourcesPending==="boolean","UNAVAILABLE")
          instance.phase=value.phase;instance.stage=value.stage;instance.attempt=value.attempt
          instance.problem=typeof value.problem==="string"?value.problem:null
          instance.resourcesPending=value.resourcesPending
        }
        // A non-zero exit is the CLI's honest "no managed service" (or held management) answer:
        // the row stays with phase unknown and the health column still answers E-g-2's probe.
      }
      return reply("OK",{pageJSON:JSON.stringify({kind:"planner-service-status",instances:[instance]})})
    }),
    action:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerServiceActionInput)(i)
      requireThat(caller.ownsWindow(c.window),"FORBIDDEN")
      // The renderer sent exactly the enum; the fixed argv is this side's own decision.
      const outcome=await serviceCliCall(i.action)
      if(!outcome.ok)return reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"planner-service-action",
        action:i.action,applied:false,exit:outcome.exit})})
      let phase="unknown"
      if(i.action!=="stop"&&outcome.stdout.length>0){
        try{const parsed=JSON.parse(outcome.stdout);if(parsed&&typeof parsed.phase==="string")phase=parsed.phase}catch{/* a non-JSON success stays phase-unknown, never a guessed fact */}}
      return reply("OK",{pageJSON:JSON.stringify({kind:"planner-service-action",action:i.action,applied:true,phase})})
    }),
  })
  /** E-g-1: the ONE dispatch the composing entry provides over this core. Every former
   * per-contract call arrives here as a versioned envelope; the dispatch validates the
   * envelope, resolves the method row, decodes the payload with that row's schema and runs
   * the registered handler with the original caller. An unknown method or an undecodable
   * payload is an INVALID_INPUT reply, never a reject — the only rejects left on this
   * channel are bridge-level ones (main off/failed), which the gui-side wrapper already
   * retries and surfaces. */
  const call = (envelope: BridgeEnvelope, caller: Caller) => safe(async () => {
    Schema.decodeUnknownSync(BridgeEnvelope)(envelope)
    const input = BridgeMethods[envelope.method], handler = bridgeHandlers.get(envelope.method)
    requireThat(input !== undefined && handler !== undefined, "INVALID_INPUT")
    Schema.decodeUnknownSync(input)(envelope.payload)
    return await handler(envelope.payload, caller)
  })
  lifecycle.onWindowClose(window => {controller.closeWindow(window.id);automatic?.closeWindow(window.id)})
  const dispose = async() => {continuation?.close();await automatic?.close();await controller.close()}
  return { call, dispose }
}
