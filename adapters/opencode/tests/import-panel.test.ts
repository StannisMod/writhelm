// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic DOM/IPC checks, not installed OpenCode qualification.
import test from "node:test"
import assert from "node:assert/strict"
import {createRoot} from "solid-js"
import {parseHTML} from "linkedom"
import {reply,type Session} from "../src/contracts.js"
import {importPanel} from "../src/import-panel.js"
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
    root.querySelector("button")!.click();await turn()
    assert.equal(calls.length,1);assert.equal(calls[0].version,"9007199254740993")
    assert.equal(calls[0].subject,"b".repeat(64));assert.equal(calls[0].answer,input.value)
  }finally{dispose()}
})
