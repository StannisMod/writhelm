// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {randomUUID,createHash} from "node:crypto"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {ProjectPreparation,observePreparationProfile,projectTaskSchema,preparationIdentity,requireInheritedDecision,type PreparationScope} from "../src/project-preparation.js"
import {exactJSON} from "../src/strict-json.js"
import {prepareProjectChecks} from "../src/project-check-preparation.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {LinuxGitWitness} from "../src/linux-git-witness.js"
import {validateModelContract} from "../src/model-contracts.js"
import {verificationProfile} from "../src/contract-verification.js"
import {provisionAutomaticPrimary,provisionProjectPreparationPolicy} from "../src/primary-bootstrap.js"
import {primaryPermissionRules,primaryPolicyStatements} from "../src/primary-policy.js"
import {boundedDispatchPlanChannel} from "../src/connected-tools.js"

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
