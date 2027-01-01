// SPDX-License-Identifier: AGPL-3.0-only
// Linux actual Git/custody/bytes with explicit MOCK service projection and external native SDK.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createHash, randomBytes } from "node:crypto"
import { execFileSync } from "node:child_process"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:net"
import type { OpenCodeClient } from "@opencode/client"
import { NativeCredentialRegistry } from "../src/native-credentials.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { LinuxGitWitness, type GitSnapshot } from "../src/linux-git-witness.js"
import { NativePassiveWorkers } from "../src/native-passive-worker.js"
import { receiverCreatePermissions } from "../src/native-initial.js"
import { NativeResultRetention, NativeCandidateAssembly, NativeCandidateTests, runCandidateChecks, advanceCandidateDelivery } from "../src/native-result-retention.js"
import { listenNativeTransport } from "../src/native-transport.js"
import {nativeTestRoot} from "./native-test-root.js"

const id=(n:number)=>`00000000-0000-0000-0000-${n.toString(16).padStart(12,"0")}`
test("reservation source proof reads only the exact retained input ref without creating a receiver or retention effect",async()=>{
  const f=await fixture(),signal=new AbortController().signal,raw=JSON.stringify(f.snapshot)
  await assert.rejects(f.preparer.reservationSource(raw,signal),"A commit without the retained input ref is not a retained source")
  await f.witness.retainSource(f.source,f.snapshot,signal)
  const before=git(f.source,"show-ref")
  assert.deepEqual(await f.preparer.reservationSource(raw,signal),{
    requestDigest:createHash("sha256").update(raw).digest("hex")})
  await assert.rejects(f.preparer.reservationSource(JSON.stringify({...f.snapshot,repositoryId:id(999)}),signal))
  await assert.rejects(f.preparer.reservationSource(JSON.stringify({...f.snapshot,retainedLocatorId:id(998)}),signal))
  await assert.rejects(f.preparer.reservationSource(JSON.stringify({...f.snapshot,dirtyContentDigest:"a".repeat(64)}),signal))
  assert.equal(git(f.source,"show-ref"),before)
  assert.equal(f.nativeSessions.size,0)
})
test("equivalent plan JSON cannot bypass blocked or unknown final-review custody",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  const custody=new LinuxNativeCustody(path.join(f.root,"review-subjects"),[f.source,f.parent]);await custody.initialize()
  git(f.source,"update-ref",`refs/writhelm/results/${f.snapshot.retainedLocatorId}`,f.snapshot.commit.hex)
  const reference={family:"dispatch-plans",key:{projectId:id(1),id:id(470)},digest:"a".repeat(64)}
  const registry={candidateDelivery:async()=>({selectedJSON:"[]",inputs:[{base:f.snapshot,result:f.snapshot}],excludedReviewers:[id(1)]}),
    candidateAssemblyPermit:async()=>true,candidateTestPlan:async()=>[{checkId:"check",command:["fixture"],safeRepeat:true,dependencies:[]}],candidateTestPermit:async()=>true}
  for(const [index,unknown] of [false,true].entries()){
    const profile={planRefJSON:JSON.stringify(reference),operationId:id(480+index*10),candidateId:id(481+index*10),head:f.snapshot,time:"1794390000 +0000",testPlanId:id(482+index*10),capacity:1}
    git(f.source,"update-ref",`refs/heads/writhelm-candidate-${profile.candidateId}`,f.snapshot.commit.hex)
    let reviews=0
    const reviewer={reviewId:id(483+index*10),contextId:id(484+index*10),reviewerPrincipalId:id(999),execute:async(task:any)=>{
      reviews++;if(unknown)throw Error("MOCK lost reviewer result")
      return {...task,summary:"MOCK blocked review",findings:[{severity:"blocking" as const,requirement:"H1-09",scenario:"fixture",expected:"conform",actual:"blocker",evidence:"fixture"}]}
    }}
    const execute=async()=>({outcome:"passed" as const,output:"MOCK test"})
    const run=(p=profile,r=reviewer)=>advanceCandidateDelivery(f.source,custody,f.witness,registry as never,"ses_controller",p,execute,signal,r)
    if(unknown)await assert.rejects(run());else assert.equal((await run()).phase,"review-blocked")
    assert.equal((await run()).phase,unknown?"review-unknown":"review-blocked")
    await assert.rejects(run({...profile,planRefJSON:JSON.stringify(reference,null,2)},
      {...reviewer,reviewId:id(485+index*10),contextId:id(486+index*10)}))
    assert.equal(reviews,1)
  }
})
test("third safe successful run satisfies the complete plan without erasing two failures",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  const custody=new LinuxNativeCustody(path.join(f.root,"third-run"),[f.source,f.parent]);await custody.initialize()
  const candidate={commit:f.snapshot.commit,tree:f.snapshot.tree}
  let executions=0
  const jobs=new NativeCandidateTests(custody,async()=>true,async()=>({outcome:++executions<3?"failed":"passed",output:`MOCK execution ${executions}`}))
  const checks=[{checkId:"repeatable",command:["fixture"],safeRepeat:true,dependencies:[]}]
  const failed=await runCandidateChecks(custody,jobs,id(460),candidate,checks,1,signal)
  assert.equal(failed.ready,false);assert.equal(executions,2)
  const retryId=failed.results.get("repeatable")!.runId
  const third={runId:id(461),candidate,checkId:"repeatable",command:["fixture"],safeRepeat:true,previousRunId:retryId}
  assert.equal((await jobs.run(third,signal)).outcome,"passed")
  assert.equal(await jobs.readyForReview(candidate,id(460)),true)
  assert.equal((await runCandidateChecks(custody,jobs,id(460),candidate,checks,1,signal)).ready,true)
  assert.equal(executions,3)
  const plan=JSON.parse((await custody.read("candidate-test-plan",id(460)))!)
  for(const runId of [plan.runs[0].runId,retryId])assert.equal(JSON.parse((await custody.read("candidate-test-result",runId))!).result.outcome,"failed")
})
test("candidate scheduler holds unknown and unavailable dependencies without dispatching unsafe reruns",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  const custody=new LinuxNativeCustody(path.join(f.root,"test-jobs"),[f.source,f.parent]);await custody.initialize()
  const candidate={commit:f.snapshot.commit,tree:f.snapshot.tree}
  const executed:string[]=[]
  const jobs=new NativeCandidateTests(custody,async()=>true,async(job)=>{
    executed.push(job.checkId)
    if(job.checkId==="unknown")throw Error("MOCK lost process result")
    return {outcome:job.checkId==="cancelled"?"cancelled":"unavailable",output:"MOCK adapter outcome"}
  })
  const checks=[{checkId:"unknown",command:["fixture"],safeRepeat:true,dependencies:[]},
    {checkId:"unavailable",command:["fixture"],safeRepeat:false,dependencies:[]},
    {checkId:"cancelled",command:["fixture"],safeRepeat:false,dependencies:[]},
    {checkId:"blocked",command:["fixture"],safeRepeat:true,dependencies:["unknown"]}]
  const result=await runCandidateChecks(custody,jobs,id(450),candidate,checks,2,signal)
  assert.equal(result.ready,false);assert.deepEqual(result.held,["blocked"])
  assert.equal(result.results.get("unknown")?.result.outcome,"unknown")
  assert.equal(result.results.get("cancelled")?.result.outcome,"cancelled")
  assert.equal(result.results.get("unavailable")?.result.outcome,"unavailable")
  await runCandidateChecks(custody,jobs,id(450),candidate,checks,2,signal)
  assert.equal(executed.length,3)
  await assert.rejects(runCandidateChecks(custody,jobs,id(451),candidate,checks,2,signal))
  await assert.rejects(jobs.run({runId:id(452),candidate,checkId:"unknown",command:["fixture"],safeRepeat:false,previousRunId:null},signal))
  await assert.rejects(runCandidateChecks(custody,jobs,id(453),candidate,[checks[1]!],2,signal))
  assert.equal(executed.length,3)
})
const git=(root:string,...args:string[])=>execFileSync("/usr/bin/git",["-c","core.hooksPath=/dev/null","-C",root,...args],
  {env:{PATH:"/usr/bin:/bin",LC_ALL:"C",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"}).trim()
test("candidate objects preserve unrelated work and publication uses exact candidate CAS",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  const commit=(message:string)=>{git(f.source,"add",".");git(f.source,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--no-gpg-sign","-m",message)}
  await fs.writeFile(path.join(f.source,"score.txt"),"score=1\n");commit("producer")
  const result:GitSnapshot={...f.snapshot,commit:{algorithm:"sha1",hex:git(f.source,"rev-parse","HEAD")},tree:{algorithm:"sha1",hex:git(f.source,"rev-parse","HEAD^{tree}")},retainedLocatorId:id(402)}
  git(f.source,"update-ref",`refs/writhelm/results/${result.retainedLocatorId}`,result.commit.hex)
  git(f.source,"switch","--detach",f.snapshot.commit.hex)
  await fs.writeFile(path.join(f.source,"unrelated.txt"),"keep\n");commit("unrelated candidate work")
  const head:GitSnapshot={...f.snapshot,commit:{algorithm:"sha1",hex:git(f.source,"rev-parse","HEAD")},tree:{algorithm:"sha1",hex:git(f.source,"rev-parse","HEAD^{tree}")}}
  const candidateId=id(403),ref=`refs/heads/writhelm-candidate-${candidateId}`
  git(f.source,"update-ref",ref,head.commit.hex)
  await fs.writeFile(path.join(f.source,"local-untracked.txt"),"never touch\n")
  const candidate=await f.witness.buildCandidate(f.source,head,[{base:f.snapshot,result}],id(404),"1794390000 +0000",signal)
  assert.equal(git(f.source,"show",`${candidate.commit.hex}:score.txt`),"score=1")
  assert.equal(git(f.source,"show",`${candidate.commit.hex}:unrelated.txt`),"keep")
  assert.equal(git(f.source,"rev-parse","HEAD"),head.commit.hex)
  assert.equal(await fs.readFile(path.join(f.source,"local-untracked.txt"),"utf8"),"never touch\n")
  await f.witness.publishCandidateOnce(f.source,candidateId,head.commit,candidate.commit,signal)
  assert.equal(git(f.source,"rev-parse",ref),candidate.commit.hex)
  await assert.rejects(f.witness.publishCandidateOnce(f.source,candidateId,head.commit,result.commit,signal))
  assert.equal(git(f.source,"rev-parse",ref),candidate.commit.hex)
  const custody=new LinuxNativeCustody(path.join(f.root,"candidate-custody"),[f.source,f.parent]);await custody.initialize()
  let authorized=true,writes=0,losePublication=false
  const effects={buildCandidate:f.witness.buildCandidate.bind(f.witness),qualifySource:f.witness.qualifySource.bind(f.witness),
    publishCandidateOnce:async(...args:Parameters<LinuxGitWitness["publishCandidateOnce"]>)=>{
      writes++;await f.witness.publishCandidateOnce(...args);if(losePublication)throw Error("lost publication reply")
    }}
  const assembly=new NativeCandidateAssembly(f.source,custody,effects,async()=>authorized)
  const request={operationId:id(405),candidateId:id(406),head,inputs:[{base:f.snapshot,result}],time:"1794390000 +0000",selectedJSON:"[]"}
  git(f.source,"update-ref",`refs/heads/writhelm-candidate-${request.candidateId}`,head.commit.hex)
  authorized=false;await assert.rejects(assembly.assemble(request,signal));assert.equal(writes,0)
  authorized=true
  const assembled=await assembly.assemble(request,signal)
  const reopened=new NativeCandidateAssembly(f.source,custody,effects,async()=>authorized)
  assert.deepEqual(await reopened.assemble(request,signal),assembled);assert.equal(writes,1)
  await assert.rejects(reopened.assemble({...request,time:"1794390001 +0000"},signal));assert.equal(writes,1)
  const unknown={...request,operationId:id(407),candidateId:id(408)}
  git(f.source,"update-ref",`refs/heads/writhelm-candidate-${unknown.candidateId}`,head.commit.hex)
  losePublication=true
  await assert.rejects(assembly.assemble(unknown,signal));assert.equal(writes,2)
  await assert.rejects(reopened.assemble(unknown,signal));assert.equal(writes,2)
  authorized=false;await assert.rejects(reopened.assemble(request,signal));assert.equal(writes,2)
  let runs=0
  const checks=new NativeCandidateTests(custody,async()=>true,async(job)=>{
    await f.witness.qualifySource(f.source,{...head,...job.candidate},signal)
    assert.equal(git(f.source,"show",`${job.candidate.commit.hex}:score.txt`),"score=1")
    const exit=runs++===0?"1":"0" // Explicit fixture transient failure, not candidate mutation.
    try {
      execFileSync(process.execPath,job.command.slice(1),{env:{FIXTURE_EXIT:exit},encoding:"utf8"})
      return {outcome:"passed",output:`actual node exit 0; FIXTURE_EXIT=${exit}`}
    }catch {return {outcome:"failed",output:`actual node exit 1; FIXTURE_EXIT=${exit}`}}
  })
  const first={runId:id(410),candidate:assembled,checkId:"fixture-transient",command:["node","-e","process.exit(Number(process.env.FIXTURE_EXIT))"],safeRepeat:true,previousRunId:null}
  assert.equal((await checks.run(first,signal)).outcome,"failed")
  assert.equal(await checks.readyForReview(assembled,id(412)),false)
  const retry={...first,runId:id(411),previousRunId:first.runId}
  assert.equal((await checks.run(retry,signal)).outcome,"passed")
  assert.equal((await checks.run(first,signal)).outcome,"failed");assert.equal(runs,2)
  assert.equal((await checks.run(retry,signal)).outcome,"passed");assert.equal(runs,2)
  const subject=JSON.stringify({candidate:assembled,checks:[{checkId:first.checkId,command:first.command,safeRepeat:true,dependencies:[]}]})
  await custody.retain("candidate-test-plan",id(412),JSON.stringify({subject,runs:[{checkId:first.checkId,runId:first.runId,retryId:retry.runId}]}))
  await custody.retain("candidate-required-plan",JSON.stringify([assembled.commit.algorithm,assembled.commit.hex,assembled.tree.algorithm,assembled.tree.hex]),JSON.stringify({planId:id(412),subject}))
  assert.equal(await checks.readyForReview(assembled,id(412)),true)
  assert.equal(await checks.readyForReview(candidate,id(412)),false)
})
async function fixture(splitHost=false){
  const base=nativeTestRoot()
  const root=await fs.mkdtemp(path.join(base,"passive-")),source=path.join(root,"source"),parent=path.join(root,"areas")
  await fs.mkdir(source);await fs.mkdir(parent,{mode:0o700})
  git(source,"init","-b","main");await fs.writeFile(path.join(source,"score.txt"),"score=0\n")
  git(source,"add","score.txt");git(source,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--no-gpg-sign","-m","Synthetic score baseline")
  const snapshot:GitSnapshot={repositoryId:id(20),commit:{algorithm:"sha1",hex:git(source,"rev-parse","HEAD")},
    tree:{algorithm:"sha1",hex:git(source,"rev-parse","HEAD^{tree}")},dirtyContentDigest:null,retainedLocatorId:id(21)}
  const key={projectId:id(1),taskId:id(2),revision:0},profileKey={projectId:id(1),profileId:id(3),revision:0},manifestKey={projectId:id(1),id:id(4)}
  const intended={controllerId:id(5),executionId:id(6),template:"executor-v1",nativeHostId:id(7),nativeSessionId:"ses_passive_original"}
  const assignment={family:"assignments",key:{projectId:id(1),id:id(8)},payload:{state:"reserved",executionGeneration:0,
    intendedExecution:intended,currentIntent:{projectId:id(1),id:id(9)},workspaceId:id(10),task:key,profile:profileKey,
    manifest:{family:"input-manifests",key:manifestKey,digest:"a".repeat(64)}}}
  const frame={assignmentJSON:JSON.stringify(assignment),intentJSON:JSON.stringify({family:"native-intents",key:assignment.payload.currentIntent,
    payload:{assignment:{assignmentId:id(8),generation:0},operation:"prepare",outcome:"pending",expectedSession:intended.nativeSessionId,expectedWorkspace:id(10)}}),
    taskJSON:JSON.stringify({family:"task-revisions",key,payload:{state:"executable",base:{code:[snapshot]}}}),
    profileJSON:JSON.stringify({family:"profiles",key:profileKey,payload:{qualification:"unqualified",qualificationEvidence:[],model:{providerId:"MOCK",modelId:"no-call",variant:null},platform:"linux",permissions:[{tool:"read",action:"allow",scope:"workspace"}]}}),
    manifestJSON:JSON.stringify({family:"input-manifests",key:manifestKey})}
  let readable=true,lost=false,creates=0,sessions=0,startup:string|undefined
  const inventory:Array<{directory:string;strategy:string}>=[]
  const nativeSessions=new Map<string,any>()
  const native={project:{list:async()=>[{id:"native-project",canonical:source,vcs:"git",commands:{start:startup}}]},
    worktree:{list:async()=>inventory,create:async(input:any)=>{
      creates++;const directory=path.join(input.directory,input.name)
      git(source,"worktree","add","--detach",directory,input.branch)
      inventory.push({directory,strategy:"git"});return {directory}
    }},session:{create:async(input:any)=>{
      sessions++;const value={...input,projectID:"native-project",location:input.location,cost:0,tokens:{input:0,output:0,reasoning:0,cache:{read:0,write:0}}}
      nativeSessions.set(input.id,value)
      if(lost){lost=false;throw Error("MOCK lost native create acknowledgement")}
      return value
    },get:async({sessionID}:{sessionID:string})=>{const value=nativeSessions.get(sessionID);if(!value)throw {_tag:"SessionNotFoundError",sessionID,message:"MOCK missing receiver"};return value},
    context:async()=>[],inbox:{list:async()=>[]},active:async()=>({}),prompt:async()=>{throw Error("MODEL WAKE FORBIDDEN IN PASSIVE PREPARATION")}}} as unknown as OpenCodeClient
  const connection={hostId:id(7),epoch:"b".repeat(64),originHostId:id(17),originSessionID:"ses_controller",
    originEpoch:"a".repeat(64),assignmentReady:false}
  const registry={inspect:async()=>({scope:"controller",sessionID:"ses_controller",hostId:splitHost?id(17):id(7),epoch:"a".repeat(64)}),
    preparationContext:async()=>{if(!readable)throw Error("MOCK current dispatch/read revoked");return frame}} as unknown as NativeCredentialRegistry
  const witness=new LinuxGitWitness({path:"/usr/bin/git",sha256:createHash("sha256").update(await fs.readFile("/usr/bin/git")).digest("hex")})
  const custody=new LinuxNativeCustody(path.join(root,"custody"),[source,parent])
  const config={sourceRoot:source,worktreeParent:parent,nativeProjectId:"native-project",repositoryId:id(20),controllerId:id(5),
    hostId:id(7),agents:{"executor-v1":"build","reviewer-v1":"plan"}}
  const create=(custody:LinuxNativeCustody)=>new NativePassiveWorkers(native,registry,custody,"ses_controller",
    {...config,...(splitHost?{splitHost:{originHostId:id(17),workerEpoch:connection.epoch,observe:async()=>({...connection})}}:{})},witness)
  const preparer=create(new LinuxNativeCustody(path.join(root,"custody"),[source,parent]))
  const restart=async()=>{
    const custody=new LinuxNativeCustody(path.join(root,"custody"),[source,parent]);await custody.initialize()
    return create(custody)
  }
  return {root,source,parent,frame,snapshot,witness,preparer,nativeSessions,revoke:()=>{readable=false},
    lose:()=>{lost=true},startup:(value:string)=>{startup=value},counts:()=>({creates,sessions}),
    successor:()=>{
      const a=JSON.parse(frame.assignmentJSON),i=JSON.parse(frame.intentJSON)
      a.payload.executionGeneration=1
      a.payload.intendedExecution={...a.payload.intendedExecution,executionId:id(60),nativeSessionId:"ses_passive_successor"}
      a.payload.currentIntent={projectId:id(1),id:id(61)}
      a.payload.checkpoint={family:"checkpoints",key:{projectId:id(1),id:id(62)},digest:"b".repeat(64)}
      a.payload.recovery={family:"recoveries",key:{projectId:id(1),id:id(63)},digest:"c".repeat(64)}
      i.key=a.payload.currentIntent;i.payload.assignment.generation=1;i.payload.expectedSession="ses_passive_successor"
      frame.assignmentJSON=JSON.stringify(a);frame.intentJSON=JSON.stringify(i)
    },
    restart,
    connection,legacy:()=>new NativePassiveWorkers(native,registry,custody,"ses_controller",config,witness)}
}
test("split-host passive preparation preserves the real primary origin separately from the executing host and legacy job bytes",async()=>{
  const f=await fixture(true),signal=new AbortController().signal
  f.lose();await assert.rejects(f.preparer.prepare(id(8),"0",signal))
  assert.deepEqual(f.counts(),{creates:1,sessions:1})
  await f.preparer.prepare(id(8),"0",signal)
  const proof=await f.preparer.proof(id(8),"0");assert.equal(proof?.formatVersion,2)
  const job=JSON.parse(proof!.preparationJSON),protocol=JSON.parse(proof!.protocolJSON!)
  assert.equal(job.formatVersion,1,"The historical task/native job encoding is not reinterpreted")
  assert.equal(job.epoch,"b".repeat(64));assert.equal(job.intendedExecution.nativeHostId,id(7))
  assert.equal(protocol.originHostId,id(17));assert.equal(protocol.originSessionID,"ses_controller")
  assert.equal(protocol.originEpoch,"a".repeat(64));assert.equal(protocol.workerHostId,id(7))
  assert.equal(protocol.workerEpoch,job.epoch)
  assert.equal(protocol.preparationDigest,createHash("sha256").update(proof!.preparationJSON).digest("hex"))
  await assert.rejects(f.legacy().proof(id(8),"0"),"Legacy mode cannot adopt the split-host companion")
  await f.preparer.prepare(id(8),"0",signal)
  assert.deepEqual(f.counts(),{creates:1,sessions:1},"Original unknown create is reconciled, not repeated")
})

test("split-host wrong origin/current host refuses before native effects",async()=>{
  for(const change of [{originSessionID:"ses_foreign"},{originHostId:id(7)},{epoch:"c".repeat(64)},
    {originEpoch:"c".repeat(64)},{hostId:id(19)}]){
    const f=await fixture(true);Object.assign(f.connection,change)
    await assert.rejects(f.preparer.prepare(id(8),"0",new AbortController().signal))
    assert.deepEqual(f.counts(),{creates:0,sessions:0})
  }
})

test("explicit successor preparation reuses only its exact predecessor area and reconciles a lost new receiver acknowledgement",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  const first=await f.preparer.prepare(id(8),"0",signal)
  const originals=await fs.readdir(path.join(f.root,"custody"))
  const originalBytes=await Promise.all(originals.map(async name=>[name,await fs.readFile(path.join(f.root,"custody",name))] as const))
  f.successor();f.lose()
  await assert.rejects(f.preparer.prepare(id(8),"1",signal))
  assert.deepEqual(f.counts(),{creates:1,sessions:2})
  const restored=await f.restart()
  const next=await restored.prepare(id(8),"1",signal)
  assert.equal(next.directory,first.directory);assert.equal(next.sessionID,"ses_passive_successor")
  assert.equal((await restored.proof(id(8),"1"))?.contextCount,0)
  assert.deepEqual(f.counts(),{creates:1,sessions:2})
  for(const [name,bytes]of originalBytes)assert.deepEqual(await fs.readFile(path.join(f.root,"custody",name)),bytes)
  await assert.rejects(restored.prepare(id(8),"0",signal))
  assert.deepEqual(f.counts(),{creates:1,sessions:2})
})

test("successor preparation holds missing predecessor custody, missing explicit recovery and dirty reused area without native creation",async()=>{
  const signal=new AbortController().signal
  const absent=await fixture();absent.successor()
  await assert.rejects(absent.preparer.prepare(id(8),"1",signal))
  assert.deepEqual(absent.counts(),{creates:0,sessions:0})
  for(const field of ["checkpoint","recovery"]){
    const f=await fixture();await f.preparer.prepare(id(8),"0",signal);f.successor()
    const a=JSON.parse(f.frame.assignmentJSON);a.payload[field]=null;f.frame.assignmentJSON=JSON.stringify(a)
    await assert.rejects(f.preparer.prepare(id(8),"1",signal))
    assert.deepEqual(f.counts(),{creates:1,sessions:1})
  }
  const dirty=await fixture();const original=await dirty.preparer.prepare(id(8),"0",signal);dirty.successor()
  await fs.writeFile(path.join(original.directory,"score.txt"),"unowned dirty bytes\n")
  await assert.rejects(dirty.preparer.prepare(id(8),"1",signal))
  assert.equal(await fs.readFile(path.join(original.directory,"score.txt"),"utf8"),"unowned dirty bytes\n")
  assert.deepEqual(dirty.counts(),{creates:1,sessions:1})
})

test("successor preparation cannot reuse the old execution or repeat an unknown receiver creation",async()=>{
  const signal=new AbortController().signal
  for(const field of ["executionId","nativeSessionId"]){
    const f=await fixture();await f.preparer.prepare(id(8),"0",signal)
    const old=JSON.parse(f.frame.assignmentJSON).payload.intendedExecution
    f.successor()
    const a=JSON.parse(f.frame.assignmentJSON);a.payload.intendedExecution[field]=old[field]
    f.frame.assignmentJSON=JSON.stringify(a)
    const i=JSON.parse(f.frame.intentJSON);i.payload.expectedSession=a.payload.intendedExecution.nativeSessionId
    f.frame.intentJSON=JSON.stringify(i)
    await assert.rejects(f.preparer.prepare(id(8),"1",signal))
    assert.deepEqual(f.counts(),{creates:1,sessions:1})
  }
  const unknown=await fixture();await unknown.preparer.prepare(id(8),"0",signal);unknown.successor();unknown.lose()
  await assert.rejects(unknown.preparer.prepare(id(8),"1",signal))
  unknown.nativeSessions.delete("ses_passive_successor")
  const cold=await unknown.restart()
  await assert.rejects(cold.prepare(id(8),"1",signal))
  assert.deepEqual(unknown.counts(),{creates:1,sessions:2})
})

test("original lost passive-session acknowledgement reconciles exact receiver without another create or wake",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  f.lose();await assert.rejects(f.preparer.prepare(id(8),"0",signal))
  assert.deepEqual(f.counts(),{creates:1,sessions:1})
  assert.equal(await f.preparer.proof(id(8),"0"),null)
  const prepared=await f.preparer.prepare(id(8),"0",signal)
  const witness=await f.preparer.proof(id(8),"0")
  assert.equal(witness?.contextCount,0);assert.equal(witness?.inboxCount,0)
  assert.equal(JSON.parse(JSON.stringify(witness)).contextCount,0)
  assert.equal(prepared.sessionID,"ses_passive_original")
  assert.deepEqual(f.counts(),{creates:1,sessions:1})
  const info=f.nativeSessions.get(prepared.sessionID)
  assert.equal(info.parentID,undefined);assert.deepEqual(info.permissions,receiverCreatePermissions(JSON.parse(f.frame.profileJSON).payload,"executor-v1"))
  info.title="A human title change does not select another execution"
  assert.equal((await f.preparer.prepare(id(8),"0",signal)).observation,prepared.observation)
  info.model={providerID:"MOCK",id:"different"}
  await assert.rejects(f.preparer.prepare(id(8),"0",signal))
  assert.deepEqual(f.counts(),{creates:1,sessions:1})
})

test("current authority and no-startup preflight precede native effects; existing suffixed paths are not adopted",async()=>{
  const signal=new AbortController().signal
  const revoked=await fixture();revoked.revoke()
  await assert.rejects(revoked.preparer.prepare(id(8),"0",signal));assert.deepEqual(revoked.counts(),{creates:0,sessions:0})
  const startup=await fixture();startup.startup("execute a project command")
  await assert.rejects(startup.preparer.prepare(id(8),"0",signal));assert.deepEqual(startup.counts(),{creates:0,sessions:0})
  const collision=await fixture();await fs.mkdir(path.join(collision.parent,id(10)))
  await assert.rejects(collision.preparer.prepare(id(8),"0",signal));assert.deepEqual(collision.counts(),{creates:0,sessions:0})
  const existing=await fixture();existing.nativeSessions.set("ses_passive_original",{id:"ses_passive_original",metadata:{unrelated:true}})
  await assert.rejects(existing.preparer.prepare(id(8),"0",signal));assert.deepEqual(existing.counts(),{creates:0,sessions:0})
  await assert.rejects(collision.preparer.prepare(id(8),"1",signal))
})

test("Linux witness verifies actual pinned Git/tree/content and never treats changed or extra files as the clean base",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  const prepared=await f.preparer.prepare(id(8),"0",signal)
  await f.witness.verify(prepared.directory,f.source,f.snapshot,signal)
  await fs.writeFile(path.join(prepared.directory,"score.txt"),"score=CHANGED\n")
  await assert.rejects(f.witness.verify(prepared.directory,f.source,f.snapshot,signal))
  await fs.writeFile(path.join(prepared.directory,"score.txt"),"score=0\n")
  await fs.writeFile(path.join(prepared.directory,"untracked.txt"),"not in the selected base")
  await assert.rejects(f.witness.verify(prepared.directory,f.source,f.snapshot,signal))
})

test("Linux diff observation binds exact clean worktree snapshots and rejects forged or dirty results",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  const prepared=await f.preparer.prepare(id(8),"0",signal)
  await fs.writeFile(path.join(prepared.directory,"score.txt"),"score=1\n")
  git(prepared.directory,"add","score.txt")
  git(prepared.directory,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--no-gpg-sign","-m","Synthetic worker change")
  const result:GitSnapshot={...f.snapshot,commit:{algorithm:"sha1",hex:git(prepared.directory,"rev-parse","HEAD")},
    tree:{algorithm:"sha1",hex:git(prepared.directory,"rev-parse","HEAD^{tree}")},retainedLocatorId:id(22)}
  await assert.rejects(f.witness.verifyRetainedRef(f.source,result,signal))
  const ref=`refs/writhelm/results/${result.retainedLocatorId}`
  await f.witness.pinRetainedRefOnce(f.source,result,signal)
  await f.witness.verifyRetainedRef(f.source,result,signal)
  await assert.rejects(f.witness.pinRetainedRefOnce(f.source,result,signal)) // never overwrite an existing ref
  await assert.rejects(f.witness.verifyRetainedRef(f.source,{...result,retainedLocatorId:id(23)},signal))
  await assert.rejects(f.witness.verifyRetainedRef(f.source,{...result,tree:f.snapshot.tree},signal))
  git(f.source,"update-ref",ref,f.snapshot.commit.hex,result.commit.hex)
  await assert.rejects(f.witness.verifyRetainedRef(f.source,result,signal))
  await assert.rejects(f.witness.pinRetainedRefOnce(f.source,result,signal))
  assert.equal(git(f.source,"rev-parse",ref),f.snapshot.commit.hex)
  git(f.source,"update-ref",ref,result.commit.hex,f.snapshot.commit.hex)
  const observed=await f.witness.observeDiff(prepared.directory,f.source,f.snapshot,result,signal)
  const expected=execFileSync("/usr/bin/git",["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-C",prepared.directory,
    "diff","--no-ext-diff","--no-textconv","--no-color","--binary","--full-index",f.snapshot.commit.hex,result.commit.hex,"--"],
    {env:{PATH:"/usr/bin:/bin",LC_ALL:"C",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_TERMINAL_PROMPT:"0",GIT_OPTIONAL_LOCKS:"0"}})
  assert.deepEqual(observed.bytes,expected);assert.equal(observed.sha256,createHash("sha256").update(expected).digest("hex"))
  assert.match(observed.bytes.toString("utf8"),/\+score=1/)
  const proof=await f.preparer.resultDiffProof(id(8),"0",JSON.stringify(result),signal)
  assert.equal(proof?.diffSha256,observed.sha256);assert.equal(proof?.diffByteLength,observed.byteLength)
  assert.equal(await f.preparer.resultDiffProof(id(777),"0",JSON.stringify(result),signal),null)
  assert.equal(await f.preparer.resultDiffProof(id(8),"1",JSON.stringify(result),signal),null,
    "An absent successor preparation is not a reusable predecessor proof")
  const mutated=observed.bytes;mutated.fill(0)
  assert.deepEqual(observed.bytes,expected) // callers cannot mutate the retained observation bytes
  await assert.rejects(f.witness.observeDiff(prepared.directory,f.source,f.snapshot,{...result,tree:f.snapshot.tree},signal))
  await assert.rejects(f.witness.observeDiff(prepared.directory,f.source,f.snapshot,{...result,repositoryId:id(999)},signal))
  await fs.writeFile(path.join(prepared.directory,"score.txt"),"score=uncommitted\n")
  await assert.rejects(f.witness.observeDiff(prepared.directory,f.source,f.snapshot,result,signal))
  await assert.rejects(f.preparer.resultDiffProof(id(8),"0",JSON.stringify(result),signal))
  await fs.writeFile(path.join(prepared.directory,"score.txt"),"score=1\n")
  git(f.source,"worktree","remove",prepared.directory)
  git(f.source,"gc","--prune=now")
  const reopened=new LinuxGitWitness({path:"/usr/bin/git",sha256:createHash("sha256").update(await fs.readFile("/usr/bin/git")).digest("hex")})
  await reopened.verifyRetainedRef(f.source,result,signal)
})

test("stage boundary private transport observes a fresh clean committed worktree, not a retained historical result",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  const prepared=await f.preparer.prepare(id(8),"0",signal)
  await fs.writeFile(path.join(prepared.directory,"score.txt"),"score=stage-one\n")
  git(prepared.directory,"add","score.txt")
  git(prepared.directory,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid",
    "commit","--no-gpg-sign","-m","Synthetic stage boundary")
  const snapshot:GitSnapshot={...f.snapshot,commit:{algorithm:"sha1",hex:git(prepared.directory,"rev-parse","HEAD")},
    tree:{algorithm:"sha1",hex:git(prepared.directory,"rev-parse","HEAD^{tree}")},retainedLocatorId:id(900)}
  const port=await new Promise<number>((resolve,reject)=>{
    const server=createServer();server.once("error",reject)
    server.listen(0,"127.0.0.1",()=>{
      const address=server.address()
      if(!address||typeof address==="string"){server.close();reject(Error("missing port"));return}
      server.close(error=>error?reject(error):resolve(address.port))
    })
  })
  const origin=`http://127.0.0.1:${port}`,proof=Buffer.alloc(32,9)
  const transport=await listenNativeTransport(origin,proof,{} as never,{} as never,undefined,f.preparer)
  const observe=async(change:Record<string,unknown>={},authorized=true)=>{
    const response=await fetch(origin+"/native/v1",{method:"POST",
      headers:{"Content-Type":"application/json",...(authorized?{"X-Writhelm-Native-Proof":proof.toString("base64url")}:{})},
      body:JSON.stringify({formatVersion:1,operation:"stage-boundary-proof",assignmentId:id(8),generation:"0",
        executionId:id(6),snapshot,...change})})
    return {status:response.status,body:await response.json() as any}
  }
  try{
    assert.equal((await observe({},false)).status,403)
    assert.equal((await observe()).body.result,true)
    assert.notEqual((await observe({executionId:id(901)})).body.result,true)
    assert.equal((await observe({snapshot:{...snapshot,tree:f.snapshot.tree}})).status,403)
    // A historical retained ref cannot certify today's boundary after new writes.
    await f.witness.pinRetainedRefOnce(f.source,snapshot,signal)
    const request={assignmentId:id(8),generation:"0",executionId:id(6),stageId:id(902),
      requestKey:id(903),commandFingerprint:"b".repeat(64),snapshot}
    const control=async(operation:string,payload:Record<string,unknown>)=>{
      const response=await fetch(origin+"/native/v1",{method:"POST",
        headers:{"Content-Type":"application/json","X-Writhelm-Native-Proof":proof.toString("base64url")},
        body:JSON.stringify({formatVersion:1,operation,...payload})})
      return {status:response.status,body:await response.json() as any}
    }
    const select={requestKey:request.requestKey,commandFingerprint:request.commandFingerprint}
    assert.equal((await control("stage-boundary-original",select)).body.result,null)
    const retained=await control("stage-boundary-retain",{request})
    assert.equal(retained.status,200)
    const original=retained.body.result
    assert.equal(typeof original,"string")
    assert.deepEqual(JSON.parse(original).request,request)
    assert.equal((await control("stage-boundary-retain",{request})).body.result,original)
    assert.equal((await control("stage-boundary-retain",{request:{...request,stageId:id(904)}})).status,403)
    assert.equal((await control("stage-boundary-original",{...select,commandFingerprint:"c".repeat(64)})).body.result,null)
    // The direct native port also snapshots caller-owned input before its first
    // asynchronous observation; a caller cannot retarget the retained command.
    const observeDiff=f.preparer.resultDiffProof.bind(f.preparer)
    let entered!:()=>void,release!:()=>void
    const paused=new Promise<void>(resolve=>{entered=resolve}),resume=new Promise<void>(resolve=>{release=resolve})
    f.preparer.resultDiffProof=async(...args)=>{entered();await resume;return observeDiff(...args)}
    const mutable={...request,requestKey:id(905),snapshot:{...snapshot,tree:{...snapshot.tree}}}
    const expected=JSON.parse(JSON.stringify(mutable))
    try{
      const pending=f.preparer.retainStageBoundary(mutable,signal)
      await paused
      mutable.stageId=id(906);mutable.snapshot.tree.hex="0".repeat(40)
      release()
      const captured=JSON.parse(await pending)
      assert.deepEqual(captured.request,expected)
      assert.equal(JSON.parse((await f.preparer.stageBoundaryOriginal(expected.requestKey,expected.commandFingerprint))!).request.stageId,
        expected.stageId)
    }finally{release();f.preparer.resultDiffProof=observeDiff}
    await fs.writeFile(path.join(prepared.directory,"untracked-stage.txt"),"pending work")
    assert.equal((await observe()).status,403)
    assert.equal((await control("stage-boundary-retain",{request})).status,403)
    assert.equal((await control("stage-boundary-original",select)).body.result,original)
    await fs.unlink(path.join(prepared.directory,"untracked-stage.txt"))
    await fs.writeFile(path.join(prepared.directory,"score.txt"),"dirty stage")
    assert.equal((await observe()).status,403)
    await fs.writeFile(path.join(prepared.directory,"score.txt"),"score=stage-one\n")
    assert.equal((await observe()).body.result,true)
    assert.equal(git(f.source,"rev-parse","HEAD"),f.snapshot.commit.hex)
    // A new adapter/custody instance reads history after source worktree removal.
    git(f.source,"worktree","remove",prepared.directory)
    assert.equal(await (await f.restart()).stageBoundaryOriginal(request.requestKey,request.commandFingerprint),original)
  }finally{await transport.close()}
})

test("retention records original binding, refuses collision and never repeats an unknown effect",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  const custody=new LinuxNativeCustody(path.join(f.root,"retention-custody"),[f.source,f.parent])
  await custody.initialize()
  let authorized=true,calls=0
  const gitControl={qualifySource:f.witness.qualifySource.bind(f.witness),verifyRetainedRef:f.witness.verifyRetainedRef.bind(f.witness),
    pinRetainedRefOnce:async(...args:Parameters<LinuxGitWitness["pinRetainedRefOnce"]>)=>{calls++;await f.witness.pinRetainedRefOnce(...args)}}
  const control=new NativeResultRetention(f.source,custody,gitControl,async()=>authorized,async()=>true) // explicit mocked worktree observation
  const request={assignmentId:id(8),generation:"0",executionId:id(6),snapshot:{...f.snapshot,retainedLocatorId:id(40)}}
  assert.equal(await control.proof(request,signal),null)
  await control.retain(request,signal);await control.retain(request,signal)
  assert.equal(JSON.parse((await control.proof(request,signal))!).executionId,id(6))
  assert.equal(await control.proof({...request,executionId:id(7)},signal),null)
  const port=await new Promise<number>((resolve,reject)=>{const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{
    const address=s.address();if(!address||typeof address==="string")return reject(Error("no test port"))
    s.close(error=>error?reject(error):resolve(address.port))
  })})
  const origin=`http://127.0.0.1:${port}`,secret=randomBytes(32)
  const transport=await listenNativeTransport(origin,secret,{} as never,{} as never,undefined,undefined,undefined,undefined,control)
  try {
    const body=JSON.stringify({formatVersion:1,operation:"result-retention-proof",assignmentId:request.assignmentId,
      executionGeneration:request.generation,executionId:request.executionId,snapshotJSON:JSON.stringify(request.snapshot)})
    const send=(proof:string)=>fetch(`${origin}/native/v1`,{method:"POST",headers:{"content-type":"application/json","x-writhelm-native-proof":proof},body})
    assert.equal((await send(randomBytes(32).toString("base64url"))).status,403)
    const response=await send(secret.toString("base64url"));assert.equal(response.status,200)
    assert.equal((await response.json() as {result:string}).result,await control.proof(request,signal))
  } finally {await transport.close()}
  assert.equal(calls,1)
  await assert.rejects(control.retain({...request,executionId:id(7)},signal))
  authorized=false;await assert.rejects(control.retain(request,signal));authorized=true
  const reopenedCustody=new LinuxNativeCustody(path.join(f.root,"retention-custody"),[f.source,f.parent]);await reopenedCustody.initialize()
  await new NativeResultRetention(f.source,reopenedCustody,gitControl,async()=>true,async()=>true).retain(request,signal)
  assert.equal(calls,1)
  const lost={...request,snapshot:{...request.snapshot,retainedLocatorId:id(41)}}
  const lostControl=new NativeResultRetention(f.source,reopenedCustody,{...gitControl,pinRetainedRefOnce:async(...args)=>{
    await gitControl.pinRetainedRefOnce(...args);throw Error("MOCK lost effect acknowledgement")}},async()=>true,async()=>true)
  await assert.rejects(lostControl.retain(lost,signal));assert.equal(calls,2)
  assert.equal(await lostControl.proof(lost,signal),null)
  await assert.rejects(new NativeResultRetention(f.source,reopenedCustody,gitControl,async()=>true,async()=>true).retain(lost,signal))
  assert.equal(calls,2) // an observed ref cannot manufacture a receipt
})

