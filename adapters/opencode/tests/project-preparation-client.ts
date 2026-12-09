// SPDX-License-Identifier: AGPL-3.0-only
// Disposable JVM/HTTP/Node integration driver. No native model call or live owner answer.
import fs from "node:fs/promises"
import path from "node:path"
import assert from "node:assert/strict"
import {createHash,randomUUID} from "node:crypto"
import {ProjectPreparation,preparationIdentity} from "../src/project-preparation.js"
import {prepareProjectChecks} from "../src/project-check-preparation.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {LinuxGitWitness} from "../src/linux-git-witness.js"
import {boundedWorkChannel,boundedPlanningKnowledgeChannel,boundedDispatchPlanChannel,LinuxWorkRequestCustody} from "../src/connected-tools.js"
import {contextJSON} from "../src/native-context-codec.js"
import {exactJSON} from "../src/strict-json.js"
import {execFileSync} from "node:child_process"

let input=""
for await(const chunk of process.stdin)input+=chunk
const c=JSON.parse(input),signal=new AbortController().signal
const custody=new LinuxNativeCustody(path.join(c.root,"preparation"),[c.work]),requests=new LinuxWorkRequestCustody(path.join(c.root,"requests"),[c.work])
const scope={storeId:c.storeId,projectId:c.projectId,controllerId:c.controllerId,sessionID:c.sessionID,root:c.root,workRoot:c.work,worktreeParent:c.worktreeParent,repositoryId:c.repositoryId}
const model={providerID:"synthetic",id:"no-call"}
const inventory={...model,enabled:true,limit:{context:32768,output:4096},variants:[],settings:{}}
const native:any={session:{get:async()=>({id:c.sessionID,location:{directory:c.work},model})},
  model:{list:async()=>({data:[inventory]}),default:async()=>({data:inventory})},
  config:{get:async()=>[{type:"document",info:{compaction:{auto:true,keep:{tokens:2048},buffer:1024},experimental:{background_compaction:false}}}]}}
