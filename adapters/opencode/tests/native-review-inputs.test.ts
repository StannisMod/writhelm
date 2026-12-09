// SPDX-License-Identifier: AGPL-3.0-only
// Pure predicates and original-byte coordinator with explicit MOCK canonical channels/custody.
import test from "node:test"
import assert from "node:assert/strict"
import {reviewInputPreflight,retainAndPublishReviewInputs,originalReviewInputJudgment,type ReviewInputCommands} from "../src/native-review-inputs.js"
import type {BoundWorkChannel} from "../src/connected-tools.js"
import {NativeAutomaticCandidateReview} from "../src/native-automatic-review.js"
import {ReviewCompatibilityAssessmentRequired} from "../src/native-runtime-client.js"

const id=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0")
const project=id(1),rationale="Planner's attributed compatibility judgment, not a machine proof."
const source={kind:"work",reference:{family:"task-revisions",key:{projectId:project,taskId:id(3),revision:0},digest:"a".repeat(64)}}
const scope={projectId:project,sessionID:"ses_composed_review",planRefJSON:"exact plan reference",assemblyId:id(4),checkPlanId:id(5)}
function proposal():ReviewInputCommands {
  const command=(version:number,request:number,operation:string,payload:unknown)=>
    JSON.stringify({formatVersion:version,requestKey:id(request),projectId:project,operation,payload})
  return {
    selectedJSON:JSON.stringify([1,2,3].map(n=>({family:"results",key:{projectId:project,id:id(10+n)},digest:"b".repeat(64)}))),
    assessmentCommandJSON:command(1,20,"record_assessment",{assessmentId:id(21),references:[],rationale,links:[],blocked:[]}),
    knowledgeCommandJSON:command(1,22,"pin_consumer",{manifestId:id(23),consumerId:id(24),assessmentId:id(21),clauses:[],contexts:[],dependencies:[]}),
    applicabilityCommandJSON:command(3,25,"revise_applicability",{key:{projectId:project,id:id(26),revision:0},
      data:{previous:null,entries:[{source,areas:["Review"],dependencies:[],state:"applicable",reason:rationale}],basis:[source]},bodies:[]}),
  }
}
function fixture(){
  const rows=new Map<string,string>(),effects=new Map<string,string>(),sent:string[]=[]
  let lose=false,wrongIdentity=false
  const custody={read:async(k:string,key:string)=>rows.get(k+key),retain:async(k:string,key:string,raw:string)=>{
    assert.equal(rows.has(k+key),false);rows.set(k+key,raw);return true}}
  const channel={scope:"controller",projectID:project,send:async(_route:string,raw:string)=>{
    sent.push(raw);const c=JSON.parse(raw),previous=effects.get(c.requestKey)
    if(previous!==undefined)assert.equal(previous,raw)
    else effects.set(c.requestKey,raw)
    if(lose)throw Error("MOCK lost acknowledgement after canonical effect")
    return JSON.stringify({kind:"settled",outcome:{kind:"success"},identity:{
      projectId:project,operation:c.operation,requestKey:wrongIdentity?id(99):c.requestKey}})
  }} as unknown as BoundWorkChannel
  const run=(p=proposal(),reason=rationale,signal=new AbortController().signal)=>
    retainAndPublishReviewInputs(scope,reason,p,custody,channel,channel,signal)
  return {rows,effects,sent,run,custody,lose:(v:boolean)=>{lose=v},wrong:()=>{wrongIdentity=true}}
}
test("composed inputs preflight preserves all three selected references without asserting semantic truth",()=>{
  const p=proposal(),commands=reviewInputPreflight(project,rationale,p)
  assert.deepEqual(commands,[p.assessmentCommandJSON,p.knowledgeCommandJSON,p.applicabilityCommandJSON])
  assert.equal(JSON.parse(p.selectedJSON).length,3)
})
test("wrong project, duplicate selection, changed judgment and wrong command refuse before retention or sends",async()=>{
  for(const change of [
    (p:ReviewInputCommands)=>({...p,selectedJSON:p.selectedJSON.replaceAll(project,id(90))}),
    (p:ReviewInputCommands)=>({...p,selectedJSON:JSON.stringify([JSON.parse(p.selectedJSON)[0],JSON.parse(p.selectedJSON)[0]])}),
    (p:ReviewInputCommands)=>({...p,assessmentCommandJSON:p.assessmentCommandJSON.replace("record_assessment","resolve_approval")}),
    (p:ReviewInputCommands)=>({...p,applicabilityCommandJSON:p.applicabilityCommandJSON.replace("applicable","blocked")}),
  ]){
    const f=fixture();await assert.rejects(f.run(change(proposal())));assert.equal(f.rows.size,0);assert.equal(f.sent.length,0)
  }
  const f=fixture();await assert.rejects(f.run(proposal(),"Changed judgment"));assert.equal(f.rows.size,0);assert.equal(f.sent.length,0)
})
test("lost acknowledgement reuses one original assessment key and never advances to another command",async()=>{
  const f=fixture(),p=proposal();f.lose(true)
  await assert.rejects(f.run(p),/MOCK lost acknowledgement/)
  assert.equal(f.rows.size,1);assert.equal(f.effects.size,1);assert.equal(f.sent.length,3)
  assert.ok(f.sent.every(raw=>raw===p.assessmentCommandJSON))
  assert.equal(await originalReviewInputJudgment(scope,f.custody),rationale,"Recovery reads the original judgment, not a new model answer")
  await assert.rejects(originalReviewInputJudgment({...scope,sessionID:"ses_foreign"},f.custody))
  f.lose(false);assert.equal((await f.run(p)).phase,"review-inputs-recorded")
  assert.equal(f.effects.size,3)
  const original=[...f.rows.values()][0]
  assert.equal((await f.run(p)).phase,"review-inputs-recorded")
  assert.equal(f.effects.size,3);assert.equal([...f.rows.values()][0],original)
})
test("mismatched settled identity cannot authorize the next command and cancellation sends nothing",async()=>{
  const f=fixture();f.wrong();await assert.rejects(f.run());assert.equal(f.sent.length,1)
  const cancelled=fixture();await assert.rejects(cancelled.run(proposal(),rationale,AbortSignal.abort()))
  assert.equal(cancelled.rows.size,0);assert.equal(cancelled.sent.length,0)
})
test("automatic coordinator surfaces missing assessment without publishing, preparing or starting a reviewer",async()=>{
  let requests=0,effects=0
  const forbidden=async()=>{effects++;assert.fail("No effect is allowed before explicit planner assessment")}
  const automatic=new NativeAutomaticCandidateReview({
    candidateReviewPreparation:async()=>{requests++;throw new ReviewCompatibilityAssessmentRequired()},
    contextChannel:forbidden,
  } as never,{runController:forbidden},{start:forbidden} as never,
  {read:forbidden,retain:forbidden} as never,scope.sessionID,project)
  const result=await automatic.prepare({planRefJSON:scope.planRefJSON,operationId:scope.assemblyId,testPlanId:scope.checkPlanId} as never,
    {} as never,"[]",new AbortController().signal)
  assert.equal(result.phase,"review-inputs-required");assert.equal(result.integrationAllowed,false)
  assert.equal(requests,1);assert.equal(effects,0)
})
