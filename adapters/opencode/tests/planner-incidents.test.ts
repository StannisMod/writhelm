// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {PlannerIncidents} from "../src/planner-incidents.js"
import {approvalReference} from "../src/link.js"
const hash=(s:string)=>createHash("sha256").update(s).digest("hex")
const scope={storeId:"00000000-0000-0000-0000-000000000001",projectId:"00000000-0000-0000-0000-000000000002",
  controllerId:"00000000-0000-0000-0000-000000000003",sessionID:"ses_incident"}
function fixture(){
  const values=new Map<string,string>()
  return {values,read:async(n:string,k:string)=>values.get(n+"/"+hash(k)),
    retain:async(n:string,k:string,v:string)=>{
      const key=n+"/"+hash(k),old=values.get(key)
      if(old!==undefined&&old!==v)throw Error("collision")
      values.set(key,v);return old===undefined
    },scan:async(n:string)=>[...values].filter(([k])=>k.startsWith(n+"/"))
      .map(([k,raw])=>({keyDigest:k.slice(n.length+1),raw,mtimeMs:0}))}
}
test("incidents are exact-chat deduplicated records recoverable after reopening",async()=>{
  const files=fixture(),queue=new PlannerIncidents(files)
  const id=await queue.retain(scope,"approval-render","UNAVAILABLE")
  assert.equal(await queue.retain(scope,"approval-render","UNAVAILABLE"),id)
  const reopened=new PlannerIncidents(files)
  assert.deepEqual(await reopened.pending(scope),[{id,stage:"approval-render",code:"UNAVAILABLE",subject:""}])
  assert.deepEqual(await reopened.pending({...scope,sessionID:"ses_other"}),[])
  await assert.rejects(()=>reopened.acknowledge({...scope,sessionID:"ses_other"},[id]))
  await reopened.acknowledge(scope,[id])
  assert.deepEqual(await new PlannerIncidents(files).pending(scope),[])
  await queue.retain(scope,"approval-render","UNAVAILABLE")
  assert.deepEqual(await queue.pending(scope),[]) // Idle polling cannot re-mint wake authority.
})
test("incidents refuse free-form diagnostics, invalid scope and corrupt retained identity",async()=>{
  const files=fixture(),queue=new PlannerIncidents(files)
  await assert.rejects(()=>queue.retain(scope,"approval-render","secret text"))
  await assert.rejects(()=>queue.retain({...scope,controllerId:"invalid"},"approval-render","UNAVAILABLE"))
  await queue.retain(scope,"approval-render","UNAVAILABLE")
  const [key,value]=[...files.values][0]
  files.values.set(key,value.replace("UNAVAILABLE","FORBIDDEN"))
  await assert.rejects(()=>queue.pending(scope))
})
test("a new exact request has its own incident identity, not a lifetime stage/code suppression",async()=>{
  const queue=new PlannerIncidents(fixture())
  const ref={project:scope.projectId,requestId:scope.storeId,requestDigest:"a".repeat(64),packetDigest:"b".repeat(64)}
  const first=await queue.retain(scope,"approval-poll","INCOMPLETE",approvalReference(ref))
  await queue.acknowledge(scope,[first])
  const second=await queue.retain(scope,"approval-poll","INCOMPLETE",approvalReference({...ref,requestId:scope.controllerId}))
  assert.notEqual(first,second)
  assert.deepEqual((await queue.pending(scope)).map(p=>p.id),[second])
})
