// SPDX-License-Identifier: AGPL-3.0-only
import { Plugin } from "@opencode/plugin/tui"
import { Service } from "@opencode/client/service"
import { createHash } from "node:crypto"
import { PlannerRegistration, isRpcUnavailable } from "./planner-registration.js"
import type { TuiPresentation } from "./tui-presentation.js"

/** Native New session is normally a lazy draft. Persist the ordinary user session before routing
 * to it, then register it as the project's Writhelm planner through the serve-side registration
 * RPC (H1-PLANNER-REGISTRATION-001): the TUI names its own serve — discovered from the local
 * service registration that serve itself wrote — and the service control plane re-reads that
 * serve with the supplied credentials before any binding is written. This UI issues no grants,
 * sees no Writhelm secret beyond its own serve's endpoint and never claims that worker/execution
 * admission is ready. */
export function registerAutomaticClientUI(ctx:Plugin.Context,hold:(stage:string)=>Promise<void>|void){
  if(!["2.2.5","2.4.2"].includes(ctx.app.version))throw Error("Writhelm test-client UI version is not qualified")
  type Intent={sessionID:string;directory:string}
  // Ephemeral per-view pointer survives plugin reload only. Required original-effect state is
  // retained server-side by exact future chat ID; views never share a project-wide pending slot.
  let action:ReturnType<typeof ctx.storage.memory<{pending:null|Intent}>>|undefined
  let closed=false,held=false,pending:Promise<void>|undefined,lastStage="location"
  // OpenCode 2.4.2 can serve the first location-scoped request before the location's server
  // plugin registered its registration RPC (2.2.5 served it synchronously). Retry the identical
  // call — same chat ID, no second native effect — until the settled host registers it or the
  // bounded deadline refuses. Any other error stays a hard registration failure.
  const settledRegistration=async<T>(call:()=>Promise<T>):Promise<T>=>{
    const deadline=Date.now()+30000
    for(;;){
      try{return await call()}
      catch(error){
        if(Date.now()>=deadline||!isRpcUnavailable(error))throw error
        await new Promise(resolve=>setTimeout(resolve,250))
      }
    }
  }
  /** This TUI's own serve, from the local service registration the serve wrote (the XDG state
   * home service.json the CLI manages). The SDK's discovery probes the serve before returning it,
   * so a dead, foreign or unregistered serve is never named; a serve without Basic credentials
   * cannot be named to the service either — registration holds rather than guessing. */
  const ownServe=async()=>{
    lastStage="serve-credentials"
    const endpoint=await Service.discover({version:ctx.app.version})
    if(!endpoint||endpoint.auth?.type!=="basic"||typeof endpoint.auth.password!=="string"||
      endpoint.auth.password.length===0)throw Error("Writhelm own serve credentials are unavailable")
    return {url:endpoint.url,password:endpoint.auth.password}
  }
  const register=async(sessionID:string,location:{directory:string})=>{
    const serve=await ownServe()
    lastStage="planner-registration"
    const registered=await settledRegistration(()=>ctx.client.rpc(PlannerRegistration).register(
      {serve,session:{id:sessionID,directory:location.directory}},{location,signal:AbortSignal.timeout(30000)}))
    if(!registered||typeof registered!=="object"||
      Object.keys(registered).sort().join(",")!=="directory,kind,projectId,sessionID"||
      (registered as {kind?:unknown}).kind!=="planner-registered"||
      (registered as {sessionID?:unknown}).sessionID!==sessionID||
      typeof (registered as {projectId?:unknown}).projectId!=="string"||
      (registered as {directory?:unknown}).directory!==location.directory)
      throw Error("Current planner registration is unavailable")
  }
  const create=():Promise<void>=>{
    if(closed)return Promise.reject(Error("Writhelm UI is closed"))
    if(pending)return pending
    pending=(async()=>{
      const route=ctx.ui.router.current()
      const active=route.type==="session"?await ctx.client.session.get({sessionID:route.sessionID}):undefined
      const location=active?.location??ctx.location??ctx.data.location.default()
      if(!location||typeof location.directory!=="string")throw Error("Native location unavailable")
      lastStage="intent-store"
      const key="automatic-session-intent-v1-"+createHash("sha256").update(location.directory).digest("hex")
      const [legacy]=ctx.storage.store<{pending:null|Intent}>(key,{initial:{pending:null}})
      if(legacy.pending!==null)throw Error("Legacy pending creation requires exact-chat reconciliation; never claim it for a new view")
      action??=ctx.storage.memory<{pending:null|Intent}>("automatic-session-action-v2",{initial:{pending:null}})
      const [state,update]=action
      lastStage="location-sync"
      // Use the host's location-aware API, not a bare unscoped session.create request.
      await ctx.data.location.agent.sync(location)
      const intent=state.pending??{sessionID:`ses_${crypto.randomUUID().replaceAll("-","")}`,directory:location.directory}
      lastStage="intent-retention"
      if(state.pending===null)update(draft=>{
        if(draft.pending!==null)throw Error("Concurrent native creation is pending; reconcile the original intent")
        draft.pending=intent
      })
      if(!intent||intent.directory!==location.directory)throw Error("Pending native creation requires reconciliation in its original location")
      lastStage="own-session"
      // The creation goes to this TUI's own serve under the retained chat ID; only the service's
      // registration can bind the planner afterwards. An uncertain create reply is observed
      // through that exact ID, never repeated as a second native effect. The chat is born an
      // ORDINARY session with the user's own rights (goodwill, owner decision 3): no pre-start
      // deny set and no agent pin are passed — the planner surface is supplied per request by
      // the registration-bound runtime, and registration itself never mutates the chat's rights.
      let session:Awaited<ReturnType<typeof ctx.client.session.create>>|undefined
      try{session=await ctx.client.session.create({id:intent.sessionID,location})}
      catch(error){
        try{session=await ctx.client.session.get({sessionID:intent.sessionID})}
        catch{throw error}
      }
      if(!session||session.id!==intent.sessionID||session.location?.directory!==intent.directory)
        throw Error("Native session binding mismatch")
      if(closed)return
      await register(intent.sessionID,location)
      if(closed)return
      lastStage="intent-confirmation"
      update(draft=>{
        if(draft.pending?.sessionID!==intent.sessionID)throw Error("Native creation intent changed; refuse to clear another client's state")
        draft.pending=null
      })
      ctx.ui.router.navigate({type:"session",sessionID:session.id})
      lastStage="session-selected"
    })().finally(()=>{pending=undefined})
    return pending
  }
  const run=async()=>{
    try{await create()}
    catch{held=true;if(!closed)await hold(lastStage)}
  }
  ctx.keymap.layer(()=>({mode:"global",priority:100,commands:[{id:"session.new",title:"New session",group:"Session",
    bind:"<leader>n",palette:true,slash:{name:"new"},run:async()=>{
      // A service-connect witness can precede completion of initial UI registration. An ordinary
      // New session received then is a NEW intent, not a retry of initial creation.
      await initial
      if(!closed&&!held)await run()
    }}],bindings:["session.new"]}))
  const route=ctx.ui.router.current()
  const initial=route.type==="home"?run():(async()=>{
    if(route.type!=="session")return
    try{
      lastStage="restored-session"
      const session=await ctx.client.session.get({sessionID:route.sessionID})
      if(session.id!==route.sessionID||typeof session.location?.directory!=="string")throw Error("Restored native session mismatch")
      await register(session.id,session.location)
    }catch{held=true;if(!closed)await hold(lastStage)}
  })()
  return {create,initial,close(){closed=true}}
}

