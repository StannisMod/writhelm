// SPDX-License-Identifier: AGPL-3.0-only
// Real protected custody and launch drivers; service/native operations below are explicit doubles.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { NativeWorkerPreparation, NativeDispatchFrontier } from "../src/native-worker-preparation.js"
import { NativeInitialStart } from "../src/native-initial-start.js"
import { CanonicalDispatchActivation } from "../src/native-plan-activation.js"
import { NativeLaunchAdmission, type LaunchAdmission } from "../src/native-launch-admission.js"
import { NativeOwnerOrder, OwnerOrderHold } from "../src/native-owner-order.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { contextJSON } from "../src/native-context-codec.js"
import { exactJSON } from "../src/strict-json.js"
import type { NativeCredentialRegistry } from "../src/native-credentials.js"
import {createHash} from "node:crypto"
import {nativeTestRoot} from "./native-test-root.js"

const id=(n:number)=>`00000000-0000-0000-0000-${n.toString(16).padStart(12,"0")}`
const project=id(1),sessionID="ses_launch"
const task={projectId:project,taskId:id(4),revision:0}
const plan=contextJSON({formatVersion:1,family:"dispatch-plans",key:{projectId:project,id:id(3)},payload:{entries:[]}})
const parse=(raw:string)=>exactJSON(raw,()=>{throw Error("invalid fixture")})
const selection={task,manifest:{family:"input-manifests",key:{projectId:project,id:id(5)},digest:"a".repeat(64)},
  profile:{projectId:project,id:id(6),revision:0},resources:[{resource:{projectId:project,id:id(7)},expectedGeneration:0}],reviewSubjects:[]}
const initialSelection={assignment:{family:"assignments",key:{projectId:project,id:id(8)},generation:0},
  binding:{family:"assignment-bindings",key:{projectId:project,assignmentId:id(8),generation:0},digest:"b".repeat(64)}}
