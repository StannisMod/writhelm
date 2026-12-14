// SPDX-License-Identifier: AGPL-3.0-only
import { Plugin } from "@opencode/plugin/tui"
import { Service } from "@opencode/client/service"
import { createHash } from "node:crypto"
import { PlannerRegistration } from "./planner-registration.js"
import { primaryPermissionRules, plannerAgentId } from "./primary-policy.js"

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
        const text=String((error as {message?:unknown})?.message??"")
        if(Date.now()>=deadline||!text.includes("RPC is unavailable"))throw error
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
      // through that exact ID, never repeated as a second native effect. The chat is born with
      // the same governed pre-start policy the server-side creation passes: the enrollment gate
      // refuses a session that started without it, and the agent pins the planner role (never
      // rights) so the control plane observes a genuine primary chat.
      let session:Awaited<ReturnType<typeof ctx.client.session.create>>|undefined
      try{session=await ctx.client.session.create({id:intent.sessionID,location,
        permissions:primaryPermissionRules,agent:plannerAgentId})}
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

export default Plugin.define({id:"writhelm-automatic-client-ui",async setup(ctx){
  const lifecycle=registerAutomaticClientUI(ctx,async stage=>{
    try{await ctx.renderer.idle();ctx.renderer.destroy()}finally{
      process.stderr.write(`Writhelm session initialization held (${stage}); no unmanaged fallback. Retained creation intent is preserved.\n`)
      process.exit(2)
    }
  })
  await lifecycle.initial
  return ()=>lifecycle.close()
}})