/** H1-TUI-PARITY-001 T2: the desktop-era hard hold (renderer destroy + process.exit(2),
 * "no unmanaged fallback") is gone — owner decision D1 (2026-12-21) softens the TUI to
 * the same persistent-choice model the desktop GUI lives in. The only hard refusal left
 * in this entry is the version gate; everything else settles honestly through the
 * composition's surfaces (the banner, its binds, the offer) or the host's own session
 * surfaces. O3 fail-closed (owner 2026-12-21): without the launcher-delivered
 * WRITHELM_PRIMARY_ROOT the entry contributes no surface at all — the creation flow and
 * its session.new override included, so the host's own New session stays the untouched
 * path — and no serve is even discovered — the gate runs before the composition is even
 * loaded. That composition loads lazily behind the version and WRITHELM_PRIMARY_ROOT
 * gates as defense-in-depth (the gates are unchanged and needed independently, owner
 * decision (10) 2026-12-21): its shared graph (presentation-core → contracts) no longer
 * runtime-imports @opencode/plugin/gui — contracts builds its Ipc tokens with a local
 * host-neutral factory equivalent to Ipc.define, keeping only a type-only GUI import,
 * so the composition graph now loads in a terminal host that withholds the GUI entry
 * (CLI 2.2.5 supplies plugins only non-gui effect/@opencode/plugin modules). If a host
 * refusal still occurs on the dynamic import, the catch below settles it as a soft
 * absent surface, never a plugin failure: the creation flow below is host-clean and
 * keeps running, and the hold falls back to this entry's stderr witness. */