async function fixture(){
  const base=nativeTestRoot()
  const root=await fs.mkdtemp(path.join(base,"launch-order-")),work=path.join(root,"work")
  await fs.mkdir(work)
  const custody=new LinuxNativeCustody(path.join(root,"custody"),[work]);await custody.initialize()
  let effects=0,admissions=0
  const channel={scope:"controller",projectID:project,send:async()=>{effects++;throw Error("must not dispatch")}}
  const registry={sourceIdentity:async()=>({}),resolve:async()=>channel,contextChannel:async()=>channel,
    dispatchContext:async()=>({planJSON:plan,entries:[]})} as unknown as NativeCredentialRegistry
  const deny=async()=>{admissions++;throw new OwnerOrderHold("OWNER_ORDER_REQUIRED")}
  const gate:LaunchAdmission={plan:deny,task:deny,assignment:deny,preparation:deny}
  return {custody,registry,gate,work,effects:()=>effects,admissions:()=>admissions}
}
test("umbrella authorization includes its exact mandatory service-derived review without another owner decision",async()=>{
  const f=await fixture(),order=new NativeOwnerOrder(f.custody,{storeId:id(50),projectId:project,controllerId:id(2),sessionID})
  const row=contextJSON({formatVersion:1,family:"task-revisions",key:task,payload:{objective:"MOCK umbrella producer"}})
  let revoked=false,calls=0
  const registry={sourceIdentity:async()=>{calls++;if(revoked)throw Error("MOCK current source denied");return {}},
    dispatchContext:async()=>({planJSON:plan,entries:[{taskJSON:row,selectionJSON:contextJSON(selection)}]}),
    candidateReviewPreparation:async()=>{throw Error("Ancestry admission must not duplicate service readiness")}} as unknown as NativeCredentialRegistry
  const gate=new NativeLaunchAdmission(order,registry,sessionID,project,f.custody)
  const choice=await gate.propose(id(3),[],id(40))
  await order.select(choice.proposalId,choice.proposalDigest,null)
  const current=await order.current(),reviewTask={...task,taskId:id(60)}
  const manifestKey={projectId:project,id:id(65)},manifestData={task:reviewTask}
  const digest=createHash("sha256").update(contextJSON({formatVersion:1,family:"input-manifests",key:manifestKey,payload:manifestData})).digest("hex")
  const derived={...selection,task:reviewTask,manifest:{family:"input-manifests",key:manifestKey,digest},
    reviewSubjects:[{family:"results",key:{projectId:project,id:id(61)},digest:"c".repeat(64)}]}
  const basis={plan:parse(current.selection.planRefJSON),assemblyId:id(62),checkPlanId:id(63),selected:derived.reviewSubjects}
  const proposal={taskCommandJSON:contextJSON({operation:"create_task_revision",payload:{key:reviewTask,
      data:{dependencies:[{producer:task,selectedResult:derived.reviewSubjects[0]}]}}}),
    manifestCommandJSON:contextJSON({operation:"pin_input_manifest",payload:{key:manifestKey,data:manifestData}}),
    preparationId:id(64),selectionJSON:contextJSON(derived),ticketBasisJSON:contextJSON(basis)}
  await f.custody.retain("candidate-review-automatic",contextJSON([basis.assemblyId,basis.checkPlanId]),
    contextJSON({formatVersion:1,sessionID,projectId:project,...proposal}))
  const signal=new AbortController().signal
  await gate.task(reviewTask,signal);await gate.preparation(derived,signal)
  assert.ok(calls>=3);assert.equal(f.effects(),0)
  assert.equal((await order.current()).decisionDigest,current.decisionDigest,"No replacement or second owner selection")
  await assert.rejects(gate.preparation({...derived,reviewSubjects:[]},signal),OwnerOrderHold)
  await assert.rejects(gate.task({...task,taskId:id(70)},signal),OwnerOrderHold)
  revoked=true
  await assert.rejects(gate.task(reviewTask,signal))
  assert.equal(f.effects(),0,"Lost current source access cannot authorize a native effect")
})
test("direct/planned preparation and every preparation recovery hold before reservation effects",async()=>{
  const f=await fixture(),preparation=new NativeWorkerPreparation(f.registry,{} as never,f.custody,sessionID,
    {projectId:project,controllerId:id(2),hostId:id(9),worktreeParent:f.work},f.gate)
  const signal=new AbortController().signal,raw=contextJSON(selection),attempt={planRefJSON:"unused"}
  await assert.rejects(preparation.runController(raw,id(20),signal),OwnerOrderHold)
  await assert.rejects(preparation.runPlannedController(raw,id(21),attempt,signal),OwnerOrderHold)
  await f.custody.retain("preparation-driver",id(22),contextJSON({formatVersion:1,id:id(22),controllerSessionID:sessionID,
    selectionJSON:raw,reserveJSON:"{}",principalId:id(30),credentialId:id(31),delegationId:id(32),enrollmentKey:id(33),bindKey:id(34)}))
  await assert.rejects(preparation.restoreController(id(22),signal),OwnerOrderHold)
  await assert.rejects(preparation.restorePlannedController(id(22),attempt,signal),OwnerOrderHold)
  assert.equal(f.admissions(),4);assert.equal(f.effects(),0)
  assert.equal(await f.custody.read("preparation-driver",id(20)),undefined)
})
test("direct start, controller start and retained recovery hold before intent/prompt effects",async()=>{
  const f=await fixture(),start=new NativeInitialStart(f.registry,{} as never,f.custody,f.custody,sessionID,project,f.gate)
  const signal=new AbortController().signal,raw=contextJSON(initialSelection)
  await assert.rejects(start.run(raw,{sessionID,messageID:"msg_test",id:"call_test",signal} as never),OwnerOrderHold)
  await assert.rejects(start.runController(raw,id(20),signal),OwnerOrderHold)
  await f.custody.retain("initial-driver",id(21),contextJSON({formatVersion:1,id:id(21),controllerSessionID:sessionID,
    selectionJSON:raw,intentId:id(30),observeKey:id(31),requestJSON:"{}"}))
  await assert.rejects(start.restoreController(id(21),signal),OwnerOrderHold)
  assert.equal(f.admissions(),3);assert.equal(f.effects(),0)
})
test("activation/recovery and legacy frontier cannot bypass absent owner selection",async()=>{
  const f=await fixture();let created=0
  const activation=new CanonicalDispatchActivation(f.custody,project,sessionID,async()=>({planJSON:plan}),()=>{
    created++;return {start(){},wake(){},async close(){}}
  },f.gate)
  await assert.rejects(activation.activate(id(3)),OwnerOrderHold)
  await f.custody.retain("dispatch-activation",id(3),JSON.stringify({formatVersion:1,projectId:project,controllerSessionID:sessionID,planId:id(3)}))
  await activation.restore();assert.equal(created,0)
  const frontier=new NativeDispatchFrontier(f.registry,{} as never,{} as never,f.custody,sessionID,id(3),4,1000,f.gate)
  await assert.rejects((frontier as any).scan(),OwnerOrderHold)
  assert.equal(f.admissions(),3);assert.equal(f.effects(),0)
  await frontier.close();await activation.close()
})
test("owner dispatch hold stops frontier scans before the service frame and release resumes them (P72)",async()=>{
  const f=await fixture();let dispatchCalls=0
  const channel={scope:"controller",projectID:project,send:async()=>{throw Error("must not dispatch")}}
  const registry={sourceIdentity:async()=>({}),resolve:async()=>channel,contextChannel:async()=>channel,
    dispatchContext:async()=>{dispatchCalls++;return {planJSON:plan,entries:[]}}} as unknown as NativeCredentialRegistry
  const frontier=new NativeDispatchFrontier(registry,{} as never,{} as never,f.custody,sessionID,id(3),4,1000,f.gate)
  // Unheld: the scan reaches the service frame and then holds at launch admission, as before.
  await assert.rejects((frontier as any).scan(),OwnerOrderHold)
  assert.equal(dispatchCalls,1,"an unheld dispatch reaches the service frame")
  // The exact custody record the owner-order hold RPC writes: scan stops before ANY frame read.
  const key=contextJSON({sessionID}),heldBody=contextJSON({formatVersion:1,kind:"dispatch-hold-v1",sessionID,proposalId:id(40),held:true})
  await f.custody.retain("dispatch-hold",key,heldBody)
  await (frontier as any).scan()
  assert.equal(dispatchCalls,1,"a held dispatch stops the scan before any service frame read")
  // Release (the same replace discipline the RPC uses) lets the next poll proceed again.
  const releasedBody=contextJSON({formatVersion:1,kind:"dispatch-hold-v1",sessionID,proposalId:id(40),held:false})
  await f.custody.replace("dispatch-hold",key,createHash("sha256").update(heldBody).digest("hex"),releasedBody)
  await assert.rejects((frontier as any).scan(),OwnerOrderHold)
  assert.equal(dispatchCalls,2,"release lets the next scan reach the service frame again")
  // A malformed hold record never gates the scan (open degradation, never a silent full stop).
  const malformedBody=contextJSON({formatVersion:1,kind:"dispatch-hold-v1",sessionID,held:"yes"})
  await f.custody.replace("dispatch-hold",key,createHash("sha256").update(releasedBody).digest("hex"),malformedBody)
  await assert.rejects((frontier as any).scan(),OwnerOrderHold)
  assert.equal(dispatchCalls,3,"a malformed hold record never gates the scan")
  await frontier.close()
})
test("shared service-bound gate rejects changed exact plan/task after owner selection and after restore",async()=>{
  const f=await fixture(),order=new NativeOwnerOrder(f.custody,{storeId:id(50),projectId:project,controllerId:id(2),sessionID})
  let planJSON=plan
  const row=contextJSON({formatVersion:1,family:"task-revisions",key:task,payload:{objective:"exact synthetic task"}})
  const registry={sourceIdentity:async()=>({}),dispatchContext:async()=>({planJSON,entries:[{taskJSON:row}]})} as unknown as NativeCredentialRegistry
  const gate=new NativeLaunchAdmission(order,registry,sessionID,project)
  const proposal=await gate.propose(id(3),[],id(40))
  assert.equal((await order.pending())?.selected,false)
  await assert.rejects(gate.task(task,new AbortController().signal),OwnerOrderHold)
  await order.select(proposal.proposalId,proposal.proposalDigest,null)
  await gate.task(task,new AbortController().signal)
  const restored=new NativeLaunchAdmission(new NativeOwnerOrder(f.custody,{storeId:id(50),projectId:project,controllerId:id(2),sessionID}),registry,sessionID,project)
  await restored.task(task,new AbortController().signal)
  await assert.rejects(restored.task({...task,revision:1},new AbortController().signal),OwnerOrderHold)
  planJSON=contextJSON({...parse(plan),payload:{entries:[],changed:true}})
  await assert.rejects(restored.task(task,new AbortController().signal),OwnerOrderHold)
  await assert.rejects(restored.plan(planJSON),OwnerOrderHold)
})

