// SPDX-License-Identifier: AGPL-3.0-only
// Real protected filesystem; service selection/checks and delivery runner are explicit MOCK ports.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { CanonicalCandidateActivation,CandidateActivationReadHold } from "../src/native-candidate-activation.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import type { CandidateDeliveryProfile } from "../src/native-result-retention.js"
import type { GitSnapshot } from "../src/linux-git-witness.js"
import {nativeTestRoot} from "./native-test-root.js"

const project="10000000-0000-4000-8000-000000000001",plan="10000000-0000-4000-8000-000000000002"
const reference=JSON.stringify({family:"dispatch-plans",key:{projectId:project,id:plan},digest:"a".repeat(64)})
async function fixture(){
  const base=nativeTestRoot()
  const root=await fs.mkdtemp(path.join(base,"candidate-activation-")),source=path.join(root,"source");await fs.mkdir(source)
  const custody=new LinuxNativeCustody(path.join(root,"custody"),[source]);await custody.initialize()
  const head:GitSnapshot={repositoryId:project,commit:{algorithm:"sha1",hex:"1".repeat(40)},tree:{algorithm:"sha1",hex:"2".repeat(40)},dirtyContentDigest:null,retainedLocatorId:plan}
  let ready=false,authorized=true,checks=0,closes=0
  let bases=[head],status:unknown
  const profiles:CandidateDeliveryProfile[]=[]
  const create=()=>new CanonicalCandidateActivation(custody,project,"ses_controller",async()=>{
    if(!authorized)throw Error("MOCK revoked service selection")
    return ready?{inputs:bases.map(base=>({base}))}:null
  },async()=>{checks++;if(!authorized)throw Error("MOCK missing canonical check plan")},profile=>{
    profiles.push(profile);return {get status(){return status},async close(){closes++}}
  })
  return {custody,head,create,profiles,counts:()=>({checks,closes}),ready(){ready=true},deny(){authorized=false},
    status(value:unknown){status=value},differentBases(){bases=[head,{...head,tree:{algorithm:"sha1",hex:"3".repeat(40)}}]}}
}
test("complete canonical selection activates once and preserves candidate/check operation IDs after restart",async()=>{
  const f=await fixture(),a=f.create()
  assert.equal((await a.activate(reference)).phase,"waiting-for-results")
  assert.equal((await f.custody.scan("candidate-activation")).length,0)
  f.ready();await Promise.all([a.activate(reference),a.activate(reference)])
  assert.deepEqual((await a.activate(reference)).profile,f.profiles[0])
  assert.equal(f.profiles.length,1);assert.equal(f.counts().checks,4)
  await a.close();assert.equal(f.counts().closes,1)
  const b=f.create();await b.restore();assert.equal(f.profiles.length,2)
  assert.deepEqual(f.profiles[1],f.profiles[0])
  f.deny();await assert.rejects(b.activate(reference));assert.equal(f.profiles.length,2)
  await b.close();await assert.rejects(b.activate(reference))
})
test("wrong project, partial/different bases, unknown check plan and cancellation do not dispatch delivery",async()=>{
  const f=await fixture(),a=f.create();f.ready()
  const wrong=reference.replace(project,"20000000-0000-4000-8000-000000000001")
  await assert.rejects(a.activate(wrong));await assert.rejects(a.activate(reference,AbortSignal.abort()))
  f.differentBases();await assert.rejects(a.activate(reference))
  f.deny();await assert.rejects(a.activate(reference))
  assert.equal(f.profiles.length,0);assert.equal((await f.custody.scan("candidate-activation")).length,0)
})
test("bounded activation diagnostics distinguish read stages without exposing private causes or creating effects",async()=>{
  const f=await fixture()
  for(const stage of ["check-plan","result-selection"] as const){
    let created=0
    const a=new CanonicalCandidateActivation(f.custody,project,"ses_controller",async()=>{
      throw Error("PRIVATE selection response")
    },async()=>{if(stage==="check-plan")throw Error("PRIVATE check response")},()=>{
      created++;return {async close(){}}
    })
    await assert.rejects(a.activate(reference),error=>error instanceof CandidateActivationReadHold&&
      error.stage===stage&&!error.message.includes("PRIVATE"))
    assert.equal(created,0);assert.equal((await f.custody.scan("candidate-activation")).length,0)
    await a.close()
  }
})
test("candidate phase observations preserve exact operation scope and ignore polling/output churn without executing reads",async()=>{
  const f=await fixture(),a=f.create()
  assert.deepEqual(a.plannerProgress(),[])
  f.ready();await a.activate(reference)
  const before=a.plannerProgress()
  assert.equal(before[0]!.phase,"candidate-starting")
  assert.equal(before[0]!.operationId,f.profiles[0]!.operationId)
  f.status({phase:"review-inputs-required",poll:1,output:"not a planner fact"})
  const changed=a.plannerProgress()
  assert.equal(changed[0]!.phase,"review-inputs-required")
  assert.equal(changed[0]!.operationId,before[0]!.operationId)
  f.status({phase:"review-inputs-required",poll:999,output:"different output"})
  assert.deepEqual(a.plannerProgress(),changed)
  assert.equal(f.profiles.length,1);assert.equal(f.counts().checks,1)
  await a.close();assert.deepEqual(a.plannerProgress(),[])
})
