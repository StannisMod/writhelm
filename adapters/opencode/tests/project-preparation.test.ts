// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {randomUUID,createHash} from "node:crypto"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {ProjectPreparation,ProjectPreparationHold,observePreparationProfile,projectTaskSchema,preparationIdentity,requireInheritedDecision,type PreparationScope} from "../src/project-preparation.js"
import {exactJSON} from "../src/strict-json.js"
import {prepareProjectChecks} from "../src/project-check-preparation.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {LinuxGitWitness,resolveSatelliteGitExecutable} from "../src/linux-git-witness.js"
import {GitCompatibilityError} from "../src/linux-system-git.js"
import {validateModelContract} from "../src/model-contracts.js"
import {verificationProfile} from "../src/contract-verification.js"
import {provisionAutomaticPrimary,provisionProjectPreparationPolicy} from "../src/primary-bootstrap.js"
import {primaryPermissionRules,primaryPolicyStatements} from "../src/primary-policy.js"
import {boundedDispatchPlanChannel,type BoundWorkChannel} from "../src/connected-tools.js"
import type {Plugin} from "@opencode/plugin"
import type {ToolContext} from "@opencode/plugin/promise/tool"
import {addPlannerCycleTools,type PlannerCycleCallContext,type PlannerCycleToolDeps} from "../src/native-runtime.js"
import {contextJSON} from "../src/native-context-codec.js"
import {NativeRuntimeReadHold} from "../src/native-runtime-client.js"
import {CandidateActivationReadHold,type CanonicalCandidateActivation} from "../src/native-candidate-activation.js"
import type {CanonicalDispatchActivation} from "../src/native-plan-activation.js"
import type {NativeLaunchAdmission} from "../src/native-launch-admission.js"
import type {NativeRoleContinuation} from "../src/native-role-continuation.js"
import type {NativeCandidateReviewLifecycle} from "../src/native-candidate-review.js"
import {OwnerOrderHold,NativeOwnerOrder} from "../src/native-owner-order.js"
import {OrderOpenDelivery} from "../src/order-open-delivery.js"
import type {NativeCredentialRegistry} from "../src/native-credentials.js"
import type {ProjectCheckProfile} from "../src/native-project-checks.js"

const scope:PreparationScope={storeId:randomUUID(),projectId:randomUUID(),controllerId:randomUUID(),sessionID:"ses_preparation_unit",root:"/unused/private",
  workRoot:"/unused/source",worktreeParent:"/unused/areas",repositoryId:randomUUID()}
const selected={providerID:"synthetic",id:"no-call"}
function native(options:{missing?:boolean;changed?:boolean;variant?:string}={}){
  let calls=0
  return {session:{get:async()=>({id:scope.sessionID,location:{directory:scope.workRoot},
    model:{...selected,...(options.variant?{variant:options.variant}:{}),...(options.changed&&calls++?{id:"changed"}:{})}})},
    model:{list:async()=>({data:options.missing?[]:[{...selected,enabled:true,limit:{context:32768,output:4096},variants:[],settings:{authorization:"never copy me"}}]})},
    config:{get:async()=>[]}} as any
}
test("preparation derives bounded unqualified settings, never provider secrets",async()=>{
  const p=await observePreparationProfile(native(),scope)
  assert.equal(p.qualification,"unqualified")
  assert.deepEqual(p.qualificationEvidence,[])
  assert.equal(p.effort,"native-default")
  assert.deepEqual(p.permissions.map(r=>r.tool),["read","glob","grep","edit","shell","question"])
  assert.ok(p.outputReserveTokens+p.toolReserveTokens+p.compactionReserveTokens<p.contextTokens)
  assert.ok(!JSON.stringify(p).includes("authorization"))
})
test("preparation operation identity binds store, project, controller and exact chat",()=>{
  const original=preparationIdentity(scope,"intent","profile")
  for(const field of ["storeId","projectId","controllerId","sessionID"] as const)
    assert.notEqual(preparationIdentity({...scope,[field]:field==="sessionID"?"ses_another":randomUUID()},"intent","profile"),original)
  assert.equal(preparationIdentity(scope,"intent","profile"),original)
})
test("unavailable model, unknown variant and changed native selection hold",async()=>{
  await assert.rejects(()=>observePreparationProfile(native({missing:true}),scope),/EXECUTION_MODEL_UNAVAILABLE/)
  await assert.rejects(()=>observePreparationProfile(native({variant:"invented"}),scope))
  await assert.rejects(()=>observePreparationProfile(native({changed:true}),scope))
})
test("task authoring rejects missing exact approvals and rounded revision counters",()=>{
  const schema=projectTaskSchema()
  const terms={intentId:"task",projectIntentId:"project",taskId:null,revision:"0",title:"Synthetic task",
    approvalRequestIds:[randomUUID()],objective:"Exact approved meaning",scope:{read:"Inputs",write:"Own area",decision:"Implementation",exclusions:[]},
    constraints:[],verificationProfile:"contract-coverage-v1",criteria:[{id:"result",statement:"Exact result",
      clauses:[{approvalRequestId:"00000000-0000-0000-0000-000000000001",clauseId:"X"}],
      cases:[{id:"positive",scenario:"Ordinary input",expected:"Contract-defined result",testId:"test:result",
        method:"automated",boundary:"native",stage:"acceptance",laterStageReason:null}]}],
    contextualClauses:[],reviewScope:"Implementation and test adequacy",acceptanceRationale:"Exact checked result",
    escalation:["Missing input"],expectedOutput:"Result and evidence",dependencies:[],assessmentRationale:"Declared applicable closure"}
  validateModelContract(schema,terms)
  assert.throws(()=>validateModelContract(schema,{...terms,approvalRequestIds:[]}))
  assert.throws(()=>validateModelContract(schema,{...terms,revision:9007199254740992}))
  const reference={kind:"clause",revision:{document:{projectId:scope.projectId,documentId:randomUUID()},revisionId:randomUUID()},
    revisionDigest:"a".repeat(64),clauseId:"RULE",contentDigest:"b".repeat(64)}
  validateModelContract(schema,{...terms,approvalRequestIds:[],inheritedDecisionReferences:[reference]})
  assert.throws(()=>validateModelContract(schema,{...terms,approvalRequestIds:[],inheritedDecisionReferences:[]}))
  assert.ok(JSON.stringify(schema).length<10000,"Ordinary preparation must not load the whole work protocol")
})
test("fresh legacy-shaped authoring and missing historical recovery refuse without dispatch",async()=>{
  const {s,custody,witness}=await fixture(),prep=new ProjectPreparation(s,custody,witness,native())
  const channel:any={scope:"controller",projectID:s.projectId,send:async()=>{throw Error("must not dispatch")}}
  await assert.rejects(()=>prep.task({intentId:"new-legacy",criteria:["all sources"]},channel,channel,new AbortController().signal),
    /TASK_VERIFICATION_PROFILE_REQUIRED/)
  await assert.rejects(()=>prep.resumeTask("missing-original",channel,channel,new AbortController().signal),
    /TASK_PREPARATION_NOT_RETAINED/)
})

