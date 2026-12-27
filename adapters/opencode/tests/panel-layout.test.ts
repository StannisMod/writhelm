// SPDX-License-Identifier: AGPL-3.0-only
// Component/style contracts only. linkedom has no layout/default scrolling implementation.
import test from "node:test"
import assert from "node:assert/strict"
import { promises as fs } from "node:fs"
import { randomUUID } from "node:crypto"
import { createRoot, createSignal } from "solid-js"
import { parseHTML } from "linkedom"
import type { IpcClient } from "@opencode/plugin/gui"
import { Review, ReviewDrafts, reply, type Session, type Reply } from "../src/contracts.js"
import { ReviewDraftStore } from "../src/review-drafts.js"
import { createHash } from "node:crypto"
import { nativePanel, type ExactLink } from "../src/panel.js"
import { completeBundle } from "../src/wire.js"

const raw = await fs.readFile(process.env.OC003_FAILED_BUNDLE ?? new URL("../../tests/fixtures/bundle.json", import.meta.url), "utf8")
const original = JSON.parse(raw).data, request = original.request
const reference = (value = original): ExactLink => ({ project: value.request.payload.projectId, requestId: value.request.key, requestDigest: value.request.payload.requestDigest, packetDigest: value.request.payload.packetDigest })
const session: Session = { key: "sidecar\nlayout-A", id: "layout-A", server: "sidecar", directory: "/synthetic/project-A", projectRoot: "/synthetic/project-A" }
const drain = async () => { for (let n = 0; n < 6; n++) await new Promise(r => setImmediate(r)) }

function mount(bundleRaw = raw, width = 800, height = 699, drafts?:IpcClient<typeof ReviewDrafts.spec>,language:()=>string=()=>"en",answerReply:Reply=reply(),statusFailures=0,sourceLanguage:string|undefined="en",
  extras?: { onFault?: (session: Session, code: string) => Promise<void>; inbox?: { items: any[]; topics?: { requestId: string; question: string }[] } }) {
  const { document, window } = parseHTML("<html><body><div id='host'></div></body></html>")
  Object.assign(globalThis, { document, window })
  const host = document.getElementById("host")! as HTMLElement
  // Reproduce the documented INPUT constraint, NOT fabricated computed geometry.
  Object.assign(host.style, { width: width + "px", height: height + "px", overflow: "hidden" })
  const calls: { method: string; input: any }[] = [], bundles = new Map<string, string>(),handles:string[]=[],resolved:any[]=[],loaded:any[]=[]
  const value = JSON.parse(bundleRaw).data; bundles.set(value.request.key, bundleRaw)
  let setSession!: (s: Session) => void, setLink!: (link: ExactLink) => void, dispose!: () => void, root!: HTMLElement
  const bridge: IpcClient<typeof Review.spec> = {
    state: () => undefined, on: () => () => {},
    status: async input => { calls.push({ method: "status", input });if(statusFailures-->0)return reply("UNAVAILABLE");return reply("OK", { pageJSON: JSON.stringify({ formatVersion: 1, kind: "read", basis: { algorithm: "sha1", hex: "a".repeat(40) }, operation: "list_projects", data: { complete: true, nextCursor: null, snapshotId: randomUUID(), items: [{ projectId: value.request.payload.projectId }] } }) }) },
    pending: async input => { calls.push({ method: "pending", input }); return reply("OK", {
      pageJSON: JSON.stringify({ formatVersion: 1, kind: "read", basis: { algorithm: "sha1", hex: "a".repeat(40) }, operation: "list_requests", data: { complete: true, nextCursor: null, snapshotId: randomUUID(), items: extras?.inbox?.items ?? [] } }),
      resultJSON: JSON.stringify({ kind: "inbox-topics", topics: extras?.inbox?.topics ?? [] }) }) },
    open: async input => { calls.push({ method: "open", input });const handle=randomUUID();handles.push(handle);return reply("OK", { handle, bundleJSON: bundles.get(input.requestId)!,
      pageJSON:sourceLanguage?JSON.stringify({formatVersion:1,language:sourceLanguage,scope:{storeId:"00000000-0000-0000-0000-000000000001",
        projectId:value.request.payload.projectId,sessionID:input.session.id,requestId:input.requestId,
        requestDigest:input.requestDigest,packetDigest:input.packetDigest}}):"" }) },
    answer: async input => { calls.push({ method: "answer", input }); return answerReply },
    dismiss: async input => { calls.push({ method: "dismiss", input }); return reply() },
    connect: async () => reply(), setup: async () => reply(), reconcile: async () => reply(), rotate: async () => reply(),
    workList: async () => reply("UNCONFIGURED"),workOpen: async () => reply("UNCONFIGURED"),
    workBody: async () => reply("UNCONFIGURED"),
  }
  createRoot(d => {
    dispose = d
    const [current, changeSession] = createSignal(session), [link, changeLink] = createSignal(reference(value))
    setSession = changeSession; setLink = changeLink
    root = nativePanel(current, bridge, link,async(bound,ref)=>{loaded.push({bound,ref})},drafts,language,(bound,ref,message)=>{resolved.push({bound,ref,message})},extras?.onFault); host.append(root)
  })
  const control = (label: string) => [...root.querySelectorAll("button")].find(b => b.textContent === label)!
  const pre = (label: string) => [...root.querySelectorAll("h3")].find(h => h.textContent === label)!.nextElementSibling as HTMLPreElement
  return { document, window, host, root, calls, bundles,handles,resolved,loaded, setSession, setLink, dispose, control, pre }
}

