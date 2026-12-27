// SPDX-License-Identifier: AGPL-3.0-only
import { Command, LinkHandler, Panel, Plugin, Store, type PanelTab } from "@opencode/plugin/gui"
import { Schema } from "effect"
import { createEffect, createSignal, onCleanup } from "solid-js"
import { Review, ReviewDrafts, ApprovalPresentation, OwnerOrderPresentation, PlannerRegistrationIpc, RegistrationState, type Session } from "./contracts.js"
import { ownerOrderPanel } from "./owner-order-panel.js"
import { nativePanel } from "./panel.js"
import { workPanel } from "./work-panel.js"
import { approvalReference, exactLink, ownsReviewReference, type ExactLink } from "./link.js"
import { main } from "./main.js"
import { bridgeMain } from "./bridge.js"
// The desktop app's main process runs the bundle's `main` export (its windows run the default
// export below). Without this re-export the whole main half — governed entry, import and approval
// IPC — silently never ran in any desktop: the window clients would wait forever.
export { main } from "./main.js"
import {PlannerIncident} from "./contracts.js"
import type {IncidentStage} from "./planner-incidents.js"
import {ImportPresentation} from "./contracts.js"
import {PlannerServiceIpc} from "./contracts.js"
import {importPanel} from "./import-panel.js"
import {servicePanel, connectionSettingsPanel} from "./service-panel.js"

/** E-g-3 (owner directive 2026-12-17, the toast-storm postmortem): one toast per error class
 * per process for the automatic surfaces. The storm measured on a booting serve came from
 * per-effect notify toasts firing in parallel; owner-action results (a clicked register, a
 * saved review, the offer's own buttons) always toast, while everything a background poll
 * discovers stays on the status surfaces and the renderer console. */
const toastedErrorClasses=new Set<string>()