test("own reserved claims reconcile changed resource generations without weakening fresh owner admission",async()=>{
  const f=await fixture(),order=new NativeOwnerOrder(f.custody,{storeId:id(50),projectId:project,controllerId:id(2),sessionID})
  const resource={projectId:project,resourceId:id(70)},assignmentId=id(71)
  const original={...selection,resources:[{resource,expectedGeneration:null}]}
  const current={...original,resources:[{resource,expectedGeneration:1}]}
  const planJSON=contextJSON({...parse(plan),payload:{controllerId:id(2),entries:[]}})
  let controller=id(2),state="reserved"
  const assignment={family:"assignments",key:{projectId:project,id:assignmentId},generation:0}
  const channel={scope:"controller",projectID:project,send:async(_route:string,raw:string)=>{
    const request=parse(raw)
    if(request.operation==="list_work_records")return contextJSON({kind:"read",data:{complete:true,nextCursor:null,items:[assignment]}})
    assert.equal(request.operation,"read_assignments")
    return contextJSON({kind:"read",data:{...assignment,payload:{state,task,manifest:selection.manifest,
      profile:selection.profile,reviewSubjects:[],requiredResources:[resource],intendedExecution:{controllerId:controller}}}})
  }}
  const registry={sourceIdentity:async()=>({}),contextChannel:async()=>channel,
    dispatchContext:async()=>({planJSON,entries:[{taskJSON:contextJSON({family:"task-revisions",key:task,payload:{}}),
      selectionJSON:contextJSON(current)}]})} as unknown as NativeCredentialRegistry
  const gate=new NativeLaunchAdmission(order,registry,sessionID,project),signal=new AbortController().signal
  const proposal=await gate.propose(id(3),[],id(72));await order.select(proposal.proposalId,proposal.proposalDigest,null)
  await assert.rejects(gate.preparation(original,signal),OwnerOrderHold,"Fresh preparation cannot ignore changed inputs")
  await assert.rejects(gate.preparation(original,signal,id(73)),OwnerOrderHold)
  await gate.preparation(original,signal,assignmentId)
  // Actual passive preparation uses canonical owned resource keys, not reservation predicates.
  await gate.preparation({...original,resources:[resource]},signal,assignmentId)
  await assert.rejects(gate.preparation({...original,manifest:{...original.manifest,digest:"f".repeat(64)}},signal,assignmentId),OwnerOrderHold)
  await assert.rejects(gate.preparation({...original,resources:[{resource:{...resource,resourceId:id(74)},expectedGeneration:null}]},signal,assignmentId),OwnerOrderHold)
  controller=id(75);await assert.rejects(gate.preparation(original,signal,assignmentId),OwnerOrderHold)
  controller=id(2);state="finished";await assert.rejects(gate.preparation(original,signal,assignmentId),OwnerOrderHold)
  assert.equal(f.effects(),0,"This mechanical admission performs no reservation, native creation or wake")
})