test("decision transition: only confirmed success for this exact request closes; pending/refused replies retain the panel",async()=>{
  const ref=reference(),receipt=(id=ref.requestId)=>JSON.stringify({
    formatVersion:1,kind:"settled",authenticatedByCredentialId:randomUUID(),commandReplayed:false,fingerprint:"a".repeat(64),
    identity:{operation:"resolve_approval",principalId:randomUUID(),projectId:ref.project,requestKey:randomUUID()},
    outcome:{domainReplayed:false,kind:"success",operation:"resolve_approval",result:id},
    publication:{algorithm:"sha1",hex:"a".repeat(40)},validatedAt:{algorithm:"sha1",hex:"b".repeat(40)}})
  for(const [result,expected]of [
    [reply("OK",{resultJSON:receipt()}),1],
    [reply("UNAVAILABLE",{pending:true}),0],
    [reply("DOMAIN_REJECTED"),0],
    [reply("OK",{resultJSON:receipt(randomUUID())}),0]
  ] as const){
    const f=mount(raw,800,699,undefined,undefined,result)
    try{
      await drain();f.control("Утвердить").click();await drain()
      assert.equal(f.calls.filter(c=>c.method==="answer").length,1)
      assert.equal(f.resolved.length,expected)
      if(expected){assert.deepEqual(f.resolved[0].ref,ref);assert.equal(f.resolved[0].message,"Контракт утверждён.")}
    }finally{f.dispose()}
  }
})

test("native reload: transient read availability retries only connection reads, never an owner decision",async()=>{
  const f=mount(raw,800,699,undefined,undefined,reply(),2)
  try{
    const deadline=Date.now()+4000
    while((f.root.querySelector("fieldset")!.hidden||f.root.querySelector("fieldset")!.disabled||!f.root.querySelector("[data-item-id]"))&&Date.now()<deadline)
      await new Promise(resolve=>setTimeout(resolve,10))
    assert.equal(f.root.querySelector("fieldset")!.hidden,false)
    assert.equal(f.root.querySelector("fieldset")!.disabled,false)
    assert.equal(f.calls.filter(c=>c.method==="status").length,3)
    assert.equal(f.calls.filter(c=>c.method==="open").length,1)
    assert.equal(f.calls.filter(c=>c.method==="answer").length,0)
    assert.equal(f.root.textContent!.includes("Решение не подтверждено"),false)
  }finally{f.dispose()}
})

test("draft component: close flushes exact comments, reopening restores, another revision starts empty without assent",async()=>{
  const rows=new Map<string,string>(),key=(kind:string,k:string)=>kind+":"+k
  const store=new ReviewDraftStore({
    read:async(kind:string,k:string)=>rows.get(key(kind,k)),
    retain:async(kind:string,k:string,raw:string)=>{rows.set(key(kind,k),raw);return true},
    replace:async(kind:string,k:string,expected:string,raw:string)=>{
      assert.equal(createHash("sha256").update(rows.get(key(kind,k))!).digest("hex"),expected)
      rows.set(key(kind,k),raw);return true
    }})
  const scoped=(input:any)=>({storeId:"store",projectId:reference().project,controllerId:"controller",
    sessionID:input.session.id,requestId:input.requestId,requestDigest:input.requestDigest,packetDigest:input.packetDigest})
  const items=new Set<string>(request.payload.packet.items.map((i:any)=>i.id))
  const port={load:async(input:any)=>reply("OK",{pageJSON:JSON.stringify(await store.load(scoped(input),items))}),
    save:async(input:any)=>reply("OK",{pageJSON:JSON.stringify(await store.save(scoped(input),input.expectedDigest,
      {comments:input.comments,reason:input.reason},items))})} as unknown as IpcClient<typeof ReviewDrafts.spec>
  const f=mount(raw,800,699,port)
  await drain()
  const text="Точное замечание.\r\nСохранить привязку."
  const area=f.root.querySelector("[data-item-id] textarea") as HTMLTextAreaElement
  assert.equal(area.disabled,false);area.value=text;area.dispatchEvent(new f.window.Event("input"))
  f.dispose();await drain();assert.equal(f.calls.filter(c=>c.method==="answer").length,0)
  const g=mount(raw,800,699,port)
  try{
    await drain()
    assert.equal((g.root.querySelector("[data-item-id] textarea") as HTMLTextAreaElement).value,text)
    assert.equal(g.control("Утвердить").hidden,true)
    const next=JSON.parse(raw);next.data.request.key=randomUUID();next.data.request.payload.packetDigest="f".repeat(64)
    g.bundles.set(next.data.request.key,JSON.stringify(next));g.setLink(reference(next.data));await drain()
    assert.equal((g.root.querySelector("[data-item-id] textarea") as HTMLTextAreaElement).value,"")
    assert.equal(g.calls.filter(c=>c.method==="answer").length,0)
  }finally{g.dispose()}
})

test("point objection: only one context action, no permanent field, exact inline placeholder and keyboard access",async()=>{
  const f=mount()
  try{
    await drain()
    const point=f.root.querySelector("[data-item-id]") as HTMLElement
    const area=point.querySelector("textarea")!
    assert.equal(area.hidden,true)
    assert.equal(area.placeholder,"Ваше замечание к этому пункту")
    const pointHeading=point.querySelector("h3")!.textContent!
    assert.ok(pointHeading.length>0)
    assert.equal(pointHeading.includes(request.payload.packet.items[0].target.clauseId),false,"internal clauseId is not shown in heading")
    assert.equal(pointHeading.includes("evreg-"),false)
    const noteButton=[...point.querySelectorAll("button")].find(b=>b.textContent==="Замечание") as HTMLButtonElement
    assert.ok(noteButton,"visible comment button on every item card")
    const event=new f.window.Event("contextmenu",{bubbles:true,cancelable:true})
    point.dispatchEvent(event)
    assert.equal(event.defaultPrevented,true)
    const menu=f.root.querySelector('[role="menu"]') as HTMLElement
    assert.equal(menu.hidden,false)
    const actions=menu.querySelectorAll('[role="menuitem"]')
    assert.equal(actions.length,1);assert.equal(actions[0].textContent,"возразить")
    ;(actions[0] as HTMLButtonElement).click();await drain()
    assert.equal(menu.hidden,true);assert.equal(area.hidden,false)
    assert.equal(area.parentElement,point)
    area.value="Точное возражение";area.dispatchEvent(new f.window.Event("input"))
    assert.equal(f.control("Вернуть с замечаниями").hidden,false)
    area.value="";area.dispatchEvent(new f.window.Event("input"))
    assert.equal(area.placeholder,"Ваше замечание к этому пункту");assert.equal(area.hidden,false)
    assert.equal(f.control("Утвердить").hidden,false)
    assert.equal(f.calls.filter(c=>c.method==="answer").length,0)
    const keyboard=new f.window.Event("keydown",{bubbles:true,cancelable:true})
    Object.defineProperties(keyboard,{key:{value:"F10"},shiftKey:{value:true}})
    point.dispatchEvent(keyboard);assert.equal(keyboard.defaultPrevented,true);assert.equal(menu.hidden,false)
    const escape=new f.window.Event("keydown",{bubbles:true,cancelable:true})
    Object.defineProperty(escape,"key",{value:"Escape"})
    menu.dispatchEvent(escape);assert.equal(menu.hidden,true)
  }finally{f.dispose()}
})

