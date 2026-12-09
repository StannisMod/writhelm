// SPDX-License-Identifier: AGPL-3.0-only
import {contextJSON} from "./native-context-codec.js"

/** Fresh preparation profile, not a new canonical wire format or an execution receipt.
 * Its readable specification lives in existing criterion statements and gate reasons. */
export const verificationProfile="contract-coverage-v1"
export const verificationProfileConstraint="Verification procedure profile: "+verificationProfile
export const testAdequacyObligation=
  "Assess the exact implementation AND adequacy of relevant changed and baseline/unchanged tests against the contract: "+
  "independent expected-outcome/oracle provenance, ordinary/boundary/negative scenarios, omitted obligations, "+
  "actual execution boundary and evidence applicability. Identify covered and uncovered criteria/cases, "+
  "actual run references, findings and limits. A green summary or source association is not coverage proof."
export const plannerAcceptanceObligation=
  "Planner: reconcile each applicable planned criterion/case with exact-result evidence and independent "+
  "implementation/test-adequacy assessment; hold unresolved mandatory coverage or blocking findings. "+
  "Worker delivery, consumer readiness, review, explicit accept-result and integration are separate facts."

export function verificationInputProperties(uuid:string){
  const text={type:"string",minLength:1,maxLength:8192,pattern:"\\S"}
  const id={type:"string",pattern:"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"}
  const selector={type:"object",additionalProperties:false,required:["approvalRequestId","clauseId"],
    properties:{approvalRequestId:{type:"string",pattern:uuid},clauseId:{...text,maxLength:256}}}
  const plannedCase={type:"object",additionalProperties:false,
    required:["id","scenario","expected","testId","method","boundary","stage","laterStageReason"],
    properties:{id,scenario:text,expected:text,testId:{...text,maxLength:256},
      method:{enum:["automated","inspection"]},boundary:{enum:["pure","joint","native","live","platform"]},
      stage:{enum:["acceptance","integration","milestone"]},laterStageReason:{anyOf:[{type:"null"},text]}}}
  return {
    verificationProfile:{const:verificationProfile},
    criteria:{type:"array",minItems:1,maxItems:128,items:{type:"object",additionalProperties:false,
      required:["id","statement","clauses","cases"],properties:{id,statement:text,
        clauses:{type:"array",minItems:1,maxItems:256,uniqueItems:true,items:selector},
        cases:{type:"array",minItems:1,maxItems:16,items:plannedCase}}}},
    contextualClauses:{type:"array",maxItems:1024,items:{type:"object",additionalProperties:false,
      required:["clause","reason"],properties:{clause:selector,reason:text}}},
    reviewScope:text,
    acceptanceRationale:text,
  }
}

export function materializeVerification(input:any,packets:ReadonlyMap<string,readonly any[]>,
  sources:readonly any[],identity:(purpose:string)=>string,refuse:(code:string)=>never){
  const bounded=(text:string)=>{
    if(Buffer.byteLength(text,"utf8")>65536)refuse("VERIFICATION_SPECIFICATION_TOO_LARGE")
    return text
  }
  const resolve=(selector:any)=>{
    const candidates=packets.get(selector.approvalRequestId)?.filter(r=>r.kind==="clause"&&r.clauseId===selector.clauseId)??[]
    const exact=[...new Map(candidates.map(r=>[contextJSON(r),r])).values()]
    if(exact.length!==1)refuse("CRITERION_CLAUSE_UNAVAILABLE_OR_AMBIGUOUS")
    return exact[0]
  }
  const covered=new Set<string>(),contextual=new Set<string>(),criterionIds=new Set<string>()
  const cases=new Map<string,string>()
  const gates:any[]=[]
  let caseCount=0
  const criteria=input.criteria.map((criterion:any)=>{
    if(criterionIds.has(criterion.id))refuse("DUPLICATE_CRITERION")
    criterionIds.add(criterion.id)
    const selected=criterion.clauses.map(resolve),keys=selected.map((ref:any)=>contextJSON(ref))
    if(new Set(keys).size!==keys.length)refuse("DUPLICATE_CRITERION_CLAUSE")
    keys.forEach((key:string)=>covered.add(key))
    const localCases=new Set<string>()
    const criterionId=identity("criterion:"+criterion.id)
    for(const planned of criterion.cases){
      if(Buffer.byteLength(planned.testId,"utf8")>256)refuse("VERIFICATION_IDENTIFIER_LIMIT")
      if(++caseCount>128)refuse("VERIFICATION_CASE_LIMIT")
      if(localCases.has(planned.id))refuse("DUPLICATE_VERIFICATION_CASE")
      localCases.add(planned.id)
      const raw=contextJSON(planned),old=cases.get(planned.id)
      if(old!==undefined&&old!==raw)refuse("CONFLICTING_VERIFICATION_CASE")
      cases.set(planned.id,raw)
      if(planned.stage!=="acceptance"&&!planned.laterStageReason?.trim())
        refuse("UNJUSTIFIED_LATER_STAGE")
      gates.push({id:identity("case-gate:"+contextJSON([criterion.id,planned.id])),criterionIds:[criterionId],
        boundary:planned.boundary,independent:false,stage:planned.stage,groupId:null,deferred:false,
        reason:bounded("Planned verification obligation; not executed evidence.\n"+JSON.stringify({
          verificationProfile,criterionId,case:planned},null,2))})
    }
    return {id:criterionId,statement:bounded(criterion.statement+
      "\n\nPlanned verification specification (not executed evidence):\n"+
      JSON.stringify({verificationProfile,cases:criterion.cases},null,2)),
      clauses:selected.map((reference:any)=>({kind:"knowledge",reference}))}
  })
  for(const item of input.contextualClauses){
    const ref=resolve(item.clause),key=contextJSON(ref)
    if(covered.has(key)||contextual.has(key))refuse("CONFLICTING_CLAUSE_DISPOSITION")
    contextual.add(key)
  }
  for(const source of sources){
    if(source.kind!=="knowledge"||source.reference.kind!=="clause")continue
    const key=contextJSON(source.reference)
    if(!covered.has(key)&&!contextual.has(key))refuse("CLAUSE_DISPOSITION_REQUIRED")
  }
  gates.push({id:identity("review-gate"),criterionIds:criteria.map((c:any)=>c.id),boundary:"native",
    independent:true,stage:"acceptance",groupId:null,deferred:false,
    reason:bounded(input.reviewScope+"\n"+testAdequacyObligation)})
  return {criteria,gates,reason:bounded(input.assessmentRationale+"\n"+
    JSON.stringify({verificationProfile,contextualClauses:input.contextualClauses,
      reviewScope:input.reviewScope,acceptanceRationale:input.acceptanceRationale},null,2)+
    "\n"+plannerAcceptanceObligation)}
}