test("inherited decisions retain exact provenance without invented owner approvals",()=>{
  const reference={kind:"clause",revision:{document:{projectId:scope.projectId,documentId:randomUUID()},revisionId:randomUUID()},
    revisionDigest:"a".repeat(64),clauseId:"RULE",contentDigest:"b".repeat(64)}
  const trace={kind:"imported",origin:reference,importId:randomUUID(),sourceId:randomUUID(),sourceDigest:"c".repeat(64),
    start:0,end:15,scopeDecisionId:randomUUID(),assessmentIds:[]}
  const read=(t:any=trace,observation="IMPORTED")=>exactJSON(JSON.stringify({kind:"read",
    data:{reference,trace:t,observation}}),()=>{throw Error("invalid fixture")})
  assert.equal(requireInheritedDecision(read(),reference),reference)
  assert.throws(()=>requireInheritedDecision(read({...trace,approvedBy:randomUUID()}),reference))
  assert.throws(()=>requireInheritedDecision(read({...trace,end:0}),reference))
  assert.throws(()=>requireInheritedDecision(read(trace,"BLOCKED_INPUT"),reference),/IMPORTED_DECISION_UNAVAILABLE/)
  assert.throws(()=>requireInheritedDecision(read(),{...reference,clauseId:"OTHER"}),/IMPORTED_DECISION_UNAVAILABLE/)
})
test("staged task input reaches channel admission without rejecting its stages field",async()=>{
  const stage={id:randomUUID(),result:"Exact result",classification:["implementation"],
    instructions:["Preserve inputs"],inputs:[],selfCheckCriteria:["Result matches contract"]}
  const request=randomUUID(),select=(clauseId:string)=>({approvalRequestId:request,clauseId})
  const planned=(id:string)=>({id,scenario:"Finite in-range and boundary inputs",
    expected:"Return exactly the contract-defined value, not a production snapshot",
    testId:"test:"+id,method:"automated",boundary:"pure",stage:"acceptance",laterStageReason:null})
  const terms={intentId:"task",projectIntentId:"project",taskId:null,revision:"0",title:"Synthetic task",
    approvalRequestIds:[request],objective:"Exact approved meaning",
    scope:{read:"Inputs",write:"Own area",decision:"Implementation",exclusions:[]},
    constraints:[],criteria:[{id:"criterion-a",statement:"Exact result",clauses:[select("A")],cases:[planned("case-a")]}],
    escalation:["Missing input"],expectedOutput:"Result and evidence",
    dependencies:[],assessmentRationale:"Declared applicable closure",stages:[stage]}
  // Merged hardening: a fresh task input carries a contract-coverage-v1 verification profile;
  // a legacy-shaped one is held unless it is an exact retained original resumed by intent.
  // The feature's stages field stays admissible alongside the hardened verification fields.
  const input={...terms,verificationProfile,contextualClauses:[],reviewScope:"Whole result and staged closure",
    acceptanceRationale:"Accept only the exact staged result"}
  validateModelContract(projectTaskSchema(true),input)
  const prep=new ProjectPreparation(scope,{initialize:async()=>{},read:async()=>undefined} as any,{} as any,native())
  const channel:any={scope:"assignment",projectID:scope.projectId},signal=new AbortController().signal
  await assert.rejects(()=>prep.task(terms,channel,channel,signal),/TASK_VERIFICATION_PROFILE_REQUIRED/)
  await assert.rejects(()=>prep.task(input,channel,channel,signal),/native runtime unavailable or forbidden/)
})
test("preparation graph channel cannot reserve, start, approve or cross projects",async()=>{
  let calls=0
  const channel=boundedDispatchPlanChannel(scope.projectId,"http://127.0.0.1:18671","wh1.synthetic",
    {retain:async(_binding,_key,raw)=>raw},"synthetic",async()=>{calls++;return new Response('{"kind":"settled"}')})
  const signal=new AbortController().signal
  for(const operation of ["reserve_assignment","request_native_transition","resolve_approval","register_controller"]){
    await assert.rejects(()=>channel.send("commands",JSON.stringify({formatVersion:3,projectId:scope.projectId,requestKey:randomUUID(),operation,payload:{}}),signal))
  }
  await assert.rejects(()=>channel.send("commands",JSON.stringify({formatVersion:3,projectId:randomUUID(),requestKey:randomUUID(),operation:"record_dispatch_plan",payload:{}}),signal))
  assert.equal(calls,0)
})
test("known admission rate limit retries exact graph bytes, never a new operation or unknown outcome",async()=>{
  const bodies:string[]=[],signal=new AbortController().signal
  let retained=0
  const channel=boundedDispatchPlanChannel(scope.projectId,"http://127.0.0.1:18671","wh1.synthetic",
    {retain:async(_binding,_key,raw)=>{retained++;return raw}},"synthetic",async(_url,input)=>{
      bodies.push(String(input?.body))
      return bodies.length===1?new Response('{"kind":"error","code":"RATE_LIMIT"}',{status:429}):
        new Response('{"kind":"settled"}')
    })
  const raw=JSON.stringify({formatVersion:3,projectId:scope.projectId,requestKey:randomUUID(),operation:"record_dispatch_plan",payload:{}})
  assert.equal(JSON.parse(await channel.send("commands",raw,signal)).kind,"settled")
  assert.deepEqual(bodies,[raw,raw]);assert.equal(retained,1)
  let unknownCalls=0
  const unknown=boundedDispatchPlanChannel(scope.projectId,"http://127.0.0.1:18671","wh1.synthetic",
    {retain:async(_binding,_key,value)=>value},"synthetic",async()=>{
      unknownCalls++;return new Response('{"kind":"error","code":"PUBLICATION_UNKNOWN"}',{status:503})
    })
  assert.equal(JSON.parse(await unknown.send("commands",raw,signal)).code,"PUBLICATION_UNKNOWN")
  assert.equal(unknownCalls,1)
})
async function fixture(){
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base,"explicit protected Linux test root required")
  const root=await fs.mkdtemp(path.join(base,"project-preparation-unit-")),workRoot=path.join(root,"source"),worktreeParent=path.join(root,"areas")
  await fs.mkdir(workRoot);await fs.mkdir(worktreeParent)
  const call=promisify(execFile)
  const env={PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",
    GIT_AUTHOR_NAME:"Synthetic fixture",GIT_AUTHOR_EMAIL:"fixture@example.invalid",GIT_COMMITTER_NAME:"Synthetic fixture",GIT_COMMITTER_EMAIL:"fixture@example.invalid"}
  const git=async(...args:string[])=>(await call("/usr/bin/git",["-c","core.hooksPath=/dev/null","-C",workRoot,...args],{env})).stdout.trim()
  await git("init","-b","main");await git("commit","--allow-empty","--no-gpg-sign","-m","Synthetic fixture")
  const executable=await fs.realpath("/usr/bin/git")
  const witness=new LinuxGitWitness({path:executable,sha256:createHash("sha256").update(await fs.readFile(executable)).digest("hex")})
  const s={...scope,root:path.join(root,"private"),workRoot,worktreeParent}
  const custody=new LinuxNativeCustody(path.join(s.root,"native"),[workRoot,worktreeParent])
  await custody.initialize()
  return {s,custody,witness,git}
}
test("observed base is retained without staging owner files; foreign base and dirty input refuse",async()=>{
  const {s,witness,git}=await fixture(),signal=new AbortController().signal
  const head=await git("rev-parse","HEAD")
  const snapshot=await witness.observeSource(s.workRoot,s.repositoryId,randomUUID(),signal)
  await witness.retainSource(s.workRoot,snapshot,signal)
  await witness.retainSource(s.workRoot,snapshot,signal)
  assert.equal(await git("rev-parse","HEAD"),head)
  assert.equal(await git("rev-parse",`refs/writhelm/inputs/${snapshot.retainedLocatorId}`),head)
  await fs.writeFile(path.join(s.workRoot,"untracked.txt"),"owner bytes\n")
  await assert.rejects(()=>witness.observeSource(s.workRoot,s.repositoryId,randomUUID(),signal),/PROJECT_INPUT_DIRTY/)
  assert.equal(await git("diff","--cached","--name-only"),"")
  assert.equal(await fs.readFile(path.join(s.workRoot,"untracked.txt"),"utf8"),"owner bytes\n")
  await assert.rejects(()=>witness.observeSource(s.workRoot,"not-a-uuid",randomUUID(),signal))
})
test("private prepared-source observation is read-only, exact-chat scoped and never repairs retention",async()=>{
  const {s,custody,witness,git}=await fixture(),signal=new AbortController().signal,intent="original"
  const snapshot=await witness.observeSource(s.workRoot,s.repositoryId,preparationIdentity(s,intent,"source"),signal)
  await witness.retainSource(s.workRoot,snapshot,signal)
  const raw=JSON.stringify({formatVersion:1,intentId:intent,snapshot,profileRecord:{key:{projectId:s.projectId}}})
  await custody.retain("prepared-project",JSON.stringify([s.storeId,s.projectId,s.controllerId,s.sessionID,intent]),raw)
  const prep=new ProjectPreparation(s,custody,witness,native())
  const before=await git("show-ref"),head=await git("rev-parse","HEAD")
  assert.deepEqual(JSON.parse(await prep.preparedSourceProof(JSON.stringify(snapshot),signal)),snapshot)
  assert.equal(await git("show-ref"),before)
  const reopenedCustody=new LinuxNativeCustody(path.join(s.root,"native"),[s.workRoot,s.worktreeParent])
  await reopenedCustody.initialize() // ordinary trusted startup, not a proof-created/retained input
  const restored=new ProjectPreparation(s,reopenedCustody,witness,native())
  assert.deepEqual(JSON.parse(await restored.preparedSourceProof(JSON.stringify(snapshot),signal)),snapshot)
  await assert.rejects(()=>restored.preparedSourceProof(JSON.stringify({...snapshot,retainedLocatorId:randomUUID()}),signal))
  const other=new ProjectPreparation({...s,sessionID:"ses_foreign"},custody,witness,native())
  await assert.rejects(()=>other.preparedSourceProof(JSON.stringify(snapshot),signal))
  await fs.writeFile(path.join(s.workRoot,"owner-untracked.txt"),"preserve original bytes\n")
  await assert.rejects(()=>prep.preparedSourceProof(JSON.stringify(snapshot),signal),/PROJECT_INPUT_DIRTY/)
  assert.equal(await fs.readFile(path.join(s.workRoot,"owner-untracked.txt"),"utf8"),"preserve original bytes\n")
  assert.equal(await git("diff","--cached","--name-only"),"")
  assert.equal(await git("rev-parse","HEAD"),head)
  await fs.unlink(path.join(s.workRoot,"owner-untracked.txt")) // only this test's exact file
  await git("update-ref","-d",`refs/writhelm/inputs/${snapshot.retainedLocatorId}`)
  await assert.rejects(()=>prep.preparedSourceProof(JSON.stringify(snapshot),signal))
  assert.equal(await git("for-each-ref","--format=%(refname)","refs/writhelm/inputs/"),"",
    "Read-only proof must never recreate a missing retained input")
})