test("one selectable canonical document plane: question/scope visible, context collapsed, clean item cards, no JSON dumps",async()=>{
  const f=mount()
  try{
    await drain()
    assert.equal(f.root.style.userSelect,"text")
    for(const label of ["Вопрос","Область решения"]){
      const h=[...f.root.querySelectorAll("h3")].find(x=>x.textContent===label)!
      assert.ok(h,"visible heading "+label)
      assert.equal(h.closest("details"),null,label+" is immediately visible outside <details>")
    }
    const explanations=[...f.root.querySelectorAll("details")].find(d=>d.querySelector("summary")?.textContent==="Причины, последствия и альтернативы")!
    assert.ok(explanations)
    assert.equal(explanations.hasAttribute("open"),false)
    assert.ok(explanations.textContent!.includes(request.payload.packet.rationale))
    assert.ok(explanations.textContent!.includes("Последствия для продукта"))
    for(const point of f.root.querySelectorAll<HTMLElement>("[data-item-id]")){
      assert.equal(point.style.userSelect,"text")
      assert.ok(point.style.border,"item card has a visible boundary")
      const text=point.querySelector<HTMLElement>("[data-canonical-text]")!
      assert.ok(text);assert.equal(text.style.userSelect,"text")
      assert.equal(text.closest("details"),null,"canonical wording is directly readable, not a second collapsed card plane")
      const menuEvent=new f.window.Event("contextmenu",{bubbles:true,cancelable:true})
      text.dispatchEvent(menuEvent)
      assert.equal((f.root.querySelector('[role="menu"]') as HTMLElement).hidden,false,"right-click exact wording opens objection menu")
    }
    assert.equal(f.root.textContent!.includes("Complete canonical packet"),false)
    assert.equal(f.root.textContent!.includes("Идентификаторы и статус"),false)
    assert.equal(f.root.textContent!.includes("Исходный текст · точная версия"),false)
    assert.equal(f.calls.filter(c=>c.method==="answer").length,0)
  }finally{f.dispose()}
})

test("localized document: exact item mapping, source disclosure, inline context objection and no assent",async()=>{
  const value=JSON.parse(raw),packet=value.data.request.payload.packet
  packet.presentations=[{language:"ru",sourceLanguage:"en",items:packet.items.map((item:any,index:number)=>({
    itemId:item.id,title:"Русский заголовок "+index,text:"Точная русская формулировка "+index+".\nВторая строка."
  }))}]
  const f=mount(JSON.stringify(value),800,699,undefined,()=>"ru-RU")
  try{
    await drain()
    const points=[...f.root.querySelectorAll<HTMLElement>("[data-item-id]")]
    assert.equal(points.length,packet.items.length)
    for(const [index,point]of points.entries()){
      assert.equal(point.dataset.itemId,packet.items[index].id)
      assert.equal(point.querySelector("[data-canonical-text]")!.textContent,packet.presentations[0].items[index].text)
      assert.ok(point.querySelector("h3")!.textContent!.includes("Русский заголовок "+index))
      assert.equal(point.style.userSelect,"text")
    }
    // Single plane language switch: original replaces text inside the same cards, never a second sheet.
    const originalButton=f.control("Оригинал") as HTMLButtonElement
    assert.ok(originalButton);originalButton.click();await drain()
    for(const [index,point]of points.entries()){
      assert.equal(point.querySelector("[data-canonical-text]")!.textContent,value.data.materials[index].fragments[0].text)
      assert.ok(point.querySelector("h3")!.textContent!.includes("evreg-")===false)
    }
    f.control("Перевод").click();await drain()
    for(const [index,point]of points.entries())
      assert.equal(point.querySelector("[data-canonical-text]")!.textContent,packet.presentations[0].items[index].text)
    const point=points[0],area=point.querySelector("textarea")!
    assert.equal(area.hidden,true)
    point.querySelector("[data-canonical-text]")!.dispatchEvent(new f.window.Event("contextmenu",{bubbles:true,cancelable:true}))
    const menu=f.root.querySelector<HTMLElement>('[role="menu"]')!
    assert.equal(menu.hidden,false);assert.equal(menu.querySelectorAll('[role="menuitem"]').length,1)
    ;(menu.querySelector("button") as HTMLButtonElement).click();await drain()
    assert.equal(area.hidden,false);assert.equal(area.placeholder,"Ваше замечание к этому пункту")
    assert.equal(area.closest("[data-item-id]")!.getAttribute("data-item-id"),packet.items[0].id)
    assert.equal(f.calls.filter(c=>c.method==="answer").length,0)
  }finally{f.dispose()}
})

test("unprepared language (ReviewDisplayPending) never publishes raw source, answers or shown ack, never dismisses handle, and recovers",async()=>{
  const f=mount(raw,800,699,undefined,()=>"ru")
  try{
    await drain()
    assert.equal(f.root.textContent!.includes("Перевод этой версии отсутствует"),false)
    assert.ok(f.root.textContent!.includes("готовится"))
    assert.ok(!f.root.textContent!.includes(original.materials[0].fragments[0].text),"raw untranslated source is not published")
    assert.equal(f.root.querySelectorAll("[data-item-id]").length,0)
    assert.equal(f.root.querySelectorAll("[data-canonical-text]").length,0)
    assert.equal(f.root.querySelector("fieldset")!.hidden,true)
    assert.equal(f.loaded.length,0)
    assert.equal(f.calls.filter(c=>c.method==="dismiss").length,0,"transient presentation preparation keeps the exact handle alive")
    assert.equal(f.calls.filter(c=>c.method==="answer").length,0)

    // Presentation arrives: explicit Refresh recovers without dismissing or sending an answer.
    const ready=JSON.parse(raw)
    ready.data.request.payload.packet.presentations=[{language:"ru",sourceLanguage:"en",items:[{
      itemId:ready.data.request.payload.packet.items[0].id,title:"Русский заголовок",text:"Точный русский текст пункта."
    }]}]
    f.bundles.set(ready.data.request.key,JSON.stringify(ready))
    f.control("Обновить").click();await drain()
    assert.equal(f.root.querySelectorAll("[data-item-id]").length,ready.data.request.payload.packet.items.length)
    assert.equal(f.loaded.length,1,"shown acknowledgement only after a complete rendered presentation")
    assert.equal(f.calls.filter(c=>c.method==="answer").length,0)
  }finally{f.dispose()}
  await drain()
  assert.equal(f.calls.filter(c=>c.method==="dismiss").length,1,"exactly one active handle dismissed on dispose, no double dismiss")
})

