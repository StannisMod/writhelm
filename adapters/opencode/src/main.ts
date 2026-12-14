// SPDX-License-Identifier: AGPL-3.0-only
import { dialog } from "electron"
import { OpenCode } from "@opencode/client"
import path from "node:path"
import * as fs from "node:fs/promises"
import { randomUUID, createHash } from "node:crypto"
import { Schema } from "effect"
import type { Plugin } from "@opencode/plugin/gui"
import { Review, ReviewDrafts, DraftInputs, ApprovalPresentation, PresentationRequest, PresentationShown, OwnerOrderPresentation, OwnerOrderInputs, PlannerSession, PlannerSessionInputs, PlannerRegistrationIpc, PlannerRegistrationInput, NATIVE_SERVER_ID, Inputs, reply, Fault, requireThat, type Session, type Reply, type Input } from "./contracts.js"
import { Controller } from "./controller.js"
import { openProtected } from "./protected.js"
import { prepareSetup, PublicSetupRunner, type JavaRuntime } from "./helper.js"
import { AutomaticApprovalClients } from "./automatic-approval.js"
import { ApprovalDelivery } from "./approval-delivery.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { NativeOwnerOrder } from "./native-owner-order.js"
import { exactJSON } from "./strict-json.js"
import { contextJSON } from "./native-context-codec.js"
import { ReviewDraftStore } from "./review-drafts.js"
import { ReviewDisplayCustody } from "./review-display-custody.js"
import {selectReviewDisplay,ReviewDisplayPending} from "./review-display.js"
import {PlannerIncident,PlannerIncidentInput} from "./contracts.js"
import {PlannerIncidents} from "./planner-incidents.js"
import {exactLink} from "./link.js"
import {ImportPresentation,ImportInputs} from "./contracts.js"
import {ClientAdmission} from "./primary-rpc.js"
import {PlannerRegistration} from "./planner-registration.js"
import {closedObject} from "./native-runtime-client.js"
import {governedEnrollmentDirectories} from "./governed-directories.js"