test("project preparation retries a rate-limited original command without changing its retained identity",async()=>{
  const {s,custody,witness}=await fixture(),calls:string[]=[],activity:string[]=[]
  const selectedNative=native()
  selectedNative.session.get=async()=>({id:s.sessionID,location:{directory:s.workRoot},model:selected})
  const prep=new ProjectPreparation(s,custody,witness,selectedNative,{
    before:async raw=>{activity.push(raw)},
    after:async(raw,reply)=>{assert.equal(raw,activity[0]);assert.equal(JSON.parse(reply).kind,"settled")}
  })
  const work:any={scope:"controller",projectID:s.projectId,send:async(route:string,raw:string)=>{
    if(route==="reads")return '{"kind":"read"}'
    calls.push(raw)
    return calls.length===1?'{"kind":"error","code":"RATE_LIMIT"}':'{"kind":"settled","outcome":{"kind":"success"}}'
  }}
  const result=await prep.prepare("rate-limited-original",work,new AbortController().signal)
  assert.equal(result.kind,"project-prepared");assert.equal(result.launchAuthorized,false)
  assert.equal(calls.length,2);assert.equal(calls[0],calls[1]);assert.deepEqual(activity,[calls[0]])
  const original=JSON.parse(calls[0]!)
  assert.equal(await custody.read("preparation-command",original.requestKey),calls[0])
})
test("exhausted project preparation retries retain the original command and never authorize launch",async()=>{
  const {s,custody,witness}=await fixture(),calls:string[]=[]
  const selectedNative=native()
  selectedNative.session.get=async()=>({id:s.sessionID,location:{directory:s.workRoot},model:selected})
  const prep=new ProjectPreparation(s,custody,witness,selectedNative)
  const work:any={scope:"controller",projectID:s.projectId,send:async(route:string,raw:string)=>{
    assert.equal(route,"commands");calls.push(raw)
    return '{"kind":"error","code":"RATE_LIMIT"}'
  }}
  await assert.rejects(()=>prep.prepare("held-original",work,new AbortController().signal),/RATE_LIMIT/)
  assert.equal(calls.length,3);assert.equal(new Set(calls).size,1)
  const original=JSON.parse(calls[0]!)
  assert.equal(await custody.read("preparation-command",original.requestKey),calls[0])
  await assert.rejects(()=>prep.prepare("held-original",work,new AbortController().signal),/RATE_LIMIT/)
  assert.equal(calls.length,6);assert.equal(new Set(calls).size,1,"A later retry must still use the original key and bytes")
})
test("check recipes select fixed commands without requiring tests or replacing installer policy",async()=>{
  const {s,custody}=await fixture()
  const deployment=new LinuxNativeCustody(path.join(s.root,"bootstrap"),[s.workRoot,s.worktreeParent])
  const selected=await prepareProjectChecks(s,deployment,custody,"checks",["node-test"],"synthetic-native")
  assert.equal(selected.executed,false)
  assert.equal(selected.checks[0].timeoutMillis,120000)
  assert.deepEqual(await prepareProjectChecks(s,deployment,custody,"checks",["node-test"],"synthetic-native"),selected)
  await assert.rejects(()=>prepareProjectChecks(s,deployment,custody,"different",["python-unittest"],"synthetic-native"),/POLICY_CONFLICT/)
  await assert.rejects(()=>prepareProjectChecks(s,deployment,custody,"argv",["node-test; rm" as any],"synthetic-native"),/RECIPE_UNSUPPORTED/)
  assert.equal((await fs.readdir(s.workRoot)).includes("tests"),false)
})
test("project-check profile re-binds nativeProjectId via CAS after authorization without changing policy",async()=>{
  const {s,custody}=await fixture()
  const deployment=new LinuxNativeCustody(path.join(s.root,"bootstrap"),[s.workRoot,s.worktreeParent])
  const first=await prepareProjectChecks(s,deployment,custody,"checks-a",["node-test"],"native-old")
  const firstRaw=(await deployment.read("project-check-profile","current"))!
  assert.equal(JSON.parse(firstRaw).nativeProjectId,"native-old")

  const second=await prepareProjectChecks(s,deployment,custody,"checks-b",["node-test"],"native-new")
  assert.deepEqual(second.checks,first.checks)
  assert.equal(second.executed,false);assert.equal(second.launchAuthorized,false)
  const secondRaw=(await deployment.read("project-check-profile","current"))!
  assert.equal(JSON.parse(secondRaw).nativeProjectId,"native-new")
  assert.equal(JSON.parse(secondRaw).sourceRoot,s.workRoot)
  assert.equal(second.profileDigest,createHash("sha256").update(secondRaw).digest("hex"))

  // Original intent replay rebinds to the current native project too and is idempotent once bound.
  const replay=await prepareProjectChecks(s,deployment,custody,"checks-a",["node-test"],"native-new")
  assert.deepEqual(replay,second)
  assert.equal(await deployment.read("project-check-profile","current"),secondRaw)

  // Denied authorization leaves the protected deployment record untouched.
  await assert.rejects(()=>prepareProjectChecks(s,deployment,custody,"checks-c",["node-test"],"native-third",
    {authorize:async()=>{throw new ProjectPreparationHold("PROJECT_PREPARATION_FORBIDDEN")}}),/FORBIDDEN/)
  assert.equal(await deployment.read("project-check-profile","current"),secondRaw)
})
test("project-check nativeProjectId rebind still holds on any policy difference or template profile",async()=>{
  const {s,custody}=await fixture()
  const deployment=new LinuxNativeCustody(path.join(s.root,"bootstrap"),[s.workRoot,s.worktreeParent])
  await prepareProjectChecks(s,deployment,custody,"checks-a",["node-test"],"native-old")
  const baseline=(await deployment.read("project-check-profile","current"))!

  // Different recipe set under a new or original intent is a policy conflict, never a rebind.
  await assert.rejects(()=>prepareProjectChecks(s,deployment,custody,"checks-b",["python-unittest"],"native-new"),/POLICY_CONFLICT/)
  await assert.rejects(()=>prepareProjectChecks(s,deployment,custody,"checks-a",["python-unittest"],"native-new"),/POLICY_CONFLICT/)
  assert.equal(await deployment.read("project-check-profile","current"),baseline)

  // A different protected policy (e.g. changed argv under the same check id) is never overwritten.
  const altered=JSON.parse(baseline);altered.checks[0].args=["--test","other"]
  const alteredRaw=contextJSON(altered)
  await deployment.replace("project-check-profile","current",createHash("sha256").update(baseline).digest("hex"),alteredRaw)
  await assert.rejects(()=>prepareProjectChecks(s,deployment,custody,"checks-c",["node-test"],"native-new"),/POLICY_CONFLICT/)
  assert.equal(await deployment.read("project-check-profile","current"),alteredRaw)

  // An installed project-check-template forbids nativeProjectId rebind of the explicit profile.
  await deployment.retain("project-check-template","current","{}")
  await assert.rejects(()=>prepareProjectChecks(s,deployment,custody,"checks-c",["node-test"],"native-new"),/POLICY_CONFLICT/)
  assert.equal(await deployment.read("project-check-profile","current"),alteredRaw)
})
test("packaged non-Node host resolves a compatible Node from the explicit Linux PATH",async()=>{
  const {s,custody}=await fixture()
  const deployment=new LinuxNativeCustody(path.join(s.root,"bootstrap"),[s.workRoot,s.worktreeParent])
  const original=process.execPath,oldPath=process.env.PATH,host=path.join(s.root,"not-node")
  await fs.writeFile(host,"#!/bin/sh\nexit 64\n",{mode:0o700})
  try{
    Object.defineProperty(process,"execPath",{value:host,configurable:true})
    process.env.PATH=path.dirname(original)
    const prepared=await prepareProjectChecks(s,deployment,custody,"packaged",["node-test"],"synthetic-native")
    assert.equal(prepared.executed,false)
    const profile=JSON.parse((await deployment.read("project-check-profile","current"))!)
    assert.equal(await fs.realpath(profile.checks[0].executable.path),await fs.realpath(original))
  }finally{
    Object.defineProperty(process,"execPath",{value:original,configurable:true})
    if(oldPath===undefined)delete process.env.PATH
    else process.env.PATH=oldPath
  }
})
test("task validation hold never poisons intentId in custody; same-intent corrected retry publishes cleanly and later edits give TASK_PREPARATION_CONFLICT",async()=>{
  const {s,witness}=await fixture(),signal=new AbortController().signal
  const custody=new LinuxNativeCustody(path.join(s.root,"native-unit-t4"),[s.workRoot,s.worktreeParent])
  await custody.initialize()
  const nativeLocal:any={session:{get:async()=>({id:s.sessionID,location:{directory:s.workRoot}})}}
  const prep=new ProjectPreparation(s,custody,witness,nativeLocal)
  const keyOf=(intent:string)=>contextJSON([s.storeId,s.projectId,s.controllerId,s.sessionID,intent])

  const snapshot=await witness.observeSource(s.workRoot,s.repositoryId,randomUUID(),signal)
  await witness.retainSource(s.workRoot,snapshot,signal)
  await custody.retain("prepared-project",keyOf("project-v1"),contextJSON({
    formatVersion:1,intentId:"project-v1",snapshot,
    profileRecord:{formatVersion:1,family:"profiles",key:{projectId:s.projectId,profileId:randomUUID(),revision:0},payload:{}},
  }))

  const requestId=randomUUID()
  const clauseRef=(clauseId:string)=>({kind:"clause",
    revision:{document:{projectId:s.projectId,documentId:randomUUID()},revisionId:randomUUID()},
    revisionDigest:"a".repeat(64),clauseId,contentDigest:"b".repeat(64)})
  const refs=["A","B","C"].map(clauseRef)
  const selector=(clauseId:string)=>({approvalRequestId:requestId,clauseId})
  const plannedCase=(id:string)=>({id,scenario:"Contract scenario "+id,expected:"Contract expected "+id,
    testId:"test:"+id,method:"automated",boundary:"native",stage:"acceptance",laterStageReason:null})

  const commands:string[]=[]
  const channelFor=(readsHandler:(operation:string,subject:any)=>any):BoundWorkChannel=>({
    scope:"controller",projectID:s.projectId,
    send:async(route:string,raw:string)=>{
      const msg=JSON.parse(raw)
      if(route==="commands"){
        commands.push(msg.operation)
        return JSON.stringify({kind:"settled",outcome:{kind:"success"}})
      }
      return JSON.stringify(readsHandler(msg.operation,msg.subject))
    },
  } as any)
  const knowledge=channelFor((operation,subject)=>{
    if(operation==="read_resolution")return {kind:"read",data:{record:{family:"resolutions",key:subject.id,
      payload:{answer:{kind:"approve"},approved:refs}}}}
    if(operation==="read_request")return {kind:"read",data:{record:{family:"requests",key:subject.id,
      payload:{projectId:s.projectId,packet:{items:refs.map(target=>({target})),contexts:[],dependencies:[]}}}}}
    if(operation==="read_manifest")return {kind:"read",data:{record:{family:"manifests",key:subject.id}}}
    throw new Error("unexpected knowledge read "+operation)
  })
  const work=channelFor((operation)=>{
    if(operation==="list_work_records")return {kind:"read",data:{items:[],nextCursor:null}}
    throw new Error("unexpected work read "+operation)
  })

  const baseTerms={intentId:"evreg-t4-umbrella-v1",projectIntentId:"project-v1",taskId:null,revision:"0",
    title:"Integration umbrella task",approvalRequestIds:[requestId],objective:"Integrate all approved parts",
    scope:{read:"Approved inputs",write:"Own worktree",decision:"Integration details",exclusions:["Other tasks"]},
    constraints:["Keep tests green"],verificationProfile:"contract-coverage-v1",
    reviewScope:"Whole integration and adequacy of tests",acceptanceRationale:"Exact evidence required",
    escalation:["Hold on conflict"],expectedOutput:"Integrated candidate and test evidence",
    dependencies:[],assessmentRationale:"All three contract clauses assessed"}

  // 1) Defective coverage (clause C omitted, like the stand's first t4 attempt): fails validation
  // with CLAUSE_DISPOSITION_REQUIRED and must not write task-preparation into custody or dispatch commands.
  const defective={...baseTerms,
    criteria:[{id:"c1",statement:"Cover A and B",clauses:[selector("A"),selector("B")],cases:[plannedCase("case-ab")]}],
    contextualClauses:[]}
  await assert.rejects(()=>prep.task(defective,work,knowledge,signal),/CLAUSE_DISPOSITION_REQUIRED/)
  assert.equal(await custody.read("task-preparation",keyOf(baseTerms.intentId)),undefined,"validation hold left no task-preparation in custody")
  assert.equal(commands.length,0,"validation hold dispatched zero canonical commands")

  // 2) Same intentId with corrected coverage (A+B in criteria, C justified contextual) succeeds.
  const fixed={...baseTerms,
    criteria:[{id:"c1",statement:"Cover A and B",clauses:[selector("A"),selector("B")],cases:[plannedCase("case-ab")]}],
    contextualClauses:[{clause:selector("C"),reason:"Context-only clause for this integration slice"}]}
  const preparedTask=await prep.task(fixed,work,knowledge,signal)
  assert.equal(preparedTask.kind,"task-prepared")
  assert.equal(preparedTask.launchAuthorized,false)
  assert.ok(commands.includes("create_task_revision"),"canonical task revision created on corrected same-intent retry")
  assert.ok(commands.includes("set_task_head"),"task head published on corrected same-intent retry")

  // Identical retry remains idempotent and resumeTask recovers the retained original.
  const commandCount=commands.length
  const replay=await prep.task(fixed,work,knowledge,signal)
  assert.deepEqual(replay.task,preparedTask.task,"identical retry keeps exact task identity")
  // Same JSON values with permuted object key order (LLMs reorder keys on retry) must also replay identically.
  const reorderedInput=JSON.parse(JSON.stringify(fixed,(_k,v)=>v&&typeof v==="object"&&!Array.isArray(v)
    ?Object.fromEntries(Object.entries(v).reverse()):v))
  const replayReordered=await prep.task(reorderedInput,work,knowledge,signal)
  assert.deepEqual(replayReordered.task,preparedTask.task,"reordered JSON keys under same intentId replay identically")
  const resumed=await prep.resumeTask(baseTerms.intentId,work,knowledge,signal)
  assert.deepEqual(resumed.task,preparedTask.task,"resumeTask recovers retained original")

  // 3) Different body under the already-retained intentId is a clear TASK_PREPARATION_CONFLICT,
  // never opaque "protected native runtime unavailable" and never mutates custody or commands.
  const beforeEditCommands=commands.length
  await assert.rejects(()=>prep.task({...fixed,objective:"Changed authored meaning under same intent"},work,knowledge,signal),(e:any)=>{
    assert.ok(e instanceof ProjectPreparationHold,"got ProjectPreparationHold, not opaque Error")
    assert.equal(e.code,"TASK_PREPARATION_CONFLICT")
    assert.ok(!e.message.includes("protected native runtime unavailable"),"message never blames native runtime availability")
    assert.ok(e.message.includes("new intentId"),"guidance explains valid recovery choices")
    return true
  })
  assert.equal(commands.length,beforeEditCommands,"conflicting edit dispatched no commands")
  assert.ok(commandCount>=1)
})