test("ordered admission reads current service launch evidence; original recovery generations are not rewritten",async()=>{
  const f=await fixture(),order=new NativeOwnerOrder(f.custody,{storeId:id(50),projectId:project,controllerId:id(2),sessionID})
  const next={...task,taskId:id(5)},assignmentKey={projectId:project,id:id(10)}
  let state="bound",intentOutcome="pending"
  const rows=[task,next].map(key=>({taskJSON:contextJSON({formatVersion:1,family:"task-revisions",key,payload:{objective:"ordered fixture"}}),
    selectionJSON:contextJSON({...selection,task:key})}))
  const channel={scope:"controller",projectID:project,send:async(_route:string,raw:string)=>{
    const request=parse(raw),family=request.subject.family
    if(request.operation==="list_work_records")return contextJSON({kind:"read",data:{snapshotId:id(90),complete:true,nextCursor:null,
      items:family==="assignments"?[{family,key:assignmentKey,generation:8}]:
        [{family:"native-intents",key:{projectId:project,id:id(11)},generation:1}]}})
    if(request.operation==="read_assignments"){
      if(request.subject.generation.value==="0")return '{"kind":"error","code":"STALE_GENERATION"}'
      assert.equal(request.subject.generation.value,"8","current authorization read, not mutation of retained command")
      return contextJSON({kind:"read",data:{family:"assignments",key:assignmentKey,payload:{task,generation:8,state,
         manifest:selection.manifest,profile:selection.profile,requiredResources:selection.resources.map(r=>r.resource),reviewSubjects:[]}}})
    }
    return contextJSON({kind:"read",data:{family:"native-intents",key:{projectId:project,id:id(11)},
      payload:{assignment:{assignmentId:id(10),generation:0},operation:"start",outcome:intentOutcome}}})
  }}
  const registry={sourceIdentity:async()=>({}),contextChannel:async()=>channel,
    dispatchContext:async()=>({planJSON:plan,entries:rows})} as unknown as NativeCredentialRegistry
  const gate=new NativeLaunchAdmission(order,registry,sessionID,project),signal=new AbortController().signal
  const proposal=await gate.propose(id(3),[{taskId:next.taskId,after:[task.taskId]}],id(80))
  await order.select(proposal.proposalId,proposal.proposalDigest,null)
  await assert.rejects(gate.task(next,signal),e=>e instanceof OwnerOrderHold&&e.code==="OWNER_ORDER_PREDECESSOR_UNKNOWN")
  state="active";await gate.task(next,signal)
  state="stopped";intentOutcome="confirmed";await gate.task(next,signal)
  await assert.rejects(gate.preparation({...selection,manifest:{...selection.manifest,digest:"f".repeat(64)}},signal),
    e=>e instanceof OwnerOrderHold&&e.code==="OWNER_ORDER_INPUTS_CHANGED")
  await gate.preparation(selection,signal)
  // A recovered original may carry generation zero while the current assignment is generation
  // eight. Admission checks its immutable task; the original service command remains untouched.
  const originalSelection=contextJSON(selection)
  rows[0]!.selectionJSON=contextJSON({...selection,resources:selection.resources.map(r=>({...r,expectedGeneration:9}))})
  await gate.assignment(assignmentKey,0,signal)
  assert.equal(contextJSON(selection),originalSelection)
  rows[0]!.selectionJSON=contextJSON({...selection,resources:[{resource:{projectId:project,id:id(999)},expectedGeneration:9}]})
  await assert.rejects(gate.assignment(assignmentKey,0,signal),
    e=>e instanceof OwnerOrderHold&&e.code==="OWNER_ORDER_INPUTS_CHANGED")
})