export const main: Plugin.MainSetup = async ctx => {
  requireThat(ctx.app.platform === "desktop" && ["2.2.5","2.4.2"].includes(ctx.app.version), "UNAVAILABLE")
  const verify = async (s: Session, window: number) => {
    requireThat(ctx.windows.get(window) && (s.server === "sidecar" || s.server === NATIVE_SERVER_ID), "FORBIDDEN")
    if (s.server === NATIVE_SERVER_ID) {
      // Governed planner chats live on the installation's registered native serve, so their
      // identity resolves there, never through this process's own sidecar client: the serve
      // itself must host the session in the claimed directory, and an admitted chat must also
      // match its enrollment-custody binding (an ordinary chat on that serve carries no binding
      // and stays refused by the deeper binding checks in the approval clients).
      requireThat(automaticRoot, "UNCONFIGURED")
      const endpoint = await nativeServe()
      if (!endpoint) throw new Fault("UNCONFIGURED")
      const native = OpenCode.make({baseUrl:endpoint.url,
        headers:{Authorization:"Basic "+Buffer.from("opencode:"+endpoint.password).toString("base64")}})
      const actual = await native.session.get({ sessionID: s.id },
        {headers:{"x-opencode-directory":encodeURIComponent(s.directory)}})
      requireThat(actual.id === s.id && actual.location.directory === s.directory && s.key === `${s.server}\n${s.id}`, "STALE_VIEW")
      const binding = await nativeSessionBindingRecord(s.id)
      if (binding) requireThat(binding.directory === s.directory && binding.projectRoot === s.projectRoot, "STALE_VIEW")
      return
    }
    const actual = await ctx.client.session.get({ sessionID: s.id })
    requireThat(actual.id === s.id && actual.location.directory === s.directory && s.key === `${s.server}\n${s.id}`, "STALE_VIEW")
    const projects = await ctx.client.project.list()
    requireThat(projects.some(p => p.canonical === s.projectRoot || p.sandboxes.includes(s.projectRoot)), "FORBIDDEN")
  }
  const projects = async (s: Session) => [...new Set([s.directory, s.projectRoot, ...(await ctx.client.project.list()).flatMap(p => [p.canonical, ...p.sandboxes])])]
  const controller = new Controller({ verify })
  const automaticRoot=process.env.WRITHELM_PRIMARY_ROOT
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
  ctx.provide(PlannerIncident,{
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
        await new PlannerIncidents(custody).retain({storeId:client.storeId,projectId:client.projectId,
          controllerId:client.controllerId,sessionID:i.session.id},i.stage,i.code,i.reference??"")
        return reply()
      }catch(e){return reply(e instanceof Fault?e.code:"UNAVAILABLE",{
        pageJSON:JSON.stringify({kind:"incident-delivery-error",phase})})}
    },
  })
  const rawRuntime: unknown = ctx.options.javaRuntime
  let runtime: JavaRuntime | undefined
  if (rawRuntime !== undefined) {
    requireThat(rawRuntime !== null && typeof rawRuntime === "object" && !Array.isArray(rawRuntime))
    const value = rawRuntime as Record<string, unknown>
    requireThat(Object.keys(value).sort().join(",") === "classpath,executable" && typeof value.executable === "string" && Array.isArray(value.classpath) && value.classpath.length <= 32 && value.classpath.every(p => typeof p === "string"))
    runtime = { executable: value.executable, classpath: value.classpath }
  }
  const runner = new PublicSetupRunner(runtime)
  const saved = ctx.storage.store("profile-location", { schema: Schema.Struct({ root: Schema.String }), initial: { root: "" } })
  let connected = false
  const ensure = async (s: Session) => {
    if (!connected && saved.value.root) { await controller.attach(await openProtected(saved.value.root, await projects(s))); connected = true }
  }
  const safe = async (body: () => Promise<Reply>) => { try { return await body() } catch (e) { return reply(e instanceof Fault ? e.code : "UNAVAILABLE") } }
  const importOwner=async(session:Session,window:number)=>{
    requireThat(automatic,"UNCONFIGURED")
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
        admitted=closedObject(await ctx.client.rpc(ClientAdmission).admitController({sessionID:session.id},
          {location:{directory:session.directory},signal:AbortSignal.timeout(30000)}),
          ["kind","role","sessionID","projectId"])
        break
      }catch(error){
        if(Date.now()>=deadline||!String((error as {message?:unknown})?.message??"").includes("RPC is unavailable"))throw error
        await new Promise(resolve=>setTimeout(resolve,250))
      }
    }
    requireThat(admitted.kind==="governed-planning"&&admitted.role==="controller"&&
      admitted.sessionID===session.id&&admitted.projectId===bound.projectId,"UNAVAILABLE")
    return automatic.importer(session,window) // Recheck binding after the asynchronous native boundary.
  }
  ctx.provide(ImportPresentation,{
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
  /** Governed set actually enrolled with this installation's service: the directories of chats
   * that completed enrollment. Read-only custody evidence; a directory outside this set can never
   * be named as a creation target by any window input. Malformed/foreign records are skipped, not
   * merged: a shrunken set only refuses creation, it never redirects it. */
  const governedDirectories=async():Promise<Set<string>>=>{
    requireThat(automaticRoot,"UNCONFIGURED")
    return governedEnrollmentDirectories(automaticRoot)
  }
  /** The enrollment-custody binding for an exact session id, when one exists: the trusted record
   * of which directory and project that chat was created in. Admitted planner chats carry it;
   * ordinary chats never do. */
  const nativeSessionBindingRecord=async(sessionID:string):
      Promise<{sessionId:string;directory:string;projectRoot:string}|undefined>=>{
    requireThat(automaticRoot,"UNCONFIGURED")
    if(!/^ses_[A-Za-z0-9_-]{1,240}$/.test(sessionID))return undefined
    let raw:string
    try{raw=await fs.readFile(path.join(automaticRoot,"enrollment","approval-clients",
      createHash("sha256").update(sessionID).digest("hex"),"binding.json"),"utf8")}
    catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return undefined;throw error}
    const value=closedObject(exactJSON(raw,()=>{throw new Fault("INTEGRITY")}),
      ["formatVersion","storeId","projectId","sessionId","directory","projectRoot","controllerId"])
    requireThat(value.formatVersion?.value==="1"&&typeof value.sessionId==="string"&&
      value.sessionId===sessionID&&typeof value.directory==="string"&&path.isAbsolute(value.directory)&&
      typeof value.projectRoot==="string"&&path.isAbsolute(value.projectRoot),"STALE_VIEW")
    return {sessionId:value.sessionId as string,directory:value.directory as string,projectRoot:value.projectRoot as string}
  }
  /** The installation's registered native serve, read from the protected automatic bootstrap and
   * its registration file. Governed chats must be created THERE: the service's enrollment broker
   * observes sessions only on that serve, and the desktop app's own managed serve (a satellite,
   * where the automatic runtime correctly skips) can never host them. This surfaces the
   * installation's own endpoint for the app's server list and for the governed creation client;
   * a window input can never name a URL, credential or folder through this boundary. */
  const nativeServe=async():Promise<{url:string;password:string}|undefined>=>{
    requireThat(automaticRoot,"UNCONFIGURED")
    const governed=await governedDirectories()
    const bootstrap=new LinuxNativeCustody(path.join(automaticRoot,"bootstrap"),[...governed])
    await bootstrap.initialize()
    const raw=await bootstrap.read("automatic-bootstrap","current")
    if(raw===undefined)return undefined
    const cfg=closedObject(exactJSON(raw,()=>{throw new Fault("INTEGRITY")}),
      ["formatVersion","storeId","serviceOrigin","nativeOrigin","nativeRegistrationFile","enrollmentProof","clientPolicyFile","schemas"])
    requireThat(typeof cfg.nativeRegistrationFile==="string"&&path.isAbsolute(cfg.nativeRegistrationFile)&&
      typeof cfg.nativeOrigin==="string"&&cfg.nativeOrigin.length>0,"UNAVAILABLE")
    const registration=closedObject(exactJSON(await fs.readFile(cfg.nativeRegistrationFile,"utf8"),()=>{throw new Fault("INTEGRITY")}),
      ["id","version","url","pid","password"])
    requireThat(typeof registration.url==="string"&&registration.url===cfg.nativeOrigin&&
      typeof registration.password==="string"&&registration.password.length>0,"UNAVAILABLE")
    return {url:registration.url,password:registration.password}
  }
  /** The one governed creation path shared by every desktop entry (palette command, window
   * landing at open, ordinary-chat replacement). One original intent per invocation: the session
   * id is minted here and reused by every retry, so a lost reply is never a second native
   * effect; a new invocation is a new intent. The creation goes to the registered native serve
   * (location-routed), never to the desktop app's own satellite serve: only sessions the
   * service can observe can enroll. Location routing mirrors the SDK's own clients: plain
   * endpoints (session.get) scope through the x-opencode-directory header, the admission RPC
   * passes per-call location. */
  const createGoverned=async(target:string,window:number):Promise<{sessionID:string;directory:string}>=>{
    requireThat(ctx.windows.get(window),"FORBIDDEN")
    const endpoint=await nativeServe()
    if(!endpoint)throw new Fault("UNAVAILABLE")
    const native=OpenCode.make({baseUrl:endpoint.url,
      headers:{Authorization:"Basic "+Buffer.from("opencode:"+endpoint.password).toString("base64"),
        "x-opencode-directory":encodeURIComponent(target)}})
    const sessionID=`ses_${randomUUID().replaceAll("-","")}`
    const deadline=Date.now()+30000
    let admitted:ReturnType<typeof closedObject>
    for(;;){
      try{
        admitted=closedObject(await native.rpc(ClientAdmission).createController({sessionID},
          {location:{directory:target},signal:AbortSignal.timeout(30000)}),["kind","role","sessionID","projectId"])
        break
      }catch(error){
        // The native serve can serve the first location-scoped request before that location's
        // server plugin registered its admission RPC; retry the identical call until the
        // settled host registers it or the bounded deadline refuses.
        if(Date.now()>=deadline||!String((error as {message?:unknown})?.message??"").includes("RPC is unavailable"))throw error
        await new Promise(resolve=>setTimeout(resolve,250))
      }
    }
    requireThat(admitted.kind==="governed-planning"&&admitted.role==="controller"&&
      admitted.sessionID===sessionID&&typeof admitted.projectId==="string","UNAVAILABLE")
    // Plain client endpoints take no per-call location: the serve resolves the directory from
    // the client's x-opencode-directory header (without it the read lands in the serve's own
    // boot location and the governed session is not visible).
    const actual=await native.session.get({sessionID},
      {headers:{"x-opencode-directory":encodeURIComponent(target)}})
    requireThat(actual.id===sessionID&&actual.location.directory===target,"STALE_VIEW")
    return {sessionID,directory:target}
  }
  ctx.provide(PlannerSession,{
    nativeServer:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerSessionInputs.nativeServer)(i)
      requireThat(automatic&&automaticRoot,"UNCONFIGURED")
      requireThat(ctx.windows.get(c.window),"FORBIDDEN")
      const endpoint=await nativeServe()
      if(!endpoint)return reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"planner-server-unavailable",
        reason:"no-automatic-installation"})})
      return reply("OK",{pageJSON:contextJSON(endpoint)})
    }),
    create:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerSessionInputs.create)(i)
      requireThat(automatic&&automaticRoot,"UNCONFIGURED")
      requireThat(ctx.windows.get(c.window),"FORBIDDEN")
      const governed=await governedDirectories()
      // The window's preference (current chat/tab directories) only orders governed candidates;
      // it cannot introduce one. Without a preference exactly one governed project is required.
      const prefer=[...new Set(i.directories)].filter(directory=>governed.has(directory))
      const target=prefer[0]??(governed.size===1?[...governed][0]:undefined)
      if(!target)return reply("UNAVAILABLE",{pageJSON:JSON.stringify({kind:"planner-session-unavailable",
        governedCount:governed.size,reason:governed.size>1?"open-the-governed-project":"no-enrolled-governed-project"})})
      const created=await createGoverned(target,c.window)
      return reply("OK",{pageJSON:contextJSON(created)})
    }),
    landing:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerSessionInputs.landing)(i)
      await verify(i.session,c.window)
      requireThat(automatic&&automaticRoot,"UNCONFIGURED")
      // An admitted planner chat carries a custody binding for its exact session id: it is never
      // a landing target. A chat outside the enrolled governed set is ordinary user space.
      if(await nativeSessionBindingRecord(i.session.id)!==undefined)
        return reply("OK",{pageJSON:JSON.stringify({kind:"planner-session"})})
      const governed=await governedDirectories()
      if(!governed.has(i.session.directory))
        return reply("OK",{pageJSON:JSON.stringify({kind:"ordinary-session"})})
      // The user landed in an ordinary chat inside an enrolled governed project. The desktop
      // app's own new-session command cannot create planner chats, so the window is moved to
      // the planner chat of that exact project — the desktop equivalent of the TUI, where
      // every new session is the planner.
      const created=await createGoverned(i.session.directory,c.window)
      return reply("OK",{pageJSON:contextJSON({kind:"planner-landing",sessionID:created.sessionID,directory:created.directory})})
    }),
  })
  /** This app's own serve (the desktop sidecar) as the registration target: the endpoint the
   * windows use, with its Basic password read out of the authorization header the SDK documents
   * as already carrying it (ServerEndpoint.password is undefined for the app's own server). The
   * password never crosses to a window: the main process fills it into the registration RPC here,
   * and only the service's own re-read of the serve with these credentials can bind a planner. */
  const sidecarRegistrationServe=()=>{
    const endpoint=ctx.serverEndpoints.get("sidecar")
    if(!endpoint)return undefined
    let password=endpoint.password
    if(password===undefined){
      const authorization=endpoint.headers["authorization"]??endpoint.headers["Authorization"]
      if(typeof authorization==="string"){
        const basic=/^Basic +([A-Za-z0-9+/=]+)$/.exec(authorization)
        if(basic){
          const decoded=Buffer.from(basic[1],"base64").toString("utf8"),separator=decoded.indexOf(":")
          if(separator>=0)password=decoded.slice(separator+1)
        }
      }
    }
    return typeof password==="string"&&password.length>0?{url:endpoint.url,password}:undefined
  }
  ctx.provide(PlannerRegistrationIpc,{
    register:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(PlannerRegistrationInput)(i)
      requireThat(ctx.windows.get(c.window),"FORBIDDEN")
      const serve=sidecarRegistrationServe()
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
          registered=closedObject(await ctx.client.rpc(PlannerRegistration).register(
            {serve,session:{id:i.session.id,directory:i.session.directory}},
            {location:{directory:i.session.directory},signal:AbortSignal.timeout(30000)}),
            ["kind","sessionID","projectId","directory"])
          break
        }catch(error){
          if(Date.now()>=deadline||!String((error as {message?:unknown})?.message??"").includes("RPC is unavailable"))throw error
          await new Promise(resolve=>setTimeout(resolve,250))
        }
      }
      requireThat(registered.kind==="planner-registered"&&registered.sessionID===i.session.id&&
        typeof registered.projectId==="string"&&registered.projectId.length>0&&
        registered.directory===i.session.directory,"UNAVAILABLE")
      return reply("OK",{pageJSON:JSON.stringify({kind:"planner-registered",sessionID:registered.sessionID,
        projectId:registered.projectId,directory:registered.directory})})
    }),
  })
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
  ctx.provide(ReviewDrafts,{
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
      requireThat(result.ok&&result.bundleJSON,"STALE_VIEW")
      records.push(result.bundleJSON)
    }
    return {order,pending,records}
  }
  ctx.provide(OwnerOrderPresentation,{
    view:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.view)(i)
      await verify(i.session,c.window);requireThat(automatic,"UNCONFIGURED")
      if(!await automatic.ifEnrolled(i.session,c.window))return reply("OK",{pageJSON:""})
      const view=await orderView(i.session,c)
      return reply("OK",{pageJSON:view.pending?contextJSON({...view.pending,records:view.records}):""})
    }),
    select:(i,c)=>safe(async()=>{
      Schema.decodeUnknownSync(OwnerOrderInputs.select)(i)
      // Fresh exact reads on selection as well as rendering: an inaccessible task never becomes
      // launch-authorized through an old native view. The server separately rechecks plan currency.
      const view=await orderView(i.session,c),pending=view.pending
      requireThat(pending&&pending.selection.proposalId===i.proposalId&&pending.proposalDigest===i.proposalDigest&&
        (pending.expectedDecision??"")===i.expectedDecision,"STALE_VIEW")
      await view.order.select(i.proposalId,i.proposalDigest,i.expectedDecision||null)
      return reply()
    }),
  })
  const dispatch=async<K extends keyof typeof Inputs>(name:K,input:Input<K>,caller:Parameters<Controller["dispatch"]>[2])=>safe(async()=>{
    await verify(input.session,caller.window)
    const target=automatic?(await automatic.get(input.session,caller.window)).controller:controller
    if(!automatic)await ensure(input.session)
    const result=await target.dispatch(name,input,caller)
    if(name==="open"&&result.ok&&automatic){
      const client=await automatic.get(input.session,caller.window),i=input as Input<"open">
      const raw=await (await display(i.session)).sourceLanguage({storeId:client.storeId,projectId:client.projectId,
        sessionID:i.session.id,requestId:i.requestId,requestDigest:i.requestDigest,packetDigest:i.packetDigest})
      return {...result,pageJSON:raw??""}
    }
    return result
  })
  ctx.provide(ApprovalPresentation,{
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
  ctx.provide(Review, {
    status: (i, c) => dispatch("status",i,c),
    connect: (i, c) => safe(async () => {
      Schema.decodeUnknownSync(Inputs.connect)(i); await verify(i.session, c.window);requireThat(!automatic,"FORBIDDEN")
      const win = ctx.windows.get(c.window)!
      const picked = await dialog.showOpenDialog(win, { properties: ["openFile"], title: "Select protected Writhelm profile.json (never paste a key)", filters: [{ name: "Protected profile", extensions: ["json"] }] })
      if (picked.canceled) return reply("UNCONFIGURED")
      requireThat(path.basename(picked.filePaths[0]) === "profile.json", "PROTECTION_FAILED")
      const root = path.dirname(picked.filePaths[0]); await controller.attach(await openProtected(root, await projects(i.session)))
      saved.set({ root }); connected = true; return controller.dispatch("status", i, c)
    }),
    setup: (i, c) => safe(async () => {
      Schema.decodeUnknownSync(Inputs.setup)(i); await verify(i.session, c.window);requireThat(!automatic,"FORBIDDEN")
      const win = ctx.windows.get(c.window)!
      const clientDir = await dialog.showOpenDialog(win, { properties: ["openDirectory"], title: "Parent for NEW protected client directory outside projects" })
      if (clientDir.canceled) return reply("UNCONFIGURED")
      const storeDir = await dialog.showOpenDialog(win, { properties: ["openDirectory"], title: "Parent for NEW private Writhelm store (never an existing store)" })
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
  ctx.windows.on("close", window => {controller.closeWindow(window.id);automatic?.closeWindow(window.id)})
  return async() => {await automatic?.close();await controller.close()}
}