test("invalid preparation is an explicit error, never a read-only approval or owner repair task",async()=>{
  const value=JSON.parse(raw)
  value.data.actionable=false;value.data.blockers=["UNAPPROVED_INPUT"]
  value.data.approvalBlockers=["UNAPPROVED_INPUT"];value.data.feedbackAllowed=true
  let stored={digest:"",reason:"",comments:[] as {itemId:string;text:string}[]},saves=0
  const port={load:async()=>reply("OK",{pageJSON:JSON.stringify(stored)}),
    save:async(input:any)=>{
      assert.equal(input.expectedDigest,stored.digest);saves++
      stored={digest:"b".repeat(64),reason:input.reason,comments:input.comments}
      return reply("OK",{pageJSON:JSON.stringify({digest:stored.digest})})
    }} as unknown as IpcClient<typeof ReviewDrafts.spec>
  const f=mount(JSON.stringify(value),800,699,port,()=>"en")
  await drain()
  assert.ok(f.root.textContent!.includes("Запрос не готов к решению"))
  assert.ok(f.root.textContent!.includes("не вопрос к вам"))
  assert.equal(f.root.textContent!.includes("UNAPPROVED_INPUT"),false,"machine error codes are not shown to the owner")
  assert.equal(f.root.textContent!.includes("APPROVAL_PREPARATION_FAILED"),false)
  assert.equal(f.root.textContent!.includes("Перевод этой версии отсутствует"),false)
  assert.equal(f.root.querySelector("fieldset")!.hidden,true)
  assert.equal(f.root.querySelectorAll("[data-item-id]").length,0)
  assert.equal(f.loaded.length,0)
  assert.equal(f.calls.filter(c=>c.method==="dismiss").length,1)
  assert.equal(f.calls.filter(c=>c.method==="answer").length,0)
  assert.equal(saves,0)
  f.dispose()
  await drain()
  assert.equal(f.calls.filter(c=>c.method==="dismiss").length,1,"already discarded handle is not dismissed twice on dispose")
})

test("per-item explanation stays in packet data and out of the decision panel (owner 2026-12-21)",async()=>{
  const value=JSON.parse(raw),packet=value.data.request.payload.packet
  packet.consequences=[];packet.alternatives=[]
  packet.presentations=[{language:"ru",sourceLanguage:"en",items:packet.items.map((item:any)=>({
    itemId:item.id,title:"Правило",text:"Нормативный текст.",explanation:"Содержательная причина этого правила."
  }))}]
  const f=mount(JSON.stringify(value),800,699,undefined,()=>"ru")
  try{
    await drain()
    const point=f.root.querySelector("[data-item-id]")!
    assert.equal(point.querySelector("[data-canonical-text]")!.textContent,"Нормативный текст.")
    assert.equal(point.textContent!.includes("Содержательная причина"),false)
    assert.equal(f.root.textContent!.includes("Пояснение к пункту"),false)
    assert.equal(f.root.textContent!.includes("Почему предложено это правило"),false)
    assert.ok(f.root.textContent!.includes("Содержательные альтернативы не заявлены."))
    assert.equal(f.root.textContent!.includes("Содержательная причина"),false,"per-item explanation is not rendered anywhere in the panel")
  }finally{f.dispose()}
})

test("review actions: inline exact-item comments, no radio defaults and mandatory rejection reason",async()=>{
  const f=mount()
  try{
    await drain()
    assert.equal(f.root.querySelectorAll('input[type="radio"]').length,0)
    f.control("Отклонить").click();await drain()
    assert.equal(f.calls.filter(c=>c.method==="answer").length,0)
    const reason=f.root.querySelector('[aria-label="Причина отклонения"]') as HTMLTextAreaElement
    assert.equal(reason.hidden,false);reason.value="Нужно пересмотреть границы."
    f.control("Отклонить").click();await drain()
    assert.equal(f.calls.find(c=>c.method==="answer")!.input.reason,reason.value)
  }finally{f.dispose()}
  const g=mount()
  try{
    await drain()
    const area=g.root.querySelector("[data-item-id] textarea") as HTMLTextAreaElement
    area.value="Исправить этот пункт.";area.dispatchEvent(new g.window.Event("input"))
    assert.equal(g.control("Утвердить").hidden,true);assert.equal(g.control("Отклонить").hidden,true)
    assert.equal(g.control("Вернуть с замечаниями").hidden,false)
    g.control("Вернуть с замечаниями").click();await drain()
    const answer=g.calls.find(c=>c.method==="answer")!.input
    assert.equal(answer.choice,"changes-required");assert.equal(answer.comments[0].itemId,request.payload.packet.items[0].id)
  }finally{g.dispose()}
})