const gitPath=await fs.realpath("/usr/bin/git")
// This fixture explicitly prepares a Git project; enrollment must not initialize
// arbitrary documentation folders as a side effect.
for(const args of [["init"],["-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--allow-empty","-m","Fixture base"]]){
  execFileSync(gitPath,args,{cwd:c.work,env:{...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null"}})
}
const git=new LinuxGitWitness({path:gitPath,sha256:createHash("sha256").update(await fs.readFile(gitPath)).digest("hex")})
const work=boundedWorkChannel(c.projectId,"controller",c.origin,c.token,4*1024*1024,requests,"synthetic-chat:"+c.sessionID)
const knowledge=boundedPlanningKnowledgeChannel(c.projectId,c.origin,c.token,requests,"synthetic-knowledge:"+c.sessionID)
const dispatchChannel=boundedDispatchPlanChannel(c.projectId,c.origin,c.token,requests,"synthetic-dispatch:"+c.sessionID)
const prep=new ProjectPreparation(scope,custody,git,native)
const prepared=await prep.prepare("project-v1",work,signal)
assert.equal(prepared.launchAuthorized,false)
assert.equal(prepared.settings.qualification,"unqualified")
assert.equal(prepared.executionDeployment.kind,"prepared")
const deployment=new LinuxNativeCustody(path.join(c.root,"bootstrap"),[c.work])
const checks=await prepareProjectChecks(scope,deployment,custody,"checks-v1",["node-test"],"synthetic-native-project")
assert.equal(checks.executed,false)
assert.equal(await fs.readdir(c.work).then(files=>files.some(f=>f==="tests")),false,"Empty project must not require future tests")
const taskId=preparationIdentity(scope,"draft-v1","task")
const draftKey={projectId:c.projectId,taskId,revision:0}
const draft={kind:"implementation",state:"draft",objective:"Implement the exact synthetic approved contract",
  base:null,scope:{read:"Selected source and approved contract",write:"Own assigned worktree",decision:"Approved meaning",exclusions:[]},
  constraints:[],dependencies:[],criteria:[{id:preparationIdentity(scope,"draft-v1","criterion"),statement:"Complete synthetic requirements",clauses:[]}],
  escalation:["Hold on missing inputs"],expectedOutput:"Exact result and evidence",executionProfile:null,verificationPlan:null,approvedDesign:[],
  unresolved:["Exact base/profile/inputs not yet bound"]}
const submit=async(operation:string,payload:unknown,purpose:string)=>{
  const result=exactJSON(await work.send("commands",contextJSON({formatVersion:3,projectId:c.projectId,
    requestKey:preparationIdentity(scope,"draft-v1",purpose),operation,payload}),signal),()=>{throw Error("Invalid draft receipt")})
  assert.equal(result.outcome?.kind,"success")
}
await submit("create_task_revision",{key:draftKey,data:draft,newVerificationPlan:null,bodies:[]},"create")
await submit("set_task_head",{key:{projectId:c.projectId,taskId},expectedGeneration:null,title:"Synthetic draft",
  draft:draftKey,executable:null,bodies:[]},"head")
const terms={intentId:"task-v1",projectIntentId:"project-v1",taskId,revision:"1",title:"Synthetic complete preparation",
  approvalRequestIds:[c.requestId],objective:"Implement the exact synthetic approved contract",
  scope:{read:"Selected source and approved contract",write:"Own assigned worktree",decision:"Implementation within approved meaning",exclusions:["Owner decisions","Other worktrees"]},
  constraints:["Do not invent approvals"],verificationProfile:"contract-coverage-v1",criteria:c.clauseIds.map((clauseId:string,i:number)=>({
    id:"criterion-"+i,statement:"Implement exact approved "+clauseId,
    clauses:[{approvalRequestId:c.requestId,clauseId}],
    cases:[{id:"case-"+i,scenario:"Contract-defined behavior for "+clauseId,
      expected:"The independently specified "+clauseId+" outcome",testId:"future:test:"+clauseId,
      method:"automated",boundary:i===0?"pure":"native",stage:"acceptance",laterStageReason:null}]})),
  contextualClauses:[],reviewScope:"Whole result and adequacy of changed AND baseline tests, including independent oracles and missing cases",
  acceptanceRationale:"Reconcile exact result/cases/runs and independent findings before explicit acceptance",
  escalation:["Hold on ambiguous requirements"],expectedOutput:"Exact candidate and requirement-linked test/review evidence",
  dependencies:[],assessmentRationale:"All synthetic contract clauses and its normative context apply to this whole task"}
const task=await prep.task(terms,work,knowledge,signal)
assert.equal(task.launchAuthorized,false)
const readRecord=async(operation:string,key:any,digest:string)=>{
  const reply=exactJSON(await work.send("reads",contextJSON({formatVersion:2,projectId:c.projectId,operation,
    subject:{key,digest}}),signal),()=>{throw Error("invalid exact work read")})
  assert.equal(reply.kind,"read","work read failed: "+JSON.stringify(reply))
  return reply.data
}
const canonical=await readRecord("read_task_revisions",task.task,task.taskReference.digest)
assert.deepEqual(canonical.payload.criteria.map((criterion:any)=>criterion.clauses.map((s:any)=>s.reference.clauseId)),c.clauseIds.map((id:string)=>[id]))
assert.ok(canonical.payload.criteria[0].statement.includes("future:test:"+c.clauseIds[0]))
const create=JSON.parse((await custody.read("preparation-command",preparationIdentity(scope,terms.intentId,"create-task")))! )
const verification=create.payload.newVerificationPlan
const referenceDigest=createHash("sha256").update(contextJSON({formatVersion:1,family:"verification-plans",
  key:verification.key,payload:verification.data})).digest("hex")
const canonicalPlan=await readRecord("read_verification_plans",verification.key,referenceDigest).catch(async e=>{
  const page=exactJSON(await work.send("reads",contextJSON({formatVersion:2,projectId:c.projectId,operation:"list_work_records",
    subject:{family:"verification-plans",taskId:null,cursor:null,pageSize:32}}),signal),()=>{throw Error("invalid service reply")})
  const server=[]
  for(const item of page.data.items){
    const rec=exactJSON(await work.send("reads",contextJSON({formatVersion:2,projectId:c.projectId,operation:"read_verification_plans",
      subject:{key:item.key,digest:item.digest}}),signal),()=>{throw Error("invalid server read")})
    server.push({key:item.key,serverDigest:item.digest,payload:rec.data?.payload})
  }
  const err=new Error("VERIFICATION-PLAN MISMATCH DIAGNOSTIC "+JSON.stringify({clientKey:verification.key,
    clientDigest:referenceDigest,clientPayload:verification.data,server}))
  err.cause=e;throw err
})
assert.deepEqual(canonicalPlan.payload.gates.map((g:any)=>g.boundary),["pure","native","native"])
assert.ok(canonicalPlan.payload.gates.at(-1).reason.includes("baseline/unchanged"))
assert.ok(canonicalPlan.payload.reason.includes("Planner: reconcile"))
const inputs=await readRecord("read_input_manifests",task.manifest.key,task.manifest.digest)
assert.deepEqual(inputs.payload.items.map((i:any)=>i.source.reference.clauseId).sort(),[...c.clauseIds].sort(),
  "Full source closure is independent of criterion-specific coverage")
assert.deepEqual(await prep.task(terms,work,knowledge,signal),task,"Exact original retry must reuse every step")
const restored=new ProjectPreparation(scope,new LinuxNativeCustody(path.join(c.root,"preparation"),[c.work]),git,native)
assert.deepEqual(await restored.prepare("project-v1",work,signal),prepared)
assert.deepEqual(await restored.task(terms,work,knowledge,signal),task)
const taskIntents=["task-v1"]
if(c.independentProducers){
  // Same approved obligations and code/profile, but a genuinely new authoring operation/consumer.
  const secondTerms={...terms,intentId:"task-v2-independent",taskId:randomUUID(),revision:"0",title:"Second independent producer"}
  const second=await restored.task(secondTerms,work,knowledge,signal)
  assert.equal(second.launchAuthorized,false)
  const secondTask=await readRecord("read_task_revisions",second.task,second.taskReference.digest)
  const secondInputs=await readRecord("read_input_manifests",second.manifest.key,second.manifest.digest)
  assert.deepEqual(secondTask.payload.approvedDesign,canonical.payload.approvedDesign)
  assert.deepEqual(secondTask.payload.base.code,canonical.payload.base.code)
  assert.deepEqual(secondTask.payload.executionProfile,canonical.payload.executionProfile)
  assert.notEqual(secondTask.payload.base.knowledgeManifestId,canonical.payload.base.knowledgeManifestId)
  assert.notDeepEqual(secondInputs.payload.applicability,inputs.payload.applicability)
  assert.notDeepEqual(secondInputs.payload.declaredClosureAssessment,inputs.payload.declaredClosureAssessment)
  assert.deepEqual(secondInputs.payload.items,inputs.payload.items)
  assert.deepEqual(await restored.task(secondTerms,work,knowledge,signal),second)
  taskIntents.push(secondTerms.intentId)
  await fs.writeFile(path.join(c.root,"independent-preparation-probe.json"),contextJSON({
    boundary:"actual canonical HTTP/Node task preparation; no results or grouped-review execution",
    tasks:[task.taskReference,second.taskReference],manifests:[task.manifest,second.manifest],
    sameApprovedInputs:true,sameCodeAndProfile:true,distinctKnowledgeManifests:true,distinctApplicability:true,
    launchAuthorized:false,
  }))
}
const plan=await restored.plan("dispatch-v1",taskIntents,[{id:"node-test",safeRepeat:true,after:[]}],["node-test"],dispatchChannel,signal)
assert.equal(plan.launchAuthorized,false)
assert.deepEqual(await restored.plan("dispatch-v1",taskIntents,[{id:"node-test",safeRepeat:true,after:[]}],["node-test"],dispatchChannel,signal),plan)
await assert.rejects(()=>restored.plan("other",["task-v1"],[{id:"untrusted-command",safeRepeat:true,after:[]}],["node-test"],dispatchChannel,signal))
const otherChat=new ProjectPreparation({...scope,sessionID:"ses_other_chat"},
  new LinuxNativeCustody(path.join(c.root,"preparation"),[c.work]),git,native)
await assert.rejects(()=>otherChat.load("project-v1"),/PROJECT_NOT_PREPARED/,"Another chat cannot adopt the original preparation")
// Explicit synthetic historical original. It is never accepted by fresh model-facing authoring.
const {verificationProfile,contextualClauses,reviewScope,acceptanceRationale,...oldTerms}=terms
const legacy={...oldTerms,intentId:"historical-task-v0",taskId:randomUUID(),
  revision:"0",title:"Historical preparation",criteria:["Original generic criterion"]}
await assert.rejects(()=>prep.task(legacy,work,knowledge,signal),/TASK_VERIFICATION_PROFILE_REQUIRED/)
await custody.retain("task-preparation",contextJSON([scope.storeId,scope.projectId,scope.controllerId,scope.sessionID,legacy.intentId]),contextJSON(legacy))
const old=await prep.resumeTask(legacy.intentId,work,knowledge,signal)
const before=(await custody.scan("preparation-command")).map(v=>v.raw).sort()
assert.deepEqual(await restored.resumeTask(legacy.intentId,work,knowledge,signal),old)
assert.deepEqual((await custody.scan("preparation-command")).map(v=>v.raw).sort(),before,"Historical command bytes are not upgraded on replay")
const historical=await readRecord("read_task_revisions",old.task,old.taskReference.digest)
assert.equal(historical.payload.criteria[0].statement,"Original generic criterion")
assert.equal(historical.payload.criteria[0].clauses.length,c.clauseIds.length,"Historical meaning is preserved, not certified as new coverage")
for(const family of ["task-heads","task-revisions","profiles"]){
  const page=exactJSON(await work.send("reads",contextJSON({formatVersion:2,projectId:c.projectId,operation:"list_work_records",
    subject:{family,taskId:null,cursor:null,pageSize:32}}),signal),()=>{throw Error("invalid service reply")})
  assert.equal(page.kind,"read")
  assert.equal(page.data.items.length,(family==="task-revisions"?3:family==="task-heads"?2:1)+
    (c.independentProducers&&family!=="profiles"?1:0))
  if(family==="task-heads"){
    const selector=page.data.items.find((item:any)=>item.key.taskId===taskId)
    const head=exactJSON(await work.send("reads",contextJSON({formatVersion:2,projectId:c.projectId,
      operation:"read_task_heads",subject:{key:selector.key,generation:selector.generation}}),signal),()=>{throw Error("Invalid head read")})
    assert.equal(head.data.payload.draft,null,"Finalized predecessor must not remain an unfinished draft frontier")
    assert.equal(head.data.payload.executable.revision.value,"1")
  }
}
await assert.rejects(()=>prep.task({...terms,objective:"Changed original input"},work,knowledge,signal))
await fs.writeFile(path.join(c.work,"owner-untracked.txt"),"preserve me\n")
await assert.rejects(()=>prep.prepare("different-base",work,signal),/PROJECT_INPUT_DIRTY/)
assert.equal(await fs.readFile(path.join(c.work,"owner-untracked.txt"),"utf8"),"preserve me\n")
console.log("PASS connected verification preparation: distinct exact clause/case mappings, canonical boundary/review gates and complete input closure; historical byte-identical recovery; real service, no model/launch")
