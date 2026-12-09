// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {materializeVerification,verificationProfile,testAdequacyObligation} from "../src/contract-verification.js"
import {projectTaskSchema} from "../src/project-preparation.js"
import {validateModelContract} from "../src/model-contracts.js"

const request=randomUUID(),otherRequest=randomUUID()
const a={kind:"clause",clauseId:"A",revision:{id:"revision-1"},contentDigest:"a".repeat(64)}
const b={...a,clauseId:"B",contentDigest:"b".repeat(64)}
const select=(clauseId:string)=>({approvalRequestId:request,clauseId})
const planned=(id:string,boundary="pure",stage="acceptance",laterStageReason:string|null=null)=>({
  id,scenario:"Finite in-range and boundary inputs",expected:"Return exactly the contract-defined value, not a production snapshot",
  testId:"test:"+id,method:"automated",boundary,stage,laterStageReason})
function terms(){
  return {intentId:"task",projectIntentId:"project",taskId:null,revision:"0",title:"Two exact obligations",
    approvalRequestIds:[request],objective:"Implement approved behavior",
    scope:{read:"Full selected source closure",write:"Own worktree",decision:"Approved implementation",exclusions:[]},
    constraints:[],dependencies:[],escalation:["Missing input"],expectedOutput:"Exact result and actual evidence",
    assessmentRationale:"A and B are mandatory inputs, but have distinct criterion coverage",
    verificationProfile,criteria:[
      {id:"criterion-a",statement:"A behavior",clauses:[select("A")],cases:[planned("case-a")]},
      {id:"criterion-b",statement:"B behavior",clauses:[select("B")],cases:[planned("case-b","native")]},
    ],contextualClauses:[],reviewScope:"Whole result and baseline tests; assess oracle correctness and missing cases",
    acceptanceRationale:"Accept only the exact result after required case evidence and independent review"}
}
function build(input:any=terms(),packets=new Map([[request,[a,b]]])){
  validateModelContract(projectTaskSchema(),input)
  return materializeVerification(input,packets,[a,b].map(reference=>({kind:"knowledge",reference})),
    purpose=>"identity:"+purpose,code=>{throw Error(code)})
}
test("distinct clause sets materialize finite cases, exact boundary gates and test-adequacy review",()=>{
  const result=build()
  assert.deepEqual(result.criteria.map((c:any)=>c.clauses),[
    [{kind:"knowledge",reference:a}],[{kind:"knowledge",reference:b}]])
  assert.equal(result.gates.length,3)
  assert.deepEqual(result.gates.map(g=>g.boundary),["pure","native","native"])
  assert.deepEqual(result.gates[0].criterionIds,[result.criteria[0].id])
  assert.deepEqual(result.gates[1].criterionIds,[result.criteria[1].id])
  assert.ok(result.criteria[0].statement.includes('"testId": "test:case-a"'))
  assert.ok(result.criteria[0].statement.includes("not executed evidence"))
  assert.ok(result.gates[2].independent)
  assert.ok(result.gates[2].reason.includes(testAdequacyObligation))
  assert.ok(result.reason.includes("Planner: reconcile"))
  assert.equal((result as any).evidence,undefined,"No fake execution evidence is generated")
})
test("many-to-many cases are allowed only with identical shared definitions",()=>{
  const input=terms()
  input.criteria[0]!.clauses.push(select("B"))
  input.criteria[1]!.cases=[planned("case-a")]
  const result=build(input)
  assert.equal(result.criteria[0].clauses.length,2)
  assert.equal(result.criteria[1].clauses.length,1)
  input.criteria[1]!.cases[0]!.expected="Conflicting outcome"
  assert.throws(()=>build(input),/CONFLICTING_VERIFICATION_CASE/)
})
test("context-only sources need explicit reasons and remain separate from criterion clauses",()=>{
  const input=terms();input.criteria.pop()
  assert.throws(()=>build(input),/CLAUSE_DISPOSITION_REQUIRED/)
  ;(input.contextualClauses as any[]).push({clause:select("B"),reason:"Other task discharges B; required reading here"})
  const result=build(input)
  assert.deepEqual(result.criteria[0].clauses,[{kind:"knowledge",reference:a}])
  assert.ok(result.reason.includes("Other task discharges B"))
  ;(input.contextualClauses as any[]).push({clause:select("A"),reason:"Contradicts direct coverage"})
  assert.throws(()=>build(input),/CONFLICTING_CLAUSE_DISPOSITION/)
})
test("unselected packets, unknown clauses and ambiguous same-ID revisions refuse",()=>{
  const input=terms()
  input.criteria[0]!.clauses[0]={approvalRequestId:otherRequest,clauseId:"A"}
  assert.throws(()=>build(input),/UNAVAILABLE_OR_AMBIGUOUS/)
  input.criteria[0]!.clauses[0]=select("unknown")
  assert.throws(()=>build(input),/UNAVAILABLE_OR_AMBIGUOUS/)
  input.criteria[0]!.clauses[0]=select("A")
  assert.throws(()=>build(input,new Map([[request,[a,b,{...a,revision:{id:"different"}}]]])),/UNAVAILABLE_OR_AMBIGUOUS/)
})
test("duplicate criteria, resolved clauses, cases and contextual dispositions refuse",()=>{
  const one=terms();one.criteria[1]!.id=one.criteria[0]!.id
  assert.throws(()=>build(one),/DUPLICATE_CRITERION/)
  const two=terms();two.criteria[0]!.clauses.push(select("A"))
  assert.throws(()=>build(two))
  const three=terms();three.criteria[0]!.cases.push(planned("case-a"))
  assert.throws(()=>build(three),/DUPLICATE_VERIFICATION_CASE/)
  const four=terms();four.criteria.pop()
  ;(four.contextualClauses as any[]).push({clause:select("B"),reason:"Context"},
    {clause:select("B"),reason:"Duplicate disposition"})
  assert.throws(()=>build(four),/CONFLICTING_CLAUSE_DISPOSITION/)
})
test("later-stage checks require justification and never masquerade as acceptance checks",()=>{
  const input=terms();input.criteria[0]!.cases=[planned("later","platform","milestone")]
  assert.throws(()=>build(input),/UNJUSTIFIED_LATER_STAGE/)
  input.criteria[0]!.cases[0]!.laterStageReason="Actual target-OS qualification is required at its named milestone"
  const result=build(input)
  assert.equal(result.gates[0].stage,"milestone")
  assert.equal(result.gates[0].boundary,"platform")
  assert.ok(result.gates[0].reason.includes("Actual target-OS"))
  assert.equal(result.gates[2].stage,"acceptance","Independent review cannot be deferred by a case")
})
test("new schema refuses legacy blanket criteria, absent plans, empty cases and blank expected outcomes",()=>{
  const original=terms()
  for(const input of [
    {...original,criteria:["Generic result"]},
    {...original,verificationProfile:undefined},
    {...original,criteria:[{...original.criteria[0],cases:[]}]},
    {...original,reviewScope:"   "},
    {...original,criteria:[{...original.criteria[0],cases:[{...planned("a"),expected:" "}]}]},
  ])assert.throws(()=>validateModelContract(projectTaskSchema(),input))
  assert.doesNotThrow(()=>validateModelContract(projectTaskSchema(),original))
})
test("bounded readable specifications refuse oversized cases instead of truncating",()=>{
  const input=terms()
  input.criteria[0]!.cases=Array.from({length:16},(_,i)=>({...planned("case-"+i),scenario:"x".repeat(8192)}))
  assert.throws(()=>build(input),/VERIFICATION_SPECIFICATION_TOO_LARGE/)
})
test("composite criterion/case identities use unambiguous framing",()=>{
  const input=terms()
  input.criteria[0]!.id="a:b";input.criteria[0]!.cases=[planned("c")]
  input.criteria[1]!.id="a";input.criteria[1]!.cases=[planned("b:c")]
  const result=build(input)
  assert.notEqual(result.gates[0].id,result.gates[1].id)
  assert.deepEqual(build(input),result)
})
