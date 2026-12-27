// SPDX-License-Identifier: AGPL-3.0-only
// Model-free synthetic fixture driver. Owner key exists only in its private test
// input, never in the production server plugin or a model tool.
import * as fs from "node:fs/promises"
import path from "node:path"
import {NativeImportOwner} from "../src/native-import-owner.js"
import {NativeRuntimeClient} from "../src/native-runtime-client.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {contextJSON} from "../src/native-context-codec.js"
import assert from "node:assert/strict"
const c=JSON.parse(await fs.readFile(process.argv[2]!,"utf8"))
if(c.desktopOwner){
  const {spawn}=await import("node:child_process")
  const log=await fs.open(path.join(c.root,"desktop.log"),"a",0o600)
  const child=spawn(c.desktop,["--disable-gpu","--ozone-platform=x11","--remote-debugging-port="+c.debugPort,c.source],
    {cwd:c.source,env:c.environment,stdio:["ignore",log.fd,log.fd]})
  let socket:WebSocket|undefined
  const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
  const until=Date.now()+60000
  let seq=0
  const pending=new Map<number,{resolve:(x:any)=>void;reject:(e:Error)=>void}>()
  const call=(method:string,params:unknown={})=>new Promise<any>((resolve,reject)=>{
    const id=++seq;pending.set(id,{resolve,reject});socket!.send(JSON.stringify({id,method,params}))
  })
  const evaluate=async(expression:string)=>{
    const r=await call("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true})
    if(r.exceptionDetails)throw Error("Desktop evaluation refused: "+JSON.stringify(r.exceptionDetails).slice(0,512))
    return r.result.value
  }
  try{
    let target:any
    while(Date.now()<until){
      if(child.exitCode!==null)throw Error("Isolated Desktop exited before debugger readiness")
      try{
        const r=await fetch("http://127.0.0.1:"+c.debugPort+"/json/list")
        target=(await r.json() as any[]).find(t=>t.type==="page"&&t.webSocketDebuggerUrl)
        if(target)break
      }catch{/* Startup is not readiness. */}
      await wait(100)
    }
    if(!target)throw Error("Isolated Desktop debugger did not become ready")
    socket=new WebSocket(target.webSocketDebuggerUrl)
    socket.addEventListener("message",e=>{const r=JSON.parse(String(e.data)),p=pending.get(r.id);if(!p)return;pending.delete(r.id);
      r.error?p.reject(Error(JSON.stringify(r.error))):p.resolve(r.result)})
    socket.addEventListener("close",()=>{for(const p of pending.values())p.reject(Error("Desktop debugger closed"));pending.clear()})
    await new Promise<void>((resolve,reject)=>{socket!.addEventListener("open",()=>resolve(),{once:true});
      socket!.addEventListener("error",()=>reject(Error("Desktop debugger connection failed")),{once:true})})
    await call("Runtime.enable")
    // The pinned Desktop uses its own memory router, not window.history. Its bundled
    // UW route builder is /server/base64url(serverKey)/session/id. Use a normal
    // anchor click intercepted by that real router; do not replace host routing.
    const button=(text:string)=>`Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(text)})`
    const awaitButton=async(text:string)=>{
      while(Date.now()<until){if(await evaluate(`!!(${button(text)})`))return;await wait(100)}
      throw Error("Desktop owner action unavailable: "+text)
    }
    const openPanel=async(sessionId:string)=>{
      let routed=false
      while(Date.now()<until){
        routed=await evaluate(`(()=>{if(!document.body?.innerText.includes('Ask anything'))return false;const a=document.createElement('a');a.href=${JSON.stringify("/server/"+Buffer.from("sidecar").toString("base64url")+"/session/"+sessionId)};a.setAttribute('link','');document.body.append(a);const handled=!a.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0}));a.remove();return handled})()`)
        if(routed)break
        await wait(200)
      }
      if(!routed)throw Error("Desktop router did not admit the exact enrolled chat link")
    // A planner with no import yet offers the panel through its real registered
    // command, rather than auto-opening an awaiting-consent panel.
      await call("Input.dispatchKeyEvent",{type:"keyDown",key:"P",code:"KeyP",windowsVirtualKeyCode:80,modifiers:10})
      await call("Input.dispatchKeyEvent",{type:"keyUp",key:"P",code:"KeyP",windowsVirtualKeyCode:80,modifiers:0})
      while(Date.now()<until){if(await evaluate("document.activeElement?.tagName==='INPUT'"))break;await wait(100)}
      assert.equal(await evaluate("document.activeElement?.tagName==='INPUT'"),true)
      await evaluate(`(()=>{const input=document.activeElement;input.value='Импорт агентских знаний';input.dispatchEvent(new InputEvent('input',{bubbles:true,data:input.value,inputType:'insertText'}))})()`)
      const importCommand="Импорт агентских знаний · Writhelm"
      while(Date.now()<until){
        const clicked=await evaluate(`(()=>{const item=Array.from(document.querySelectorAll('body *')).filter(e=>e.textContent===${JSON.stringify(importCommand)}).at(-1);if(!item)return false;item.click();return true})()`)
        if(clicked)break
        await wait(100)
      }
      while(Date.now()<until){
        const binding=await evaluate(`(()=>{const p=Array.from(document.querySelectorAll('pre')).find(p=>p.textContent.startsWith('Привязка этого чата для явной передачи: '));return p?JSON.parse(p.textContent.slice('Привязка этого чата для явной передачи: '.length)):null})()`)
        if(binding?.hostId&&binding.sessionId===sessionId)return binding
        await wait(100)
      }
      throw Error("Desktop panel did not bind the exact native chat")
    }
    const targetBinding=c.targetSessionId?await openPanel(c.targetSessionId):undefined
    const binding=await openPanel(c.sessionId)
    const start="Начать импорт с последующей сверенной очисткой"
    const freeze="Заморозить и передать указанному чату"
    const activate="В целевом чате: подтвердить приём и активировать владельца"
    const activating=c.desktopPhase==="activate"||c.desktopPhase==="activate-attempt"
    let actionReply:any
    const replies=async(kind:string)=>{
      if(!c.traceIPC)return []
      try{return (await fs.readFile(path.join(c.root,"desktop-ipc-trace.jsonl"),"utf8")).trim().split("\n")
        .filter(Boolean).map(line=>JSON.parse(line)).filter(x=>x.kind===kind)}catch{return []}
    }
    const awaitReply=async(kind:string,before:number)=>{
      if(!c.traceIPC)return
      while(Date.now()<until){const rows=await replies(kind);if(rows.length>before)return rows.at(-1).value;await wait(25)}
      throw Error("No completed IPC reply for the explicit click: "+kind)
    }
    const recovering=c.desktopPhase==="recover"||c.desktopPhase==="recover-attempt"
    if(c.desktopPhase==="apply"||recovering){
      const label=c.desktopPhase==="apply"?"Очистить этот сверенный источник":"Восстановить прежний запрос очистки после сбоя"
      await evaluate(`(()=>{window.__cleanupStatuses=[];const o=new MutationObserver(()=>{const t=document.body.innerText;const s=t.split('\\n').filter(x=>/очистк|Очистк|Исход неизвестен|Импорт недоступен/.test(x)).join('\\n');if(window.__cleanupStatuses.at(-1)!==s)window.__cleanupStatuses.push(s)});o.observe(document.body,{subtree:true,childList:true,characterData:true})})()`)
      await awaitButton(label)
      const before=(await replies("cleanup-reply")).length
      const click=await evaluate(`(()=>{const b=${button(label)};if(!b||b.disabled)return {clicked:false,disabled:b?.disabled};
        b.click();return {clicked:true,disabled:b.disabled,connected:b.isConnected}})()`)
      assert.equal(click.clicked,true,"Cleanup control was not enabled: "+JSON.stringify(click))
      assert.equal(click.disabled,true,"Cleanup handler did not acknowledge the one explicit click: "+JSON.stringify(click))
      const completed=await awaitReply("cleanup-reply",before)
      actionReply=completed
      if(c.traceIPC&&c.desktopPhase==="recover")assert.equal(completed.ok,true,JSON.stringify(completed))
      const expected=recovering?"Очистка подтверждена":"Очистка пока не подтверждена"
      const observed=()=>c.traceIPC&&(c.desktopPhase==="apply"||c.desktopPhase==="recover-attempt"&&!completed.ok)?
        Promise.resolve(completed.ok===false):evaluate(`document.body.innerText.includes(${JSON.stringify(expected)})`+
        (recovering?`||document.body.innerText.includes('Очистка подтверждена')`:""))
      while(Date.now()<until){if(await observed())break;await wait(100)}
      assert.equal(await observed(),true,JSON.stringify(await evaluate("window.__cleanupStatuses")))
    }else if(c.desktopPhase==="old-held"){
      assert.equal(await evaluate("document.body.innerText.includes('Передача импорта в этот чат пока не завершена')"),true)
      for(const text of [start,freeze,activate,"Очистить этот сверенный источник","Восстановить прежний запрос очистки после сбоя"])
        assert.equal(await evaluate(`!!(${button(text)})`),false)
    }else if(c.desktopPhase==="old-refusal"||c.desktopPhase==="writer-held"){
      const before=(await replies("activate-reply")).length
      await awaitButton(activate);await evaluate(`(${button(activate)}).click()`)
      const completed=await awaitReply("activate-reply",before)
      if(c.traceIPC)assert.equal(completed.ok,false,JSON.stringify(completed))
      else{
        while(Date.now()<until){if(await evaluate("document.body.innerText.includes('Передача удерживается')"))break;await wait(100)}
        assert.equal(await evaluate("document.body.innerText.includes('Передача удерживается')"),true)
      }
      if(c.desktopPhase==="writer-held"&&!c.traceIPC)
        assert.equal(await evaluate("document.body.innerText.includes('Передача удерживается')"),true)
    }else{
      if(!activating&&c.desktopPhase!=="freeze-only"){
        await awaitButton(start)
        assert.equal(await evaluate(`(${button(start)}).disabled`),true)
        await evaluate(`(()=>{const b=${button(start)},s=b.closest('section'),check=s.querySelector('input[type=checkbox]');check.checked=true;check.dispatchEvent(new Event('change'));b.click()})()`)
        while(Date.now()<until){
          if(await evaluate(`document.body.innerText.includes('Импорт знаний · восстановление знаний в каноне')`))break
          await wait(100)
        }
        assert.equal(await evaluate(`document.body.innerText.includes('Импорт знаний · восстановление знаний в каноне')`),true)
      }
      if(!activating&&c.desktopPhase!=="consent"){
        await awaitButton(freeze)
        const selected=targetBinding??binding
        const before=(await replies("freeze-reply")).length
        await evaluate(`(()=>{const b=${button(freeze)},fields=b.closest('section').querySelectorAll('input');fields[0].value=${JSON.stringify(selected.controllerId)};fields[1].value=${JSON.stringify(selected.sessionId)};fields[2].value=${JSON.stringify(selected.hostId)};b.click()})()`)
        const completed=await awaitReply("freeze-reply",before)
        if(c.traceIPC)assert.equal(completed.ok,true,JSON.stringify(completed))
        await awaitButton(activate)
      }
      if(c.desktopPhase!=="freeze"&&c.desktopPhase!=="freeze-only"&&c.desktopPhase!=="consent"){
        const before=(await replies("activate-reply")).length
        await awaitButton(activate);await evaluate(`(${button(activate)}).click()`)
        const completed=await awaitReply("activate-reply",before)
        actionReply=completed
        if(c.traceIPC&&c.desktopPhase!=="activate-attempt")assert.equal(completed.ok,true,JSON.stringify(completed))
        while(!c.traceIPC&&Date.now()<until){
          if(await evaluate(`document.body.innerText.includes('Новый владелец активирован.')`))break
          const refusal=await evaluate(`document.body.innerText.includes('Передача удерживается')`)
          if(refusal)throw Error("Installed target activation held: "+await evaluate("document.body.innerText"))
          await wait(100)
        }
        if(!c.traceIPC)assert.equal(await evaluate(`document.body.innerText.includes('Новый владелец активирован.')`),true)
      }
    }
    await fs.writeFile(path.join(c.root,c.desktopPhase?"desktop-"+c.desktopPhase+"-result.json":"desktop-result.json"),JSON.stringify({passed:true,installedDesktop:true,
      realSDKIPC:true,productionMain:true,automaticEnrollment:true,sessionId:c.sessionId,binding,targetBinding,actionReply,phase:c.desktopPhase??"full"}),{mode:0o600})
    console.log(JSON.stringify({passed:true,sessionId:c.sessionId}))
  }catch(error){
    if(socket?.readyState===WebSocket.OPEN)await fs.writeFile(path.join(c.root,"desktop-dom.json"),
      JSON.stringify(await evaluate("({url:location.href,text:document.body.innerText})")),{mode:0o600}).catch(()=>{})
    throw error
  }finally{
    if(socket?.readyState===WebSocket.OPEN)await call("Browser.close").catch(()=>{})
    socket?.close()
    const deadline=Date.now()+8000
    while(child.exitCode===null&&Date.now()<deadline)await wait(50)
    if(child.exitCode===null)child.kill("SIGTERM")
    await log.close()
  }
}else if(c.guiOwner&&!process.env.WRITHELM_IMPORT_GUI_CHILD){
  const {execFile}=await import("node:child_process"),{promisify}=await import("node:util")
  const {build}=await import("vite")
  const gui=path.join(c.root,"owner-gui");await fs.mkdir(gui,{recursive:true,mode:0o700})
  const entry=path.join(gui,"renderer-entry.js")
  await fs.writeFile(entry,`import {importPanel} from ${JSON.stringify(new URL("../src/import-panel.js",import.meta.url).href)};
import {createRoot} from ${JSON.stringify(import.meta.resolve("solid-js"))};
window.mountOwner=session=>createRoot(dispose=>{window.disposeOwner=dispose;document.body.append(importPanel(()=>session,window.ownerBridge))});`)
  await build({configFile:false,logLevel:"silent",esbuild:false,build:{target:"esnext",minify:false,emptyOutDir:false,
    outDir:gui,lib:{entry,formats:["iife"],name:"OwnerGUIProbe",fileName:()=>"renderer.js"}}})
  await fs.writeFile(path.join(gui,"preload.cjs"),`const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('ownerBridge',Object.fromEntries(['view','start','decline','freeze','activate'].map(method=>[method,input=>ipcRenderer.invoke('owner-action',method,input)])));`)
  await fs.writeFile(path.join(gui,"index.html"),`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'"><body><script src="./renderer.js"></script></body>`)
  const bootstrap=path.join(gui,"main.mjs")
  await fs.writeFile(bootstrap,`import {app} from 'electron';
app.setPath('userData',${JSON.stringify(path.join(gui,"profile-"+(process.argv[3]??"consent")))});
app.setPath('sessionData',${JSON.stringify(path.join(gui,"session-"+(process.argv[3]??"consent")))});
process.argv=[process.execPath,${JSON.stringify(new URL(import.meta.url).pathname)},${JSON.stringify(process.argv[2])},...${JSON.stringify(process.argv[3]?[process.argv[3]]:[])}];
void app.whenReady().then(async()=>{try{await import(${JSON.stringify(import.meta.url)});app.quit()}catch(e){console.error(e);app.exit(1)}});`)
  const {stdout}=await promisify(execFile)(c.electron,["--disable-gpu","--ozone-platform=x11",bootstrap,process.argv[2]!,...(process.argv[3]?[process.argv[3]]:[])],
    {timeout:30000,maxBuffer:1024*1024,env:{...process.env,ELECTRON_RUN_AS_NODE:"",WRITHELM_IMPORT_GUI_CHILD:"1"}})
  process.stdout.write(stdout)
}else{
const client=new NativeRuntimeClient(c.serviceOrigin,c.serviceProof,c.storeId,c.projectId,c.controllerId,c.hostId)
const custody=new LinuxNativeCustody(path.join(c.root,"owner-intents"),[c.source]);await custody.initialize()
const publishedOperations:string[]=[],nativeOperations:string[]=[]
const owner=new NativeImportOwner({storeId:c.storeId,projectId:c.projectId,controllerId:c.controllerId,sessionID:c.sessionId},
  custody,()=>client.importMode(c.token),()=>client.importEnrollment(c.token),async(route,raw)=>{
    if(route==="commands")publishedOperations.push(JSON.parse(raw).operation)
    const r=await fetch(c.serviceOrigin+"/api/v1/"+route,{method:"POST",redirect:"error",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+c.ownerToken},body:raw,
      signal:AbortSignal.timeout(10000)})
    if(!r.ok)throw Error("Synthetic owner service call held")
    return r.text()
  },async(operation,payload)=>{
    nativeOperations.push(operation)
    const r=await fetch(c.transportOrigin+"/native/v1",{method:"POST",redirect:"error",
      headers:{"Content-Type":"application/json","X-Writhelm-Native-Proof":c.transportProof},
      body:JSON.stringify({formatVersion:1,operation,...payload}),signal:AbortSignal.timeout(10000)})
    if(!r.ok)throw Error("Synthetic private native call held")
    return (await r.json() as any).result
  },c.hostId)
const action=process.argv[3]
if(c.guiOwner){
  const {BrowserWindow,ipcMain}=await import("electron")
  if(!action)await owner.onboard()
  const before=await owner.view(),calls:string[]=[]
  const window=new BrowserWindow({show:false,webPreferences:{preload:path.join(c.root,"owner-gui/preload.cjs"),
    contextIsolation:true,nodeIntegration:false,sandbox:true}})
  const session={key:"sidecar\n"+c.sessionId,id:c.sessionId,server:"sidecar",directory:c.source,projectRoot:c.source}
  ipcMain.handle("owner-action",async(event,method,input)=>{
    assert.equal(event.sender.id,window.webContents.id);assert.deepEqual(input.session,session);calls.push(method)
    let result
    if(method==="view")result=await owner.view()
    else if(method==="start")result=await owner.start(input.intentId,input.warningDigest,input.editorsClosed)
    else if(method==="freeze")result=await owner.freeze(input.version,input.targetControllerId,input.targetSessionId,input.hostId)
    else if(method==="activate")result=await owner.activate(input.version)
    else throw Error("No cleanup/recovery or other owner action admitted by this fixture")
    return {ok:true,code:"OK",pageJSON:contextJSON(result)}
  })
  try{
    await window.loadFile(path.join(c.root,"owner-gui/index.html"))
    await window.webContents.executeJavaScript(`window.mountOwner(${JSON.stringify(session)})`)
    const until=Date.now()+10000
    while(!calls.includes("view")&&Date.now()<until)await new Promise(r=>setTimeout(r,10))
    assert.ok(calls.includes("view"));assert.ok(calls.every(x=>x==="view"),"Mount/poll must not mutate canon")
    if(action==="stale-owner"){
      const rejected=await window.webContents.executeJavaScript(`window.ownerBridge.activate({session:${JSON.stringify(session)},version:${JSON.stringify(before.mode.version)}}).then(()=>false,()=>true)`)
      assert.equal(rejected,true);assert.deepEqual(calls.filter(x=>x!=="view"),["activate"])
      assert.deepEqual(nativeOperations,[]);assert.deepEqual(publishedOperations,[])
      const after=await owner.view()
      await fs.writeFile(path.join(c.root,"owner-gui/stale-owner-result.json"),JSON.stringify({
        rejected:true,realElectronIPC:true,controllerId:c.controllerId,sessionId:c.sessionId,
        nativeOperations,publishedOperations,cleanupInvocations:0}),{mode:0o600})
      console.log(JSON.stringify({role:after.mode.role,phase:after.mode.phase,importId:after.mode.importId}))
    }else{
    const label=action==="freeze"?"Заморозить и передать указанному чату":
      action==="activate"?"В целевом чате: подтвердить приём и активировать владельца":
      "Начать импорт с последующей сверенной очисткой"
    while(!await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent===${JSON.stringify(label)})`)&&Date.now()<until)
      await new Promise(r=>setTimeout(r,10))
    assert.ok(await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent===${JSON.stringify(label)})`),
      "Panel did not render action: "+await window.webContents.executeJavaScript("document.body.innerText")+" mode="+contextJSON(before.mode))
    if(!action){
      assert.equal(await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(label)})?.disabled`),true)
      await window.webContents.executeJavaScript(`const check=document.querySelector('input[type=checkbox]');check.checked=true;check.dispatchEvent(new Event('change'))`)
    }else if(action==="freeze"){
      await window.webContents.executeJavaScript(`const fields=Array.from(document.querySelectorAll('input'));fields[0].value=${JSON.stringify(c.targetControllerId??c.controllerId)};fields[1].value=${JSON.stringify(c.targetSessionId??c.sessionId)};fields[2].value=${JSON.stringify(c.hostId)}`)
    }
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(label)}).click()`)
    const expected=action==="freeze"?"held":"importer"
    let after=await owner.view()
    while(after.mode.role!==expected&&Date.now()<until){await new Promise(r=>setTimeout(r,20));after=await owner.view()}
    assert.equal(after.mode.role,expected)
    assert.deepEqual(calls.filter(x=>x!=="view"),[action??"start"])
    assert.equal(after.mode.importId,before.mode.importId)
    assert.equal(await window.webContents.executeJavaScript("typeof require"),"undefined")
    assert.equal(await window.webContents.executeJavaScript("typeof process"),"undefined")
    const receipt={realElectronIPC:true,productionPanel:true,productionOwner:true,syntheticHostRouting:true,
      action:action??"consent",calls,role:after.mode.role,phase:after.mode.phase,importId:after.mode.importId,
      generation:after.mode.generation,electron:process.versions.electron,publishedOperations,nativeOperations,
      storeId:c.storeId,projectId:c.projectId,controllerId:c.controllerId,sessionId:c.sessionId,hostId:c.hostId,
      cleanupInvocations:nativeOperations.filter(operation=>operation.includes("cleanup")).length}
    await fs.writeFile(path.join(c.root,"owner-gui",receipt.action+"-result.json"),JSON.stringify(receipt),{mode:0o600})
    console.log(JSON.stringify({role:after.mode.role,phase:after.mode.phase,importId:after.mode.importId}))
    }
  }finally{window.destroy();ipcMain.removeHandler("owner-action")}
}else if(action==="freeze"||action==="activate"){
  const view=await owner.view()
  const result=action==="freeze"?
    await owner.freeze(view.mode.version!,c.controllerId,c.sessionId,c.hostId):
    await owner.activate(view.mode.version!)
  console.log(JSON.stringify({role:result.mode.role,phase:result.mode.phase,importId:result.mode.importId}))
}else{
const offered=await owner.onboard()
const declined=await owner.decline(offered.warningDigest,offered.mode.version!)
if(declined.mode.role!=="planner"||declined.mode.phase!=="AWAITING_CONSENT")throw Error("Decline is not a completed import")
const view=await owner.view()
const started=await owner.start(view.startIntentId,view.warningDigest,true)
if(started.mode.role!=="importer"||started.mode.phase!=="RECONSTRUCTING")throw Error("Owner start not settled")
console.log(JSON.stringify({role:started.mode.role,phase:started.mode.phase,importId:started.mode.importId}))
}
}