export default Plugin.define({ main, stores:{
  reviewLink:Store.session(Schema.Struct({reference:Schema.String}),{reference:""}),
  incidents:Store.session(Schema.Struct({pending:Schema.Array(Schema.Struct({stage:Schema.String,code:Schema.String,
    reference:Schema.optional(Schema.String)}))}),{pending:[]})
},setup(ctx) {
  if (ctx.app.platform !== "desktop" || !["2.2.5","2.4.2"].includes(ctx.app.version)) return
  // E-g-1: every former per-contract ctx.main call crosses the single versioned bridge channel.
  const writhelmMain = bridgeMain(ctx)
  // E-g-3: every toast this plugin shows is logged to the renderer console — the show itself
  // is the measurable event for gates and live checks.
  const toast=(options:{title:string;description?:string;variant?:"default"|"success"|"error"|"loading";
    persistent?:boolean;duration?:number;
    actions?:ReadonlyArray<{label:string;run:()=>void}>})=>{
    console.info("[writhelm-toast]",options.variant??"default",options.title)
    return ctx.toast.show(options)
  }
  const toastOnce=(errorClass:string,options:Parameters<typeof toast>[0])=>{
    if(toastedErrorClasses.has(errorClass))return
    toastedErrorClasses.add(errorClass)
    return toast(options)
  }
  // E-g-3: bridge health. A bridge-level reject means the call never reached a handler (the
  // SDK channel is off or failed); the send wrapper already retried the identical call
  // bounded. The first failure shows ONE status toast and every background poll backs off to
  // one attempt per 30 seconds — the quiet status the directive demands; any settled answer,
  // ok or refused, recovers the cadence and dismisses the status toast.
  let bridgeDownSince=0,bridgeLastFailedAttempt=0
  let bridgeStatusToast:{dismiss():void}|undefined
  const bridgeBackoffMillis=30000
  const bridgeFailed=()=>{
    if(bridgeDownSince===0){
      bridgeDownSince=Date.now()
      bridgeStatusToast=toastOnce("bridge-down",{variant:"error",persistent:true,
        title:"Writhelm UI недоступен в этой версии приложения",
        description:"Фоновые проверки приостановлены на 30 секунд и возобновятся сами."})
    }
    bridgeLastFailedAttempt=Date.now()
  }
  const bridgeRecovered=()=>{
    if(bridgeDownSince===0)return
    bridgeDownSince=0
    bridgeStatusToast?.dismiss();bridgeStatusToast=undefined
    // A later, new outage is a new event and may show its one status toast again.
    toastedErrorClasses.delete("bridge-down")
  }
  const bridgeThrottled=()=>bridgeDownSince!==0&&Date.now()-bridgeLastFailedAttempt<bridgeBackoffMillis
  const [links, setLinks] = createSignal<Record<string, ExactLink>>({})
  const report=async(session:ReturnType<typeof ctx.sessions.current>,stage?:IncidentStage,code="UNAVAILABLE",reference?:string)=>{
    if(!session)return
    const saved=ctx.stores?.incidents(session)
    if(!saved)throw Error("incident retention unavailable")
    const pending=saved.value?.pending??[]
    if(stage&&!pending.some(p=>p.stage===stage&&p.code===code&&p.reference===reference)){
      if(pending.length>=64)throw Error("incident retention full")
      saved.set({pending:[...pending,{stage,code,...(reference?{reference}:{})}]})
    }
    let held=false
    for(const incident of saved.value?.pending??[]){
      const bound:Session={key:session.key,id:session.id,server:session.server.id,directory:session.directory,
        projectRoot:session.project?.worktree??session.directory}
      let result
      try{result=await writhelmMain(PlannerIncident).report({session:bound,stage:incident.stage as IncidentStage,code:incident.code,
        ...(incident.reference?{reference:incident.reference}:{})})}
      catch{held=true;continue}
      if(!result.ok){held=true;continue}
      saved.set({pending:(saved.value?.pending??[]).filter(p=>p.stage!==incident.stage||p.code!==incident.code||p.reference!==incident.reference)})
    }
    if(held)throw Error("incident delivery held")
  }
  // Notification failure must not change the original IPC result, especially a settled answer.
  // Read-only panel polls intentionally do NOT report incidents into the model inbox: a transient
  // STALE_VIEW/UNAVAILABLE read is a local UI state, never a model turn. Planner delivery incidents
  // below come only from approval delivery polls and explicit review fault callbacks.
  createEffect(()=>{
    const current=ctx.sessions.current();if(!current)return
    let closed=false,busy=false,opened=false
    const poll=async()=>{
      if(closed||busy||bridgeThrottled()||ctx.sessions.current()?.key!==current.key)return
      busy=true
      try{
        const result=await writhelmMain(ImportPresentation).view({session:{key:current.key,id:current.id,server:current.server.id,
          directory:current.directory,projectRoot:current.project?.worktree??current.directory}})
        bridgeRecovered()
        // An empty page is a settled empty view, never a transport failure — parsing it must
        // not fall into the outage catch and show the bridge status.
        if(closed||ctx.sessions.current()?.key!==current.key||!result.ok||!result.pageJSON)return
        const view=JSON.parse(result.pageJSON)
        if(!opened&&view.mode?.role==="awaiting-consent"){opened=true;ctx.layout.open(`${ctx.id}:import`,current)}
      }catch{bridgeFailed()/* E-g-3: a poll failure is never a toast; the bridge status covers the class */}
      finally{busy=false}
    }
    void poll();const timer=setInterval(()=>void poll(),3000)
    onCleanup(()=>{closed=true;clearInterval(timer)})
  })
  createEffect(()=>{
    const current=ctx.sessions.current();if(!current)return
    let closed=false,busy=false,last="",lastOpenToken=""
    const poll=async()=>{
      if(closed||busy||bridgeThrottled()||ctx.sessions.current()?.key!==current.key)return
      busy=true
      try{
        const session:Session={key:current.key,id:current.id,server:current.server.id,directory:current.directory,
          projectRoot:current.project?.worktree??current.directory}
        const result=await writhelmMain(OwnerOrderPresentation).view({session})
        bridgeRecovered()
        if(closed||ctx.sessions.current()?.key!==current.key)return
        // Explicit open requests for this chat's existing launch-order panel (planner tool call on
        // the owner's request), polled on the same effect without a second background timer. Shown
        // tokens are acknowledged so a manual close by the owner is never overridden by polls.
        try{
          const openRes=await writhelmMain(OwnerOrderPresentation).requested({session})
          if(!closed&&ctx.sessions.current()?.key===current.key&&openRes.ok&&openRes.pageJSON){
            const openView=JSON.parse(openRes.pageJSON)
            if(typeof openView?.token==="string"&&openView.token){
              if(openView.token!==lastOpenToken){lastOpenToken=openView.token;ctx.layout.open(`${ctx.id}:owner-order`,current)}
              await writhelmMain(OwnerOrderPresentation).shown({session,token:openView.token})
            }
          }
        }catch{/* local open-intent delivery hiccup: next poll retries, never an incident or toast */}
        if(!result.ok||!result.pageJSON)return
        const view=JSON.parse(result.pageJSON)
        if(!view.selected&&view.proposalDigest!==last){last=view.proposalDigest;ctx.layout.open(`${ctx.id}:owner-order`,current)}
      }catch{bridgeFailed()/* E-g-3: missing authority/host delivery stays a hold on the status surfaces, never a toast */}
      finally{busy=false}
    }
    void poll();const timer=setInterval(()=>void poll(),3000)
    onCleanup(()=>{closed=true;clearInterval(timer)})
  })
  // Only the routed chat may open its own panel. Persisted server intents are polled through the
  // native-main boundary, not scraped from model prose or delivered to a project-global "planner".
  createEffect(()=>{
    const session=ctx.sessions.current()
    if(!session)return
    let closed=false,busy=false,last=""
    const poll=async()=>{
      if(closed||busy||bridgeThrottled()||ctx.sessions.current()?.key!==session.key)return
      busy=true
      try{
        const bound:Session={key:session.key,id:session.id,server:session.server.id,directory:session.directory,
          projectRoot:session.project?.worktree??session.directory}
         const result=await writhelmMain(ApprovalPresentation).requested({session:bound,language:ctx.locale?.locale()||"ru"})
        bridgeRecovered()
        // E-g-3: background polls never toast. A held incident stays in the session outbox and
        // retries here; a refused preparation keeps its incident report and the renderer
        // console log — the surfaces the directive names, never a toast storm.
        try{await report(session)}catch{/* the outbox retries on the next poll */}
        if(closed||ctx.sessions.current()?.key!==session.key)return
        if(!result.ok){
          const diagnostic=result.pageJSON?JSON.parse(result.pageJSON):undefined
          const source=diagnostic?.reference?exactLink(approvalReference(diagnostic.reference)):undefined
          await report(session,"approval-poll",result.code,source?approvalReference(source):undefined)
          return
        }
        if(!result.pageJSON)return
        const ref=exactLink(approvalReference(JSON.parse(result.pageJSON)))
        if(!ref||approvalReference(ref)===last)return
        last=approvalReference(ref)
        setLinks(before=>({...before,[session.key]:ref}))
        ctx.layout.open(`${ctx.id}:review`,session)
      }catch{
        try{await report(session,"approval-render")}catch{/* Retained GUI outbox retries on the next poll. */}
        bridgeFailed()
      }
      finally{busy=false}
    }
    void poll()
    const timer=setInterval(()=>void poll(),1000)
    onCleanup(()=>{closed=true;clearInterval(timer)})
  })
  const tab: PanelTab = { id: "review", title: "Утверждение · Writhelm", closable: "compact", fallback: true,
    label:state=>{
      const label=document.createElement("span");label.textContent="Утверждение · Writhelm"
      label.style.cssText="display:block;width:100%;cursor:pointer"
      label.onclick=event=>{
        const session=state.session
        if(state.active){event.preventDefault();event.stopPropagation();ctx.layout.close(`${ctx.id}:review`,session)}
      }
      return label
    }}
  ctx.add(Panel, { id: "review", region: "side", wide: true, list: input => input.open.includes("review") ? [tab] : [], render: props => nativePanel((): Session => ({ key: props.session.key, id: props.session.id, server: props.session.server.id, directory: props.session.directory, projectRoot: props.session.project?.worktree ?? props.session.directory }), writhelmMain(Review), () => {
    // A session-scoped UI pointer restores only the exact previously loaded packet. The native
    // controller still reauthorizes its source and digests; this is neither a planner nor assent.
    return links()[props.session.key]??exactLink(ctx.stores?.reviewLink(props.session).value?.reference??"")
  },
    async(session,ref)=>{
      ctx.stores?.reviewLink(props.session).set({reference:approvalReference(ref)})
       const result=await writhelmMain(ApprovalPresentation).shown({session,requestId:ref.requestId,requestDigest:ref.requestDigest,packetDigest:ref.packetDigest,language:ctx.locale?.locale()||"ru"});if(!result.ok)throw Error("approval rendering acknowledgement held")
      },writhelmMain(ReviewDrafts),()=>ctx.locale?.locale()||"ru",async(session,ref,message)=>{
      const mounted=props.session
      if(mounted.key!==session.key||mounted.id!==session.id)return
      ctx.layout.close(`${ctx.id}:review`,mounted)
      if(links()[session.key]&&approvalReference(links()[session.key])===approvalReference(ref))
        setLinks(before=>Object.fromEntries(Object.entries(before).filter(([key])=>key!==session.key)))
      const stored=ctx.stores?.reviewLink(mounted)
      if(stored?.value?.reference===approvalReference(ref))stored.set({reference:""})
      toast({title:message,description:"Результат сохранён. Планировщик продолжит автоматически.",variant:"success"})
    },async(bound,code)=>{
      const mounted=props.session
      if(mounted.id!==bound.id||mounted.key!==bound.key)throw Error("incident session mismatch")
      await report(mounted,"review-operation",code)
    }) })
  ctx.add(Command, () => ({ id: "review", title: "Контракт · Writhelm", enabled: !!ctx.sessions.current(), run: () => { const s = ctx.sessions.current(); if (s) ctx.layout.toggle(`${ctx.id}:review`, s) } }))
  ctx.add(Panel,{id:"owner-order",region:"side",wide:true,
    list:input=>input.open.includes("owner-order")?[{id:"owner-order",title:"Порядок запуска Writhelm",closable:"compact",fallback:true}]:[],
    render:props=>ownerOrderPanel(()=>({key:props.session.key,id:props.session.id,server:props.session.server.id,
      directory:props.session.directory,projectRoot:props.session.project?.worktree??props.session.directory}),writhelmMain(OwnerOrderPresentation),async(bound)=>{
      const mounted=props.session
      if(mounted.key!==bound.key||mounted.id!==bound.id)return
      ctx.layout.close(`${ctx.id}:owner-order`,mounted)
      toast({title:"Порядок запуска выбран",description:"Выбор сохранён. Планировщик продолжит работу.",variant:"success"})
    })})
  const importTab:PanelTab={id:"import",title:"Импорт знаний · Writhelm",closable:"compact",fallback:true}
  ctx.add(Panel,{id:"import",region:"side",wide:true,
    list:input=>input.open.includes("import")?[importTab]:[],
    render:props=>importPanel(()=>({key:props.session.key,id:props.session.id,server:props.session.server.id,
      directory:props.session.directory,projectRoot:props.session.project?.worktree??props.session.directory}),writhelmMain(ImportPresentation))})
  ctx.add(Command,()=>({id:"import",title:"Импорт агентских знаний · Writhelm",enabled:!!ctx.sessions.current(),
    run:()=>{const session=ctx.sessions.current();if(session)ctx.layout.open(`${ctx.id}:import`,session)}}))
  ctx.add(Command,()=>({id:"owner-order",title:"Порядок запуска Writhelm",enabled:!!ctx.sessions.current(),
    run:()=>{const session=ctx.sessions.current();if(session)ctx.layout.open(`${ctx.id}:owner-order`,session)}}))
  // E-g-6 (owner-approved 2026-12-18): the lifecycle section — a settings-styled service panel
  // plus its command. One instance row today (the installation's primary); the actions carry
  // exactly the closed enum and the main process owns the pinned CLI and the fixed argv.
  ctx.add(Panel,{id:"planner-service",region:"side",wide:true,
    list:input=>input.open.includes("planner-service")?[{id:"planner-service",title:"Writhelm · Сервис",closable:"compact",fallback:true}]:[],
    render:props=>servicePanel(():Session=>({key:props.session.key,id:props.session.id,server:props.session.server.id,
      directory:props.session.directory,projectRoot:props.session.project?.worktree??props.session.directory}),
      writhelmMain(PlannerServiceIpc),toast)})
  ctx.add(Command,()=>({id:"planner-service",title:"Writhelm · Сервис",enabled:!!ctx.sessions.current(),
    run:()=>{const session=ctx.sessions.current();if(session)ctx.layout.open(`${ctx.id}:planner-service`,session)}}))
  const workTab: PanelTab = { id:"work",title:"Writhelm governed work",closable:"compact",fallback:true }
  // Raw canonical work records are an operator diagnostic view, kept out of the owner's command palette.
  ctx.add(Panel,{ id:"work",region:"side",wide:true,list:input=>input.open.includes("work")?[workTab]:[],render:props=>workPanel(():Session=>({
    key:props.session.key,id:props.session.id,server:props.session.server.id,directory:props.session.directory,
    projectRoot:props.session.project?.worktree??props.session.directory }),writhelmMain(Review)) })
  ctx.add(Command,()=>({ id:"work",title:"Writhelm tasks and governed workflow",hidden:true as const,enabled:!!ctx.sessions.current(),
    run:()=>{const s=ctx.sessions.current();if(s)ctx.layout.open(`${ctx.id}:work`,s)} }))
  // Manual profile/key/store tooling lives outside contract approval and outside the palette.
  ctx.add(Panel,{id:"connection-tools",region:"side",wide:true,
    list:input=>input.open.includes("connection-tools")?[{id:"connection-tools",title:"Writhelm · Подключение и хранилище",closable:"compact" as const,fallback:true as const}]:[],
    render:props=>connectionSettingsPanel(()=>({key:props.session.key,id:props.session.id,server:props.session.server.id,
      directory:props.session.directory,projectRoot:props.session.project?.worktree??props.session.directory}),writhelmMain(Review),toast)})
  ctx.add(Command,()=>({id:"connection-tools",title:"Writhelm · Подключение и хранилище (оператор)",hidden:true as const,
    slash:{name:"writhelm_connection_tools"},enabled:!!ctx.sessions.current(),
    run:()=>{const s=ctx.sessions.current();if(s)ctx.layout.open(`${ctx.id}:connection-tools`,s)}}))
  // Human planner registration on the user's own serve (H1-PLANNER-REGISTRATION-001): the slash
  // command and the new-chat offer name only the current chat's session id and directory. The
  // main boundary fills this app's own serve credentials itself and the service re-reads that
  // serve before any binding is written, so no window input can name a URL, a credential or
  // another serve's session. One invocation is one registration intent; a failure never leaves
  // partial state to retry silently.
  const folderOf=(dir:string)=>dir.split(/[\\/]/).filter(Boolean).pop()||"проект"
  const plannerRegistrationError=(error:unknown,session:{id:string;directory:string})=>{
    const detail=String((error as {message?:unknown})?.message??"")
    // E-g-7 (owner directive 2026-12-17): a registration failure is never a dead end — the
    // toast carries the explicit retry, and re-running the idempotent registration is safe.
    toast({variant:"error",title:"Регистрация не выполнена",
      description:detail.includes("no-sidecar-serve-credentials")?
        "Учётные данные сервиса приложения недоступны; повторная регистрация сейчас невозможна.":
        "Регистрация не выполнена. Нажмите «Повторить» — повторная попытка безопасна.",
      actions:[{label:"Повторить",run:()=>{void registerPlanner(session)}}]})
  }
  let plannerRegisterPending=false
  const registerPlanner=async(session:{id:string;directory:string})=>{
    if(plannerRegisterPending)return
    plannerRegisterPending=true
    try{
      const result=await writhelmMain(PlannerRegistrationIpc).register({session})
      bridgeRecovered()
      // A settled refusal is the handler's honest answer over a live bridge — never a bridge
      // outage. Only a thrown call (the send wrapper exhausted its retries) marks the bridge.
      if(!result.ok){plannerRegistrationError(Error(result.code+":"+(result.pageJSON||"")),session);return}
      const view=JSON.parse(result.pageJSON)
      if(view?.kind!=="planner-registered"||typeof view.projectId!=="string"){plannerRegistrationError(Error("UNAVAILABLE"),session);return}
      toast({variant:"success",title:"Сессия зарегистрирована как планировщик Writhelm",
        description:"Проект «"+folderOf(session.directory)+"» зарегистрирован. Дальнейшая работа — в чате."})
    }catch(error){bridgeFailed();plannerRegistrationError(error,session)}finally{plannerRegisterPending=false}
  }
  ctx.add(Command,()=>{const session=ctx.sessions.current()
    return {id:"planner-register",title:"Зарегистрировать как планировщика Writhelm",
      slash:{name:"writhelm_register"},
      // The main registration boundary names only the app's own serve, so the command acts on a
      // chat of that serve; a chat on any other serve stays honestly unavailable here.
      enabled:!!session&&session.server.id==="sidecar"&&!session.pending,
      run:()=>{const current=ctx.sessions.current()
        if(!current||current.server.id!=="sidecar"||current.pending)return
        void registerPlanner({id:current.id,directory:current.directory})}}})
  // A NEW chat on the app's own serve is offered registration exactly when its PROJECT is
  // unregistered and non-empty (owner decision B, 2026-12-16): the per-open sensor the design
  // wanted is not observable on SDK 2.4.2, so the offer recurs per first session of every new
  // chat — «Не сейчас» dismisses this chat's offer and the next new chat in the same project
  // offers again. The window asks its main boundary's projectOpen hop, which resolves the
  // canonical directory and silently retains an EMPTY unregistered project (E2: no offer, a
  // progress notification instead); a registered project never offers — its chats are already
  // planners through the serve's redemption. The offer is a real notification with a choice
  // (the SDK toast carries action buttons), shown only while the installation context is known
  // (the one-shot availability boundary answered that this app's own serve can actually be
  // registered), at most once per session key (bounded set, the landing pattern), and only for
  // chats on the app's own serve. Restored tabs predate this window's start and are not
  // offered — the palette/slash command remains their honest path, available at any moment on
  // any chat of the app's own serve. A chat whose freshness cannot be read is never offered.
  const [registrationAvailability,setRegistrationAvailability]=createSignal<boolean|undefined>(undefined)
  const registrationAvailable=()=>registrationAvailability()===true
  void writhelmMain(PlannerRegistrationIpc).availability({}).then(result=>{
    bridgeRecovered()
    if(!result.ok||!result.pageJSON)return
    const view=JSON.parse(result.pageJSON)
    if(view?.kind==="planner-registration-availability")setRegistrationAvailability(view.available===true)
  }).catch(()=>{bridgeFailed()/* an unanswered installation context never offers registration */})
  const registrationOffered=new Set<string>(),registrationBaseline=Date.now()
  // P2 (owner approval 2026-12-20): the offer is driven by the session lifecycle the SDK
  // exposes reactively — the chat the interface actually visits — instead of an interval
  // scan. A chat's first message is typed while that chat is current, so the E-g-7 premise
  // (an ordinary chat exists only by an explicit decision taken before its first message)
  // keeps its exact strength with one check per visited chat: «Не сейчас» dismisses this
  // chat's offer and the next new chat in the same project offers again. Restored tabs
  // predate this window's start and are not offered — the palette/slash command remains
  // their honest path, available at any moment on any chat of the app's own serve. A chat
  // whose freshness or directory cannot be read is never offered.
  createEffect(()=>{
    if(!registrationAvailable())return
    const current=ctx.sessions.current()
    if(!current||current.pending||current.server.id!=="sidecar")return
    const directory=current.location?.directory??current.directory
    if(typeof directory!=="string"||registrationOffered.has(current.key))return
    if(registrationOffered.size>=128)registrationOffered.clear()
    registrationOffered.add(current.key)
    void (async()=>{
      const created=await ctx.servers.get("sidecar")?.client.session.get({sessionID:current.id})
      if(!ctx.sessions.list().some(s=>s.key===current.key))return
      if(typeof created?.time.created!=="number"||created.time.created<registrationBaseline)return
      const folder=directory.split(/[\\/]/).filter(Boolean).pop()??directory
      // Rule B's project gate: the main boundary resolves the canonical project this chat
      // lives in. An unavailable answer never offers — the command remains the honest
      // path — and a failure never leaves partial state to retry silently.
      let open:unknown
      try{
        const result=await writhelmMain(PlannerRegistrationIpc).projectOpen({directory})
        bridgeRecovered()
        if(!result.ok)throw Error(result.code+":"+(result.pageJSON||""))
        open=JSON.parse(result.pageJSON)
      }catch{return}
      if(!ctx.sessions.list().some(s=>s.key===current.key))return
      const view=open as {kind?:string;registered?:boolean;initialized?:boolean}
      if(view?.kind!=="project-open")return
      if(view.registered===true){
        // E2: an empty project the main boundary just retained silently gets its progress
        // notification here, never an offer.
        if(view.initialized===true)
          toast({variant:"success",title:"Проект зарегистрирован как планировщик Writhelm",
            description:"Пустой проект ("+folder+") зарегистрирован; этот чат уже работает как планировщик."})
        return
      }
      toast({variant:"default",duration:60000,
        title:"Зарегистрировать как планировщика Writhelm?",
        description:"Проект ("+folder+") не зарегистрирован; этот чат можно сделать планировщиком Writhelm, проект будет зарегистрирован.",
        actions:[{label:"Зарегистрировать",run:()=>{void registerPlanner({id:current.id,directory})}},
          {label:"Не сейчас",run:()=>{}}]})
    })()
  })
  // E-g-7 Layer B (owner directive 2026-12-17): every registration problem must surface before
  // the chat's first message, and an ordinary chat exists only by an explicit decision. SDK
  // 2.4.2 gives the composer no send-gate ("Nothing here sends the prompt; the user does"), so
  // the strongest available hold is this persistent status surface: the current chat's settled
  // redemption state. P2 (owner approval 2026-12-20): that state lives in the app's own
  // storage — the main boundary projects every redemption outcome into this plugin's
  // session-keyed store the moment it settles, and this window opens the same key, which loads
  // over IPC and reacts without polling; the bridge stays a channel for the explicit actions.
  // An unresolved failure — the visibility race, the service, the transport — is a red
  // persistent choice: [Повторить] re-drives the redemption through the same race window,
  // [Продолжить без Writhelm] is the explicit downgrade the corrected semantics demand. An
  // unregistered project surfaces the same persistent choice only where the offer cannot have
  // informed the chat (a restored tab, or a dormant offer machinery): a fresh chat of an
  // available installation is the offer's informed chat. Planner and never-attempted chats
  // stay silent — the command remains their honest path. The downgrade is this process's
  // explicit decision and honestly re-asks after a restart: a healed service may still redeem
  // the session, and only a settled planner or the user's own click ends the question. A chat
  // with nothing settled on an installation whose one-shot availability probe answered
  // not-available keeps the honest unavailable surface the former status hop reported from
  // the same installation context; a settled planner state always wins silently.
  const registrationDowngraded=new Set<string>(),registrationStatusAsked=new Set<string>()
  createEffect(()=>{
    const current=ctx.sessions.current()
    if(!current)return
    let closed=false
    const downgrade=(key:string)=>{
      if(registrationDowngraded.size>=128)registrationDowngraded.clear()
      registrationDowngraded.add(key)
    }
    const surfaceUnresolved=(session:{id:string;directory:string},key:string,unavailable:boolean)=>{
      if(registrationDowngraded.has(key))return
      toast({variant:"error",persistent:true,title:"Регистрация планировщика не решена",
        description:unavailable?
          "Собственный serve приложения недоступен; привязка чата к Writhelm не завершена.":
          "Привязка чата к Writhelm не завершилась. Чат работает без Writhelm, пока регистрация не решена.",
        actions:[{label:"Повторить",run:()=>{void retryRedemption(session,key)}},
          {label:"Продолжить без Writhelm",run:()=>{downgrade(key)}}]})
    }
    const surfaceUnregistered=(session:{id:string;directory:string},key:string)=>{
      if(registrationDowngraded.has(key))return
      toast({variant:"default",persistent:true,title:"Этот чат работает без Writhelm",
        description:"Проект не зарегистрирован; регистрация привяжет этот чат как планировщика Writhelm.",
        actions:[{label:"Зарегистрировать",run:()=>{void registerPlanner(session)}},
          {label:"Продолжить без Writhelm",run:()=>{downgrade(key)}}]})
    }
    const retryRedemption=async(session:{id:string;directory:string},key:string)=>{
      try{
        const result=await writhelmMain(PlannerRegistrationIpc).redeemRetry({session})
        bridgeRecovered()
        if(!result.ok||!result.pageJSON)return
        const view=JSON.parse(result.pageJSON)
        if(view?.kind!=="planner-redeem-retry"||typeof view.state!=="string")return
        if(view.state==="planner")
          toast({variant:"success",title:"Сессия зарегистрирована как планировщик Writhelm",
            description:"Повторная привязка выполнена. Дальнейшая работа — в чате."})
        else if(view.state==="unregistered")surfaceUnregistered(session,key)
        else surfaceUnresolved(session,key,view.state==="unavailable")
      }catch{bridgeFailed()/* an unanswered retry keeps the honest surfaces; the command remains the path */}
    }
    // Only the app's own serve's chats carry a registration state.
    if(current.pending||current.server.id!=="sidecar")return
    const directory=current.location?.directory??current.directory
    if(typeof directory!=="string")return
    const key=current.key,session={id:current.id,directory}
    if(registrationStatusAsked.size>=128)registrationStatusAsked.clear()
    // The window's store for this chat's key: the same key the main boundary writes at settle
    // time. Its value is undefined until the desktop's IPC load delivers it and reactive
    // afterwards, so this surface answers the moment the state settles — and a state that
    // never settles stays silent, never a guessed surface.
    const stored=ctx.storage.store("registration."+current.id,{schema:RegistrationState,initial:{state:"unknown"}})
    createEffect(()=>{
      if(closed||registrationStatusAsked.has(key))return
      const settled=stored.value?.state
      const availability=registrationAvailability()
      const state=settled===undefined||settled==="unknown"
        ?(availability===false?"unavailable":"unknown"):settled
      if(state==="unknown"||state==="planner")return
      // The unregistered decision needs the one-shot availability answer — an informed chat
      // is defined by it — so an unanswered probe holds this surface unmarked until it lands.
      if(state==="unregistered"&&availability===undefined)return
      registrationStatusAsked.add(key)
      if(state==="error-unresolved"||state==="unavailable"){surfaceUnresolved(session,key,state==="unavailable");return}
      if(state==="unregistered"){
        // A fresh chat of an available installation is the offer's informed chat; everything
        // else gets the persistent choice here, because an uninformed ordinary chat must not
        // exist. An unreadable creation time is never treated as informed.
        void (async()=>{
          let created:number|undefined
          try{created=(await ctx.servers.get("sidecar")?.client.session.get({sessionID:session.id}))?.time?.created}catch{}
          if(typeof created==="number"&&created>=registrationBaseline&&registrationAvailable())return
          surfaceUnregistered(session,key)
        })()
      }
    })
    onCleanup(()=>{closed=true})
  })
  ctx.add(LinkHandler, { priority: 50, match: link => ownsReviewReference(link.href), exists: link => !!exactLink(link.href) && !!link.session && link.session.key === ctx.sessions.current()?.key, open: link => {
    const target = exactLink(link.href), session = link.session
    if (!target || !session || session.key !== ctx.sessions.current()?.key) {
      toast({ variant: "error", title: "Ссылка на запрос недействительна или устарела", description: "Запрос не открыт. Перейдите по ссылке из того чата, где он был прислан." })
      return
    }
    const previous=links()[session.key]
    if(previous&&approvalReference(previous)===approvalReference(target))ctx.layout.toggle(`${ctx.id}:review`,session)
    else {setLinks(before => ({ ...before, [session.key]: target })); ctx.layout.open(`${ctx.id}:review`, session)}
  } })
} })
