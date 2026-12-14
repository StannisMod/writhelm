// SPDX-License-Identifier: AGPL-3.0-only
import { Command, LinkHandler, Panel, Plugin, Server, Store, type PanelTab } from "@opencode/plugin/gui"
import { Schema } from "effect"
import { createEffect, createSignal, onCleanup } from "solid-js"
import { Review, ReviewDrafts, ApprovalPresentation, OwnerOrderPresentation, PlannerSession, PlannerRegistrationIpc, NATIVE_SERVER_ID, type Session } from "./contracts.js"
import { ownerOrderPanel } from "./owner-order-panel.js"
import { nativePanel } from "./panel.js"
import { workPanel } from "./work-panel.js"
import { approvalReference, exactLink, ownsReviewReference, type ExactLink } from "./link.js"
import { main } from "./main.js"
// The desktop app's main process runs the bundle's `main` export (its windows run the default
// export below). Without this re-export the whole main half — governed entry, import and approval
// IPC — silently never ran in any desktop: the window clients would wait forever.
export { main } from "./main.js"
import {PlannerIncident} from "./contracts.js"
import type {IncidentStage} from "./planner-incidents.js"
import {ImportPresentation} from "./contracts.js"
import {importPanel} from "./import-panel.js"

export default Plugin.define({ main, stores:{
  reviewLink:Store.session(Schema.Struct({reference:Schema.String}),{reference:""}),
  incidents:Store.session(Schema.Struct({pending:Schema.Array(Schema.Struct({stage:Schema.String,code:Schema.String,
    reference:Schema.optional(Schema.String)}))}),{pending:[]})
},setup(ctx) {
  if (ctx.app.platform !== "desktop" || !["2.2.5","2.4.2"].includes(ctx.app.version)) return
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
      try{result=await ctx.main(PlannerIncident).report({session:bound,stage:incident.stage as IncidentStage,code:incident.code,
        ...(incident.reference?{reference:incident.reference}:{})})}
      catch{held=true;continue}
      if(!result.ok){held=true;continue}
      saved.set({pending:(saved.value?.pending??[]).filter(p=>p.stage!==incident.stage||p.code!==incident.code||p.reference!==incident.reference)})
    }
    if(held)throw Error("incident delivery held")
  }
  // Notification failure must not change the original IPC result, especially a settled answer.
  const observed=<T extends object>(bridge:T,mounted:NonNullable<ReturnType<typeof ctx.sessions.current>>,stage:IncidentStage):T=>
    new Proxy(bridge,{get(target,key){
      const method=Reflect.get(target,key)
      if(typeof method!=="function")return method
      const notify=(code="UNAVAILABLE")=>void report(mounted,stage,code).catch(()=>{
        ctx.toast.show({variant:"error",title:"Ошибка Writhelm",
          description:"Доставка ошибки планировщику пока не подтверждена. Повторять решение не нужно."})
      })
      return async(...args:unknown[])=>{
        try{
          const result=await method.apply(target,args)
          if(result?.ok===false)notify(result.code)
          return result
        }catch(error){notify();throw error}
      }
    }})
  createEffect(()=>{
    const current=ctx.sessions.current();if(!current)return
    let closed=false,busy=false,opened=false
    const poll=async()=>{
      if(closed||busy||ctx.sessions.current()?.key!==current.key)return
      busy=true
      try{
        const result=await ctx.main(ImportPresentation).view({session:{key:current.key,id:current.id,server:current.server.id,
          directory:current.directory,projectRoot:current.project?.worktree??current.directory}})
        if(closed||ctx.sessions.current()?.key!==current.key||!result.ok)return
        const view=JSON.parse(result.pageJSON)
        if(!opened&&view.mode?.role==="awaiting-consent"){opened=true;ctx.layout.open(`${ctx.id}:import`,current)}
      }catch{/* Unavailable onboarding is never consent or an ordinary-work permit. */}
      finally{busy=false}
    }
    void poll();const timer=setInterval(()=>void poll(),3000)
    onCleanup(()=>{closed=true;clearInterval(timer)})
  })
  createEffect(()=>{
    const current=ctx.sessions.current();if(!current)return
    let closed=false,busy=false,last=""
    const poll=async()=>{
      if(closed||busy||ctx.sessions.current()?.key!==current.key)return
      busy=true
      try{
        const session:Session={key:current.key,id:current.id,server:current.server.id,directory:current.directory,
          projectRoot:current.project?.worktree??current.directory}
        const result=await observed(ctx.main(OwnerOrderPresentation),current,"owner-order").view({session})
        if(closed||ctx.sessions.current()?.key!==current.key||!result.ok||!result.pageJSON)return
        const view=JSON.parse(result.pageJSON)
        if(!view.selected&&view.proposalDigest!==last){last=view.proposalDigest;ctx.layout.open(`${ctx.id}:owner-order`,current)}
      }catch{/* Missing authority/host delivery remains a hold, never an implicit order choice. */}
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
    let closed=false,busy=false,last="",lastError="",incidentHeld=false
    const poll=async()=>{
      if(closed||busy||ctx.sessions.current()?.key!==session.key)return
      busy=true
      try{
        const bound:Session={key:session.key,id:session.id,server:session.server.id,directory:session.directory,
          projectRoot:session.project?.worktree??session.directory}
         const result=await ctx.main(ApprovalPresentation).requested({session:bound,language:ctx.locale?.locale()||"ru"})
        try{await report(session);incidentHeld=false}catch{
          if(!incidentHeld){
            incidentHeld=true
            ctx.toast.show({variant:"error",title:"Ошибка Writhelm сохранена",
              description:"Доставка прежней ошибки планировщику пока не подтверждена."})
          }
        }
        if(closed||ctx.sessions.current()?.key!==session.key)return
        if(!result.ok){
          const errorKey=result.code+":"+result.pageJSON
          if(lastError!==errorKey){
            lastError=errorKey
            const detail=result.pageJSON?JSON.parse(result.pageJSON):undefined
            const blockers=detail?.kind==="approval-preparation-error"&&Array.isArray(detail.blockers)?
              detail.blockers.filter((code:unknown)=>typeof code==="string"&&/^[A-Z_]{1,64}$/.test(code)).join(", "):""
            ctx.toast.show({variant:"error",title:"Ошибка подготовки утверждения",
              description:"Запрос не открыт. Код: "+result.code+(blockers?". Проверки: "+blockers:"")+
                 ". Ошибку должен исправить планировщик; решение не отправлено."})
          }
          const diagnostic=result.pageJSON?JSON.parse(result.pageJSON):undefined
          const source=diagnostic?.reference?exactLink(approvalReference(diagnostic.reference)):undefined
          await report(session,"approval-poll",result.code,source?approvalReference(source):undefined)
          return
        }
        lastError=""
        if(!result.pageJSON)return
        const ref=exactLink(approvalReference(JSON.parse(result.pageJSON)))
        if(!ref||approvalReference(ref)===last)return
        last=approvalReference(ref)
        setLinks(before=>({...before,[session.key]:ref}))
        ctx.layout.open(`${ctx.id}:review`,session)
      }catch{
        try{await report(session,"approval-render")}catch{/* Retained GUI outbox retries on the next poll. */}
        if(!closed&&ctx.sessions.current()?.key===session.key&&lastError!=="DELIVERY_ERROR"){
          lastError="DELIVERY_ERROR";ctx.toast.show({variant:"error",title:"Ошибка открытия утверждения",
            description:"Внутренняя ошибка доставки. Запрос не открыт, решение не отправлено."})
        }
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
  ctx.add(Panel, { id: "review", region: "side", wide: true, list: input => input.open.includes("review") ? [tab] : [], render: props => nativePanel((): Session => ({ key: props.session.key, id: props.session.id, server: props.session.server.id, directory: props.session.directory, projectRoot: props.session.project?.worktree ?? props.session.directory }), ctx.main(Review), () => {
    // A session-scoped UI pointer restores only the exact previously loaded packet. The native
    // controller still reauthorizes its source and digests; this is neither a planner nor assent.
    return links()[props.session.key]??exactLink(ctx.stores?.reviewLink(props.session).value?.reference??"")
  },
    async(session,ref)=>{
      ctx.stores?.reviewLink(props.session).set({reference:approvalReference(ref)})
       const result=await ctx.main(ApprovalPresentation).shown({session,requestId:ref.requestId,requestDigest:ref.requestDigest,packetDigest:ref.packetDigest,language:ctx.locale?.locale()||"ru"});if(!result.ok)throw Error("approval rendering acknowledgement held")
      },observed(ctx.main(ReviewDrafts),props.session,"review-operation"),()=>ctx.locale?.locale()||"ru",async(session,ref,message)=>{
      const mounted=props.session
      if(mounted.key!==session.key||mounted.id!==session.id)return
      ctx.layout.close(`${ctx.id}:review`,mounted)
      if(links()[session.key]&&approvalReference(links()[session.key])===approvalReference(ref))
        setLinks(before=>Object.fromEntries(Object.entries(before).filter(([key])=>key!==session.key)))
      const stored=ctx.stores?.reviewLink(mounted)
      if(stored?.value?.reference===approvalReference(ref))stored.set({reference:""})
      ctx.toast.show({title:message,description:"Результат сохранён. Дальнейший шаг — в чате.",variant:"success"})
    },async(bound,code)=>{
      const mounted=props.session
      if(mounted.id!==bound.id||mounted.key!==bound.key)throw Error("incident session mismatch")
      await report(mounted,"review-operation",code)
    }) })
  ctx.add(Command, () => ({ id: "review", title: "Контракт · Writhelm", enabled: !!ctx.sessions.current(), run: () => { const s = ctx.sessions.current(); if (s) ctx.layout.toggle(`${ctx.id}:review`, s) } }))
  ctx.add(Panel,{id:"owner-order",region:"side",wide:true,
    list:input=>input.open.includes("owner-order")?[{id:"owner-order",title:"Порядок запуска Writhelm",closable:"compact",fallback:true}]:[],
    render:props=>ownerOrderPanel(()=>({key:props.session.key,id:props.session.id,server:props.session.server.id,
      directory:props.session.directory,projectRoot:props.session.project?.worktree??props.session.directory}),observed(ctx.main(OwnerOrderPresentation),props.session,"owner-order"))})
  const importTab:PanelTab={id:"import",title:"Импорт знаний · Writhelm",closable:"compact",fallback:true}
  ctx.add(Panel,{id:"import",region:"side",wide:true,
    list:input=>input.open.includes("import")?[importTab]:[],
    render:props=>importPanel(()=>({key:props.session.key,id:props.session.id,server:props.session.server.id,
      directory:props.session.directory,projectRoot:props.session.project?.worktree??props.session.directory}),ctx.main(ImportPresentation))})
  ctx.add(Command,()=>({id:"import",title:"Импорт агентских знаний · Writhelm",enabled:!!ctx.sessions.current(),
    run:()=>{const session=ctx.sessions.current();if(session)ctx.layout.open(`${ctx.id}:import`,session)}}))
  ctx.add(Command,()=>({id:"owner-order",title:"Порядок запуска Writhelm",enabled:!!ctx.sessions.current(),
    run:()=>{const session=ctx.sessions.current();if(session)ctx.layout.open(`${ctx.id}:owner-order`,session)}}))
  const workTab: PanelTab = { id:"work",title:"Writhelm governed work",closable:"compact",fallback:true }
  ctx.add(Panel,{ id:"work",region:"side",wide:true,list:input=>input.open.includes("work")?[workTab]:[],render:props=>workPanel(():Session=>({
    key:props.session.key,id:props.session.id,server:props.session.server.id,directory:props.session.directory,
    projectRoot:props.session.project?.worktree??props.session.directory }),observed(ctx.main(Review),props.session,"review-operation")) })
  ctx.add(Command,()=>({ id:"work",title:"Writhelm tasks and governed workflow",enabled:!!ctx.sessions.current(),
    run:()=>{const s=ctx.sessions.current();if(s)ctx.layout.open(`${ctx.id}:work`,s)} }))
  // Desktop governed-planner entry (the TUI equivalent overrides session.new): one command
  // invocation is one original creation intent; the native-main boundary intersects the window's
  // directory preference with the enrollment-custody governed set and performs the single
  // governed create. This side issues no grants and never claims worker admission.
  // The installation's registered native serve is contributed to the app's server list: governed
  // chats live on the serve the service's enrollment observes, never on the app's own satellite
  // serve. The window never names a URL or credential; native-main surfaces the installation's
  // own registration, and until it answers there is simply nothing to list.
  const [nativeServe,setNativeServe]=createSignal<{url:string;password:string}|undefined>(undefined)
  void ctx.main(PlannerSession).nativeServer({}).then(result=>{
    if(!result.ok||!result.pageJSON)return
    const view=JSON.parse(result.pageJSON)
    if(typeof view.url==="string"&&typeof view.password==="string"&&view.url.length>0)setNativeServe(view)
  }).catch(()=>{/* an unconfigured installation lists no native serve */})
  ctx.add(Server,()=>{const endpoint=nativeServe()
    return {ready:true,entries:endpoint?[{id:"native",name:"Writhelm",state:"ready" as const,
      http:{url:endpoint.url,password:endpoint.password}}]:[]}})
  const plannerEntryError=(error:unknown)=>{
    const detail=String((error as {message?:unknown})?.message??"")
    ctx.toast.show({variant:"error",title:"Сессия планировщика не создана",
      description:detail.includes("no-enrolled-governed-project")?
        "В этой установке ещё нет завершённого enrolled governed-проекта Writhelm.":
        detail.includes("open-the-governed-project")?
        "Несколько governed-проектов: откройте чат нужного проекта и повторите команду.":
        "Управляемый вход недоступен ("+(detail.split(":")[0]||"UNAVAILABLE")+"). Повторять создание не нужно."})
  }
  // Desktop ordinary entry (incident 2026-12-14): the TUI creates the planner chat at launch and
  // overrides its new-session command; the desktop app's own command is not overridable, so the
  // window itself must land in the planner. One automatic creation per window: when the
  // contributed native serve is known and no planner tab is open, create the governed chat for
  // the app's open projects (they only order the enrolled governed candidates) and focus it.
  let autoEntryStarted=false
  createEffect(()=>{
    if(autoEntryStarted||!nativeServe())return
    autoEntryStarted=true
    void (async()=>{
      try{
        const mounted=Date.now()+15000
        while(!ctx.layout.ready()&&Date.now()<mounted)await new Promise(resolve=>setTimeout(resolve,250))
        if(ctx.tabs.list().some(tab=>tab.session&&tab.session.server.id===NATIVE_SERVER_ID))return
        let prefer:string[]=[]
        try{
          const projects=await ctx.servers.get("sidecar")?.client.project.list()
          if(projects)prefer=[...new Set(projects.map(project=>project.canonical))].slice(0,8)
        }catch{/* no readable open projects: the main boundary's single-governed fallback applies */}
        const result=await ctx.main(PlannerSession).create({directories:prefer})
        if(!result.ok)throw Error(result.code+":"+(result.pageJSON||""))
        const view=JSON.parse(result.pageJSON)
        if(typeof view.sessionID!=="string")throw Error("UNAVAILABLE")
        const listed=Date.now()+10000
        while(!ctx.servers.list().includes(NATIVE_SERVER_ID)&&Date.now()<listed)
          await new Promise(resolve=>setTimeout(resolve,250))
        ctx.tabs.open({server:NATIVE_SERVER_ID,id:view.sessionID},{focus:true})
      }catch(error){plannerEntryError(error)}
    })()
  })
  let plannerSessionPending=false
  ctx.add(Command,()=>({id:"planner-session",title:"Новая сессия планировщика · Writhelm",
    run:async()=>{
      if(plannerSessionPending)return
      plannerSessionPending=true
      try{
        const prefer=[...new Set([ctx.sessions.current()?.directory,
          ...ctx.tabs.list().flatMap(tab=>tab.session?.location?[tab.session.location.directory]:[])])]
          .filter((directory):directory is string=>typeof directory==="string").slice(0,8)
        const result=await ctx.main(PlannerSession).create({directories:prefer})
        if(!result.ok)throw Error(result.code+":"+(result.pageJSON||""))
        const view=JSON.parse(result.pageJSON)
        if(typeof view.sessionID!=="string")throw Error("UNAVAILABLE")
        ctx.tabs.open({server:NATIVE_SERVER_ID,id:view.sessionID},{focus:true})
      }catch(error){plannerEntryError(error)}finally{plannerSessionPending=false}
    }}))
  // Every landing in an ordinary chat inside an enrolled governed project moves the window to
  // that project's planner chat: the desktop app's own new-session command cannot create planner
  // chats, so this is the desktop equivalent of the TUI, where every new session is the planner.
  // Admitted planner chats and chats outside the governed set never trigger it; a satellite
  // fence holds the ordinary chat itself to planner guidance meanwhile.
  const landingDone=new Set<string>()
  createEffect(()=>{
    const current=ctx.sessions.current()
    if(!current||current.pending)return
    if(current.server.id!=="sidecar"&&current.server.id!==NATIVE_SERVER_ID)return
    if(landingDone.has(current.key))return
    let closed=false
    const poll=async()=>{
      if(closed||ctx.sessions.current()?.key!==current.key)return
      if(landingDone.size>=128)landingDone.clear()
      landingDone.add(current.key)
      try{
        const session:Session={key:current.key,id:current.id,server:current.server.id,
          directory:current.directory,projectRoot:current.project?.worktree??current.directory}
        const result=await ctx.main(PlannerSession).landing({session})
        if(closed||ctx.sessions.current()?.key!==current.key)return
        if(!result.ok||!result.pageJSON)return
        const view=JSON.parse(result.pageJSON)
        if(view.kind!=="planner-landing"||typeof view.sessionID!=="string")return
        ctx.tabs.open({server:NATIVE_SERVER_ID,id:view.sessionID},{focus:true})
      }catch{/* landing delivery failure keeps the palette command available; never a second effect */}
    }
    void poll()
    onCleanup(()=>{closed=true})
  })
  // Human planner registration on the user's own serve (H1-PLANNER-REGISTRATION-001): the slash
  // command and the new-chat offer name only the current chat's session id and directory. The
  // main boundary fills this app's own serve credentials itself and the service re-reads that
  // serve before any binding is written, so no window input can name a URL, a credential or
  // another serve's session. One invocation is one registration intent; a failure never leaves
  // partial state to retry silently.
  const plannerRegistrationError=(error:unknown)=>{
    const detail=String((error as {message?:unknown})?.message??"")
    ctx.toast.show({variant:"error",title:"Регистрация не выполнена",
      description:detail.includes("no-sidecar-serve-credentials")?
        "Учётные данные собственного serve приложения недоступны; регистрация невозможна.":
        "Регистрация не выполнена ("+(detail.split(":")[0]||"UNAVAILABLE")+"). Повторять регистрацию не нужно."})
  }
  let plannerRegisterPending=false
  const registerPlanner=async(session:{id:string;directory:string})=>{
    if(plannerRegisterPending)return
    plannerRegisterPending=true
    try{
      const result=await ctx.main(PlannerRegistrationIpc).register({session})
      if(!result.ok)throw Error(result.code+":"+(result.pageJSON||""))
      const view=JSON.parse(result.pageJSON)
      if(view?.kind!=="planner-registered"||typeof view.projectId!=="string")throw Error("UNAVAILABLE")
      ctx.toast.show({variant:"success",title:"Сессия зарегистрирована как планировщик Writhelm",
        description:"Проект "+view.projectId.slice(0,8)+". Дальнейшая работа — в чате."})
    }catch(error){plannerRegistrationError(error)}finally{plannerRegisterPending=false}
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
  // A NEW chat created while this window runs is offered registration once, as the owner required:
  // the offer is a real notification with a choice (the SDK toast carries action buttons), shown
  // only while the installation context is known (the nativeServer boundary answered), at most
  // once per session key (bounded set, the landing pattern), and only for chats on the app's own
  // serve. Restored tabs predate this window's start and are not offered — the palette/slash
  // command remains their honest path. A chat whose freshness cannot be read is never offered.
  const registrationOffered=new Set<string>(),registrationBaseline=Date.now()
  createEffect(()=>{
    if(!nativeServe())return
    let closed=false,busy=false
    const scan=async()=>{
      if(closed||busy)return
      busy=true
      try{
        for(const session of ctx.sessions.list()){
          if(session.pending||session.server.id!=="sidecar")continue
          const directory=session.location?.directory
          if(typeof directory!=="string")continue
          if(registrationOffered.size>=128)registrationOffered.clear()
          if(registrationOffered.has(session.key))continue
          registrationOffered.add(session.key)
          const created=await ctx.servers.get("sidecar")?.client.session.get({sessionID:session.id})
          if(closed||!ctx.sessions.list().some(s=>s.key===session.key))continue
          if(typeof created?.time.created!=="number"||created.time.created<registrationBaseline)continue
          const folder=directory.split("/").filter(Boolean).pop()??directory
          ctx.toast.show({variant:"default",duration:60000,
            title:"Зарегистрировать как планировщика Writhelm?",
            description:"Новый чат ("+folder+") можно сделать планировщиком Writhelm; проект будет зарегистрирован при необходимости.",
            actions:[{label:"Зарегистрировать",run:()=>{void registerPlanner({id:session.id,directory})}},
              {label:"Не сейчас",run:()=>{}}]})
        }
      }catch{/* An unavailable offer never blocks the chat; the command remains the honest path. */}
      finally{busy=false}
    }
    void scan()
    const timer=setInterval(()=>void scan(),2500)
    onCleanup(()=>{closed=true;clearInterval(timer)})
  })
  ctx.add(LinkHandler, { priority: 50, match: link => ownsReviewReference(link.href), exists: link => !!exactLink(link.href) && !!link.session && link.session.key === ctx.sessions.current()?.key, open: link => {
    const target = exactLink(link.href), session = link.session
    if (!target || !session || session.key !== ctx.sessions.current()?.key) {
      ctx.toast.show({ variant: "error", title: "Invalid or stale Writhelm request reference", description: "No request was opened. Use an exact reference in its originating session." })
      return
    }
    const previous=links()[session.key]
    if(previous&&approvalReference(previous)===approvalReference(target))ctx.layout.toggle(`${ctx.id}:review`,session)
    else {setLinks(before => ({ ...before, [session.key]: target })); ctx.layout.open(`${ctx.id}:review`, session)}
  } })
} })