test("foreign/assignment channels cannot prepare canonical settings",async()=>{
  const {s,custody,witness}=await fixture(),prep=new ProjectPreparation(s,custody,witness,native())
  const channel:any={scope:"assignment",projectID:s.projectId,send:async()=>{throw Error("must not dispatch")}}
  await assert.rejects(()=>prep.prepare("x",channel,new AbortController().signal))
})
test("explicit client-policy upgrade preserves original bootstrap and rejects unrelated owner configuration",async()=>{
  const {s}=await fixture()
  const area=path.dirname(s.root)
  const config={root:s.root,forbiddenAreas:[s.workRoot],storeId:randomUUID(),
    serviceOrigin:"http://127.0.0.1:18671",nativeOrigin:"http://127.0.0.1:18672",
    nativeRegistrationFile:path.join(area,"registration.json"),clientPolicyFile:path.join(area,"config/opencode.json"),
    plugin:path.join(area,"plugin"),schemas:{"work-command3":"synthetic"}}
  await provisionAutomaticPrimary(config)
  const fresh=JSON.parse(await fs.readFile(config.clientPolicyFile,"utf8"))
  assert.equal(fresh.compaction.auto,true)
  const bootstrap=new LinuxNativeCustody(path.join(s.root,"bootstrap"),[s.workRoot])
  await bootstrap.initialize()
  const original=(await bootstrap.read("automatic-bootstrap","current"))!
  const raw=JSON.stringify({plugins:[config.plugin],permissions:primaryPermissionRules,policies:primaryPolicyStatements})+"\n"
  await fs.writeFile(config.clientPolicyFile,raw)
  const upgrade={root:s.root,forbiddenAreas:[s.workRoot],expectedBootstrapDigest:createHash("sha256").update(original).digest("hex"),
    expectedPolicyDigest:createHash("sha256").update(raw).digest("hex")}
  assert.equal((await provisionProjectPreparationPolicy(upgrade)).changed,true)
  const next=await fs.readFile(config.clientPolicyFile,"utf8")
  assert.equal((await provisionProjectPreparationPolicy(upgrade)).changed,false)
  assert.equal(await bootstrap.read("automatic-bootstrap","current"),original)
  const owner=JSON.stringify({...JSON.parse(raw),providers:{private:"do not change"}})
  await fs.writeFile(config.clientPolicyFile,owner)
  await assert.rejects(()=>provisionProjectPreparationPolicy({...upgrade,expectedPolicyDigest:createHash("sha256").update(owner).digest("hex")}))
  assert.equal(await fs.readFile(config.clientPolicyFile,"utf8"),owner)
  assert.notEqual(owner,next)
})

// --- H1-SATELLITE-CYCLE-001-I2: pure in-memory tests of addPlannerCycleTools (no servers/git/models) ---
type MutableCycleContext={-readonly [K in keyof PlannerCycleCallContext]:PlannerCycleCallContext[K]}
type CycleToolRecord={name:string;description:string;input:{additionalProperties?:boolean};options?:{codemode?:boolean};
  execute:(input:unknown,actual:ToolContext)=>Promise<{content:string}>}
type CycleEditor=Parameters<Parameters<Plugin.Context["tool"]["transform"]>[0]>[0]

function fakeCycleChannel(scope:"controller"|"assignment"="controller"):BoundWorkChannel{
  return {projectID:"project-from-channel",scope,send:async()=>"{}"}
}
function cycleProfile(ids:readonly string[]):ProjectCheckProfile{
  const executable={path:"/usr/bin/node",sha256:"a".repeat(64)}
  return {formatVersion:1,platform:"linux",nativeProjectId:"native-project-from-binding",sourceRoot:"/unused/source",
    worktreeParent:"/unused/worktrees",envExecutable:executable,
    checks:ids.map(id=>({id,executable,args:[],environment:{},timeoutMillis:60000,outputBytes:65536}))}
}
const makeCycleActual=(sessionID:string)=>({sessionID,messageID:"msg_cycle_1",id:"call_cycle_1",
  signal:new AbortController().signal}) as unknown as ToolContext

test("plan types model-reachable check-input faults precisely and keeps environment refusals opaque",async()=>{
  const {s,custody}=await fixture(),signal=new AbortController().signal
  // Exact live stand bytes shape (2026-12-29, chat ses_d3e3fb…): the controller had prepared
  // evreg-task-impl-1 and proposed checks [{id:"node-test",safeRepeat:true,after:["evreg-task-impl-1"]}].
  const task={projectId:s.projectId,revision:0,taskId:randomUUID()}
  const record=contextJSON({result:{task,
    manifest:{identity:{family:"input-manifests",key:{projectId:s.projectId,id:randomUUID()},digest:"1".repeat(64)}},
    profile:{key:{projectId:s.projectId,id:randomUUID()}}},dependencies:[]})
  await custody.retain("prepared-task",contextJSON([s.storeId,s.projectId,s.controllerId,s.sessionID,"evreg-task-impl-1"]),record)
  const prep=new ProjectPreparation(s,custody,null as any,null as any)
  const allowed=["node-test","python-unittest","npm-test","npm-build"]
  const planId=preparationIdentity(s,"evreg-dispatch-1","dispatch-plan")
  const sent:string[]=[]
  const work={scope:"controller" as const,projectID:s.projectId,send:async(route:string,raw:string)=>{
    sent.push(raw)
    return contextJSON({kind:"settled",outcome:{kind:"success",result:{key:{projectId:s.projectId,id:planId},digest:"a".repeat(64)}}})
  }}
  const intents=["evreg-task-impl-1"] as readonly string[]
  const liveCheck={id:"node-test",safeRepeat:true,after:["evreg-task-impl-1"]}
  await assert.rejects(()=>prep.plan("evreg-dispatch-1",intents,[liveCheck],allowed,work,signal),
    /INVALID_MODEL_INPUT DISPATCH_CHECK_DEPENDENCY: checks\[0\].after references 'evreg-task-impl-1', which is not another check id/)
  await assert.rejects(()=>prep.plan("evreg-dispatch-1",intents,[{id:"node-test",safeRepeat:true,after:["node-test"]}],allowed,work,signal),
    /DISPATCH_CHECK_DEPENDENCY: checks\[0\].after references 'node-test'/)
  await assert.rejects(()=>prep.plan("evreg-dispatch-1",intents,[{id:"bogus-check",safeRepeat:true,after:[]}],allowed,work,signal),
    /INVALID_MODEL_INPUT DISPATCH_CHECK_UNKNOWN: checks\[0\].id 'bogus-check' is not an allowed check; allowed: node-test/)
  await assert.rejects(()=>prep.plan("evreg-dispatch-1",intents,[{id:"node-test",safeRepeat:true,after:[]},{id:"node-test",safeRepeat:false,after:[]}],allowed,work,signal),
    /INVALID_MODEL_INPUT DISPATCH_CHECK_DUPLICATE: checks contain duplicate id 'node-test'/)
  // Binding/environment faults at the same boundary stay opaque refusals.
  await assert.rejects(()=>prep.plan("evreg-dispatch-1",intents,[{id:"node-test",safeRepeat:true,after:[]}],allowed,
    {...work,scope:"assignment"},signal),/native runtime unavailable or forbidden/)
  // The corrected input passes validation and reaches the canonical command stage.
  const result=await prep.plan("evreg-dispatch-1",intents,[{id:"node-test",safeRepeat:true,after:[]}],allowed,work,signal)
  assert.equal(result.kind,"dispatch-prepared")
  assert.equal(JSON.parse(sent[0]).operation,"record_dispatch_plan")
  assert.equal(sent.length,1)
})