test("canonical dependency closure inherits the selected umbrella task without another owner choice",async()=>{
  const f=await fixture(),order=new NativeOwnerOrder(f.custody,{storeId:id(50),projectId:project,controllerId:id(2),sessionID})
  const original=contextJSON({formatVersion:1,family:"task-revisions",key:task,payload:{objective:"dependency closure"}})
  const newKey={...task,revision:1},closed=contextJSON({formatVersion:1,family:"task-revisions",key:newKey,payload:{objective:"closed"}})
  let closedJSON:string|null=null
  const registry={sourceIdentity:async()=>({}),dispatchContext:async()=>({planJSON:plan,entries:[{taskJSON:original,closedJSON}]})} as unknown as NativeCredentialRegistry
  const gate=new NativeLaunchAdmission(order,registry,sessionID,project),signal=new AbortController().signal
  const first=await gate.propose(id(3),[],id(81));await order.select(first.proposalId,first.proposalDigest,null)
  const old=(await order.current()).decisionDigest
  closedJSON=contextJSON({taskJSON:closed,selectionJSON:contextJSON({...selection,task:newKey})})
  await gate.task(newKey,signal)
  assert.equal((await order.current()).decisionDigest,old)
  await assert.rejects(gate.task(task,signal),OwnerOrderHold)
})