test("successor diff, stage originals and result retention preserve exact generation and execution without borrowing predecessor custody",async()=>{
  const f=await fixture(),signal=new AbortController().signal
  await f.preparer.prepare(id(8),"0",signal);f.successor()
  await f.preparer.prepare(id(8),"1",signal)
  const snapshot={...f.snapshot,retainedLocatorId:id(940)}
  const diff=await f.preparer.resultDiffProof(id(8),"1",JSON.stringify(snapshot),signal)
  assert.ok(diff);assert.equal(JSON.parse(diff.preparationJSON).generation,"1")
  const request={assignmentId:id(8),generation:"1",executionId:id(60),stageId:id(941),
    requestKey:id(942),commandFingerprint:"c".repeat(64),snapshot}
  const original=await f.preparer.retainStageBoundary(request,signal)
  assert.equal(await (await f.restart()).stageBoundaryOriginal(request.requestKey,request.commandFingerprint),original)
  await assert.rejects(f.preparer.retainStageBoundary({...request,generation:"0"},signal))
  await assert.rejects(f.preparer.retainStageBoundary({...request,executionId:id(6),requestKey:id(943)},signal))
  const custody=new LinuxNativeCustody(path.join(f.root,"successor-retention"),[f.source,f.parent]);await custody.initialize()
  let writes=0
  const control=new NativeResultRetention(f.source,custody,{
    qualifySource:f.witness.qualifySource.bind(f.witness),verifyRetainedRef:f.witness.verifyRetainedRef.bind(f.witness),
    pinRetainedRefOnce:async(...args)=>{writes++;await f.witness.pinRetainedRefOnce(...args)}
  },async r=>r.generation==="1"&&r.executionId===id(60),
    (r,s)=>f.preparer.resultRetentionWorktree(r.assignmentId,r.generation,r.executionId,JSON.stringify(r.snapshot),s))
  const result={assignmentId:id(8),generation:"1",executionId:id(60),snapshot}
  await control.retain(result,signal);await control.retain(result,signal)
  assert.equal(JSON.parse((await control.proof(result,signal))!).generation,"1");assert.equal(writes,1)
  assert.equal(await control.proof({...result,generation:"0"},signal),null)
  await assert.rejects(control.retain({...result,generation:"0",executionId:id(6)},signal))
  for(const generation of ["-1","01","1.5","9223372036854775808"]){
    await assert.rejects(control.retain({...result,generation},signal))
    await assert.rejects(f.preparer.resultDiffProof(id(8),generation,JSON.stringify(snapshot),signal))
  }
  assert.equal(writes,1)
})