function cycleFixture(){
  const bindingSessionID="ses_cycle_binding_controller"
  const workChannel=fakeCycleChannel("controller")
  const knowledgeChannel=fakeCycleChannel("controller")
  const planChannel=fakeCycleChannel("controller")
  const calls={
    resolve:[] as ToolContext[],
    sourceIdentity:[] as Array<[string,AbortSignal|undefined]>,
    knowledge:[] as ToolContext[],
    dispatchChannel:[] as string[],
    propose:[] as Array<{planId:string;edges:ReadonlyArray<{taskId:string;after:readonly string[]}>;proposalId:string}>,
    getContext:[] as ToolContext[],
    prepCaller:[] as ToolContext[],
    refresh:0,
    reviewInputs:[] as Array<[unknown,ToolContext,boolean]>,
  }
  const dispatchActivateCalls:Array<[string,AbortSignal|undefined]>=[]
  const candidateActivateCalls:Array<[string,AbortSignal|undefined]>=[]
  const prepMethodCalls:unknown[][]=[]
  let resolveChannel:BoundWorkChannel|undefined=workChannel

  const registry={
    resolve:async(actual:ToolContext)=>{calls.resolve.push(actual);return resolveChannel},
    sourceIdentity:async(sessionID:string,signal?:AbortSignal)=>{calls.sourceIdentity.push([sessionID,signal]);return {}},
    planningKnowledgeChannel:async(actual:ToolContext)=>{calls.knowledge.push(actual);return knowledgeChannel},
    dispatchPlanChannel:async(sessionID:string)=>{calls.dispatchChannel.push(sessionID);return planChannel},
  } as unknown as NativeCredentialRegistry

  const preparationFake={
    prepare:async(intentId:string,work:BoundWorkChannel,signal:AbortSignal)=>{
      prepMethodCalls.push(["prepare",intentId,work,signal]);return {kind:"project-prepared",intentId}},
    task:async(input:unknown,work:BoundWorkChannel,knowledge:BoundWorkChannel,signal:AbortSignal)=>{
      prepMethodCalls.push(["task",input,work,knowledge,signal]);return {kind:"task-prepared",echoed:input}},
    resumeTask:async(intentId:string,work:BoundWorkChannel,knowledge:BoundWorkChannel,signal:AbortSignal)=>{
      prepMethodCalls.push(["resumeTask",intentId,work,knowledge,signal]);return {kind:"task-resumed",intentId}},
    plan:async(intent:string,taskIntents:readonly string[],checks:readonly {id:string;safeRepeat:boolean;after:readonly string[]}[],
      allowed:readonly string[],channel:BoundWorkChannel,signal:AbortSignal)=>{
      prepMethodCalls.push(["plan",intent,taskIntents,checks,allowed,channel,signal]);return {kind:"dispatch-prepared"}},
  }

  const c:MutableCycleContext={
    controllerSessionID:bindingSessionID,
    nativeProjectId:"native-project-from-binding",
    candidateDelivery:undefined,
    dispatch:undefined,
    registry,
    custody:{} as unknown as LinuxNativeCustody,
    deployment:{} as unknown as LinuxNativeCustody,
    launchAdmission:{propose:async(planId:string,edges:ReadonlyArray<{taskId:string;after:readonly string[]}>,proposalId:string)=>{
      calls.propose.push({planId,edges,proposalId});return {proposalId}},
    } as unknown as NativeLaunchAdmission,
    canonicalDispatch:{activate:async(planId:string,signal?:AbortSignal)=>{
      dispatchActivateCalls.push([planId,signal]);return {phase:"activated"}},
    } as unknown as CanonicalDispatchActivation,
    canonicalCandidate:{activate:async(planRefJSON:string,signal?:AbortSignal)=>{
      candidateActivateCalls.push([planRefJSON,signal]);return {phase:"activated"}},
      plannerProgress:()=>[],
    } as unknown as CanonicalCandidateActivation,
    candidateReview:{} as unknown as NativeCandidateReviewLifecycle,
    roles:{recoveryStatus:(sessionID:string)=>({sessionID,state:"idle"})} as unknown as NativeRoleContinuation,
    plannerWait:undefined,
    refreshProjectChecks:async()=>{calls.refresh++},
    projectCheckProfile:undefined,
    projectCheckProfileDigest:null,
    workerRecoveryState:"observed",
    workerRecoveryStage:"observed",
    workerReconstruction:undefined,
  }

  const deps:PlannerCycleToolDeps={
    preparationCaller:async(actual:ToolContext)=>{
      calls.prepCaller.push(actual)
      return {work:workChannel,preparation:preparationFake as unknown as ProjectPreparation,scope}
    },
    recordReviewInputs:async(value:any,actual:ToolContext,resume:boolean)=>{
      calls.reviewInputs.push([value,actual,resume])
      return {content:contextJSON({recorded:true,resume})}
    },
    getContext:async(actual:ToolContext)=>{
      calls.getContext.push(actual)
      return c
    },
  }
  const tools=new Map<string,CycleToolRecord>()
  addPlannerCycleTools({add:(tool:any)=>{tools.set(tool.name,tool)}} as unknown as CycleEditor,deps)
  const call=async(name:string,input:unknown,actual:ToolContext)=>{
    const tool=tools.get(name)
    assert.ok(tool,`expected registered tool ${name}`)
    return tool.execute(input,actual)
  }
  return {tools,c,calls,call,actual:makeCycleActual(bindingSessionID),bindingSessionID,workChannel,knowledgeChannel,planChannel,
    prepMethodCalls,dispatchActivateCalls,candidateActivateCalls,
    setResolveChannel:(channel:BoundWorkChannel|undefined)=>{resolveChannel=channel}}
}

test("cycle factory registers exactly the 15 cycle tools with closed inputs and codemode disabled",()=>{
  const {tools}=cycleFixture()
  const expected=[
    "writhelm_prepare_project","writhelm_prepare_task","writhelm_prepare_staged_task","writhelm_resume_task",
    "writhelm_prepare_checks","writhelm_prepare_dispatch","writhelm_request_launch_order","writhelm_project_checks",
    "writhelm_recovery_status","writhelm_start_candidate_review","writhelm_candidate_review_report",
    "writhelm_prepare_review_inputs","writhelm_resume_review_inputs","writhelm_activate_candidate","writhelm_activate_dispatch",
  ]
  assert.equal(expected.length,15)
  assert.deepEqual([...tools.keys()].sort(),[...expected].sort())
  for(const name of expected){
    const tool=tools.get(name)!
    assert.equal(tool.options?.codemode,false,name)
    assert.equal(typeof tool.description,"string",name)
    assert.ok(tool.description.length>0,name)
    assert.equal(tool.input.additionalProperties,false,name)
  }
})

