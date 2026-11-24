// SPDX-License-Identifier: AGPL-3.0-only
import {createEffect,onCleanup} from "solid-js"
import type {IpcClient} from "@opencode/plugin/gui"
import {ImportPresentation,type Session} from "./contracts.js"
import {exactJSON} from "./strict-json.js"
/** No mutation at mount/poll. Only explicit owner clicks call start/answer.
 * Source text is rendered as text, never markup or executable instructions. */
export function importPanel(session:()=>Session,bridge:IpcClient<typeof ImportPresentation.spec>){
  const root=document.createElement("section"),status=document.createElement("p"),body=document.createElement("div")
  root.style.cssText="height:100%;overflow:auto;padding:0.75rem;overflow-wrap:anywhere"
  root.append(status,body)
  let epoch=0
  createEffect(()=>{
    const bound=session(),mine=++epoch
    let closed=false,busy=false,rendered=""
    const refresh=async()=>{
      if(closed||busy)return
      busy=true
      try{
        const reply=await bridge.view({session:bound})
        if(closed||mine!==epoch)return
        if(!reply.ok){status.textContent="Импорт недоступен: "+reply.code;body.replaceChildren();rendered="";return}
        const view=exactJSON(reply.pageJSON,()=>{throw Error("Invalid import view")})
        status.textContent="Импорт · "+(view.mode.phase??"не начат")+" · "+view.mode.role
        if(rendered===reply.pageJSON)return
        rendered=reply.pageJSON;body.replaceChildren()
        const warning=document.createElement("p")
        warning.textContent="Импорт переносит знания в канон, затем удаляет только сверенные агентские файлы или явно подтверждённые фрагменты. Исходная формулировка и защищённые оригиналы сохраняются. Закрой другие редакторы и агентов: ОС не исключает внешние записи, поэтому после проверок байтов/identity остаётся гонка. Обычная работа проекта заблокирована до завершения. Git исходной папки не создаётся."
        const exact=document.createElement("p");exact.textContent=view.warning
        body.append(warning,exact)
        if(view.mode.role==="planner"&&(view.mode.importId===null||view.state?.state?.declined)||
          view.mode.role==="awaiting-consent"){
          const label=document.createElement("label"),check=document.createElement("input")
          check.type="checkbox";label.append(check,document.createTextNode("Другие редакторы и агенты закрыты; понимаю перенос с удалением и остаточный риск."))
          const start=document.createElement("button");start.textContent="Начать импорт с последующей сверенной очисткой";start.disabled=true
          check.onchange=()=>{start.disabled=!check.checked}
          start.onclick=async()=>{
            start.disabled=true
            try{
              const result=await bridge.start({session:bound,intentId:view.startIntentId,
                warningDigest:view.warningDigest,editorsClosed:check.checked})
              if(closed||mine!==epoch)return
              status.textContent=result.ok?"Импорт начат; продолжи в этом чате.":"Начало не подтверждено: "+result.code
              rendered=""
            }catch{if(!closed&&mine===epoch)status.textContent="Исход неизвестен. Повтори тот же выбор, не создавая другую операцию."}
          }
          body.append(label,start)
          if(view.mode.role==="awaiting-consent"){
            const decline=document.createElement("button");decline.textContent="Не импортировать сейчас — продолжить с planner"
            decline.onclick=async()=>{
              decline.disabled=true
              try{
                const result=await bridge.decline({session:bound,warningDigest:view.warningDigest,version:view.mode.version})
                if(closed||mine!==epoch)return
                status.textContent=result.ok?"Отказ сохранён. Исходники не изменены; доступен planner.":"Выбор не подтверждён: "+result.code
                rendered=""
              }catch{if(!closed&&mine===epoch)status.textContent="Исход выбора неизвестен. Проверь каноническое состояние; новый выбор не отправлен."}
            }
            body.append(decline)
          }
        }
        const state=view.state?.state
        for(const question of state?.questions??[]){
          const section=document.createElement("section"),text=document.createElement("p")
          text.textContent=question.kind+": "+question.evidence;section.append(text)
          if(question.answer!==null){
            const answered=document.createElement("p");answered.textContent="Ответ: "+question.answer;section.append(answered)
          }else{
            const input=document.createElement("textarea"),answer=document.createElement("button")
            input.maxLength=8192;input.setAttribute("aria-label","Ответ на точный вопрос импорта")
            answer.textContent="Подтвердить этот ответ";const requestKey=crypto.randomUUID()
            answer.onclick=async()=>{
              if(!input.value.trim())return
              answer.disabled=true
              try{
                const result=await bridge.answer({session:bound,requestKey,importId:view.mode.importId,
                  version:view.mode.version,generation:view.mode.generation,questionId:question.id,
                  subject:question.subject,answer:input.value})
                if(closed||mine!==epoch)return
                status.textContent=result.ok?"Ответ сохранён.":"Ответ не подтверждён: "+result.code
                if(result.ok)rendered=""
              }catch{if(!closed&&mine===epoch)status.textContent="Исход ответа неизвестен; сохранены исходные request bytes. Не подменяй ответ."}
            }
            section.append(input,answer)
          }
          body.append(section)
        }
        if(state?.summary){
          const summary=document.createElement("p");summary.textContent="Сохранён итог импорта: "+state.summary;body.append(summary)
        }
        for(const source of state?.sources??[]){
          const section=document.createElement("section"),title=document.createElement("h3")
          title.textContent=source.path;section.append(title)
          for(const mapping of state.mappings.filter((v:any)=>v.sourceId===source.id)){
            const target=document.createElement("pre")
            target.textContent="Точный перенос → "+JSON.stringify(mapping.targets);section.append(target)
          }
          const item=state.cleanup.find((v:any)=>v.sourceId===source.id)
          if(item){
            const effect=document.createElement("p")
            effect.textContent=item.confirmedEvidence?"Очистка подтверждена: "+item.confirmedEvidence:
              "Подготовленная очистка: "+(item.after===null?"весь файл":"только подтверждённые диапазоны")+
              " · preimage "+item.before+" · remainder "+(item.after??"нет")
            section.append(effect)
            if(view.mode.role==="importer"&&view.mode.phase==="CLEANING"&&!item.confirmedEvidence)
              for(const recover of [false,true]){
                const button=document.createElement("button")
                button.textContent=recover?"Отдельно восстановить исходный intent после сбоя":"Очистить этот сверенный источник"
                button.onclick=async()=>{
                  button.disabled=true
                  try{
                    const result=await bridge.cleanup({session:bound,sourceId:source.id,version:view.mode.version,recover})
                    if(closed||mine!==epoch)return
                    const data=result.ok?exactJSON(result.pageJSON,()=>{throw Error("Invalid effect view")}):null
                    status.textContent=result.ok?"Исход cleanup: "+(data?.effect?.status??"неизвестен"):"Cleanup не подтверждён: "+result.code
                    rendered=""
                  }catch{if(!closed&&mine===epoch)status.textContent="Исход неизвестен. Не повторяй APPLY; используй отдельное recovery исходного intent."}
                }
                section.append(button)
              }
          }
          body.append(section)
        }
        if(view.mode.role==="importer"&&view.mode.phase==="FINALIZING"){
          const checkpoint=document.createElement("button")
          checkpoint.textContent="Зафиксировать только очистку в существующем Git / подтвердить отсутствие Git"
          checkpoint.onclick=async()=>{
            checkpoint.disabled=true
            try{
              const result=await bridge.checkpoint({session:bound,version:view.mode.version})
              if(closed||mine!==epoch)return
              status.textContent=result.ok?"Checkpoint сохранён. Чужие изменения не включены; оставшийся dirty удерживает завершение.":
                "Checkpoint не подтверждён: "+result.code
              rendered=""
            }catch{if(!closed&&mine===epoch)status.textContent="Исход Git writer неизвестен. Автоматического повторного commit нет."}
          }
          body.append(checkpoint)
        }
      }catch{if(!closed&&mine===epoch){status.textContent="Состояние импорта недоступно; работа не разблокирована.";body.replaceChildren();rendered=""}}
      finally{busy=false}
    }
    void refresh();const timer=setInterval(()=>void refresh(),3000)
    onCleanup(()=>{closed=true;clearInterval(timer)})
  })
  return root
}