test("linked review: unchanged unapproved points stay scoped, comments stay at exact points, projection tampering refuses",async()=>{
  // Schema-shaped component fixture only. Real service correspondence/admission is tested by JVM/HTTP.
  const fixture=JSON.parse(raw),old=JSON.parse(raw).data.request
  fixture.data.request.key=randomUUID()
  const p=fixture.data.request.payload.packet
  const changes=p.items.map((item:any)=>{
    const previousItemId=item.id;item.id=randomUUID()
    return {previousItemId,itemId:item.id,disposition:"unchanged",explanation:"Пункт ещё требует решения."}
  })
  p.followup={requestId:old.key,requestDigest:old.payload.requestDigest,packetDigest:old.payload.packetDigest,items:changes}
  const comment="Замечание к конкретному прежнему пункту."
  const previous={link:p.followup,request:old,materials:JSON.parse(raw).data.materials,
    resolution:{formatVersion:1,family:"resolutions",key:old.key,payload:{actorId:randomUUID(),
      answer:{kind:"changes-required",comments:[{itemId:changes[0].previousItemId,text:comment}]},approved:[]}}}
  fixture.data.followupJSON=JSON.stringify(previous)
  const linked=JSON.stringify(fixture),f=mount(linked)
  try{
    await drain()
    const group=[...f.root.querySelectorAll("details")].find(d=>d.querySelector("summary")?.textContent==="Неизменённые пункты, входящие в решение")!
    assert.equal(group.hasAttribute("open"),false)
    assert.equal(group.querySelectorAll("[data-item-id]").length,p.items.length)
    assert.ok(group.querySelector(`[data-item-id="${changes[0].itemId}"]`)!.textContent!.includes(comment))
    assert.ok(f.root.textContent!.includes("входят в это согласование"))
    assert.equal(f.calls.filter(c=>c.method==="answer").length,0)
    for(const mutate of [
      (v:any)=>{delete v.data.followupJSON},
      (v:any)=>{const previous=JSON.parse(v.data.followupJSON);previous.request.payload.requestDigest="f".repeat(64);v.data.followupJSON=JSON.stringify(previous)},
      (v:any)=>{const previous=JSON.parse(v.data.followupJSON);previous.materials=[];v.data.followupJSON=JSON.stringify(previous)},
      (v:any)=>{v.data.request.payload.packet.followup.items[0].previousItemId=randomUUID()}
    ]){
      const invalid=JSON.parse(linked);mutate(invalid);const r=invalid.data.request
      assert.throws(()=>completeBundle(JSON.stringify(invalid),r.key,r.payload.requestDigest,r.payload.packetDigest,r.payload.projectId))
    }
  }finally{f.dispose()}
})

test("layout: own border-box viewport remains constrained under normal, small and narrow hidden hosts", async () => {
  for (const [width, height] of [[800, 699], [320, 240], [160, 120]]) {
    const f = mount(raw, width, height)
    try {
      await drain()
      assert.equal(f.root.parentElement, f.host)
      assert.equal(f.root.style.height, "100%", "A hidden host requires plugin-owned constrained height")
      assert.equal(f.root.style.width, "100%")
      assert.equal(f.root.style.boxSizing, "border-box", "Padding cannot grow beyond the supplied viewport")
      assert.equal(f.root.style.minHeight, "0"); assert.equal(f.root.style.minWidth, "0")
      assert.equal(f.root.style.maxWidth, "100%")
      assert.equal(f.root.style.overflowY, "auto"); assert.equal(f.root.style.overflowX, "auto")
      assert.equal(f.host.style.overflow, "hidden", "The plugin must not change its host wrapper")
      assert.ok(f.root.contains(f.root.querySelector("fieldset")))
      assert.equal(f.root.querySelectorAll("fieldset").length,1,"exactly one fieldset in the review panel")
      assert.equal(f.root.textContent!.includes("Complete canonical packet"),false)
    } finally { f.dispose() }
  }
})

test("navigation: labelled root is a native tab stop; wheel and navigation keys are not intercepted or assent", async () => {
  const f = mount()
  try {
    await drain(); assert.equal(f.root.getAttribute("aria-label"), "Writhelm exact native review")
    assert.equal(f.root.getAttribute("tabindex"), "0", "Native keyboard scrolling needs a focusable scroll owner")
    assert.notEqual(typeof f.root.onwheel, "function"); assert.notEqual(typeof f.root.onkeydown, "function")
    const events = [new f.window.Event("wheel", { bubbles: true, cancelable: true }), ...["PageDown", "PageUp", "Home", "End", "ArrowDown", "ArrowUp"].map(key => Object.assign(new f.window.Event("keydown", { bubbles: true, cancelable: true }), { key }))]
    for (const event of events) { f.root.dispatchEvent(event); assert.equal(event.defaultPrevented, false) }
    await drain(); assert.equal(f.calls.filter(c => c.method === "answer" || c.method === "dismiss").length, 0)
    assert.equal(f.root.querySelectorAll('input[type="radio"]:checked').length, 0)
    // No scrollTop/visibility assertion: linkedom cannot execute native wheel/keyboard defaults.
  } finally { f.dispose() }
})

test("preservation: question, scope, context and exact source fragments survive without raw JSON/reference dumps", async () => {
  const f = mount()
  try {
    await drain(); const packet = request.payload.packet
    for (const [label, value] of [["Вопрос", packet.question], ["Область решения", packet.scope], ["Причины предложения", packet.rationale], ["Последствия для продукта", packet.consequences.join("\n")], ["Содержательные альтернативы", packet.alternatives.join("\n")], ["Что ещё не определено", packet.uncertainties.join("\n")]]) if(value) assert.equal(f.pre(label).textContent, value)
    assert.equal(f.pre("Вопрос").closest("details"), null)
    assert.equal(f.pre("Область решения").closest("details"), null)
    assert.ok(f.pre("Причины предложения").closest("details"), "rationale lives in the collapsed context block")
    assert.equal(f.pre("Причины предложения").closest("details")!.hasAttribute("open"), false)
    for (const material of original.materials)
      for (const fragment of material.fragments) assert.ok([...f.root.querySelectorAll("div[data-canonical-text]")].some(p => p.textContent === fragment.text))
    assert.equal(f.root.textContent!.includes(raw), false, "raw bundleJSON dump is never rendered")
    assert.equal(f.root.textContent!.includes(request.key), false, "request UUID is never rendered")
    assert.equal(f.root.textContent!.includes(original.materials[0].reference.contentDigest), false, "content digest hex is never rendered")
    assert.ok(f.root.style.fontFamily.includes("system-ui"))
    assert.equal(f.pre("Область решения").tagName,"DIV")
    assert.ok(f.pre("Область решения").querySelector("span"))
    const pres = [...f.root.querySelectorAll<HTMLElement>("[data-prose]")]
    assert.ok(pres.length > 0)
    for (const p of pres) {
      assert.equal(p.style.whiteSpace, "pre-wrap"); assert.equal(p.style.overflowWrap, "anywhere")
      assert.equal(p.style.wordBreak, "normal"); assert.equal(p.style.maxWidth, "100%")
      assert.ok(!p.style.maxHeight && !p.style.textOverflow && !p.style.overflow, "Do not crop/ellipsis prose blocks")
    }
    const children = [...f.root.children]
    const contentSection = f.pre("Вопрос").parentElement!
    assert.equal(f.pre("Вопрос").parentElement!.parentElement, f.root)
    assert.ok(children.indexOf(f.root.querySelector("fieldset")!) > children.indexOf(contentSection))
    assert.ok(f.pre("Последствия для продукта").closest("details")?.contains(f.pre("Последствия для продукта")))
  } finally { f.dispose() }
})

