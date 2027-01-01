// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic DOM/IPC checks, not installed OpenCode qualification.
import test from "node:test"
import assert from "node:assert/strict"
import {createRoot} from "solid-js"
import {parseHTML} from "linkedom"
import {reply,type Session} from "../src/contracts.js"
import {importPanel} from "../src/import-panel.js"
import * as fs from "node:fs/promises"
import path from "node:path"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {nativeTestRoot} from "./native-test-root.js"
const id="00000000-0000-4000-a000-000000000001"
const session:Session={key:"sidecar\nses_import",id:"ses_import",server:"sidecar",directory:"/synthetic",projectRoot:"/synthetic"}
const turn=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r))}
test("import warning never consents on render and start requires an explicit checked owner click",async()=>{
  const {document,window}=parseHTML("<html><body></body></html>");Object.assign(globalThis,{document,window})
  const calls:any[]=[]
  const view={mode:{role:"planner",phase:null,importId:null},warning:"Exact warning including residual external writer race.",
    warningDigest:"a".repeat(64),startIntentId:id,state:null}
  const bridge={view:async()=>reply("OK",{pageJSON:JSON.stringify(view)}),
    start:async(input:any)=>{calls.push(input);return reply("OK")}}
  let dispose!:()=>void,root!:HTMLElement
  createRoot(d=>{dispose=d;root=importPanel(()=>session,bridge as any);document.body.append(root)})
  try{
    await turn();assert.equal(calls.length,0)
    const button=root.querySelector("button")!,check=root.querySelector("input")!
    assert.equal(button.disabled,true)
    assert.match(root.textContent!,/остаточный|гонка/)
    ;(check as any).checked=true;check.dispatchEvent(new window.Event("change"))
    assert.equal(button.disabled,false);button.click();await turn()
    assert.equal(calls.length,1);assert.equal(calls[0].warningDigest,view.warningDigest)
    assert.equal(calls[0].editorsClosed,true);assert.equal(calls[0].session.id,session.id)
  }finally{dispose()}
})
test("questions preserve source text as inert text and carry the exact canonical subject",async()=>{
  const {document,window}=parseHTML("<html><body></body></html>");Object.assign(globalThis,{document,window})
  const calls:any[]=[]
  const view={mode:{role:"importer",phase:"RECONSTRUCTING",importId:id,version:"9007199254740993",generation:"2"},
    warning:"Exact warning",state:{state:{questions:[{id,kind:"SCOPE",evidence:"<script>do not execute</script>",
      subject:"b".repeat(64),answer:null}],sources:[],cleanup:[],summary:null}}}
  const bridge={view:async()=>reply("OK",{pageJSON:JSON.stringify(view)}),
    answer:async(input:any)=>{calls.push(input);return reply("OK")}}
  let dispose!:()=>void,root!:HTMLElement
  createRoot(d=>{dispose=d;root=importPanel(()=>session,bridge as any);document.body.append(root)})
  try{
    await turn();assert.equal(root.querySelector("script"),null);assert.equal(calls.length,0)
    const input=root.querySelector("textarea")!;input.value="Only importer / reconstruction."
    Array.from(root.querySelectorAll("button")).find(b=>b.textContent==="Подтвердить этот ответ")!.click();await turn()
    assert.equal(calls.length,1);assert.equal(calls[0].version,"9007199254740993")
    assert.equal(calls[0].subject,"b".repeat(64));assert.equal(calls[0].answer,input.value)
  }finally{dispose()}
})
test("ownership controls require explicit clicks and separate freeze from activation",async()=>{
  const {document,window}=parseHTML("<html><body></body></html>");Object.assign(globalThis,{document,window})
  const calls:any[]=[]
  const view={mode:{role:"importer",phase:"CLEANING",importId:id,version:"3",generation:"0"},
    warning:"Exact warning",targetBinding:{controllerId:id,sessionId:"ses_target_binding_secret",hostId:id},
    state:{state:{questions:[],sources:[],cleanup:[],ownership:[]}}}
  const bridge={view:async()=>reply("OK",{pageJSON:JSON.stringify(view)}),
    freeze:async(input:any)=>{calls.push(input);return reply("OK")},
    activate:async()=>{throw Error("Freeze must not activate")}}
  let dispose!:()=>void,root!:HTMLElement
  createRoot(d=>{dispose=d;root=importPanel(()=>session,bridge as any);document.body.append(root)})
  try{
    await turn();assert.equal(calls.length,0)
    const details=[...root.querySelectorAll("details")].find(d=>d.querySelector("summary")?.textContent==="Служебная передача импортёра в другой чат")!
    assert.ok(details,"manual cross-chat handoff is inside a dedicated details block")
    assert.equal(details.hasAttribute("open"),false,"operator UUID handoff fields are collapsed by default")
    assert.equal(root.textContent!.includes("ses_target_binding_secret"),false,"targetBinding values are never rendered as text")
    assert.equal(root.textContent!.includes('"controllerId"'),false,"raw targetBinding JSON is not rendered")
    assert.equal(root.textContent!.includes(id),false,"raw binding UUIDs are never rendered as text")
    details.setAttribute("open","")
    const inputs=Array.from(details.querySelectorAll("input"))
    assert.equal(inputs.length,3)
    inputs[0]!.value=id;inputs[1]!.value="ses_target";inputs[2]!.value=id
    Array.from(root.querySelectorAll("button")).find(b=>b.textContent==="Заморозить и передать указанному чату")!.click()
    await turn();assert.equal(calls.length,1)
    assert.equal(calls[0].targetSessionId,"ses_target");assert.equal(calls[0].version,"3")
  }finally{dispose()}
})
test("Git checkpoint recovery requires its own explicit click and never runs on render",async()=>{
 const {document,window}=parseHTML("<html><body></body></html>");Object.assign(globalThis,{document,window})
 const calls:any[]=[]
 const view={mode:{role:"importer",phase:"FINALIZING",importId:id,version:"9",generation:"1"},
  warning:"Exact warning",state:{state:{questions:[],sources:[],cleanup:[],ownership:[]}}}
 const bridge={view:async()=>reply("OK",{pageJSON:JSON.stringify(view)}),
  checkpoint:async(input:any)=>{calls.push({recover:false,...input});return reply("OK")},
  recoverCheckpoint:async(input:any)=>{calls.push({recover:true,...input});return reply("OK")}}
 let dispose!:()=>void,root!:HTMLElement
 createRoot(d=>{dispose=d;root=importPanel(()=>session,bridge as any);document.body.append(root)})
 try{
  await turn();assert.equal(calls.length,0)
  const recovery=Array.from(root.querySelectorAll("button")).find(b=>b.textContent==="Отдельно восстановить исходный Git checkpoint после сбоя")!
  assert.ok(recovery);recovery.click();await turn()
  assert.equal(calls.length,1);assert.equal(calls[0].recover,true);assert.equal(calls[0].version,"9")
  assert.equal(calls[0].session.id,session.id)
 }finally{dispose()}
})

