// SPDX-License-Identifier: AGPL-3.0-only
import { Plugin } from "@opencode/plugin/tui"
import { Service } from "@opencode/client/service"
import { createHash } from "node:crypto"
import { PlannerRegistration, isRpcUnavailable } from "./planner-registration.js"
import { OwnerOrderRpc } from "./primary-rpc.js"
import type { TuiPresentation } from "./tui-presentation.js"

/** Native owner-order UI surface (variant T1, GUI-free, .cjs-free). The owner opens the dialog
 * explicitly by keymap command/palette/slash; a read-only 5s poller only updates the banner and
 * sends at most one soft toast per new proposal digest, never calls select and never mutates
 * permissions. All server calls go to this TUI's own serve via OwnerOrderRpc for the currently
 * routed session; the server resolves binding, project and agent key from sessionID itself. */
export function registerTuiOwnerOrder(ctx:Plugin.Context):()=>Promise<void>{
  if(process.env.WRITHELM_PRIMARY_ROOT===undefined)return async()=>{}
  let closed=false,bannerText:string|null=null,timer:ReturnType<typeof setInterval>|undefined,offSlot:(()=>void)|undefined
  const abort=new AbortController()
  const lastToastBySession=new Map<string,string>()
  const sanitizeText=(value:unknown,max:number):string=>{
    if(typeof value!=="string")return ""
    return value.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g,"").replace(/\x1b/g,"")
      .replace(/[\u0000-\u001f\u007f-\u009f]/g," ").replace(/\s+/g," ").trim().slice(0,max)
  }
  const cleanTaskProse=(value:unknown,max:number):string=>{
    const clean=sanitizeText(value,max+40)
      .replace(/\([^()]*\bevreg-[^()]*\)/gi,"")
      .replace(/\bevreg-\d+\b/gi,"")
      .replace(/\s+([,.;:])/g,"$1")
      .replace(/\(\s*\)/g,"")
      .replace(/[ \t]{2,}/g," ")
      .trim()
    return sanitizeText(clean,max)
  }
  const currentSessionID=():string|undefined=>{
    try{const route=ctx.ui.router.current();return route.type==="session"?route.sessionID:undefined}
    catch{return undefined}
  }
  const sessionLocation=async(sessionID:string):Promise<{directory:string}|undefined>=>{
    try{
      const info=await ctx.client.session.get({sessionID})
      const directory=(info as {location?:{directory?:unknown}}).location?.directory
      return typeof directory==="string"&&directory.length>0?{directory}:undefined
    }catch{return undefined}
  }
  interface OrderTaskLine{readonly title:string;readonly description:string;readonly detail:string}
  interface OrderPageView{
    readonly proposalId:string;readonly proposalDigest:string;readonly expectedDecision:string
    readonly selected:boolean;readonly taskCount:number;readonly lines:readonly OrderTaskLine[]
    readonly taskIds:readonly string[]
  }
  const safeParseView=(reply:unknown):{ok:boolean;code:string;pageJSON:string}|undefined=>{
    if(!reply||typeof reply!=="object")return undefined
    const r=reply as {ok?:unknown;code?:unknown;pageJSON?:unknown}
    if(typeof r.ok!=="boolean"||typeof r.code!=="string"||typeof r.pageJSON!=="string")return undefined
    return {ok:r.ok,code:r.code,pageJSON:r.pageJSON}
  }
  const parsePage=(pageJSON:string):OrderPageView|undefined=>{
    try{
      const raw:unknown=JSON.parse(pageJSON)
      if(!raw||typeof raw!=="object")return undefined
      const page=raw as {selection?:unknown;proposalDigest?:unknown;expectedDecision?:unknown;selected?:unknown;records?:unknown}
      if(!page.selection||typeof page.selection!=="object")return undefined
      const selection=page.selection as {proposalId?:unknown;tasks?:unknown}
      if(typeof selection.proposalId!=="string"||!selection.proposalId||typeof page.proposalDigest!=="string"||!page.proposalDigest)return undefined
      if(!Array.isArray(selection.tasks)||!selection.tasks.length||!Array.isArray(page.records))return undefined
      if(page.records.length!==selection.tasks.length)return undefined
      const tasks:Array<{after:string[];taskId:string}>=[],indexByTaskId=new Map<string,number>()
      for(let i=0;i<selection.tasks.length;i++){
        const t:unknown=selection.tasks[i]
        if(!t||typeof t!=="object")return undefined
        const row=t as {taskJSON?:unknown;after?:unknown}
        if(typeof row.taskJSON!=="string"||!Array.isArray(row.after))return undefined
        const after:string[]=[]
        for(const id of row.after){if(typeof id!=="string")return undefined;after.push(id)}
        let taskId=""
        try{
          const ref:unknown=JSON.parse(row.taskJSON)
          const key=ref&&typeof ref==="object"?(ref as {key?:unknown}).key:undefined
          const id=key&&typeof key==="object"?(key as {taskId?:unknown}).taskId:undefined
          if(typeof id==="string")taskId=id
        }catch{/* display falls back to task position */}
        if(taskId)indexByTaskId.set(taskId,i+1)
        tasks.push({after,taskId})
      }
      const lines:OrderTaskLine[]=[]
      for(let i=0;i<tasks.length;i++){
        const t=tasks[i]!
        let title="",objective=""
        try{
          const rawRecord:unknown=page.records[i]
          const rec:unknown=typeof rawRecord==="string"?JSON.parse(rawRecord):rawRecord
          const data=rec&&typeof rec==="object"?(rec as {data?:unknown}).data:undefined
          const payload=data&&typeof data==="object"?(data as {payload?:unknown}).payload:undefined
          if(payload&&typeof payload==="object"){
            const p=payload as {objective?:unknown;title?:unknown}
            if(typeof p.title==="string"&&p.title.trim())title=cleanTaskProse(p.title,120)
            if(!title)title=cleanTaskProse(p.objective,120)
            if(typeof p.objective==="string")objective=cleanTaskProse(p.objective,380)
          }
        }catch{/* fall back to task position */}
        if(!title)title="Задача "+(i+1)
        const knownPreds=t.after.map(id=>indexByTaskId.get(id)).filter((v):v is number=>v!==undefined)
        const afterText=knownPreds.length
          ?"После запуска задач: "+knownPreds.join(", ")
          :"Без ограничения порядка владельцем"
        const detail=sanitizeText(`Задача ${i+1}: ${objective||title}. ${afterText}.`,500)
        lines.push({title:sanitizeText(`${i+1}. ${title} · ${afterText}`,200),description:detail,detail})
      }
      return {proposalId:selection.proposalId,proposalDigest:page.proposalDigest,
        expectedDecision:typeof page.expectedDecision==="string"?page.expectedDecision:"",
        selected:page.selected===true,taskCount:tasks.length,lines,taskIds:tasks.map(t=>t.taskId)}
    }catch{return undefined}
  }
  const openDialog=async():Promise<void>=>{
    if(closed)return
    const sessionID=currentSessionID()
    const location=sessionID?await sessionLocation(sessionID):undefined
    if(closed)return
    if(!sessionID||!location){
      ctx.ui.toast.show({variant:"info",title:"Порядок запуска Writhelm",message:"Откройте зарегистрированный чат планировщика, чтобы выбрать порядок запуска."})
      return
    }
    const rpcOptions=()=>({location:{directory:location.directory},signal:AbortSignal.any([abort.signal,AbortSignal.timeout(20000)])})
    let reply:unknown
    try{reply=await ctx.client.rpc(OwnerOrderRpc).view({sessionID},rpcOptions())}
    catch{
      if(!closed)ctx.ui.toast.show({variant:"info",title:"Порядок запуска Writhelm",message:"Порядок запуска временно недоступен. Попробуйте открыть панель ещё раз."})
      return
    }
    if(closed)return
    const view=safeParseView(reply)
    if(!view||!view.ok){
      const changed=view?.code==="STALE_VIEW"||view?.code==="INCOMPLETE"||view?.code==="EXPIRED_VIEW"
      ctx.ui.toast.show({variant:"info",title:"Порядок запуска Writhelm",message:changed
        ?"Предложение порядка изменилось. Откройте панель ещё раз, чтобы увидеть актуальный порядок."
        :"Порядок запуска сейчас недоступен. Проверьте, что открыт чат планировщика, и попробуйте позже."})
      return
    }
    if(view.pageJSON===""){
      ctx.ui.toast.show({variant:"info",title:"Порядок запуска Writhelm",message:"Нет ожидающего выбора порядка запуска для этого чата."})
      return
    }
    const page=parsePage(view.pageJSON)
    if(!page){
      ctx.ui.toast.show({variant:"info",title:"Порядок запуска Writhelm",message:"Список задач этого порядка изменился или ещё загружается. Откройте панель ещё раз перед выбором."})
      return
    }
    /** P72 status projection fetch: one bounded read-only call; any failure is just "absent". */
    const fetchStatusProjection=async():Promise<{selected?:unknown;tasks?:unknown;summary?:unknown;
      dispatchHeld?:unknown;recoveryHolds?:unknown}|undefined>=>{
      try{
        const reply:unknown=await ctx.client.rpc(OwnerOrderRpc).status({sessionID},rpcOptions())
        const r=reply as {ok?:unknown;statusJSON?:unknown}
        if(r&&typeof r==="object"&&r.ok===true&&typeof r.statusJSON==="string"&&r.statusJSON!=="")
          return JSON.parse(r.statusJSON) as {selected?:unknown;tasks?:unknown;summary?:unknown;
            dispatchHeld?:unknown;recoveryHolds?:unknown}
      }catch{/* an unavailable status read is simply absent */}
      return undefined
    }
    while(!closed){
      const options:Array<{title:string;value:string;description?:string;disabled?:boolean}>=page.lines.map((line,i)=>({
        title:line.title,value:"inspect:"+i,description:line.description,
      }))
      if(!page.selected)options.push({title:"Выбрать показанный порядок запуска",value:"choose",
        description:"Выбор записывается от вашего имени и не отменяет проверки допуска сервиса"})
      else{
        options.push({title:"Запустить реализацию по плану",value:"launch",
          description:"Передаёт запуск уже выбранного порядка сервису; его проверки допуска остаются обязательными"})
        options.push({title:"Статус реализации",value:"status",
          description:"Какие задачи уже запущены, приостановлены или остановлены — только факты сервиса"})
        options.push({title:"Приостановить задачу…",value:"pause-task",
          description:"Передать сервису приостановку одной запущенной задачи (с подтверждением)"})
        options.push({title:"Возобновить задачу…",value:"resume-task",
          description:"Передать сервису возобновление одной приостановленной задачи (с подтверждением)"})
        options.push({title:"Остановить задачу…",value:"stop-task",
          description:"Передать сервису остановку одной задачи; работающие воркеры завершатся (с подтверждением)"})
        options.push({title:"Удержание запуска новых задач",value:"dispatch-hold",
          description:"Не пускать новые задачи по плану, пока удержание включено, или снять его"})
      }
      options.push({title:"Закрыть",value:"close",description:"Закрыть без изменения порядка"})
      const choice=await ctx.ui.dialog.select<string>({
        title:"Порядок запуска Writhelm"+(page.selected?" (уже выбран)":""),options,
      }).catch(()=>undefined)
      if(!choice||choice==="close"||closed)return
      if(choice.startsWith("inspect:")){
        const index=Number(choice.slice("inspect:".length))
        if(Number.isInteger(index)&&index>=0&&index<page.lines.length)
          ctx.ui.toast.show({variant:"info",title:"Порядок запуска Writhelm — задача "+(index+1),message:page.lines[index]!.detail})
        continue
      }
      // P72 implementation status: the read-only per-task projection of the selected order.
      // One status fetch per explicit owner request; the same closed D10 shape the panel uses.
      if(choice==="status"){
        const st=await fetchStatusProjection()
        if(closed)return
        if(!st||st.selected!==true||!Array.isArray(st.tasks)){
          ctx.ui.toast.show({variant:"info",title:"Статус реализации Writhelm",
            message:"Статус реализации сейчас недоступен. Проверьте, что порядок выбран, и попробуйте ещё раз."})
          continue
        }
        const s=st.summary&&typeof st.summary==="object"?st.summary as Record<string,unknown>:{}
        const count=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)&&v>0?v:0
        const taskRows=st.tasks as unknown[]
        const stateText:Record<string,string>={started:"запущена",paused:"приостановлена",stopped:"остановлена",
          unknown:"переход не подтверждён","not-started":"не начата"}
        const rows:Array<{title:string;description?:string}>=taskRows.map((row,i)=>{
          const t=row as {state?:unknown;workers?:unknown;lastEventAt?:unknown}
          const state=typeof t.state==="string"&&stateText[t.state]!==undefined?t.state:"not-started"
          const workers=Array.isArray(t.workers)?t.workers.length:0
          const bits=[stateText[state]!]
          if(workers>0)bits.push(`воркеров: ${workers}`)
          if(typeof t.lastEventAt==="number"&&Number.isFinite(t.lastEventAt)&&t.lastEventAt>=0){
            const d=new Date(t.lastEventAt),pad=(v:number)=>String(v).padStart(2,"0")
            bits.push(`событие ${pad(d.getHours())}:${pad(d.getMinutes())}`)
          }
          const line=page.lines.length===taskRows.length?page.lines[i]!:undefined
          return {title:sanitizeText(`${i+1}. ${bits.join(" · ")}`,200),
            description:line?line.description:undefined}
        })
        rows.push({title:"Закрыть"})
        const bits=[`запущено ${count(s.started)} из ${taskRows.length}`]
        if(count(s.paused)>0)bits.push(`приостановлено ${count(s.paused)}`)
        if(count(s.stopped)>0)bits.push(`остановлено ${count(s.stopped)}`)
        if(st.dispatchHeld===true)bits.push("запуск новых задач на удержании")
        if(count(st.recoveryHolds)>0)bits.push(`удержек восстановления: ${count(st.recoveryHolds)}`)
        await ctx.ui.dialog.select<string>({title:"Статус реализации Writhelm — "+bits.join(" · "),
          options:rows.map(row=>({title:row.title,value:"status-row",description:row.description}))}).catch(()=>undefined)
        continue
      }
      // P72 task control: pick one task, confirm the exact verb, and hand exactly one transition
      // to the serve through the same owner-order RPC the desktop panel uses. The serve
      // re-validates the binding, the decision CAS and the canonical prior-state machine; a
      // refusal changes nothing and is reported in words, never machine codes.
      if(choice==="pause-task"||choice==="resume-task"||choice==="stop-task"){
        const transition:("pause"|"resume"|"stop")=choice==="pause-task"?"pause":choice==="resume-task"?"resume":"stop"
        const picked=await ctx.ui.dialog.select<string>({title:"Задача для управления Writhelm",
          options:[
            ...page.lines.map((line,i)=>({title:line.title,value:String(i),description:line.description,
              disabled:!page.taskIds[i]})),
            {title:"Отмена",value:"cancel"},
          ]}).catch(()=>undefined)
        if(closed||!picked||picked==="cancel")continue
        const index=Number(picked)
        if(!Number.isInteger(index)||index<0||index>=page.taskIds.length||!page.taskIds[index])continue
        const confirmed=await ctx.ui.dialog.confirm(transition==="stop"
          ?{title:"Остановить задачу?",
            message:sanitizeText(`Сервису будет передана остановка задачи ${index+1}: её воркеры завершатся после подтверждения сервиса. Записанный порядок задач не изменится.`,600),
            label:{confirm:"Остановить",cancel:"Отмена"}}
          :{title:(transition==="pause"?"Приостановить":"Возобновить")+" задачу?",
            message:sanitizeText(`Сервису будет передана команда ${transition==="pause"?"приостановки":"возобновления"} задачи ${index+1}. Записанный порядок задач не изменится.`,600),
            label:{confirm:transition==="pause"?"Приостановить":"Возобновить",cancel:"Отмена"}}).catch(()=>undefined)
        if(closed||confirmed!==true)continue
        let answer:unknown
        try{answer=await ctx.client.rpc(OwnerOrderRpc).control({
          sessionID,expectedDecision:page.expectedDecision,taskId:page.taskIds[index]!,transition,
        },rpcOptions())}catch{answer=undefined}
        if(closed)return
        const ok=answer&&typeof answer==="object"&&(answer as {ok?:unknown}).ok===true
        ctx.ui.toast.show(ok?{variant:"success",title:"Управление Writhelm",
          message:transition==="pause"?"Команда приостановки передана сервису. Статус обновится после её подтверждения."
            :transition==="resume"?"Команда возобновления передана сервису. Статус обновится после её подтверждения."
            :"Команда остановки передана сервису. Статус обновится после её подтверждения."}
          :{variant:"error",title:"Управление Writhelm",
            message:"Сервис не принял операцию. Ничего не изменено — откройте панель заново и попробуйте ещё раз позже."})
        continue
      }
      // P72 dispatch hold: one bounded status read learns the current hold state, then one
      // confirm dialog flips it. Holding stops STARTING new tasks only — running workers are
      // never interrupted by this path.
      if(choice==="dispatch-hold"){
        const st=await fetchStatusProjection()
        if(closed)return
        if(!st||st.selected!==true){
          ctx.ui.toast.show({variant:"info",title:"Управление Writhelm",
            message:"Состояние удержания сейчас недоступно. Проверьте, что порядок выбран, и попробуйте ещё раз."})
          continue
        }
        const held=st.dispatchHeld===true
        const confirmed=await ctx.ui.dialog.confirm(held
          ?{title:"Снять удержание запуска?",
            message:"Сервис снова сможет запускать новые задачи по выбранному плану. Работающие задачи не изменятся.",
            label:{confirm:"Снять удержание",cancel:"Отмена"}}
          :{title:"Приостановить запуск новых задач?",
            message:"Сервис не будет запускать новые задачи по плану, пока удержание включено. Уже работающие задачи продолжат.",
            label:{confirm:"Приостановить запуск",cancel:"Отмена"}}).catch(()=>undefined)
        if(closed||confirmed!==true)continue
        let answer:unknown
        try{answer=await ctx.client.rpc(OwnerOrderRpc)[held?"release":"hold"]({
          sessionID,expectedDecision:page.expectedDecision,
        },rpcOptions())}catch{answer=undefined}
        if(closed)return
        const ok=answer&&typeof answer==="object"&&(answer as {ok?:unknown}).ok===true
        ctx.ui.toast.show(ok?{variant:"success",title:"Управление Writhelm",
          message:held?"Удержание запуска снято — сервис может запускать новые задачи по плану."
            :"Удержание запуска новых задач включено. Уже работающие задачи продолжают."}
          :{variant:"error",title:"Управление Writhelm",
            message:"Сервис сейчас не изменил удержание запуска. Ничего не изменено — попробуйте ещё раз позже."})
        continue
      }
      // P71 service launch: the already-selected order's start is handed to the serve through
      // the same owner-order RPC the desktop panel uses — a bounded nudge, never authority:
      // the serve re-validates the binding and its own launch admission before any worker.
      if(choice==="launch"){
        let woken:unknown
        try{woken=await ctx.client.rpc(OwnerOrderRpc).wake({sessionID},rpcOptions())}
        catch{woken=undefined}
        if(closed)return
        if(woken&&typeof woken==="object"&&(woken as {ok?:unknown}).ok===true)
          ctx.ui.toast.show({variant:"success",title:"Порядок запуска Writhelm",
            message:"Запуск передан сервису. Задачи начнутся после его проверок допуска."})
        else
          ctx.ui.toast.show({variant:"error",title:"Порядок запуска Writhelm",
            message:"Сервис не принял запуск. Порядок задач не изменён — попробуйте ещё раз позже."})
        return
      }
      if(choice!=="choose")continue
      const confirmed=await ctx.ui.dialog.confirm({
        title:"Подтвердить порядок запуска?",
        message:sanitizeText(`Будет выбран предложенный порядок из ${page.taskCount} задач. Выбор записывается от вашего имени; запуск задач всё равно потребует текущего допуска сервиса.`,1000),
        label:{confirm:"Подтвердить",cancel:"Отмена"},
      }).catch(()=>undefined)
      // A cancelled confirmation closes the dialog without writing any owner decision.
      if(confirmed!==true||closed)return
      let selected:unknown
      try{selected=await ctx.client.rpc(OwnerOrderRpc).select({
        sessionID,proposalId:page.proposalId,proposalDigest:page.proposalDigest,expectedDecision:page.expectedDecision,
      },rpcOptions())}catch{selected=undefined}
      if(closed)return
      if(selected&&typeof selected==="object"&&(selected as {ok?:unknown}).ok===true){
        bannerText=null
        ctx.ui.toast.show({variant:"success",title:"Порядок запуска Writhelm",message:"Порядок выбран. Запуск всё ещё требует текущего допуска сервиса."})
      }else{
        ctx.ui.toast.show({variant:"error",title:"Порядок запуска Writhelm",message:"Выбор не подтверждён. Порядок задач не изменён — откройте панель заново и проверьте актуальный порядок перед повтором."})
      }
      return
    }
  }
  ctx.keymap.layer(()=>({
    mode:"global",priority:50,enabled:()=>!closed,
    commands:[{
      id:"writhelm-owner-order",title:"Порядок запуска Writhelm",group:"Writhelm",bind:"<leader>wo",
      description:"Показать предложенный порядок запуска Writhelm и подтвердить выбор владельца.",
      palette:true,slash:{name:"writhelm_owner_order"},
      enabled:()=>!closed&&currentSessionID()!==undefined,
      run:async()=>{if(!closed)await openDialog().catch(()=>{})},
    }],
  }))
  offSlot=ctx.ui.slot({append:"session.composer.top",render:()=>{try{return closed?null:bannerText}catch{return null}}})
  /** P72 banner status line for a confirmed order: a one-line read-only projection of the same
   * serve-side status RPC the panel renders. Counts only — never worker identities or times in
   * the banner (the dialog and the GUI panel carry the detail). Any failure keeps the plain
   * "реализация" line absent rather than showing a stale or invented one. */
  const statusLine=async(sessionID:string,location:{directory:string}):Promise<string|null>=>{
    try{
      const reply:unknown=await ctx.client.rpc(OwnerOrderRpc).status({sessionID},
        {location:{directory:location.directory},signal:AbortSignal.any([abort.signal,AbortSignal.timeout(10000)])})
      if(closed)return null
      const r=reply as {ok?:unknown;statusJSON?:unknown}
      if(!r||typeof r!=="object"||r.ok!==true||typeof r.statusJSON!=="string"||r.statusJSON==="")return null
      const st=JSON.parse(r.statusJSON) as {selected?:unknown;tasks?:unknown;summary?:unknown;
        dispatchHeld?:unknown;recoveryHolds?:unknown}
      if(!st||st.selected!==true||!Array.isArray(st.tasks))return null
      const s=st.summary&&typeof st.summary==="object"?st.summary as Record<string,unknown>:{}
      const count=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)&&v>0?v:0
      const bits=[`реализация ${count(s.started)}/${st.tasks.length}`]
      if(count(s.paused)>0)bits.push(`пауза ${count(s.paused)}`)
      if(count(s.stopped)>0)bits.push(`остановлено ${count(s.stopped)}`)
      if(count(st.recoveryHolds)>0)bits.push(`удержек ${count(st.recoveryHolds)}`)
      if(st.dispatchHeld===true)bits.push("запуск новых на удержании")
      return `Writhelm: ${bits.join(" · ")} [wo]`
    }catch{return null}
  }
  const tick=async():Promise<void>=>{
    if(closed)return
    try{
      const sessionID=currentSessionID()
      if(!sessionID){bannerText=null;return}
      const location=await sessionLocation(sessionID)
      if(!location||closed)return
      const reply:unknown=await ctx.client.rpc(OwnerOrderRpc).view({sessionID},
        {location:{directory:location.directory},signal:AbortSignal.any([abort.signal,AbortSignal.timeout(10000)])})
      if(closed)return
      const view=safeParseView(reply)
      if(!view||!view.ok||view.pageJSON===""){bannerText=null;return}
      const page=parsePage(view.pageJSON)
      if(!page){bannerText=null;return}
      // P72: a confirmed order keeps a live implementation status line in the banner (the same
      // read-only D10 projection the panel shows). A status poll failure keeps the plain line.
      bannerText=page.selected?await statusLine(sessionID,location):null
      if(!page.selected&&lastToastBySession.get(sessionID)!==page.proposalDigest){
        lastToastBySession.set(sessionID,page.proposalDigest)
        if(lastToastBySession.size>32){
          const oldest=lastToastBySession.keys().next().value
          if(oldest!==undefined)lastToastBySession.delete(oldest)
        }
        ctx.ui.toast.show({variant:"info",title:"Порядок запуска Writhelm",
          message:"Предложен новый порядок запуска. Откройте «Порядок запуска Writhelm» (<leader>wo), чтобы посмотреть порядок задач и выбрать его."})
      }
    }catch{/* soft poll failure never rejects into host */}
  }
  timer=setInterval(()=>{void tick()},5000)
  timer.unref()
  return async()=>{
    if(closed)return
    closed=true
    if(timer!==undefined)clearInterval(timer)
    abort.abort()
    try{offSlot?.()}catch{/* teardown is best-effort */}
    bannerText=null
  }
}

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
  let serveFlight:Promise<{url:string;password:string}>|undefined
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
   * cannot be named to the service either — registration holds rather than guessing.
   * Single-flight (H1-OWN-SERVE-DISCOVERY-SINGLE-FLIGHT-001): the restored-route registration
   * and an explicit New session can reach here within microseconds; two concurrent probes of
   * the same serve raced — measured 4.5% of executions the first-issued probe completed second
   * (.private/flake-root-cause-2026-12-30). Concurrent callers join the one in-flight
   * discovery; once it settles the slot is cleared, so every later registration probes fresh
   * serve state (no endpoint is cached across registrations) and failures leave no slot. */
  const ownServe=async()=>{
    lastStage="serve-credentials"
    if(serveFlight!==undefined)return serveFlight
    const discovery=(async()=>{
      const endpoint=await Service.discover({version:ctx.app.version})
      if(!endpoint||endpoint.auth?.type!=="basic"||typeof endpoint.auth.password!=="string"||
        endpoint.auth.password.length===0)throw Error("Writhelm own serve credentials are unavailable")
      return {url:endpoint.url,password:endpoint.auth.password}
    })()
    serveFlight=discovery
    discovery.then(()=>{},()=>{}).then(()=>{if(serveFlight===discovery)serveFlight=undefined})
    return discovery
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
  let closeOwnerOrder:(()=>Promise<void>)|undefined
  try{closeOwnerOrder=registerTuiOwnerOrder(ctx)}
  catch{process.stderr.write("writhelm-owner-order-ui: owner order surface unavailable in this host\n")}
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
    try{await closeOwnerOrder?.()}catch{/* teardown is best-effort */}
    closed=true
    try{flow?.close()}catch{/* teardown is best-effort, like the base flow's close */}
    await presentation?.dispose()
  }
}})
