// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import {LiveRequestBudget} from "./live-request-budget.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import * as fs from "node:fs/promises"
import path from "node:path"
import {nativeTestRoot} from "./native-test-root.js"
const policy={allowanceId:"H1-CLOSE-REMAINING-001-v1",limit:20,providerID:"synthetic",modelID:"offline"}
const input={sessionID:"ses_budget",model:{providerID:"synthetic",id:"offline"},kind:"primary"}
function fixture(){
  const values=new Map<string,string>()
  return {read:async(n:string,k:string)=>values.get(n+":"+k),retain:async(n:string,k:string,v:string)=>{
    const key=n+":"+k,old=values.get(key)
    if(old!==undefined&&old!==v)throw Error("retained collision")
    values.set(key,v);return old===undefined
  }}
}
test("shared budget permits at most 20 concurrent HTTP/WebSocket effects and survives reopening",async()=>{
  const store=fixture()
  const calls=await Promise.allSettled(Array.from({length:30},(_,i)=>
    new LiveRequestBudget(store,policy).claim({...input,sessionID:"ses_worker_"+i},i%2?"http":"websocket")))
  const admitted=calls.filter((r):r is PromiseFulfilledResult<number>=>r.status==="fulfilled")
  assert.equal(admitted.length,20);assert.equal(new Set(admitted.map(r=>r.value)).size,20)
  await assert.rejects(()=>new LiveRequestBudget(store,policy).claim(input,"http"),/exhausted/)
  await assert.rejects(()=>new LiveRequestBudget(store,{...policy,allowanceId:"replacement"}).claim(input,"http"),/collision/)
})
test("wrong model and uncertain claim failure never grant a provider effect",async()=>{
  await assert.rejects(()=>new LiveRequestBudget(fixture(),policy).claim({...input,model:{providerID:"other",id:"offline"}},"http"))
  const base=fixture()
  const store={read:base.read,retain:async(n:string,k:string,v:string)=>{
    if(n==="live-budget-slot")throw Error("unavailable custody")
    return base.retain(n,k,v)
  }}
  await assert.rejects(()=>new LiveRequestBudget(store,policy).claim(input,"http"),/unavailable custody/)
})
test("a frozen effort refuses missing or changed variants and cannot be widened on reopening",async()=>{
  const store=fixture(),frozen={...policy,variant:"low"}
  for(const variant of [undefined,"default","high"]){
    await assert.rejects(()=>new LiveRequestBudget(store,frozen).claim({
      ...input,model:{...input.model,variant}},"http"),/scope mismatch/)
  }
  assert.equal(await new LiveRequestBudget(store,frozen).claim({
    ...input,model:{...input.model,variant:"low"}},"http"),1)
  await assert.rejects(()=>new LiveRequestBudget(store,policy).claim(input,"http"),/collision/)
})
test("independent protected custody instances share one non-refundable allowance",async()=>{
  const base=nativeTestRoot()
  const root=await fs.mkdtemp(path.join(base,"live-budget-")),work=path.join(root,"work")
  await fs.mkdir(work)
  const one=new LinuxNativeCustody(path.join(root,"private"),[work]),two=new LinuxNativeCustody(path.join(root,"private"),[work])
  await one.initialize();await two.initialize()
  const bounded={...policy,limit:3}
  const attempts=await Promise.allSettled(Array.from({length:8},(_,i)=>
    new LiveRequestBudget(i%2?one:two,bounded).claim({...input,sessionID:"ses_claim_"+i},"http")))
  assert.equal(attempts.filter(a=>a.status==="fulfilled").length,3)
  const reopened=new LinuxNativeCustody(path.join(root,"private"),[work]);await reopened.initialize()
  await assert.rejects(()=>new LiveRequestBudget(reopened,bounded).claim(input,"websocket"),/exhausted/)
})
