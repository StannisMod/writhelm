// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import {NativeImportOwner,importWarning} from "../src/native-import-owner.js"
const id="00000000-0000-4000-a000-000000000001"
function fixture(){
  const records=new Map<string,string>(),commands=new Map<string,string>()
  let rootReads=0,effects=0,lose=false
  let mode={role:"planner",importId:null as string|null,phase:null as string|null,version:null as string|null,generation:null as string|null}
  const owner=new NativeImportOwner({storeId:id,projectId:id,controllerId:id,sessionID:"ses_owner"},{
    read:async(k,key)=>records.get(k+key),
    retain:async(k,key,raw)=>{
      const prior=records.get(k+key);if(prior!==undefined)assert.equal(prior,raw)
      records.set(k+key,raw);return prior===undefined
    },
  },async()=>mode,async()=>{rootReads++;return {rootBinding:"a".repeat(64)}},async(route,raw)=>{
    const p=JSON.parse(raw)
    if(route==="reads")return JSON.stringify({kind:"read",operation:"read_import",data:{state:{questions:[]}}})
    const prior=commands.get(p.requestKey)
    if(prior!==undefined)assert.equal(prior,raw)
    else{
      effects++;commands.set(p.requestKey,raw)
      if(p.operation==="open_import"){
        assert.equal(p.payload.controllerId,id)
        mode={role:"awaiting-consent",importId:p.payload.importId,phase:"AWAITING_CONSENT",version:"0",generation:"0"}
      }else if(p.operation==="import_begin_import"){
        assert.equal(p.payload.command.operation,"begin_import")
        assert.equal(typeof p.payload.command.payload.consentReceipt,"string")
        mode={...mode,role:"importer",phase:"RECONSTRUCTING",version:"1"}
        if(lose){lose=false;throw Error("lost settled reply")}
      }else{
        assert.equal(p.operation,"import_resolve_import_question")
        assert.equal(p.payload.command.operation,"resolve_import_question")
      }
    }
    return JSON.stringify({kind:"settled",outcome:{kind:"success"}})
  })
  return {owner,rootReads:()=>rootReads,effects:()=>effects,lose:()=>{lose=true},commands}
}
test("owner view never consents; exact warning and closed editors are mandatory",async()=>{
  const f=fixture(),v=await f.owner.view()
  assert.equal(v.warning,importWarning);assert.equal(f.rootReads(),0);assert.equal(f.effects(),0)
  await assert.rejects(()=>f.owner.start(id,"0".repeat(64),true))
  await assert.rejects(()=>f.owner.start(id,v.warningDigest,false))
  assert.equal(f.effects(),0)
  await f.owner.start(id,v.warningDigest,true)
  assert.equal(f.rootReads(),1);assert.equal(f.effects(),2)
})
test("lost successful consent reply replays original requests rather than minting another import",async()=>{
  const f=fixture(),v=await f.owner.view();f.lose()
  await assert.rejects(()=>f.owner.start(v.startIntentId,v.warningDigest,true))
  const restored=await f.owner.start(v.startIntentId,v.warningDigest,true)
  assert.equal(restored.mode.role,"importer");assert.equal(f.effects(),2)
  await assert.rejects(()=>f.owner.start(id,v.warningDigest,true))
  assert.equal(f.effects(),2)
})
test("question answers carry exact subject and expected canonical version",async()=>{
  const f=fixture()
  await f.owner.answer(id,id,"3","1",id,"a".repeat(64),"Only the importer during reconstruction.")
  const p=JSON.parse([...f.commands.values()][0]!)
  assert.equal(p.payload.command.expectedVersion,"3")
  assert.equal(p.payload.command.expectedOwnershipGeneration,"1")
  assert.equal(p.payload.command.payload.subject,"a".repeat(64))
})