test("preservation: long unbroken Unicode/source is never rewritten to fit and JSON dump is absent", async () => {
  // Synthetic schema-shaped component input, NOT a newly canonically verified request/digest.
  const fixture = JSON.parse(raw), body = "\ufeffe\u0301\r\n" + "unbroken-".repeat(2048) + "\t終わり\r\n"
  fixture.data.materials[0].fragments[0].text = body
  fixture.data.request.payload.generations[0].generation = 1234567
  const largeRaw = JSON.stringify(fixture).replace('"generation":1234567', '"generation":9007199254740993')
  const f = mount(largeRaw, 160, 120)
  try {
    await drain(); const canonical = [...f.root.querySelectorAll<HTMLElement>("div[data-canonical-text]")].find(p => p.textContent === body)!
    assert.ok(canonical)
    assert.equal(canonical.style.overflowWrap, "anywhere")
    assert.equal(f.root.textContent!.includes("Complete canonical packet"), false)
    assert.equal(f.root.textContent!.includes('"generation"'), false)
  } finally { f.dispose() }
})

test("layout: fieldset, exact-anchor labels, buttons and input widths cannot force narrow min-content expansion", async () => {
  const f = mount(raw, 160, 120)
  try {
    await drain(); const fieldset = f.root.querySelector("fieldset")!
    assert.equal(fieldset.style.minInlineSize, "0"); assert.equal(fieldset.style.minWidth, "0")
    assert.equal(fieldset.style.width, "100%"); assert.equal(fieldset.style.boxSizing, "border-box")
    for (const e of f.root.querySelectorAll<HTMLElement>("button,input[aria-label],textarea,label,fieldset")) {
      assert.equal(e.style.maxWidth, "100%")
      assert.equal(e.style.boxSizing, "border-box")
    }
    for (const b of f.root.querySelectorAll("button")) { assert.equal(b.style.whiteSpace, "normal"); assert.equal(b.style.overflowWrap, "anywhere") }
    for (const area of f.root.querySelectorAll("textarea")) { assert.equal(area.style.width, "100%"); assert.equal(area.style.resize, "vertical") }
    assert.equal(f.root.style.overflowWrap, "anywhere")
  } finally { f.dispose() }
})

test("binding: layout retains closed/no-default choices and exact comment/handle identity; disposal is not an answer", async () => {
  const f = mount()
  try {
    await drain()
    assert.equal(f.root.querySelectorAll('input[type="radio"]').length,0)
    assert.equal(f.calls.filter(c=>c.method==="answer").length,0)
    // Synthetic component event test only, not a claim of visible host click/keyboard navigation.
    const area = f.root.querySelector("[data-item-id] textarea")! as HTMLTextAreaElement; area.value = "Retain this exact anchored correction\r\n";area.dispatchEvent(new f.window.Event("input"))
    assert.ok(area.getAttribute("aria-label")!.startsWith("Замечание к пункту:"))
    assert.equal(area.getAttribute("aria-label")!.includes(request.payload.packet.items[0].target.clauseId),false)
    const handle = f.handles[0]
    f.control("Вернуть с замечаниями").click(); await drain()
    assert.deepEqual(f.calls.filter(c => c.method === "answer").map(c => c.input), [{ session, handle, choice: "changes-required", comments: [{ itemId: request.payload.packet.items[0].id, text: area.value }] }])
    assert.equal(f.calls.filter(c => c.method === "answer").length, 1)
  } finally { f.dispose() }
  await drain();assert.equal(f.calls.filter(c=>c.method==="dismiss").length,1)
})

test("binding: reactive session and changed-packet link discard selections rather than remap old answers", async () => {
  const f = mount()
  try {
    await drain(); const oldArea = f.root.querySelector('[data-item-id] textarea')! as HTMLTextAreaElement
    oldArea.value="old request draft";oldArea.dispatchEvent(new f.window.Event("input"))
    const oldHandle = f.handles[0]
    const nextSession = { ...session, key: "sidecar\nlayout-B", id: "layout-B", directory: "/synthetic/project-B", projectRoot: "/synthetic/project-B" }
    f.setSession(nextSession); await drain()
    assert.equal(f.root.querySelectorAll('input[type="radio"]:checked').length, 0)
    assert.equal((f.root.querySelector('[data-item-id] textarea') as HTMLTextAreaElement).value,"")
    assert.ok(f.calls.some(c => c.method === "dismiss" && c.input.handle === oldHandle && c.input.session.key === session.key))
    // Same component, newly provided packet identity; no canonical publication claimed by this port.
    const next = JSON.parse(raw).data; next.request.key = randomUUID(); next.request.payload.requestDigest = "d".repeat(64); next.request.payload.packetDigest = "e".repeat(64)
    const envelope = JSON.parse(raw); envelope.data = next; f.bundles.set(next.request.key, JSON.stringify(envelope))
    f.setLink(reference(next)); await drain()
    assert.equal(f.root.querySelectorAll('input[type="radio"]:checked').length, 0)
    assert.equal(f.calls.filter(c => c.method === "answer").length, 0)
    assert.equal(f.calls.filter(c => c.method === "open").at(-1)!.input.session.key, nextSession.key)
    assert.equal(f.calls.filter(c => c.method === "open").at(-1)!.input.requestDigest, next.request.payload.requestDigest)
    assert.equal(f.root.querySelector("[data-canonical-text]")!.textContent, next.materials[0].fragments[0].text)
    assert.ok(!f.root.textContent!.includes(next.request.key))
  } finally { f.dispose() }
  assert.equal(f.calls.filter(c => c.method === "answer").length, 0)
})