test("Linux process loss after ref write leaves original retention unknown without a second effect",{timeout:30000},async()=>{
  const f=await fixture(),signal=new AbortController().signal
  const root=path.join(f.root,"fault-custody"),snapshot={...f.snapshot,retainedLocatorId:id(51)}
  const request={assignmentId:id(8),generation:"0",executionId:id(6),snapshot}
  const script=`
    import {LinuxNativeCustody} from ${JSON.stringify(new URL("../src/native-runtime-custody.js",import.meta.url).href)};
    import {LinuxGitWitness} from ${JSON.stringify(new URL("../src/linux-git-witness.js",import.meta.url).href)};
    import {NativeResultRetention} from ${JSON.stringify(new URL("../src/native-result-retention.js",import.meta.url).href)};
    import {readFile} from 'node:fs/promises'; import {createHash} from 'node:crypto';
    const [root,source,parent,encoded]=process.argv.slice(1),request=JSON.parse(Buffer.from(encoded,'base64url').toString());
    const custody=new LinuxNativeCustody(root,[source,parent]);await custody.initialize();
    const witness=new LinuxGitWitness({path:'/usr/bin/git',sha256:createHash('sha256').update(await readFile('/usr/bin/git')).digest('hex')});
    const git={qualifySource:witness.qualifySource.bind(witness),verifyRetainedRef:witness.verifyRetainedRef.bind(witness),
      pinRetainedRefOnce:async(...args)=>{await witness.pinRetainedRefOnce(...args);await new Promise(resolve=>process.stdout.write('PINNED\\n',resolve));process.stdin.resume();await new Promise(()=>{})}};
    await new NativeResultRetention(source,custody,git,async()=>true,async()=>true).retain(request,new AbortController().signal);
  `
  const child=spawn(process.execPath,["--input-type=module","-e",script,root,f.source,f.parent,Buffer.from(JSON.stringify(request)).toString("base64url")],
    {stdio:["pipe","pipe","pipe"]})
  const exited=once(child,"exit"),lines=once(child.stdout,"data"),timeout=new Promise<never>((_,reject)=>{
    const timer=setTimeout(()=>reject(Error("test child did not reach ref checkpoint")),15000);timer.unref()
  })
  try {
    const [data]=await Promise.race([lines,timeout]);assert.equal(String(data),"PINNED\n")
    assert.equal(child.kill("SIGKILL"),true)
    const [code,killedBy]=await exited;assert.equal(code,null);assert.equal(killedBy,"SIGKILL")
    const custody=new LinuxNativeCustody(root,[f.source,f.parent]);await custody.initialize()
    let repeated=0
    const gitControl={qualifySource:f.witness.qualifySource.bind(f.witness),verifyRetainedRef:f.witness.verifyRetainedRef.bind(f.witness),
      pinRetainedRefOnce:async(...args:Parameters<LinuxGitWitness["pinRetainedRefOnce"]>)=>{repeated++;await f.witness.pinRetainedRefOnce(...args)}}
    const recovered=new NativeResultRetention(f.source,custody,gitControl,async()=>true,async()=>true)
    assert.equal(await recovered.proof(request,signal),null)
    await assert.rejects(recovered.retain(request,signal));assert.equal(repeated,0)
    assert.equal(git(f.source,"rev-parse",`refs/writhelm/results/${snapshot.retainedLocatorId}`),snapshot.commit.hex)
  } finally {
    if(child.exitCode===null && child.signalCode===null){child.kill("SIGKILL");await exited}
  }
})