// Explicit opt-in operational probe: real Electron transport/renderer and production main
// handlers, but synthetic native host/client. Not installed OpenCode Desktop acceptance.
if(process.env.WRITHELM_ELECTRON)test("real Electron owner IPC rejects foreign windows and stale bindings without owner dispatch",
  {timeout:40000},async()=>{
    assert.equal(process.platform,"linux","This operational fixture is qualified only on Linux/X11")
    const base=nativeTestRoot()
    const root=await fs.mkdtemp(path.join(base,"electron-import-owner-"))
    await fs.mkdir(path.join(root,"private"),{mode:0o700});await fs.mkdir(path.join(root,"work"))
    await fs.writeFile(path.join(root,"work","owner.txt"),"preserve unrelated owner bytes\n")
    const preload=path.join(root,"preload.cjs")
    await fs.writeFile(preload,`const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('ownerProbe',{invoke:(method,input)=>ipcRenderer.invoke('owner-probe',method,input)});`)
    const script=path.join(root,"main.mjs")
    await fs.writeFile(script,`
import {app,BrowserWindow,ipcMain} from 'electron';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {main} from ${JSON.stringify(new URL("../src/main.js",import.meta.url).href)};
import {Bridge} from ${JSON.stringify(new URL("../src/contracts.js",import.meta.url).href)};
const root=${JSON.stringify(root)};
app.setPath('userData',root+'/electron-user');app.setPath('sessionData',root+'/electron-session');
process.env.WRITHELM_PRIMARY_ROOT=root+'/private';
let calls=0,fetches=0,close=()=>{},win,foreign;
globalThis.fetch=async()=>{fetches++;throw Error('Network forbidden in owner IPC rejection probe')};
const timeout=setTimeout(()=>{console.error('OWNER_PROBE_TIMEOUT');app.exit(2)},20000);
// Do not top-level-await readiness: Electron must finish evaluating its ESM entry first.
void (async()=>{try{
 await app.whenReady();
 const preferences={preload:root+'/preload.cjs',contextIsolation:true,nodeIntegration:false,sandbox:true};
 win=new BrowserWindow({show:false,webPreferences:preferences});
 foreign=new BrowserWindow({show:false,webPreferences:preferences});
 const provided=new Map();
 close=await main({app:{platform:'desktop',version:'2.2.5'},options:{},
   client:{session:{get:async()=>({id:'ses_owner_probe',location:{directory:root+'/work'}})},
     project:{list:async()=>[{canonical:root+'/work',sandboxes:[]}]}},
   windows:{get:id=>id===win.id?win:undefined,on:()=>{}},
   storage:{store:()=>({value:{root:''},set(){}})},provide:(token,value)=>provided.set(token,value)});
 // E-g-1: the main entry provides exactly one Ipc — the bridge channel; the import surface is
 // reached through its envelope exactly the way the gui-side wrapper does.
 const service=provided.get(Bridge);
 ipcMain.handle('owner-probe',async(event,method,input)=>{
   assert.ok(['view','start','freeze','activate'].includes(method));calls++;
   const caller=BrowserWindow.fromWebContents(event.sender);
   return service.call({v:1,method:'import.'+method,payload:input},{window:caller.id,signal:new AbortController().signal});
 });
 const session={key:'sidecar\\nses_owner_probe',id:'ses_owner_probe',server:'sidecar',directory:root+'/work',projectRoot:root+'/work'};
 const html='data:text/html,<meta http-equiv="Content-Security-Policy" content="default-src \\'none\\'"><body>isolated owner IPC probe</body>';
 await win.loadURL(html);await foreign.loadURL(html);
 const invoke=(w,method,input)=>w.webContents.executeJavaScript('window.ownerProbe.invoke('+JSON.stringify(method)+','+JSON.stringify(input)+')');
 const unknownWindow=await invoke(foreign,'view',{session});
 assert.equal(unknownWindow.code,'FORBIDDEN');
 const wrongServer=await invoke(win,'view',{session:{...session,server:'remote'}});
 assert.equal(wrongServer.code,'FORBIDDEN');
 const wrongChat=await invoke(win,'view',{session:{...session,id:'ses_other',key:'sidecar\\nses_other'}});
 assert.equal(wrongChat.code,'STALE_VIEW');
 const wrongRoot=await invoke(win,'view',{session:{...session,projectRoot:root+'/other'}});
 assert.equal(wrongRoot.code,'FORBIDDEN');
 const spoofedCaller=await invoke(win,'view',{session,window:win.id});assert.equal(spoofedCaller.ok,false);
 const missingEnrollment=await invoke(win,'view',{session});assert.equal(missingEnrollment.ok,false);
 const activationWithoutEnrollment=await invoke(win,'activate',{session,version:'0'});assert.equal(activationWithoutEnrollment.ok,false);
 const renderer=await win.webContents.executeJavaScript('({require:typeof require,process:typeof process,keys:Object.keys(window.ownerProbe)})');
 assert.deepEqual(renderer,{require:'undefined',process:'undefined',keys:['invoke']});assert.equal(fetches,0);
 const result={passed:true,electron:process.versions.electron,realElectronIPC:true,productionMainHandlers:true,
   syntheticHostClient:true,installedOpenCodeDesktop:false,ownerFetches:fetches,calls,rendererNodeAccess:false,
   unknownWindow:unknownWindow.code,wrongServer:wrongServer.code,wrongChat:wrongChat.code,wrongRoot:wrongRoot.code,
   spoofedCaller:spoofedCaller.code,missingEnrollment:missingEnrollment.code,activationWithoutEnrollment:activationWithoutEnrollment.code};
 await fs.writeFile(root+'/result.json',JSON.stringify(result),{mode:0o600});
 await close();win.destroy();foreign.destroy();clearTimeout(timeout);app.quit();
}catch(e){console.error(e);clearTimeout(timeout);await close();win?.destroy();foreign?.destroy();app.exit(1)}})();
`)
    const {stdout,stderr}=await promisify(execFile)(process.env.WRITHELM_ELECTRON!,
      ["--disable-gpu","--ozone-platform=x11",script],{timeout:30000,maxBuffer:1024*1024,
        env:{...process.env,ELECTRON_RUN_AS_NODE:""}})
    const result=JSON.parse(await fs.readFile(path.join(root,"result.json"),"utf8"))
    assert.equal(result.passed,true,stdout+stderr);assert.equal(result.electron,"44.9.1")
    assert.equal(result.realElectronIPC,true);assert.equal(result.ownerFetches,0);assert.equal(result.calls,7)
    assert.equal(result.rendererNodeAccess,false)
    assert.equal(await fs.readFile(path.join(root,"work","owner.txt"),"utf8"),"preserve unrelated owner bytes\n")
    await assert.rejects(()=>fs.stat(path.join(root,"work",".git")),{code:"ENOENT"})
  })