test("decision panel carries no qualification prose (owner 2026-12-21): held gates stay documented, not on the approval surface", async () => {
  const f = mount()
  try {
    await drain()
    assert.ok(![...f.root.querySelectorAll("h3")].some(h => h.textContent === "Limits / known gate"))
    assert.equal(f.root.textContent!.includes("not proof of semantic sufficiency"), false)
    assert.equal(f.root.textContent!.includes("cooperative, not physical-human proof"), false)
    assert.equal(f.root.textContent!.includes("L001 historical startup timeout"), false)
  } finally { f.dispose() }
})

function multiItemFixture(count: number, options?: { clausePrefix?: string; translatedRu?: boolean; feedbackAllowed?: boolean; resolution?: any | ((items: any[]) => any) }) {
  const fixture = JSON.parse(raw), baseItem = fixture.data.request.payload.packet.items[0], baseMaterial = fixture.data.materials[0]
  const items: any[] = [], materials: any[] = [], translations: any[] = []
  for (let i = 0; i < count; i++) {
    const id = randomUUID(), item = JSON.parse(JSON.stringify(baseItem)), material = JSON.parse(JSON.stringify(baseMaterial))
    item.id = id
    if (options?.clausePrefix) {
      item.target.clauseId = options.clausePrefix + "-" + String(i + 1).padStart(3, "0")
      material.reference.clauseId = item.target.clauseId
    }
    material.fragments[0].text = (options?.clausePrefix ? item.target.clauseId + " — " : "Заголовок ") + "Тема пункта " + (i + 1) + "\nТочный текст пункта " + (i + 1) + "."
    items.push(item); materials.push(material)
    translations.push({ itemId: id, title: "Пункт решения " + (i + 1), text: "Русский текст пункта " + (i + 1) + "." })
  }
  const p = fixture.data.request.payload.packet
  p.items = items
  if (options?.translatedRu) p.presentations = [{ language: "ru", sourceLanguage: "en", items: translations }]
  if (options?.feedbackAllowed !== undefined) fixture.data.feedbackAllowed = options.feedbackAllowed
  if (typeof options?.resolution === "function") fixture.data.resolution = options.resolution(p.items)
  else if (options?.resolution) fixture.data.resolution = options.resolution
  fixture.data.materials = materials
  return JSON.stringify(fixture)
}

test("human-only surface: real clause codes, UUIDs, hashes and machine codes never appear in textContent; dismiss returns to inbox", async () => {
  const bundle = multiItemFixture(5, { clausePrefix: "evreg", translatedRu: true })
  const value = JSON.parse(bundle).data, requestId = value.request.key
  const f = mount(bundle, 900, 800, undefined, () => "ru", undefined, 0, "en", {
    inbox: { items: [{ id: requestId, requestDigest: value.request.payload.requestDigest, packetDigest: value.request.payload.packetDigest, pending: true }],
      topics: [{ requestId, question: "Утвердить правила регистрации на события?" }] } })
  try {
    await drain()
    const text = f.root.textContent!
    assert.equal(/evreg-/i.test(text), false, "evreg clause codes are never visible: " + text.slice(0, 200))
    assert.equal(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(text), false, "no UUID is visible")
    assert.equal(/\b[a-f0-9]{64}\b/i.test(text), false, "no 64-hex digest is visible")
    for (const code of ["STALE_VIEW", "UNAVAILABLE", "UNAPPROVED_INPUT", "INVALID_INPUT", "FORBIDDEN"]) assert.equal(text.includes(code), false, code + " hidden")
    assert.equal(/Идентификаторы и статус|Complete canonical packet/.test(text), false)
    assert.equal(f.root.querySelector('[data-action="dismiss"]')?.textContent, "Закрыть без решения")
    assert.equal(f.root.querySelectorAll("[data-item-id]").length, 5)
    f.control("Оригинал").click(); await drain()
    assert.equal(/evreg-/i.test(f.root.textContent!), false, "original mode also strips the leading evreg tag line")
    assert.ok(f.root.textContent!.includes("Точный текст пункта 1."))
    f.control("Перевод").click(); await drain()
    f.control("Закрыть без решения").click(); await drain()
    assert.equal(f.calls.filter(c => c.method === "dismiss").length, 1, "explicit dismiss closes the active handle once")
    assert.equal(f.calls.filter(c => c.method === "answer").length, 0)
    assert.ok(f.root.textContent!.includes("Утвердить правила регистрации на события?"), "inbox button shows human question topic")
    assert.ok(!f.root.textContent!.includes(requestId), "inbox button never shows request UUID")
    assert.equal(f.root.querySelector("fieldset")!.hidden, true)
  } finally { f.dispose() }
})

test("approve is enabled by actionable regardless of feedbackAllowed and draft load/save failure never blocks decisions", async () => {
  // 1. feedbackAllowed=false (UNAPPROVED_INPUT blocker), actionable=true -> approve enabled, fieldset enabled, reject disabled.
  const fbOff = mount(multiItemFixture(3, { feedbackAllowed: false }), 800, 699, undefined, () => "en")
  try {
    await drain()
    assert.equal(fbOff.root.querySelector("fieldset")!.disabled, false)
    const approve = fbOff.control("Утвердить") as HTMLButtonElement
    assert.equal(approve.disabled, false, "approve is independent of canFeedback")
    assert.equal((fbOff.control("Отклонить") as HTMLButtonElement).disabled, true, "feedback buttons respect canFeedback")
    approve.click(); await drain()
    assert.equal(fbOff.calls.filter(c => c.method === "answer").length, 1)
    assert.equal(fbOff.calls.find(c => c.method === "answer")!.input.choice, "approve")
  } finally { fbOff.dispose() }

  // 2. Draft load failure (even >16 comments / unavailable store) leaves panel editable and sends current field values.
  const bundle = multiItemFixture(20, { translatedRu: true }), value = JSON.parse(bundle).data
  const items = value.request.payload.packet.items
  const brokenDrafts = {
    load: async () => reply("INVALID_INPUT"), // simulates old >16 stored draft or read failure
    save: async () => reply("UNAVAILABLE"),    // simulates draft save failure too
  } as unknown as IpcClient<typeof ReviewDrafts.spec>
  const f = mount(bundle, 900, 800, brokenDrafts, () => "ru")
  try {
    await drain()
    assert.equal(f.root.querySelector("fieldset")!.disabled, false)
    assert.equal((f.control("Утвердить") as HTMLButtonElement).disabled, false)
    // Write 17 anchored comments directly into card textareas (owner typed them, never blocked by draft failure).
    for (let i = 0; i < 17; i++) {
      const area = f.root.querySelector(`[data-item-id="${items[i].id}"] textarea`) as HTMLTextAreaElement
      area.hidden = false; area.value = "Замечание № " + (i + 1); area.dispatchEvent(new f.window.Event("input"))
    }
    await drain()
    assert.equal((f.control("Утвердить") as HTMLButtonElement).hidden, true)
    const changes = f.control("Вернуть с замечаниями") as HTMLButtonElement
    assert.equal(changes.hidden, false); assert.equal(changes.disabled, false)
    changes.click(); await drain()
    const sent = f.calls.filter(c => c.method === "answer")
    assert.equal(sent.length, 1, "changes-required is sent even when draft load and draft save both failed")
    assert.equal(sent[0].input.choice, "changes-required")
    assert.equal(sent[0].input.comments.length, 17)
    assert.equal(sent[0].input.handle, f.handles[0])
    assert.equal(sent[0].input.session.id, session.id)
  } finally { f.dispose() }
})