test("cycle request_launch_order derives session gate and proposalId from getContext binding",async()=>{
  const f=cycleFixture()
  await assert.rejects(()=>f.call("writhelm_request_launch_order",{planId:"not-uuid",edges:[]},f.actual))
  assert.equal(f.calls.propose.length,0)
  await assert.rejects(()=>f.call("writhelm_request_launch_order",{planId:randomUUID(),edges:[]},makeCycleActual("ses_other_chat")))
  assert.equal(f.calls.propose.length,0)

  const planId=randomUUID(),taskA=randomUUID(),taskB=randomUUID()
  const edges=[{taskId:taskB,after:[taskA]}]
  const res=await f.call("writhelm_request_launch_order",{planId,edges},f.actual)
  const expectedHex=createHash("sha256").update(contextJSON([f.c.controllerSessionID,f.actual.messageID,f.actual.id])).digest("hex").slice(0,32)
  const expectedProposalId=`${expectedHex.slice(0,8)}-${expectedHex.slice(8,12)}-${expectedHex.slice(12,16)}-${expectedHex.slice(16,20)}-${expectedHex.slice(20)}`
  const decoyHex=createHash("sha256").update(contextJSON([scope.sessionID,f.actual.messageID,f.actual.id])).digest("hex").slice(0,32)
  const decoyProposalId=`${decoyHex.slice(0,8)}-${decoyHex.slice(8,12)}-${decoyHex.slice(12,16)}-${decoyHex.slice(16,20)}-${decoyHex.slice(20)}`
  assert.notEqual(expectedProposalId,decoyProposalId)
  assert.match(expectedProposalId,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  assert.equal(f.calls.propose.length,1)
  assert.deepEqual(f.calls.propose[0],{planId,edges,proposalId:expectedProposalId})
  assert.equal(f.calls.sourceIdentity.length,2)
  assert.equal(f.calls.sourceIdentity.at(-1)?.[0],f.bindingSessionID)
  assert.equal(f.calls.sourceIdentity.at(-1)?.[1],f.actual.signal)
  assert.equal(f.calls.getContext.at(-1),f.actual)
  assert.ok(res.content.includes(expectedProposalId))
  assert.ok(res.content.includes("No launch authorized."))
  assert.ok(!res.content.includes(decoyProposalId))
})

test("cycle project_checks validates closed input first and reads live profile after refresh",async()=>{
  const f=cycleFixture()
  f.c.projectCheckProfile=cycleProfile(["old-check"])
  f.c.projectCheckProfileDigest="digest-old"
  await assert.rejects(()=>f.call("writhelm_project_checks",{extra:1},f.actual))
  assert.equal(f.calls.resolve.length,0)
  assert.equal(f.calls.sourceIdentity.length,0)
  assert.equal(f.calls.refresh,0)

  f.c.refreshProjectChecks=async()=>{
    f.c.projectCheckProfile=cycleProfile(["new-check"])
    f.c.projectCheckProfileDigest="digest-new"
  }
  const res=await f.call("writhelm_project_checks",{},f.actual)
  const body=JSON.parse(res.content)
  assert.equal(body.available,true)
  assert.equal(body.profileDigest,"digest-new")
  assert.deepEqual(body.checks,[{id:"new-check",timeoutMillis:60000,outputBytes:65536}])
  assert.ok(!res.content.includes("old-check"))
  assert.equal(f.calls.resolve.length,1)
  assert.equal(f.calls.sourceIdentity.length,1)
  assert.equal(f.calls.sourceIdentity[0]?.[0],f.bindingSessionID)
  assert.equal(f.calls.sourceIdentity[0]?.[1],f.actual.signal)

  f.c.projectCheckProfile=undefined
  f.c.projectCheckProfileDigest=null
  f.c.refreshProjectChecks=async()=>{}
  const missing=JSON.parse((await f.call("writhelm_project_checks",{},f.actual)).content)
  assert.equal(missing.available,false)
  assert.equal(missing.profileDigest,null)
  assert.deepEqual(missing.checks,[])

  f.setResolveChannel(fakeCycleChannel("assignment"))
  await assert.rejects(()=>f.call("writhelm_project_checks",{},f.actual))
  f.setResolveChannel(f.workChannel)
})

test("cycle recovery_status reads live workerRecovery fields from getContext",async()=>{
  const f=cycleFixture()
  f.c.workerRecoveryState="held"
  f.c.workerRecoveryStage="worker-profile-identity"
  f.c.workerReconstruction={stage:"reconnect",held:true}
  const body=JSON.parse((await f.call("writhelm_recovery_status",{},f.actual)).content)
  assert.equal(body.selectedWorkerObservation,"held")
  assert.equal(body.workerRecoveryStage,"worker-profile-identity")
  assert.deepEqual(body.lastWorkerReconstruction,{stage:"reconnect",held:true})
  assert.equal(body.continuation.sessionID,f.bindingSessionID)
})

test("cycle request_launch_order openOnly reopens existing order without new proposal and recovery_status exposes launchOrder and dispatchFrontiers",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"cycle-order-open-")),work=path.join(area,"work")
  await fs.mkdir(work,{mode:0o700})
  const orderCustody=new LinuxNativeCustody(path.join(area,"owner-orders"),[work])
  const openCustody=new LinuxNativeCustody(path.join(area,"order-open-delivery"),[work])
  await orderCustody.initialize();await openCustody.initialize()
  const scope={storeId:randomUUID(),projectId:randomUUID(),controllerId:randomUUID(),sessionID:"ses_cycle_binding_controller"}
  const order=new NativeOwnerOrder(orderCustody,scope)
  const planId=randomUUID(),taskId=randomUUID(),proposalId=randomUUID()
  const planRefJSON=contextJSON({family:"dispatch-plans",key:{projectId:scope.projectId,id:planId},digest:"a".repeat(64)})
  const taskRef=contextJSON({family:"task-revisions",key:{projectId:scope.projectId,taskId,revision:{value:"0"}},digest:"b".repeat(64)})
  const proposal=await order.propose({proposalId,planRefJSON,tasks:[{taskJSON:taskRef,after:[]}]})

  const f=cycleFixture()
  f.c.launchAdmission={order} as unknown as NativeLaunchAdmission
  f.c.orderCustody=orderCustody;f.c.orderOpenCustody=openCustody;f.c.orderScope=scope
  f.c.orderStatus="selected-plan-activated"

  // No owner selection yet: openOnly opens the existing proposal and reports selected=false, never proposes.
  const r1=JSON.parse((await f.call("writhelm_request_launch_order",{openOnly:true},f.actual)).content.split("\n")[0]!)
  assert.equal(r1.openRequested,true)
  assert.equal(r1.proposalId,proposalId)
  assert.equal(r1.orderSelected,false)
  assert.equal(f.calls.propose.length,0,"openOnly never calls launchAdmission.propose")
  const openDelivery=new OrderOpenDelivery(openCustody)
  const p1=await openDelivery.pending(scope.sessionID)
  assert.ok(p1,"unacknowledged open intent is visible to GUI")
  assert.equal(p1!.proposalId,proposalId)
  await openDelivery.acknowledge(scope.sessionID,p1!.token)
  // Fixed per-session pointer inventory: both pointer files now exist and further request+ack cycles never add files.
  const countBefore=(await fs.readdir(openCustody.root)).filter(n=>n.endsWith(".json")).length
  assert.equal(countBefore,2)
  await f.call("writhelm_request_launch_order",{openOnly:true},f.actual)
  const pAgain=await openDelivery.pending(scope.sessionID)
  assert.ok(pAgain&&pAgain.token.length>0)
  assert.notEqual(pAgain!.token,p1!.token,"each explicit open request mints a fresh token")
  await openDelivery.acknowledge(scope.sessionID,pAgain!.token)
  assert.equal(await openDelivery.pending(scope.sessionID),undefined,"acknowledged token never reopens")
  await openDelivery.acknowledge(scope.sessionID,pAgain!.token)
  assert.equal(await openDelivery.pending(scope.sessionID),undefined,"repeated ack is idempotent")
  assert.equal((await fs.readdir(openCustody.root)).filter(n=>n.endsWith(".json")).length,countBefore,"pointer-only records keep file count constant")

  // Cross-chat isolation: another chat's sessionID cannot read or open this chat's pending intent.
  assert.equal(await openDelivery.pending("ses_other_chat_order"),undefined)
  await openDelivery.request("ses_other_chat_order",proposalId,proposal.proposalDigest)
  assert.equal(await openDelivery.pending("ses_other_chat_order").then(v=>v!.proposalId),proposalId)
  assert.equal(await openDelivery.pending(scope.sessionID),undefined,"other chat's intent does not touch this chat's pointer")

  // Owner selects: openOnly now reports orderSelected=true with explicit do-not-ask instruction.
  await order.select(proposalId,proposal.proposalDigest,null)
  const r2Text=(await f.call("writhelm_request_launch_order",{openOnly:true},f.actual)).content
  const r2=JSON.parse(r2Text.split("\n")[0]!)
  assert.equal(r2.orderSelected,true)
  assert.match(r2Text,/ALREADY selected/)
  assert.equal(f.calls.propose.length,0)

  // recovery_status surfaces live launchOrder summary and active frontier failures (redacting wh1 secrets).
  const frontier={get lastFailure(){return new Error("NATIVE_EXECUTION_BASE_URL_REFUSED token wh1.secret.value") as Error}}
  f.c.canonicalDispatch={active:new Map([[planId,frontier]])} as unknown as CanonicalDispatchActivation
  const status=JSON.parse((await f.call("writhelm_recovery_status",{},f.actual)).content)
  assert.equal(status.launchOrder.selected,true)
  assert.equal(status.launchOrder.proposalId,proposalId)
  assert.equal(status.orderStatus,"selected-plan-activated")
  assert.match(status.launchOrderMessage,/ALREADY selected/)
  assert.equal(status.activeFrontierCount,1)
  assert.equal(status.dispatchFrontiers.length,1)
  assert.equal(status.dispatchFrontiers[0].planId,planId)
  assert.ok(!status.dispatchFrontiers[0].message.includes("wh1.secret"),"wh1 secret never leaks into dispatchFrontiers")
  assert.match(status.dispatchFrontiers[0].message,/NATIVE_EXECUTION_BASE_URL_REFUSED/)
  assert.match(status.dispatchFrontiers[0].message,/\[redacted\]/)

  // Nonexistent proposal chat: openOnly answers explicitly without throwing or proposing.
  const g=cycleFixture()
  const gScope={storeId:randomUUID(),projectId:randomUUID(),controllerId:randomUUID(),sessionID:g.bindingSessionID}
  g.c.launchAdmission={order:new NativeOwnerOrder(orderCustody,gScope)} as unknown as NativeLaunchAdmission
  g.c.orderCustody=orderCustody;g.c.orderOpenCustody=openCustody;g.c.orderScope=gScope
  const empty=JSON.parse((await g.call("writhelm_request_launch_order",{openOnly:true},g.actual)).content)
  assert.equal(empty.openRequested,false)
  assert.equal(empty.reason,"NO_LAUNCH_ORDER_PROPOSAL")

  // Invalid inputs still refuse before propose, with typed recoverable model-input faults
  // (measured against the 2026-12-29 live stall: {} and non-uuid planId were reported as an
  // opaque environment refusal and the model retried identically four times).
  await assert.rejects(()=>f.call("writhelm_request_launch_order",{openOnly:"yes"},f.actual),/native runtime unavailable or forbidden/)
  await assert.rejects(()=>f.call("writhelm_request_launch_order",{},f.actual),/INVALID_MODEL_INPUT LAUNCH_ORDER_INPUT: supply planId/)
  await assert.rejects(()=>f.call("writhelm_request_launch_order",{planId:"bad",edges:[]},f.actual),/INVALID_MODEL_INPUT LAUNCH_ORDER_INPUT: supply planId/)
  await assert.rejects(()=>f.call("writhelm_request_launch_order",{planId:randomUUID(),edges:[{taskId:"bad",after:[]}]},f.actual),
    /INVALID_MODEL_INPUT LAUNCH_ORDER_EDGE: edges\[0\] needs a prepared task uuid/)
  assert.equal(f.calls.propose.length,0)
})