export default Plugin.define({id:"writhelm-automatic-client-ui",async setup(ctx){
  if(!["2.2.5","2.4.2"].includes(ctx.app.version))throw Error("Writhelm test-client UI version is not qualified")
  if(process.env.WRITHELM_PRIMARY_ROOT===undefined)return()=>{}
  let presentation:TuiPresentation|undefined
  try{
    const{registerTuiPresentation}=await import("./tui-presentation.js")
    presentation=registerTuiPresentation(ctx)
  }catch(error){
    process.stderr.write("writhelm-automatic-client-ui: the presentation composition is unavailable in this host ("+
      String((error as {message?:unknown})?.message ?? error)+")\n")
  }
  const hold=async(stage:string)=>{
    if(presentation!==undefined){await presentation.softCreationFailure(stage);return}
    process.stderr.write("writhelm-automatic-client-ui: creation held at "+stage+
      " (the presentation composition is unavailable in this host)\n")
  }
  let closed=false,flow:ReturnType<typeof registerAutomaticClientUI>|undefined
  /** The creation flow keeps its pinned behavior statement-for-statement (retained
   * intent, exact-chat retry, its own serve discovery and registration —
   * tests/native-primary.test.ts). Only two things are composed around it: the hold
   * callback is the composition's soft presentation, and the session.new command the
   * flow registers is wrapped so an explicit retry stays possible after a failure — the
   * flow's internal held latch never resets (its queueing semantics are pinned), but
   * create() itself is idempotent through the retained intent, so the wrapper drives it
   * directly and presents failures through the same soft surface. */
  const wrappedContext:Plugin.Context={...ctx,keymap:{...ctx.keymap,
    layer:(factory:Parameters<Plugin.Context["keymap"]["layer"]>[0])=>ctx.keymap.layer(()=>{
      const built=factory()
      return {...built,commands:(built.commands??[]).map(command=>{
        if((command as {id?:unknown}).id!=="session.new")return command
        return {...command,run:async()=>{
          await flow?.initial.catch(()=>{})
          if(closed||flow===undefined)return
          try{await flow.create()}
          catch{await hold("session-create")}
        }}
      })}
    })}}
  flow=registerAutomaticClientUI(wrappedContext,hold)
  await flow.initial
  return async()=>{
    closed=true
    try{flow?.close()}catch{/* teardown is best-effort, like the base flow's close */}
    await presentation?.dispose()
  }
}})