test("already resolved packet opens read-only with resolution banner/comments, without onLoaded, onResolved or answer", async () => {
  const reqKey = JSON.parse(raw).data.request.key
  const bundleRaw = multiItemFixture(2, { translatedRu: true, resolution: (items: any[]) => ({
    formatVersion: 1, family: "resolutions", key: reqKey, payload: { actorId: randomUUID(),
      answer: { kind: "changes-required", comments: [{ itemId: items[0].id, text: "Уточнить формулировку срока." }] }, approved: [] } }) })
  const f = mount(bundleRaw, 800, 699, undefined, () => "ru")
  try {
    await drain()
    assert.equal(f.root.querySelectorAll("[data-item-id]").length, 2, "resolved bundle renders read-only cards")
    assert.equal(f.resolved.length, 0, "opening an already resolved bundle never calls onResolved")
    assert.equal(f.loaded.length, 0, "already resolved packet is not re-acknowledged as a fresh display")
    assert.equal(f.calls.filter(c => c.method === "answer").length, 0)
    assert.ok(f.root.textContent!.includes("Уточнить формулировку срока."))
    assert.ok(f.root.textContent!.includes("возвращён с замечаниями"))
    assert.equal((f.root.querySelector('[data-action="dismiss"]') as HTMLButtonElement).hidden, false)
    assert.equal((f.root.querySelector('[data-action="dismiss"]') as HTMLButtonElement).textContent, "Закрыть")
    assert.equal((f.control("Утвердить") as HTMLButtonElement).closest("div")!.hidden, true, "decision buttons hidden on resolved packet")
    // Still open until the owner closes it explicitly: no auto-close/onResolved.
    assert.ok(f.root.textContent!.includes("Русский текст пункта 1."))
  } finally { f.dispose() }
})

test("empty inbox and manual connection surface: human empty state, no hashes, no connect/setup/rotate buttons", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  let dispose!: () => void, root!: HTMLElement
  const calls: string[] = []
  const bridge: IpcClient<typeof Review.spec> = {
    state: () => undefined, on: () => () => {},
    status: async () => reply("OK", { pageJSON: JSON.stringify({ formatVersion: 1, kind: "read", basis: { algorithm: "sha1", hex: "a".repeat(40) }, operation: "list_projects", data: { complete: true, nextCursor: null, snapshotId: randomUUID(), items: [{ projectId: reference().project }] } }) }),
    pending: async () => { calls.push("pending"); return reply("OK", { pageJSON: JSON.stringify({ formatVersion: 1, kind: "read", basis: { algorithm: "sha1", hex: "a".repeat(40) }, operation: "list_requests", data: { complete: true, nextCursor: null, snapshotId: randomUUID(), items: [] } }) }) },
    open: async () => { calls.push("open"); return reply("UNAVAILABLE") },
    answer: async () => { calls.push("answer"); return reply() },
    dismiss: async () => { calls.push("dismiss"); return reply() },
    connect: async () => { calls.push("connect"); return reply() }, setup: async () => { calls.push("setup"); return reply() },
    reconcile: async () => reply(), rotate: async () => { calls.push("rotate"); return reply() },
    workList: async () => reply("UNCONFIGURED"), workOpen: async () => reply("UNCONFIGURED"), workBody: async () => reply("UNCONFIGURED"),
  }
  createRoot(d => { dispose = d; root = nativePanel(() => session, bridge, () => undefined, undefined, undefined, () => "en"); document.body.append(root) })
  try {
    await drain()
    assert.ok(root.textContent!.includes("Сейчас нет запросов, ожидающих вашего решения."))
    assert.ok([...root.querySelectorAll("button")].some(b => b.textContent === "Обновить список"))
    assert.equal(root.querySelector("fieldset")!.hidden, true)
    for (const b of root.querySelectorAll("button")) assert.ok(!/Connect|Set up|Rotate|profile\.json/i.test(b.textContent!), "no operator connection buttons in review panel: " + b.textContent)
    assert.equal(calls.includes("connect") || calls.includes("setup") || calls.includes("rotate") || calls.includes("answer"), false)
  } finally { dispose() }
})

test("draft load/save faults and read-only hiccups do not call onFault; only write failure and DISPLAY_ACK_FAILED do", async () => {
  const faults: string[] = []
  const drafts = { load: async () => reply("UNAVAILABLE"), save: async () => reply("UNAVAILABLE") } as unknown as IpcClient<typeof ReviewDrafts.spec>
  const f = mount(raw, 800, 699, drafts, () => "en", reply("STALE_VIEW"), 0, "en", { onFault: async (_s, code) => { faults.push(code) } })
  try {
    await drain()
    assert.equal(faults.length, 0, "draft load failure must not wake the model")
    f.control("Утвердить").click(); await drain()
    assert.deepEqual(faults, ["STALE_VIEW"], "unconfirmed owner write decision still notifies planner once")
  } finally { f.dispose() }
})