test("cycle prepare_dispatch refreshes allowed checks without duplicates and computes verificationConfigured",async()=>{
  const f=cycleFixture()
  f.c.projectCheckProfile=cycleProfile(["stale-check"])
  let refreshed=0
  f.c.refreshProjectChecks=async()=>{
    refreshed++
    f.c.projectCheckProfile=cycleProfile(["custom-project-check","npm-test","custom-project-check"])
  }
  const mixedChecks=[{id:"custom-project-check",safeRepeat:true,after:[]},{id:"node-test",safeRepeat:false,after:[]}]
  const mixed=await f.call("writhelm_prepare_dispatch",
    {intentId:"intent-dispatch-1",taskIntentIds:["task-intent-1"],checks:mixedChecks},f.actual)
  assert.equal(JSON.parse(mixed.content).verificationConfigured,false)
  assert.equal(refreshed,1)

  const profileChecks=[{id:"custom-project-check",safeRepeat:true,after:[]}]
  const ok=await f.call("writhelm_prepare_dispatch",
    {intentId:"intent-dispatch-1",taskIntentIds:["task-intent-1"],checks:profileChecks},f.actual)
  assert.equal(JSON.parse(ok.content).verificationConfigured,true)
  assert.equal(refreshed,2)

  const planCalls=f.prepMethodCalls.filter(entry=>entry[0]==="plan")
  assert.equal(planCalls.length,2)
  const allowed=planCalls[0]?.[4] as readonly string[]
  assert.deepEqual(allowed,["node-test","python-unittest","npm-test","npm-build","custom-project-check"])
  assert.equal(allowed.length,new Set(allowed).size)
  assert.ok(!allowed.includes("stale-check"))
  assert.equal(planCalls[0]?.[1],"intent-dispatch-1")
  assert.deepEqual(planCalls[0]?.[2],["task-intent-1"])
  assert.deepEqual(planCalls[0]?.[3],mixedChecks)
  assert.equal(planCalls[0]?.[5],f.planChannel)
  assert.equal(planCalls[0]?.[6],f.actual.signal)
  assert.deepEqual(f.calls.dispatchChannel,[f.bindingSessionID,f.bindingSessionID])
})

test("cycle activate_dispatch enforces legacy/canonical gates and softens read holds but not OwnerOrderHold",async()=>{
  const f=cycleFixture()
  const planId=randomUUID()
  f.c.canonicalDispatch=undefined
  f.c.dispatch=undefined
  await assert.rejects(()=>f.call("writhelm_activate_dispatch",{planId},f.actual))
  assert.equal(f.dispatchActivateCalls.length,0)

  f.c.canonicalDispatch={activate:async(planId:string,signal?:AbortSignal)=>{
    f.dispatchActivateCalls.push([planId,signal]);return {phase:"activated"}}} as unknown as CanonicalDispatchActivation
  f.c.dispatch={legacy:true}
  await assert.rejects(()=>f.call("writhelm_activate_dispatch",{planId},f.actual))
  assert.equal(f.dispatchActivateCalls.length,0)

  f.c.dispatch=undefined
  const activated=JSON.parse((await f.call("writhelm_activate_dispatch",{planId},f.actual)).content)
  assert.deepEqual(activated,{phase:"dispatch-activated",planId})
  assert.equal(f.dispatchActivateCalls.length,1)
  assert.equal(f.dispatchActivateCalls[0]?.[1],f.actual.signal)

  f.c.canonicalDispatch={activate:async()=>{throw new NativeRuntimeReadHold(429)}} as unknown as CanonicalDispatchActivation
  const held429=JSON.parse((await f.call("writhelm_activate_dispatch",{planId},f.actual)).content)
  assert.equal(held429.phase,"dispatch-held")
  assert.equal(held429.planId,planId)
  assert.equal(held429.httpStatus,429)
  assert.equal(held429.reason,"native-service-read-admission-limit")
  assert.equal(held429.effectsAsserted,false)

  f.c.canonicalDispatch={activate:async()=>{throw new NativeRuntimeReadHold(503)}} as unknown as CanonicalDispatchActivation
  const held503=JSON.parse((await f.call("writhelm_activate_dispatch",{planId},f.actual)).content)
  assert.equal(held503.phase,"dispatch-held")
  assert.equal(held503.httpStatus,503)
  assert.equal(held503.reason,"native-service-read-unavailable")
  assert.equal(held503.effectsAsserted,false)

  const ownerHold=new OwnerOrderHold("OWNER_ORDER_SELECTION_REQUIRED")
  f.c.canonicalDispatch={activate:async()=>{throw ownerHold}} as unknown as CanonicalDispatchActivation
  await assert.rejects(()=>f.call("writhelm_activate_dispatch",{planId},f.actual),(error)=>error===ownerHold)
})

test("cycle activate_candidate gates candidateDelivery and softens CandidateActivationReadHold 429/503",async()=>{
  const f=cycleFixture()
  const planRefJSON='{"family":"dispatch-plans","key":"ref"}'
  f.c.candidateDelivery={enabled:true}
  await assert.rejects(()=>f.call("writhelm_activate_candidate",{planRefJSON},f.actual))
  assert.equal(f.candidateActivateCalls.length,0)

  f.c.candidateDelivery=undefined
  f.c.canonicalCandidate=undefined
  await assert.rejects(()=>f.call("writhelm_activate_candidate",{planRefJSON},f.actual))

  f.c.canonicalCandidate={activate:async()=>{throw new CandidateActivationReadHold("result-selection",429)}} as unknown as CanonicalCandidateActivation
  const held429=JSON.parse((await f.call("writhelm_activate_candidate",{planRefJSON},f.actual)).content)
  assert.equal(held429.phase,"candidate-delivery-held")
  assert.equal(held429.httpStatus,429)
  assert.equal(held429.reason,"native-service-read-admission-limit")
  assert.equal(held429.effectsAsserted,false)

  f.c.canonicalCandidate={activate:async()=>{throw new CandidateActivationReadHold("check-plan",503)}} as unknown as CanonicalCandidateActivation
  const held503=JSON.parse((await f.call("writhelm_activate_candidate",{planRefJSON},f.actual)).content)
  assert.equal(held503.phase,"candidate-delivery-held")
  assert.equal(held503.httpStatus,503)
  assert.equal(held503.reason,"native-service-read-unavailable")
  assert.equal(held503.effectsAsserted,false)
})

test("cycle preparation tools delegate work, knowledge, input and signal from per-call deps/context",async()=>{
  const f=cycleFixture()
  const proj=await f.call("writhelm_prepare_project",{intentId:"proj-intent-1"},f.actual)
  assert.equal(JSON.parse(proj.content).intentId,"proj-intent-1")
  assert.equal(f.prepMethodCalls.length,1)
  assert.equal(f.prepMethodCalls[0]?.[0],"prepare")
  assert.equal(f.prepMethodCalls[0]?.[1],"proj-intent-1")
  assert.equal(f.prepMethodCalls[0]?.[2],f.workChannel)
  assert.equal(f.prepMethodCalls[0]?.[3],f.actual.signal)

  await assert.rejects(()=>f.call("writhelm_prepare_project",{intentId:"proj-intent-1",extra:1},f.actual))
  assert.equal(f.prepMethodCalls.length,1)
  assert.equal(f.calls.prepCaller.length,1)

  const taskInput={intentId:"task-intent-7",title:"unit"}
  for(const name of ["writhelm_prepare_task","writhelm_prepare_staged_task"]){
    const res=await f.call(name,taskInput,f.actual)
    assert.equal(JSON.parse(res.content).kind,"task-prepared")
  }
  assert.equal(f.prepMethodCalls.length,3)
  for(const index of [1,2]){
    assert.equal(f.prepMethodCalls[index]?.[0],"task")
    assert.equal(f.prepMethodCalls[index]?.[1],taskInput)
    assert.equal(f.prepMethodCalls[index]?.[2],f.workChannel)
    assert.equal(f.prepMethodCalls[index]?.[3],f.knowledgeChannel)
    assert.equal(f.prepMethodCalls[index]?.[4],f.actual.signal)
  }

  const resumed=await f.call("writhelm_resume_task",{intentId:"resume-intent-9"},f.actual)
  assert.equal(JSON.parse(resumed.content).intentId,"resume-intent-9")
  assert.equal(f.prepMethodCalls.length,4)
  assert.equal(f.prepMethodCalls[3]?.[0],"resumeTask")
  assert.equal(f.prepMethodCalls[3]?.[1],"resume-intent-9")
  assert.equal(f.prepMethodCalls[3]?.[2],f.workChannel)
  assert.equal(f.prepMethodCalls[3]?.[3],f.knowledgeChannel)
  assert.equal(f.prepMethodCalls[3]?.[4],f.actual.signal)

  const reviewInput={planRefJSON:"{}",assemblyId:"a",checkPlanId:"c",rationale:"attributed assessment"}
  await f.call("writhelm_prepare_review_inputs",reviewInput,f.actual)
  await f.call("writhelm_resume_review_inputs",{planRefJSON:"{}",assemblyId:"a",checkPlanId:"c"},f.actual)
  assert.equal(f.calls.reviewInputs.length,2)
  assert.deepEqual(f.calls.reviewInputs[0],[reviewInput,f.actual,false])
  assert.deepEqual(f.calls.reviewInputs[1],[{planRefJSON:"{}",assemblyId:"a",checkPlanId:"c"},f.actual,true])
})

async function nonGitFixture(){
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base,"explicit protected Linux test root required")
  const root=await fs.mkdtemp(path.join(base,"project-preparation-nogit-")),workRoot=path.join(root,"source"),worktreeParent=path.join(root,"areas")
  await fs.mkdir(workRoot);await fs.mkdir(worktreeParent)
  const call=promisify(execFile)
  const env={PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",LC_ALL:"C"}
  const git=async(...args:string[])=>(await call("/usr/bin/git",["-c","core.hooksPath=/dev/null","-C",workRoot,...args],{env})).stdout.trim()
  const executable=await fs.realpath("/usr/bin/git")
  const witness=new LinuxGitWitness({path:executable,sha256:createHash("sha256").update(await fs.readFile(executable)).digest("hex")})
  const s:PreparationScope={...scope,projectId:randomUUID(),repositoryId:randomUUID(),root:path.join(root,"private"),workRoot,worktreeParent}
  const custody=new LinuxNativeCustody(path.join(s.root,"native"),[workRoot,worktreeParent])
  await custody.initialize()
  const selectedNative=native()
  selectedNative.session.get=async()=>({id:s.sessionID,location:{directory:s.workRoot},model:selected})
  const sentCommands:string[]=[]
  const work={scope:"controller" as const,projectID:s.projectId,send:async(route:string,raw:string)=>{
    if(route==="reads")return '{"kind":"read"}'
    sentCommands.push(raw)
    return '{"kind":"settled","outcome":{"kind":"success"}}'
  }}
  const prep=new ProjectPreparation(s,custody,witness,selectedNative)
  return {s,custody,witness,git,prep,work,sentCommands,root}
}
const existsLstat=async(p:string)=>{try{await fs.lstat(p);return true}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return false;throw error}}

