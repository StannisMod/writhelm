// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import {NativeImportOwner,importWarning} from "../src/native-import-owner.js"
const id="00000000-0000-4000-a000-000000000001"
function fixture(corrupt?:"command"|"read"){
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
    if(route==="reads")return JSON.stringify({kind:"read",operation:"read_import",data:{projectId:id,
      importId:corrupt==="read"?"00000000-0000-4000-a000-000000000002":mode.importId,state:{questions:[]}}})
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
    return JSON.stringify({kind:"settled",identity:{projectId:id,requestKey:corrupt==="command"?
      "00000000-0000-4000-a000-000000000002":p.requestKey,operation:p.operation},outcome:{kind:"success"}})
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
test("owner refuses unrelated success receipts and substituted import read bindings",async()=>{
  const command=fixture("command"),first=await command.owner.view()
  await assert.rejects(()=>command.owner.start(first.startIntentId,first.warningDigest,true))
  assert.equal(command.effects(),1,"Mismatched settlement cannot advance to Begin")
  const read=fixture("read"),second=await read.owner.view()
  await assert.rejects(()=>read.owner.start(second.startIntentId,second.warningDigest,true))
  await assert.rejects(()=>read.owner.view(),"Another import cannot be presented as this import")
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
test("Git recovery is a separate explicit owner call and held/stale owners cannot invoke it",async()=>{
 let role="importer"
 const calls:string[]=[]
 const owner=new NativeImportOwner({storeId:id,projectId:id,controllerId:id,sessionID:"ses_owner"},
  {read:async()=>undefined,retain:async()=>true},
  async()=>({role,importId:id,phase:"FINALIZING",version:"9",generation:"1"}),
  async()=>({rootBinding:"a".repeat(64)}),
  async(route)=>{assert.equal(route,"reads");return JSON.stringify({kind:"read",operation:"read_import",
    data:{projectId:id,importId:id,state:{}}})},
  async(operation,payload)=>{calls.push(operation);assert.equal(payload.importId,id);return '{"kind":"clean-owned-cleanup-commit"}'})
 await owner.view();assert.deepEqual(calls,[])
 await owner.checkpoint("9");assert.deepEqual(calls,["import-git-checkpoint"])
 await owner.checkpoint("9",true);assert.deepEqual(calls,["import-git-checkpoint","import-git-recover"])
 await assert.rejects(owner.checkpoint("8",true))
 role="held";await assert.rejects(owner.checkpoint("9",true))
 assert.equal(calls.length,2)
})
test("handoff retains exact freeze and activation across lost replies without cleanup dispatch",async()=>{
  const records=new Map<string,string>(),requests=new Map<string,string>()
  const scope={storeId:id,projectId:id,controllerId:id,sessionID:"ses_owner"}
  let version="3",generation="0",role="importer",transfer:any=null
  let loseFreeze=true,loseActivate=true,freezes=0,activations=0,fences=0
  const custody={read:async(k:string,key:string)=>records.get(k+key),
    retain:async(k:string,key:string,raw:string)=>{
      const old=records.get(k+key);if(old!==undefined)assert.equal(old,raw)
      records.set(k+key,raw);return old===undefined
    }}
  const owner=new NativeImportOwner(scope,custody,
    async()=>({role,importId:id,phase:"CLEANING",version,generation}),async()=>({rootBinding:"a".repeat(64)}),
    async(route,raw)=>{
      if(route==="reads")return JSON.stringify({kind:"read",operation:"read_import",data:{projectId:id,importId:id,state:{ownership:transfer?[transfer]:[]}}})
      const command=JSON.parse(raw),prior=requests.get(command.requestKey)
      if(prior!==undefined)assert.equal(prior,raw)
      else{
        requests.set(command.requestKey,raw)
        const p=command.payload.command.payload
        if(command.operation==="import_freeze_ownership"){
          freezes++;transfer={...p,from:{controllerId:id,sessionId:"ses_owner",generation:"0"},fence:null}
          role="held";version="4"
          if(loseFreeze){loseFreeze=false;throw Error("lost freeze reply")}
        }else{
          assert.equal(command.operation,"import_activate_ownership");activations++
          assert.equal(p.id,transfer.id);assert.equal(p.evidence,"b".repeat(64))
          transfer.fence=p.evidence;role="importer";generation="1";version="5"
          if(loseActivate){loseActivate=false;throw Error("lost activation reply")}
        }
      }
      return JSON.stringify({kind:"settled",identity:{projectId:id,requestKey:command.requestKey,operation:command.operation},outcome:{kind:"success"}})
    },async(operation,payload)=>{
      assert.equal(operation,"import-ownership-fence");assert.equal(payload.transferId,transfer.id)
      fences++;return {status:"FENCED",evidence:"b".repeat(64)}
    })
  await assert.rejects(()=>owner.freeze("3",id,"ses_owner",id))
  await owner.freeze("3",id,"ses_owner",id)
  assert.equal(freezes,1)
  await assert.rejects(()=>owner.freeze("3",id,"ses_other",id))
  await assert.rejects(()=>owner.activate("4"))
  await owner.activate("4")
  assert.equal(fences,1);assert.equal(activations,1)
  assert.equal(role,"importer");assert.equal(generation,"1")
})
test("wrong target chat and held native writer cannot activate ownership",async()=>{
  let commands=0,fences=0
  const transfer={id,target:{controllerId:id,sessionId:"ses_target",generation:"1"},fence:null}
  const records=new Map<string,string>()
  let status="HELD"
  const owner=(sessionID:string)=>new NativeImportOwner(
    {storeId:id,projectId:id,controllerId:id,sessionID},
    {read:async(k,key)=>records.get(k+key),retain:async(k,key,raw)=>{records.set(k+key,raw);return true}},
    async()=>({role:"held",importId:id,phase:"CLEANING",version:"4",generation:"0"}),
    async()=>{throw Error("No root resampling")},
    async(route)=>{
      if(route==="commands"){commands++;throw Error("No activation without fencing")}
      return JSON.stringify({kind:"read",operation:"read_import",data:{projectId:id,importId:id,state:{ownership:[transfer]}}})
    },async(operation)=>{
      assert.equal(operation,"import-ownership-fence");fences++
      return {status,evidence:status==="FENCED"?"b".repeat(64):null}
    })
  await assert.rejects(()=>owner("ses_old").activate("4"))
  assert.equal(fences,0)
  await assert.rejects(()=>owner("ses_target").activate("4"))
  assert.equal(fences,1);assert.equal(commands,0);assert.equal(records.size,0)
})