test("prepare_project initializes an absent repository by default with an empty commit and stays idempotent",async()=>{
  const {s,witness,git,prep,work,sentCommands}=await nonGitFixture(),signal=new AbortController().signal
  // Pure observation (onboarding/import discovery path) never creates .git and still refuses non-Git.
  await assert.rejects(()=>witness.observeSource(s.workRoot,s.repositoryId,randomUUID(),signal))
  assert.equal(await existsLstat(path.join(s.workRoot,".git")),false,"read-only observeSource never initializes Git")

  const result=await prep.prepare("auto-git-empty-project",work,signal)
  assert.equal(result.kind,"project-prepared")
  assert.equal(result.launchAuthorized,false)
  assert.ok(sentCommands.length>=1,"prepare_project continued into canonical profile creation after init")
  assert.equal(await git("rev-parse","--show-toplevel"),s.workRoot)
  assert.equal(await git("symbolic-ref","--short","HEAD"),"main")
  assert.equal(await git("rev-list","--count","HEAD"),"1")
  assert.equal(await git("ls-tree","--name-only","HEAD"),"","root commit is empty")
  assert.equal(await git("diff","--cached","--name-only"),"","nothing staged")
  assert.equal(await git("status","--porcelain"),"","clean porcelain after empty init")
  assert.equal(await git("log","-1","--format=%s"),"Initialize Writhelm project without staging user files")
  const head=await git("rev-parse","HEAD")

  // Same-intent retry reuses the retained snapshot and never creates a second commit.
  const again=await prep.prepare("auto-git-empty-project",work,signal)
  assert.equal(again.kind,"project-prepared")
  assert.equal(again.snapshot.commit.hex,head)
  assert.equal(await git("rev-list","--count","HEAD"),"1","idempotent retry creates no second commit")
  assert.equal(await witness.initializeSourceForPreparation(s.workRoot,signal),"existing")
  assert.equal(await git("rev-parse","HEAD"),head)
})

test("prepare_project auto-init never stages user files and never repairs corrupt .git or nests inside a repo",async()=>{
  const signal=new AbortController().signal
  // A. Non-empty non-Git directory (I13 user files present): refuses with ZERO filesystem writes (no .git at all).
  const a=await nonGitFixture()
  await fs.mkdir(path.join(a.s.workRoot,"notes"))
  await fs.writeFile(path.join(a.s.workRoot,"notes","owner.txt"),"precious owner bytes\n")
  await fs.writeFile(path.join(a.s.workRoot,"unrelated.txt"),"unrelated\n")
  await assert.rejects(()=>a.prep.prepare("auto-git-with-user-file",a.work,signal),/PROJECT_INPUT_DIRTY/)
  assert.equal(await existsLstat(path.join(a.s.workRoot,".git")),false,"non-empty non-Git refusal creates NO .git (I13 preserved)")
  assert.equal(a.sentCommands.length,0,"non-empty non-Git refusal sends zero service commands")
  assert.equal(await fs.readFile(path.join(a.s.workRoot,"notes","owner.txt"),"utf8"),"precious owner bytes\n")
  assert.equal(await fs.readFile(path.join(a.s.workRoot,"unrelated.txt"),"utf8"),"unrelated\n")
  await assert.rejects(()=>a.prep.prepare("auto-git-with-user-file",a.work,signal),/PROJECT_INPUT_DIRTY/)
  assert.equal(await existsLstat(path.join(a.s.workRoot,".git")),false,"retry also creates no .git")

  // C. Subdirectory of an existing git repository: never create a nested .git.
  const gitParent=await fixture()
  const nested=path.join(gitParent.s.workRoot,"nested-project")
  await fs.mkdir(nested)
  await assert.rejects(()=>gitParent.witness.initializeSourceForPreparation(nested,signal))
  assert.equal(await existsLstat(path.join(nested,".git")),false,"no nested .git created inside enclosing repo")

  // B1. Corrupt/unborn .git directory is never re-initialized and never sends service commands.
  const b=await nonGitFixture()
  await fs.mkdir(path.join(b.s.workRoot,".git"))
  await assert.rejects(()=>b.prep.prepare("auto-git-corrupt-dir",b.work,signal))
  assert.equal(b.sentCommands.length,0,"corrupt .git refuses before any service command")
  assert.equal(await existsLstat(path.join(b.s.workRoot,".git","HEAD")),false,"git init was not run over existing .git")

  // B2. Corrupt .git gitfile is never re-initialized or overwritten.
  const c=await nonGitFixture()
  const gitfile=path.join(c.s.workRoot,".git")
  await fs.writeFile(gitfile,"gitdir: /nonexistent/path\n")
  await assert.rejects(()=>c.prep.prepare("auto-git-corrupt-file",c.work,signal))
  assert.equal(c.sentCommands.length,0)
  assert.equal(await fs.readFile(gitfile,"utf8"),"gitdir: /nonexistent/path\n","corrupt .git gitfile bytes untouched")
})

test("resolveSatelliteGitExecutable keeps a capable pinned git path and refuses missing pins outside Flatpak",async t=>{
  if(process.platform!=="linux")return t.skip("Linux git adapter")
  const signal=AbortSignal.timeout(15000)
  const gitPath=await fs.realpath("/usr/bin/git"),sha256=createHash("sha256").update(await fs.readFile(gitPath)).digest("hex")
  const pinned={path:gitPath,sha256}
  assert.deepEqual(await resolveSatelliteGitExecutable(pinned,signal),pinned,"capable pinned git path is returned unchanged")

  // On a non-Flatpak host a missing pinned path must refuse explicitly with GIT_UNAVAILABLE,
  // never silently switching to /app/bin/git or scanning PATH.
  assert.equal(await fs.stat("/.flatpak-info").then(()=>true,()=>false),false,"test host is not a Flatpak sandbox")
  await assert.rejects(()=>resolveSatelliteGitExecutable({path:"/nonexistent-writhelm-git-"+randomUUID(),sha256},signal),
    (e:unknown)=>e instanceof GitCompatibilityError&&e.code==="GIT_UNAVAILABLE")

  // Malformed pin metadata refuses closed rather than probing arbitrary executables.
  await assert.rejects(()=>resolveSatelliteGitExecutable({path:gitPath,sha256:"not-a-sha"},signal))
  await assert.rejects(()=>resolveSatelliteGitExecutable({path:"relative/git",sha256},signal))
})

test("recovery_status note and primaryInstructions reflect G1 baseURL policy (no https-or-loopback-only rule) and keep wh1 redaction",async()=>{
  const {primaryInstructions}=await import("../src/native-primary.js")
  assert.ok(!/https or loopback http|must be https or loopback|loopback http only/.test(primaryInstructions))
  assert.ok(primaryInstructions.includes("baseURL policy"))

  const f=cycleFixture(),planId=randomUUID()
  f.c.launchAdmission={order:undefined} as unknown as NativeLaunchAdmission

  const genericFailure=new Error("native runtime unavailable or forbidden")
  f.c.canonicalDispatch={active:new Map([[planId,{lastFailure:genericFailure}]])} as unknown as CanonicalDispatchActivation
  const genericStatus=JSON.parse((await f.call("writhelm_recovery_status",{},f.actual)).content)
  assert.equal(genericStatus.dispatchFrontiers.length,1)
  assert.ok(genericStatus.dispatchFrontiers[0].note,"generic nativeUnavailable includes explanatory note")
  assert.ok(!/https or loopback http|loopback http only|must be https/.test(genericStatus.dispatchFrontiers[0].note),genericStatus.dispatchFrontiers[0].note)
  assert.match(genericStatus.dispatchFrontiers[0].note,/http: or https:/)
  assert.ok(!JSON.stringify(genericStatus).includes("https or loopback http"))

  const specific=new Error("NATIVE_EXECUTION_BASE_URL_REFUSED: execution model baseURL must not contain a query string. No execution profile provisioned.")
  ;(specific as any).code="NATIVE_EXECUTION_BASE_URL_REFUSED"
  f.c.canonicalDispatch={active:new Map([[planId,{lastFailure:specific}]])} as unknown as CanonicalDispatchActivation
  const specificStatus=JSON.parse((await f.call("writhelm_recovery_status",{},f.actual)).content)
  assert.equal(specificStatus.dispatchFrontiers[0].code,"NATIVE_EXECUTION_BASE_URL_REFUSED")
  assert.match(specificStatus.dispatchFrontiers[0].message,/query string/)
  assert.equal(specificStatus.dispatchFrontiers[0].note,undefined,"specific coded refusal is not mislabelled generic nativeUnavailable")

  const tokenLeaky=new Error("NATIVE_EXECUTION_BASE_URL_REFUSED: refused query token wh1.supersecrettoken12345 in endpoint")
  ;(tokenLeaky as any).code="NATIVE_EXECUTION_BASE_URL_REFUSED"
  f.c.canonicalDispatch={active:new Map([[planId,{lastFailure:tokenLeaky}]])} as unknown as CanonicalDispatchActivation
  const leakyStatusRaw=(await f.call("writhelm_recovery_status",{},f.actual)).content
  assert.ok(!leakyStatusRaw.includes("wh1."),"wh1 token never leaks into recovery_status output")
  assert.ok(JSON.parse(leakyStatusRaw).dispatchFrontiers[0].message.includes("[redacted]"))
})
