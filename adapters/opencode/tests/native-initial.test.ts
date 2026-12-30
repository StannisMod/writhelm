// SPDX-License-Identifier: AGPL-3.0-only
// Actual custody + pinned hook shapes; authority/prompt/context are explicit MOCK ports.
// Opt-in isolated integration case uses real pinned native permissions and instruction storage.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createHash,randomUUID } from "node:crypto"
import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"
import type { Plugin } from "@opencode/plugin"
import type { OpenCodeClient } from "@opencode/client"
import { NativeCredentialRegistry } from "../src/native-credentials.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { NativeInitialAdapter, receiverCreatePermissions } from "../src/native-initial.js"
import { primaryPermissionRules } from "../src/primary-policy.js"
import { NativeWorkerPreparation, NativeDispatchFrontier } from "../src/native-worker-preparation.js"
import { CanonicalDispatchActivation } from "../src/native-plan-activation.js"
import { NativeRuntimeReadHold } from "../src/native-runtime-client.js"
import { NativeInitialStart } from "../src/native-initial-start.js"
import { contextJSON } from "../src/native-context-codec.js"
import { listenNativeTransport } from "../src/native-transport.js"
import { createServer } from "node:net"
import { provisionExecutionDeployment } from "../src/primary-bootstrap.js"

const id=(n:number)=>`00000000-0000-0000-0000-${n.toString(16).padStart(12,"0")}`
async function fixture(template="executor-v1",serviceRechecksAccess=false,armBeforeDispatch=false,assignedReceiver=false,nativePermissionClient?:OpenCodeClient,legacyDenyAll=false,staged=false,generation=0,nativeVersion="2.2.5",reconcileHeld?:(sessionID:string)=>Promise<void>){
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const root=await fs.mkdtemp(path.join(base,"initial-")),work=path.join(root,"work");await fs.mkdir(work)
  const hooks=new Map<string,(e:any)=>Promise<void>>(),instructions:Array<{key:string;value:string}>=[],messages:any[]=[]
  const binding={family:"assignment-bindings",key:{projectId:id(1),assignmentId:id(2),generation},digest:"a".repeat(64)}
  const envelope={formatVersion:1,kind:"initial-start",projectId:id(1),assignmentId:id(2),executionGeneration:String(generation),binding,
    intentId:id(3),correlationId:id(4),nativeHostId:id(5),nativeSessionId:nativePermissionClient?"ses_initial_"+randomUUID().replaceAll("-",""):"ses_initial_worker",messageId:"msg_initial_original",text:"Begin exact bounded task",
    metadata:{nativeIntentId:id(3),assignmentId:id(2),executionGeneration:String(generation)},delivery:"queue",resume:true}
  const raw=contextJSON(envelope),packet=contextJSON([{key:"writhelm-task",value:"EXACT pinned contract, no summary substitution"},
    {key:"writhelm-record-binding",value:contextJSON({family:"assignment-bindings",key:binding.key,payload:{intendedExecution:{template}}})},
    ...(staged?[{key:"writhelm-task-stage-fixture",value:"Exact planner-defined stage contract"}]:[])].sort((a,b)=>a.key.localeCompare(b.key)))
  const profile={formatVersion:1,family:"profiles",key:{projectId:id(1),profileId:id(6),revision:0},payload:{
    nativeProfileId:"explicit-test-native",qualificationEvidence:[],model:{providerId:"MOCK",modelId:"no-call",variant:null},
    platform:"linux",qualification:"unqualified",contextTokens:8192,outputReserveTokens:512,toolReserveTokens:512,compactionReserveTokens:512,
    compactionPolicyId:"explicit-test-foreground",requestAccountingProfileId:"test-no-call",executionAssurance:"E-COOP-1",
    effort:"bounded",route:"no-call",permissions:[{tool:"read",action:"allow",scope:"workspace"}]}}
  // Session permission invariant (v3): the receiver's FINAL set is computed here — exactly as the
  // production passive create does — and applied at session create. legacyDenyAll simulates a
  // pre-v3 session that must fail closed and never be upgraded post-start.
  const createdPermissions=receiverCreatePermissions(profile.payload,template)
  let active=false,dispatch=!assignedReceiver,pending=true,wakes=0,lost=false,suppressBoundary=false,epoch="b".repeat(64),
    permissions:any[]=legacyDenyAll?[{action:"*",resource:"*",effect:"deny"}]:structuredClone(createdPermissions),boundary:Promise<void>|undefined
  let permissionUpdates=0,policyReady=true,blockedFrame:Promise<void>|undefined,frameEntered:()=>void=()=>{}
  let losePermissionReply=false,failPermissionBefore=false,beforePermissionUpdate:(()=>Promise<void>)|undefined,nativeCost=0
  let stageJSON=contextJSON({currentStage:{id:id(70),result:"First bounded stage"},completedStageIds:[],cleanCommits:[]})
  let bindingChanged=false,receiverRevoked=false
  if(nativePermissionClient)await nativePermissionClient.session.create({id:envelope.nativeSessionId,
    location:{directory:work},model:{providerID:"MOCK",id:"no-call"},permissions,title:"no-model permission boundary fixture"})
  const event=()=>({sessionID:envelope.nativeSessionId,model:{providerID:"MOCK",id:"no-call"},system:[],options:{inherited:"must disappear"},tools:{read:{},shell:{}}})
  const hook=(domain:string)=>(name:string,callback:(e:any)=>Promise<void>)=>{hooks.set(domain+":"+name,callback);return Promise.resolve({dispose:async()=>{hooks.delete(domain+":"+name)}})}
  const ctx={app:{version:nativeVersion},session:{hook:hook("session"),instructions:{entry:{
    list:async()=>nativePermissionClient?nativePermissionClient.session.instructions.entry.list({sessionID:envelope.nativeSessionId}):instructions,
    put:async({key,value}:any)=>{
      if(nativePermissionClient)await nativePermissionClient.session.instructions.entry.put({sessionID:envelope.nativeSessionId,key,value})
      instructions.push({key,value})
    }}},
    update:async(i:any)=>{
      permissionUpdates++
      await beforePermissionUpdate?.()
      if(failPermissionBefore)throw Error("MOCK permission outcome unknown before visible update")
      if(nativePermissionClient)await nativePermissionClient.session.update({sessionID:envelope.nativeSessionId,permissions:i.permissions})
      permissions=i.permissions
      if(losePermissionReply)throw Error("MOCK lost original permission-update acknowledgement")
    },prompt:async(i:any)=>{
      await hooks.get("session:prompt")!({sessionID:i.sessionID,messageID:i.id,prompt:{text:i.text},metadata:i.metadata,delivery:i.delivery})
      wakes++;messages.push({id:i.id,type:"user",text:i.text,metadata:i.metadata,time:{created:1}})
      if(!suppressBoundary)boundary=hooks.get("session:context")!(event())
      if(lost)throw Error("MOCK lost original prompt ack")
      return {id:i.id,type:"user",sessionID:i.sessionID,payload:{text:i.text,metadata:i.metadata},delivery:i.delivery}
    }},tool:{hook:hook("tool")}} as unknown as Plugin.Context
  let nativeVariant:string|undefined
  let nativeReadEdge:{remaining:number;run:()=>void}|undefined
  const native={session:{get:async()=>{
    const observed=nativePermissionClient?await nativePermissionClient.session.get({sessionID:envelope.nativeSessionId}):
      {id:envelope.nativeSessionId,location:{directory:work},model:{providerID:"MOCK",id:"no-call",...(nativeVariant===undefined?{}:{variant:nativeVariant})},permissions,cost:nativeCost}
    if(nativeReadEdge&&--nativeReadEdge.remaining===0){const edge=nativeReadEdge;nativeReadEdge=undefined;await edge.run()}
    return observed
  },
    context:async()=>messages,inbox:{list:async()=>[]}}} as unknown as OpenCodeClient
  const retainedScope=()=>({scope:"assignment",assignmentId:id(2),executionGeneration:String(generation),bindingJSON:contextJSON(binding),workRoot:work,epoch})
  let admissionAdapter!:NativeInitialAdapter
  const registry={inspect:async()=>{if(receiverRevoked)throw Error("MOCK receiver credential revoked");return retainedScope()},scopeForPrivateProof:retainedScope,boundRecord:retainedScope,retainedBinding:async()=>retainedScope,stageContext:async()=>({formatVersion:1,stageJSON}),
     initialContext:async(reader:string)=>{
        if(bindingChanged)throw Error("MOCK current canonical binding changed")
       if(assignedReceiver)assert.equal(reader,envelope.nativeSessionId,"The receiver reads with its actual assignment scope, not a local controller")
       if(blockedFrame){frameEntered();await blockedFrame}
       if(serviceRechecksAccess&&active)await admissionAdapter.admission(contextJSON({subject:{assignmentId:id(2),
         executionGeneration:String(generation),bindingJSON:contextJSON(binding)},sessionID:envelope.nativeSessionId,
         profileJSON:contextJSON(profile),purpose:"access",epoch:"b".repeat(64)}))
      return {envelopeJSON:raw,envelopeDigest:createHash("sha256").update(raw).digest("hex"),packetJSON:packet,profileJSON:contextJSON(profile),
        assignmentJSON:contextJSON({payload:{intendedExecution:{template},state:active?"active":"bound",
          currentIntent:pending?{projectId:id(1),id:id(3)}:null,binding}}),
        intentJSON:contextJSON({key:{projectId:id(1),id:id(3)},payload:{operation:"start",
          outcome:active?"confirmed":pending?"pending":"unknown",assignment:{assignmentId:id(2),generation}}}),active,dispatch}
    }} as unknown as NativeCredentialRegistry
  const custody=new LinuxNativeCustody(path.join(root,"private"),[work]);await custody.initialize()
  let retainEdge:{kind:string;run:()=>void}|undefined
  const retain=custody.retain.bind(custody)
  custody.retain=async(kind,key,value)=>{
    const result=await retain(kind,key,value)
    if(retainEdge?.kind===kind){const edge=retainEdge;retainEdge=undefined;edge.run()}
    return result
  }
  const deployment=new LinuxNativeCustody(path.join(root,"bootstrap"),[work])
  await provisionExecutionDeployment({root,projectId:id(1),forbiddenAreas:[work],profileRecordJSON:contextJSON(profile),
    executionJSON:contextJSON({formatVersion:1,profileKeyJSON:contextJSON(profile.key),model:{providerID:"MOCK",id:"no-call"},
      baseURL:null,routeID:"no-call",effortOptionKey:"effort",nativeOptions:{effort:"bounded",maxTokens:64}}),
    contextPolicyJSON:contextJSON({formatVersion:1,profileKeyJSON:contextJSON(profile.key),policyId:profile.payload.compactionPolicyId,
      nativeProfileId:profile.payload.nativeProfileId,auto:true,background:false,keepTokens:2048,bufferTokens:1024})})
  await deployment.initialize()
  const checkPolicy=async()=>{if(!policyReady)throw Error("MOCK effective context policy changed")}
  let cooperative=false,cooperativeReads=0,expireCooperative=false
  const create=()=>new NativeInitialAdapter(ctx,native,registry,custody,deployment,assignedReceiver?envelope.nativeSessionId:"ses_controller",()=>false,undefined,checkPolicy,
    async(sessionID,bindingJSON)=>sessionID===envelope.nativeSessionId&&bindingJSON===contextJSON(binding)&&
      cooperative&&(!expireCooperative||++cooperativeReads===1),undefined,undefined,reconcileHeld,armBeforeDispatch,assignedReceiver)
  const adapter=create();admissionAdapter=adapter;await adapter.register()
  return {adapter,hooks,envelope,root,event,admission:(purpose:string)=>contextJSON({subject:{assignmentId:id(2),executionGeneration:String(generation),bindingJSON:contextJSON(binding)},
      sessionID:envelope.nativeSessionId,profileJSON:contextJSON(profile),purpose,epoch:"b".repeat(64)}),
    subject:{assignmentId:id(2),executionGeneration:String(generation),bindingJSON:contextJSON(binding)},
    advanceStage:()=>{stageJSON=contextJSON({currentStage:{id:id(71),result:"Next bounded stage"},completedStageIds:[id(70)],cleanCommits:[]})},
    restart:create,useAdmission:(current:NativeInitialAdapter)=>{admissionAdapter=current},
    changeEpoch:()=>{epoch="c".repeat(64)},revokePolicy:()=>{policyReady=false},nativeVariant:(value:string)=>{nativeVariant=value},
    restrict:()=>{permissions=[...permissions,{action:"read",resource:"private.txt",effect:"deny"}]},denyAll:()=>{permissions=[{action:"*",resource:"*",effect:"deny"}]},
    permissionUpdates:()=>permissionUpdates,nativeCost:(value:number)=>{nativeCost=value},
    losePermissionReply:()=>{losePermissionReply=true},failPermissionBefore:()=>{failPermissionBefore=true},
    beforePermissionUpdate:(callback:()=>Promise<void>)=>{beforePermissionUpdate=callback},
    afterNativeRead:(remaining:number,run:()=>void)=>{nativeReadEdge={remaining,run}},
    afterRetain:(kind:string,run:()=>void)=>{retainEdge={kind,run}},
    changeBinding:()=>{bindingChanged=true},originalBinding:()=>{bindingChanged=false},
    revokeReceiver:()=>{receiverRevoked=true},
    blockFrame:()=>{
      let release!:()=>void
      blockedFrame=new Promise<void>(resolve=>{release=resolve})
      const entered=new Promise<void>(resolve=>{frameEntered=resolve})
      return {entered,release}
    },
    cooperative:(expire=false)=>{cooperative=true;expireCooperative=expire;cooperativeReads=0},
    controllerDispatch:()=>dispatch,
    active:()=>{active=true;dispatch=false;pending=false},revoke:()=>{active=false;dispatch=false;pending=false},lose:()=>{lost=true},noBoundary:()=>{suppressBoundary=true},wakes:()=>wakes,boundary:()=>boundary,permissions:()=>permissions,
    createdPermissions:()=>structuredClone(createdPermissions)}
}

test("private split receiver observes its own canonical initial intent without a manager bit and holds inference until ACTIVE",async()=>{
  const f=await fixture("executor-v1",true,true,true)
  try{
    assert.equal(f.controllerDispatch(),false)
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    assert.equal(f.wakes(),1);assert.equal(f.permissionUpdates(),0)
    assert.ok((await f.adapter.witness(id(3)))?.heldJSON)
    await assert.rejects(f.adapter.admitTool(f.envelope.nativeSessionId))
    await assert.rejects(f.adapter.admitModel({sessionID:f.envelope.nativeSessionId,kind:"primary",
      model:{providerID:"MOCK",id:"no-call"}} as never))
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    await f.adapter.admitTool(f.envelope.nativeSessionId)
    assert.equal(f.controllerDispatch(),false,"No worker manager/dispatch privilege was introduced")
    assert.equal(f.wakes(),1)
  }finally{await f.adapter.close()}
})
test("split receiver with no current exact pending start cannot arm permissions or issue an original prompt",async()=>{
  const f=await fixture("executor-v1",false,true,true)
  try{
    f.revoke();await assert.rejects(f.adapter.deliver(f.subject,id(3)))
    assert.equal(f.wakes(),0);assert.equal(f.permissionUpdates(),0)
    assert.equal(await f.adapter.witness(id(3)),null)
  }finally{await f.adapter.close()}
})

test("phase admission observes deployment identity and applied restrictions without a model call or campaign",async()=>{
  const f=await fixture("reviewer-v1")
  try{
    const raw=f.admission("start")
    const unregistered=f.restart()
    await assert.rejects(unregistered.admission(raw));await unregistered.close()
    assert.equal((await f.adapter.admission(raw)).requestDigest,createHash("sha256").update(raw).digest("hex"))
    assert.equal(f.wakes(),0);assert.equal(f.permissionUpdates(),0)
    await assert.rejects(f.adapter.admission(f.admission("resume")))
    f.nativeVariant("wrong");await assert.rejects(f.adapter.admission(raw));f.nativeVariant("default")
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    assert.ok(await f.adapter.admission(f.admission("access")))
    assert.ok(await f.adapter.admission(f.admission("retention")))
    f.restrict();await assert.rejects(f.adapter.admission(f.admission("access")))
    f.denyAll();await assert.rejects(f.adapter.admission(f.admission("access")),
      "An owner deny-all after the original release is a restriction, not a first activation")
    f.changeEpoch();await assert.rejects(f.adapter.admission(raw))
    assert.equal(f.wakes(),1)
  }finally{await f.adapter.close()}
})

test("retained original release intent cannot block its own current-access guard; confirmed owner denial still holds",async()=>{
  const f=await fixture("executor-v1",true)
  try{
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active()
    await f.adapter.release(f.envelope.nativeSessionId)
    await f.boundary()
    assert.equal(f.permissionUpdates(),0)
    await f.adapter.release(f.envelope.nativeSessionId)
    assert.equal(f.permissionUpdates(),0,"Exact confirmed recovery repeats no native effect")
    f.denyAll()
    await assert.rejects(f.adapter.admission(f.admission("access")))
    await assert.rejects(f.adapter.release(f.envelope.nativeSessionId))
    assert.equal(f.permissionUpdates(),0,"An owner restriction cannot be overwritten after confirmed release")
  }finally{await f.adapter.close()}
})

test("v2 computes/arms the exact native target before the one prompt but opens execution only after ACTIVE",async()=>{
  const f=await fixture("executor-v1",true,true)
  try{
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    assert.equal(f.permissionUpdates(),0,"The create-time set is verified before normal prompt dispatch; no write occurs")
    assert.equal(f.wakes(),1)
    await assert.rejects(f.adapter.admitTool(f.envelope.nativeSessionId))
    await assert.rejects(f.adapter.admitModel({sessionID:f.envelope.nativeSessionId,kind:"generate"} as never))
    const proof=await f.adapter.witness(id(3))
    assert.equal(proof?.formatVersion,2)
    assert.equal(proof?.armingJSON,proof?.armingConfirmedJSON)
    assert.ok(proof?.heldJSON)
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    await f.adapter.admitTool(f.envelope.nativeSessionId)
    await f.adapter.release(f.envelope.nativeSessionId)
    assert.equal(f.permissionUpdates(),0,"ACTIVE only opens the gate; it never reapplies permissions")
    assert.equal(f.wakes(),1)
    f.denyAll();await assert.rejects(f.adapter.release(f.envelope.nativeSessionId))
    assert.equal(f.permissionUpdates(),0,"Owner restrictions remain untouched")
  }finally{await f.adapter.close()}
})

test("v3 arming-custody interruption recovers verification without another prompt or any permission write",async()=>{
  const f=await fixture("executor-v1",false,true)
  let restarted:NativeInitialAdapter|undefined
  try{
    f.afterRetain("initial-arming",()=>{throw Error("MOCK controller interruption after durable arming record")})
    await assert.rejects(f.adapter.deliver(f.subject,id(3)))
    assert.equal(f.permissionUpdates(),0);assert.equal(f.wakes(),0)
    await f.adapter.close()
    restarted=f.restart();await restarted.register()
    await restarted.deliver(f.subject,id(3))
    assert.equal(f.permissionUpdates(),0,"Recovery verifies the create-time set; it never writes permissions")
    assert.equal(f.wakes(),1,"The original prompt is dispatched exactly once across the interruption")
    await restarted.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active();await restarted.release(f.envelope.nativeSessionId)
    assert.equal(f.permissionUpdates(),0)
  }finally{void f.boundary()?.catch(()=>{});await f.adapter.close();await restarted?.close()}
})
test("a legacy deny-all receiver is never upgraded post-start and stays held fail-closed",async()=>{
  const f=await fixture("executor-v1",false,true,true,undefined,true)
  try{
    await assert.rejects(f.adapter.deliver(f.subject,id(3)))
    assert.equal(f.permissionUpdates(),0,"A pre-v3 receiver is never permission-upgraded post-start")
    assert.equal(f.wakes(),0)
    assert.deepEqual(f.permissions(),[{action:"*",resource:"*",effect:"deny"}])
    // Read-only pristine admission still accepts the legacy shape without granting execution.
    assert.ok(await f.adapter.admission(f.admission("start")))
    await assert.rejects(f.adapter.admitTool(f.envelope.nativeSessionId))
  }finally{await f.adapter.close()}
})

test("MOCK same-binding resume admission needs the original start and a cooperative witness that remains current",async()=>{
  const f=await fixture()
  try{
    f.cooperative()
    await assert.rejects(f.adapter.admission(f.admission("resume")),"Pause alone cannot replace the original start witness")
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    assert.ok(await f.adapter.admission(f.admission("resume")))
    f.cooperative(true)
    await assert.rejects(f.adapter.admission(f.admission("resume")),"Witness loss during reads must hold")
    assert.equal(f.wakes(),1,"Read-only resume admission must never wake")
  }finally{await f.adapter.close()}
})
test("private phase-admission transport binds exact request and refuses missing peer proof without a wake",async()=>{
  const f=await fixture()
  const socket=createServer()
  await new Promise<void>(resolve=>socket.listen(0,"127.0.0.1",resolve))
  const port=(socket.address() as {port:number}).port
  await new Promise<void>(resolve=>socket.close(()=>resolve()))
  const origin=`http://127.0.0.1:${port}`,proof=Buffer.alloc(32,31)
  const transport=await listenNativeTransport(origin,proof,{} as never,{} as never,undefined,undefined,f.adapter)
  try{
    const requestJSON=f.admission("start")
    const call=(credential:string)=>fetch(origin+"/native/v1",{method:"POST",headers:{"Content-Type":"application/json","X-Writhelm-Native-Proof":credential},
      body:JSON.stringify({formatVersion:1,operation:"execution-admission",requestJSON})})
    const response=await call(proof.toString("base64url"));assert.equal(response.status,200)
    const body=await response.json() as any
    assert.equal(body.result.requestDigest,createHash("sha256").update(requestJSON).digest("hex"))
    assert.notEqual((await call(Buffer.alloc(32,32).toString("base64url"))).status,200)
    assert.equal(f.wakes(),0);assert.equal(f.permissionUpdates(),0)
  }finally{await transport.close();await f.adapter.close()}
})

test("pinned native default variant matches an omitted profile variant but arbitrary variants refuse before prompt",async()=>{
  const f=await fixture()
  try{
    f.nativeVariant("default");await f.adapter.prepare(f.subject,id(3))
    f.nativeVariant("unexpected-variant");await assert.rejects(f.adapter.prepare(f.subject,id(3)))
    assert.equal(f.wakes(),0)
  }finally{await f.adapter.close()}
})

test("reviewer execute.before rejects cached mutation/plugin/code-mode tools independently of context filtering",async()=>{
  const f=await fixture("reviewer-v1")
  try{
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    const execute=f.hooks.get("tool:execute.before")!
    for(const tool of ["edit","write","patch","shell","execute","subagent","codemode","plugin_write","permission_update"])
      await assert.rejects(execute({sessionID:f.envelope.nativeSessionId,tool}))
    for(const tool of ["read","writhelm_work_read","writhelm_work_command"])
      await execute({sessionID:f.envelope.nativeSessionId,tool})
    f.revoke();await assert.rejects(execute({sessionID:f.envelope.nativeSessionId,tool:"read"}))
    assert.equal(f.wakes(),1)
  }finally{await f.adapter.close()}
})

test("initial NORMAL prompt is dispatched once; held scoped context without sessionID is required before ACTIVE release",async()=>{
  const f=await fixture()
  try{
    f.lose();await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    assert.equal(f.wakes(),1)
    const witness=await f.adapter.witness(id(3));assert.ok(witness?.heldJSON)
    await assert.rejects(f.adapter.release(f.envelope.nativeSessionId))
    await assert.rejects(f.adapter.admitTool(f.envelope.nativeSessionId))
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    await f.adapter.admitTool(f.envelope.nativeSessionId)
    assert.ok(f.permissions().some(r=>r.action==="external_directory"&&r.effect==="deny"))
    // Restoring already ACTIVE must not invoke the original prompt again.
    await f.adapter.prepare(f.subject,id(3));await f.adapter.release(f.envelope.nativeSessionId)
    assert.equal(f.wakes(),1)
    f.revoke();await assert.rejects(f.adapter.admitTool(f.envelope.nativeSessionId))
  }finally{await f.adapter.close()}
})

test("unexpected first input, unbound tool and mismatched route cannot pass initial admission",async()=>{
  const f=await fixture()
  try{
    await f.adapter.prepare(f.subject,id(3))
    await assert.rejects(f.hooks.get("session:prompt")!({sessionID:f.envelope.nativeSessionId,messageID:"msg_unrelated",prompt:{text:"code without the contract"},metadata:{},delivery:"queue"}))
    await assert.rejects(f.adapter.admitTool("ses_unknown"))
    await f.adapter.deliver(f.subject,id(3));await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    await assert.rejects(f.adapter.admitModel({sessionID:f.envelope.nativeSessionId,kind:"primary",model:{providerID:"MOCK",id:"no-call"},headers:{},baseURL:"https://different.example"} as never))
  }finally{await f.adapter.close()}
})

test("initial inbox/ack alone cannot manufacture a held-boundary witness or release; retry never wakes again",async()=>{
  const f=await fixture()
  try{
    f.noBoundary();await f.adapter.deliver(f.subject,id(3))
    assert.equal((await f.adapter.witness(id(3)))?.heldJSON,null)
    await f.adapter.deliver(f.subject,id(3));assert.equal(f.wakes(),1)
    f.active();await assert.rejects(f.adapter.release(f.envelope.nativeSessionId))
    await assert.rejects(f.adapter.admitTool(f.envelope.nativeSessionId))
  }finally{await f.adapter.close()}
})

test("same-incarnation initial recovery restores current ACTIVE admission without another normal prompt",async()=>{
  const f=await fixture(),restarted=f.restart()
  try{
    await f.adapter.deliver(f.subject,id(3));await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary();await f.adapter.close()
    await restarted.register()
    const recovered=await restarted.restore()
    assert.deepEqual(recovered,[{sessionID:f.envelope.nativeSessionId,intentId:id(3),phase:"active-admission-restored"}])
    await restarted.admitTool(f.envelope.nativeSessionId)
    assert.equal(f.wakes(),1)
    f.revoke();await assert.rejects(restarted.admitTool(f.envelope.nativeSessionId))
  }finally{await f.adapter.close();await restarted.close()}
})

test("startup recovery cannot promote ack-only, pending or another incarnation into initial ACTIVE admission",async()=>{
  for(const mode of ["ack-only","pending","new-incarnation"]){
    const f=await fixture(),restarted=f.restart()
    try{
      if(mode!=="new-incarnation")f.noBoundary()
      await f.adapter.deliver(f.subject,id(3))
      if(mode!=="pending")f.active()
      if(mode==="new-incarnation"){
        await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
        await f.adapter.release(f.envelope.nativeSessionId);await f.boundary();f.changeEpoch()
      }
      await f.adapter.close();await restarted.register()
      assert.equal((await restarted.restore())[0]?.phase,"initial-held",mode)
      await assert.rejects(restarted.admitTool(f.envelope.nativeSessionId))
      assert.equal(f.wakes(),1)
    }finally{await f.adapter.close();await restarted.close()}
  }
})

test("ACTIVE reconciliation never overwrites an observed owner restriction or repeats a permission write",async()=>{
  for(const mode of ["extra-deny","deny-all"]){
    const f=await fixture(),restarted=f.restart()
    try{
      await f.adapter.deliver(f.subject,id(3));await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
      f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
      assert.equal(f.permissionUpdates(),0)
      await f.adapter.release(f.envelope.nativeSessionId);assert.equal(f.permissionUpdates(),0)
      if(mode==="extra-deny")f.restrict();else f.denyAll()
      const ownerPermissions=structuredClone(f.permissions())
      await assert.rejects(f.adapter.release(f.envelope.nativeSessionId));await assert.rejects(f.adapter.admitTool(f.envelope.nativeSessionId))
      await f.adapter.close();await restarted.register()
      assert.equal((await restarted.restore())[0]!.phase,"initial-held")
      await assert.rejects(restarted.admitTool(f.envelope.nativeSessionId))
      assert.deepEqual(f.permissions(),ownerPermissions);assert.equal(f.permissionUpdates(),0)
    }finally{await f.adapter.close();await restarted.close()}
  }
})
test("split receiver recovery restores only current original ACTIVE admission and preserves revocation/owner denial",async()=>{
  for(const mode of ["active","revoked","owner-deny"]){
    const f=await fixture("executor-v1",true,true,true),restarted=f.restart()
    try{
      await f.adapter.deliver(f.subject,id(3))
      await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
      f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
      const writes=f.permissionUpdates(),wakes=f.wakes()
      if(mode==="revoked")f.revoke()
      if(mode==="owner-deny")f.denyAll()
      const permissions=structuredClone(f.permissions())
      await f.adapter.close();await restarted.register()
      f.useAdmission(restarted)
      const phases=await restarted.restore()
      assert.equal(phases.length,1)
      assert.equal(phases[0]!.sessionID,f.envelope.nativeSessionId)
      assert.equal(phases[0]!.phase,mode==="active"?"active-admission-restored":"initial-held")
      if(mode==="active")await restarted.admitTool(f.envelope.nativeSessionId)
      else await assert.rejects(restarted.admitTool(f.envelope.nativeSessionId))
      assert.deepEqual(f.permissions(),permissions)
      assert.equal(f.permissionUpdates(),writes,"Recovery must not overwrite restrictions or repeat permission effects")
      assert.equal(f.wakes(),wakes,"Recovery must not dispatch the original prompt again")
    }finally{await f.adapter.close();await restarted.close()}
  }
})

test("a changed receiver permission set fails closed with no write and never retries",async()=>{
  const f=await fixture()
  try{
    await f.adapter.deliver(f.subject,id(3));await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active()
    f.denyAll() // an owner restriction after the original dispatch
    const restricted=structuredClone(f.permissions())
    await assert.rejects(f.adapter.release(f.envelope.nativeSessionId))
    await assert.rejects(f.adapter.admitTool(f.envelope.nativeSessionId))
    await assert.rejects(f.adapter.release(f.envelope.nativeSessionId))
    assert.equal(f.permissionUpdates(),0,"A mismatched set is never repaired or overwritten")
    assert.deepEqual(f.permissions(),restricted)
    assert.equal(f.wakes(),1)
  }finally{void f.boundary()?.catch(()=>{});await f.adapter.close()}
})
test("native owner policy narrowing after final read must not be overwritten by arming",
  {skip:process.env.WRITHELM_TEST_POLICY_NARROWING!=="1"},async()=>{
    const file=process.env.WRITHELM_NATIVE_PERMISSION_REGISTRATION;assert.ok(file)
    const endpoint=await Service.discover({file,version:"2.2.5"});assert.ok(endpoint)
    const client=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
    const f=await fixture("executor-v1",false,true,true,client)
    const narrowed=[{action:"*",resource:"*",effect:"deny" as const},
      {action:"read",resource:"private.txt",effect:"deny" as const}]
    let hit=false,error:unknown
    try{
      // Session permission invariant (v3): the receiver is CREATED with its intended set and the
      // adapter performs NO post-start permission write at all. An owner narrowing injected after
      // the final pre-effect native read must persist through every adapter action. The final
      // read itself is legitimately blind to a narrowing landing inside it (the approved
      // boundary), so the already-verified dispatch may proceed — contained by the narrowed set
      // itself, the registered admission hooks and the isolated workRoot. Every LATER adapter
      // action that re-verifies must fail closed on the narrowed set, never re-widen or admit.
      f.afterRetain("initial-arming",()=>f.afterNativeRead(1,async()=>{
        await client.session.update({sessionID:f.envelope.nativeSessionId,permissions:narrowed})
        assert.deepEqual((await client.session.get({sessionID:f.envelope.nativeSessionId})).permissions,narrowed)
        hit=true
      }))
      try{await f.adapter.deliver(f.subject,id(3))}catch(caught){error=caught}
      const actual=(await client.session.get({sessionID:f.envelope.nativeSessionId})).permissions
      const report={sessionID:f.envelope.nativeSessionId,boundary:"v3-after-final-arming-read-no-adaptor-write",
        ownerNarrowingPositivelyObserved:hit,narrowed,actual,adapterPermissionUpdates:f.permissionUpdates(),
        fixtureWakes:f.wakes(),adapterThrew:error!==undefined,modelCalls:0}
      const output=process.env.WRITHELM_NATIVE_PERMISSION_EVIDENCE;assert.ok(output)
      await fs.writeFile(output,JSON.stringify(report,null,2))
      assert.equal(hit,true)
      assert.deepEqual(actual,narrowed,"Arming must never overwrite a native owner deny")
      assert.equal(f.permissionUpdates(),0,"No post-start permission write may occur at all")
      await assert.rejects(f.adapter.admission(f.admission("access")),
        "A later admission must fail closed on the owner-narrowed set")
    }finally{void f.boundary()?.catch(()=>{});await f.adapter.close()}
  })
test("revocation during the final native permission read cannot write a stale original release",async()=>{
  const f=await fixture()
  try{
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active()
    // release(): first native read captures original deny-all, second is the final pre-write read.
    f.afterNativeRead(2,()=>f.revoke())
    await assert.rejects(f.adapter.release(f.envelope.nativeSessionId))
    assert.equal(f.permissionUpdates(),0,"No permission effect may follow the observed revocation")
    assert.deepEqual(f.permissions(),f.createdPermissions())
    await assert.rejects(f.adapter.admitTool(f.envelope.nativeSessionId))
  }finally{void f.boundary()?.catch(()=>{});await f.adapter.close()}
})
test("native owner policy narrowing after final read must not be overwritten by legacy release",
  {skip:process.env.WRITHELM_TEST_POLICY_NARROWING!=="1"},async()=>{
    const file=process.env.WRITHELM_NATIVE_PERMISSION_REGISTRATION;assert.ok(file)
    const endpoint=await Service.discover({file,version:"2.2.5"});assert.ok(endpoint)
    const client=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
    const f=await fixture("executor-v1",false,false,false,client)
    const narrowed=[{action:"*",resource:"*",effect:"deny" as const},
      {action:"read",resource:"private.txt",effect:"deny" as const}]
    let hit=false,error:unknown
    try{
      await f.adapter.deliver(f.subject,id(3))
      await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
      f.active()
      f.afterNativeRead(2,async()=>{
        await client.session.update({sessionID:f.envelope.nativeSessionId,permissions:narrowed})
        assert.deepEqual((await client.session.get({sessionID:f.envelope.nativeSessionId})).permissions,narrowed)
        hit=true
      })
      try{await f.adapter.release(f.envelope.nativeSessionId)}catch(caught){error=caught}
      const actual=(await client.session.get({sessionID:f.envelope.nativeSessionId})).permissions
      const output=process.env.WRITHELM_NATIVE_PERMISSION_EVIDENCE;assert.ok(output)
      await fs.writeFile(output+".legacy-release.json",JSON.stringify({
        sessionID:f.envelope.nativeSessionId,boundary:"v3-after-final-legacy-release-read-no-adaptor-write",
        ownerNarrowingPositivelyObserved:hit,narrowed,actual,adapterPermissionUpdates:f.permissionUpdates(),
        fixtureWakes:f.wakes(),adapterThrew:error!==undefined,modelCalls:0},null,2))
      assert.equal(hit,true)
      assert.deepEqual(actual,narrowed,"Legacy release must never overwrite a native owner deny")
      assert.equal(f.permissionUpdates(),0,"No post-start permission write may occur at all")
      // The final release read is legitimately blind to a narrowing landing inside it (the
      // approved boundary): the verified release opens the gate without any permission write.
      // A later admission that re-verifies must fail closed on the narrowed set, never re-widen.
      await assert.rejects(f.adapter.admission(f.admission("access")),
        "A later admission must fail closed on the owner-narrowed set")
    }finally{void f.boundary()?.catch(()=>{});await f.adapter.close()}
  })
test("revocation during the final arming read cannot configure permissions or dispatch a prompt",async()=>{
  const f=await fixture("executor-v1",false,true,true)
  try{
    f.afterRetain("initial-arming",()=>f.afterNativeRead(1,()=>f.revoke()))
    await assert.rejects(f.adapter.deliver(f.subject,id(3)))
    assert.equal(f.permissionUpdates(),0)
    assert.equal(f.wakes(),0)
    assert.deepEqual(f.permissions(),f.createdPermissions())
  }finally{await f.adapter.close()}
})
test("split ACTIVE restore rechecks revocation at gate-record custody and safely resumes the original session",async()=>{
  const f=await fixture("executor-v1",false,true,true)
  let restored:NativeInitialAdapter|undefined
  try{
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    const permissions=structuredClone(f.permissions()),writes=f.permissionUpdates(),wakes=f.wakes()
    await f.adapter.close()
    restored=f.restart();await restored.register()
    f.afterRetain("initial-armed-gate-open",()=>f.revoke())
    const held=await restored.restore()
    assert.equal(held[0]!.phase,"initial-held")
    await assert.rejects(restored.admitTool(f.envelope.nativeSessionId))
    assert.equal(f.permissionUpdates(),writes);assert.equal(f.wakes(),wakes)
    // No claim release, new ID, permission rewrite or owner nudge supplies the resumption.
    f.active()
    const resumed=await restored.restore()
    assert.equal(resumed[0]!.sessionID,f.envelope.nativeSessionId)
    assert.equal(resumed[0]!.intentId,id(3))
    assert.equal(resumed[0]!.phase,"active-admission-restored")
    await restored.admitTool(f.envelope.nativeSessionId)
    assert.deepEqual(f.permissions(),permissions)
    assert.equal(f.permissionUpdates(),writes);assert.equal(f.wakes(),wakes)
  }finally{await f.adapter.close();await restored?.close()}
})
test("interrupted split gate publication reopens twice with original intent and no repeated native effects",async()=>{
  const f=await fixture("executor-v1",false,true,true)
  const opened:NativeInitialAdapter[]=[]
  try{
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    const writes=f.permissionUpdates(),wakes=f.wakes()
    const original=await f.adapter.witness(id(3))
    await f.adapter.close()
    const interrupted=f.restart();opened.push(interrupted);await interrupted.register()
    f.afterRetain("initial-armed-gate-open",()=>{throw Error("MOCK controller interruption after durable gate record")})
    assert.equal((await interrupted.restore())[0]!.phase,"initial-held")
    await assert.rejects(interrupted.admitTool(f.envelope.nativeSessionId))
    await interrupted.close()
    for(let i=0;i<2;i++){
      const recovered=f.restart();opened.push(recovered);await recovered.register()
      const phases=await recovered.restore()
      assert.deepEqual(phases,[{sessionID:f.envelope.nativeSessionId,intentId:id(3),phase:"active-admission-restored"}])
      assert.deepEqual(await recovered.witness(id(3)),original)
      await recovered.admitTool(f.envelope.nativeSessionId)
      assert.equal(f.permissionUpdates(),writes);assert.equal(f.wakes(),wakes)
      await recovered.close()
    }
  }finally{await f.adapter.close();for(const adapter of opened)await adapter.close()}
})
test("a receiver-credential refusal cannot leave a previously open ACTIVE gate usable",async()=>{
  const f=await fixture()
  try{
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    await f.adapter.admitTool(f.envelope.nativeSessionId)
    const writes=f.permissionUpdates(),wakes=f.wakes()
    f.revokeReceiver()
    assert.equal((await f.adapter.restore())[0]!.phase,"initial-held")
    await assert.rejects(f.adapter.admitTool(f.envelope.nativeSessionId))
    assert.equal(f.permissionUpdates(),writes);assert.equal(f.wakes(),wakes)
  }finally{await f.adapter.close()}
})
test("REAL pinned-native permission/restoration boundary rejects revoke and binding races, then resumes original ACTIVE subjects",
  {skip:!process.env.WRITHELM_NATIVE_PERMISSION_REGISTRATION},async()=>{
  const file=process.env.WRITHELM_NATIVE_PERMISSION_REGISTRATION!
  const endpoint=await Service.discover({file,version:"2.2.5"})
  assert.ok(endpoint,"Use only the explicitly started isolated native service; never ensure/start a user service")
  const client=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
  assert.equal((await client.server.info()).version,"2.2.5")
  const reports:any[]=[]
  for(const mode of ["release-revoke","arming-binding","restore-revoke","restore-binding"]){
    const arming=mode!=="release-revoke",receiver=arming
    const f=await fixture("executor-v1",false,arming,receiver,client)
    let restored:NativeInitialAdapter|undefined
    const permissions=async()=>(await client.session.get({sessionID:f.envelope.nativeSessionId})).permissions
    try{
      if(mode==="arming-binding"){
        f.afterRetain("initial-arming",()=>f.afterNativeRead(1,()=>f.changeBinding()))
        await assert.rejects(f.adapter.deliver(f.subject,id(3)))
        assert.equal(f.permissionUpdates(),0);assert.equal(f.wakes(),0)
        assert.deepEqual(await permissions(),f.createdPermissions())
      }else{
        await f.adapter.deliver(f.subject,id(3))
        await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
        f.active()
        if(mode==="release-revoke"){
          f.afterNativeRead(2,()=>f.revoke())
          await assert.rejects(f.adapter.release(f.envelope.nativeSessionId))
          assert.equal(f.permissionUpdates(),0)
          assert.deepEqual(await permissions(),f.createdPermissions())
        }else{
          await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
          const before=await permissions(),updates=f.permissionUpdates(),wakes=f.wakes()
          const witness=await f.adapter.witness(id(3))
          await f.adapter.close();restored=f.restart();await restored.register()
          f.afterRetain("initial-armed-gate-open",()=>mode==="restore-revoke"?f.revoke():f.changeBinding())
          assert.equal((await restored.restore())[0]!.phase,"initial-held")
          await assert.rejects(restored.admitTool(f.envelope.nativeSessionId))
          assert.deepEqual(await permissions(),before)
          f.originalBinding();f.active()
          for(let reopen=0;reopen<2;reopen++){
            const phases:ReadonlyArray<{sessionID:string;intentId:string;phase:string}>=await restored.restore()
            assert.deepEqual(phases,[{sessionID:f.envelope.nativeSessionId,intentId:id(3),phase:"active-admission-restored"}])
            await restored.admitTool(f.envelope.nativeSessionId)
            assert.deepEqual(await restored.witness(id(3)),witness)
          }
          assert.deepEqual(await permissions(),before)
          assert.equal(f.permissionUpdates(),updates);assert.equal(f.wakes(),wakes)
        }
      }
      assert.equal((await client.session.context({sessionID:f.envelope.nativeSessionId})).length,0,
        "No model/prompt was dispatched to native; prompt/context and canonical authority are explicit fixture ports")
      reports.push({mode,sessionID:f.envelope.nativeSessionId,assignmentId:f.subject.assignmentId,
        executionGeneration:f.subject.executionGeneration,intentId:id(3),permissions:await permissions(),
        permissionUpdates:f.permissionUpdates(),nativeModelMessages:0,
        originalActiveResumed:mode.startsWith("restore-"),authority:"controlled-fixture-not-canonical-service",
        promptAndContext:"fixture-only",nativePermissionsAndInstructions:"real-pinned-2.2.5"})
    }finally{void f.boundary()?.catch(()=>{});await f.adapter.close();await restored?.close()}
  }
  const out=process.env.WRITHELM_NATIVE_PERMISSION_EVIDENCE
  assert.ok(out);await fs.writeFile(out,JSON.stringify(reports,null,2)+"\n")
})

test("closing initial admission invalidates an in-flight tool check even if its old service reply is ACTIVE",async()=>{
  const f=await fixture()
  try{
    await f.adapter.deliver(f.subject,id(3));await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active();await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    const held=f.blockFrame(),admission=f.adapter.admitTool(f.envelope.nativeSessionId)
    await held.entered;await f.adapter.close();held.release()
    await assert.rejects(admission)
  }finally{await f.adapter.close()}
})

test("concurrent initial releases can reconcile but cannot post two native permission updates",async()=>{
  const f=await fixture()
  try{
    await f.adapter.deliver(f.subject,id(3));await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active()
    const results=await Promise.allSettled([f.adapter.release(f.envelope.nativeSessionId),f.adapter.release(f.envelope.nativeSessionId)])
    assert.ok(results.some(result=>result.status==="fulfilled"));await f.boundary()
    assert.equal(f.permissionUpdates(),0);assert.equal(f.wakes(),1)
  }finally{await f.adapter.close()}
})

test("closing during initial current-authority read cannot send the original prompt or open permissions",async()=>{
  const f=await fixture()
  try{
    const held=f.blockFrame(),delivery=f.adapter.deliver(f.subject,id(3))
    await held.entered;await f.adapter.close();held.release()
    await assert.rejects(delivery)
    assert.equal(f.wakes(),0);assert.equal(f.permissionUpdates(),0)
  }finally{await f.adapter.close()}
})

test("effective-policy loss blocks both the initial prompt and an already ACTIVE model boundary",async()=>{
  const fresh=await fixture()
  try{
    fresh.revokePolicy();await assert.rejects(fresh.adapter.deliver(fresh.subject,id(3)))
    assert.equal(fresh.wakes(),0);assert.equal(fresh.permissionUpdates(),0)
  }finally{await fresh.adapter.close()}
  const active=await fixture()
  try{
    await active.adapter.deliver(active.subject,id(3));await active.adapter.awaitBoundary(active.envelope.nativeSessionId,new AbortController().signal)
    active.active();await active.adapter.release(active.envelope.nativeSessionId);await active.boundary()
    active.revokePolicy()
    await assert.rejects(active.adapter.admitModel({sessionID:active.envelope.nativeSessionId,kind:"primary",model:{providerID:"MOCK",id:"no-call"},headers:{}} as never))
    assert.equal(active.wakes(),1)
  }finally{await active.adapter.close()}
})
const projectId="11111111-1111-4111-8111-111111111111"
const driverId="22222222-2222-4222-8222-222222222222"
const signal=new AbortController().signal

test("split preparation cannot mislabel its primary origin or reach effects before exact origin validation",async()=>{
  const projectId=id(801),primaryHost=id(802),workerHost=id(803)
  let inspected:any={scope:"controller",sessionID:"ses_foreign",hostId:primaryHost}
  let writes=0,remoteReads=0,bindings=0
  const registry={resolve:async()=>({scope:"controller",projectID:projectId}),sourceIdentity:async()=>{},
    inspect:async()=>inspected}
  const custody={read:async()=>undefined,retain:async()=>{writes++;return true}}
  const host={originHostId:primaryHost,preparationContext:async()=>{remoteReads++;throw Error("MOCK forbidden remote read")},
    bind:async()=>{bindings++}}
  const config={projectId,controllerId:id(804),hostId:workerHost,worktreeParent:"/MOCK-unused"}
  const make=(selected=host)=>new NativeWorkerPreparation(registry as never,{} as never,custody as never,
    "ses_origin",config,{preparation:async()=>{}} as never,selected as never)
  assert.throws(()=>make({...host,originHostId:workerHost}))
  assert.throws(()=>new NativeWorkerPreparation(registry as never,{} as never,custody as never,
    "ses_origin",config,undefined,host as never),"Split preparation cannot omit the current owner/admission gate")
  for(inspected of [{scope:"controller",sessionID:"ses_foreign",hostId:primaryHost},
    {scope:"controller",sessionID:"ses_origin",hostId:workerHost},
    {scope:"assignment",sessionID:"ses_origin",hostId:primaryHost}]){
    await assert.rejects(make().run("{}",{sessionID:"ses_origin",messageID:"msg_original",id:"call_original",
      signal:new AbortController().signal} as never))
  }
  assert.equal(writes,0);assert.equal(remoteReads,0);assert.equal(bindings,0)
})
test("controller preparation retains original reservation and rejects assignment channel",async()=>{
  const records=new Map<string,string>(),sent:string[]=[]
  const custody={initialize:async()=>{},read:async(n:string,k:string)=>records.get(n+k),retain:async(n:string,k:string,v:string)=>{records.set(n+k,v)}}
  let scope="controller",lose=true,authorized=true
  const channel={scope,projectID:projectId,send:async(_route:string,raw:string)=>{sent.push(raw);if(lose)throw Error("MOCK response lost");return JSON.stringify({kind:"settled",outcome:{kind:"held"}})}}
  let retryRaw=""
  const registry={contextChannel:async()=>({...channel,scope}),sourceIdentity:async()=>{if(!authorized)throw Error("MOCK authority revoked")},
    reservationRetryEligibility:async(_session:string,raw:string)=>{retryRaw=raw;return "definitive-refusal"}}
  const driver=new NativeWorkerPreparation(registry as never,{} as never,custody as never,"ses_controller",{projectId,controllerId:driverId,hostId:driverId,worktreeParent:"/unused"})
  const selection=JSON.stringify({task:{projectId,taskId:driverId},manifest:{family:"input-manifests",key:{projectId}},profile:{projectId},resources:[{}],reviewSubjects:[]})
  await assert.rejects(driver.runController(selection,driverId,signal))
  lose=false
  const restored=new NativeWorkerPreparation(registry as never,{} as never,custody as never,"ses_controller",{projectId,controllerId:driverId,hostId:driverId,worktreeParent:"/unused"})
  assert.equal((await restored.restoreController(driverId,signal)).phase,"reservation-held")
  assert.equal(sent.length,4);assert.ok(sent.every(raw=>raw===sent[0]))
  assert.equal(await restored.retryEligibilityController(driverId,signal),"definitive-refusal")
  assert.equal(retryRaw,sent[0]);assert.equal(sent.length,4)
  await assert.rejects(restored.retryEligibilityController("33333333-3333-4333-8333-333333333333",signal))
  await assert.rejects(driver.runController(selection.replace('"resources":[{}]','"resources":[{},{}]'),driverId,signal))
  authorized=false
  await assert.rejects(driver.runController(selection,driverId,signal))
  authorized=true
  scope="assignment"
  await assert.rejects(driver.runController(selection,driverId,signal))
  await assert.rejects(restored.restoreController(driverId,signal))
  await assert.rejects(restored.retryEligibilityController(driverId,signal))
  scope="controller"
  await assert.rejects(restored.restoreController("33333333-3333-4333-8333-333333333333",signal))
  assert.equal(sent.length,4)
})

test("controller start rejects assignment channel before any operation",async()=>{
  let identityCalls=0
  const registry={contextChannel:async()=>({scope:"assignment",projectID:projectId}),sourceIdentity:async()=>{identityCalls++}}
  const driver=new NativeInitialStart(registry as never,{} as never,{} as never,{} as never,"ses_controller",projectId)
  await assert.rejects(driver.runController("{}",driverId,signal))
  assert.equal(identityCalls,0)
})

test("planned controller binds original reservation before reserve and restores identical binding",async()=>{
  const records=new Map<string,string>(),bindingRequests:string[]=[],reservations:string[]=[]
  const custody={initialize:async()=>{},read:async(n:string,k:string)=>records.get(n+k),retain:async(n:string,k:string,v:string)=>{
    const old=records.get(n+k);if(old!==undefined&&old!==v)throw Error("conflict");records.set(n+k,v)
  }}
  let settled=false,scope="controller"
  const work={scope,projectID:projectId,send:async(_route:string,raw:string)=>{reservations.push(raw);return JSON.stringify({kind:"settled",outcome:{kind:"held"}})}}
  const bind={scope,projectID:projectId,send:async(_route:string,raw:string)=>{
    bindingRequests.push(raw);if(!settled)return JSON.stringify({kind:"error",code:"PUBLICATION_UNKNOWN"})
    const cmd=JSON.parse(raw);return JSON.stringify({kind:"settled",identity:{projectId,operation:cmd.operation,requestKey:cmd.requestKey},
      outcome:{kind:"success",result:{key:{projectId,id:driverId}}}})
  }}
  const registry={contextChannel:async()=>({...work,scope}),dispatchAttemptChannel:async()=>({...bind,scope}),sourceIdentity:async()=>{}}
  const config={projectId,controllerId:driverId,hostId:driverId,worktreeParent:"/unused"}
  const driver=new NativeWorkerPreparation(registry as never,{} as never,custody as never,"ses_controller",config)
  const selection=JSON.stringify({task:{projectId,taskId:driverId},manifest:{family:"input-manifests",key:{projectId}},profile:{projectId},resources:[{}],reviewSubjects:[]})
  const attempt={planRefJSON:JSON.stringify({family:"dispatch-plans",key:{projectId,id:driverId},digest:"a".repeat(64)})}
  assert.equal((await driver.runPlannedController(selection,driverId,attempt,signal)).phase,"attempt-binding-held")
  assert.equal(reservations.length,0);assert.equal(bindingRequests.length,3)
  settled=true
  const restored=new NativeWorkerPreparation(registry as never,{} as never,custody as never,"ses_controller",config)
  assert.equal((await restored.restorePlannedController(driverId,attempt,signal)).phase,"reservation-held")
  assert.ok(bindingRequests.every(raw=>raw===bindingRequests[0]));assert.equal(reservations.length,1)
  assert.deepEqual(JSON.parse(bindingRequests[0]!).payload.reservation,JSON.parse(reservations[0]!))
  await assert.rejects(restored.restorePlannedController(driverId,{planRefJSON:attempt.planRefJSON.replace("a".repeat(64),"b".repeat(64))},signal))
  assert.equal(bindingRequests.length,4);assert.equal(reservations.length,1)
  scope="assignment";await assert.rejects(restored.restorePlannedController(driverId,attempt,signal))
})

test("MOCK frontier overlaps ready work and starts a newly ready task without a batch barrier",async()=>{
  const ids=["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","cccccccc-cccc-4ccc-8ccc-cccccccccccc"]
  const prep=["11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222","33333333-3333-4333-8333-333333333333"]
  const start=["44444444-4444-4444-8444-444444444444","55555555-5555-4555-8555-555555555555","66666666-6666-4666-8666-666666666666"]
  const gates=prep.map(()=>{let resolve!:(v:any)=>void;const promise=new Promise<any>(r=>{resolve=r});return {promise,resolve}})
  const started:string[]=[];let two!:()=>void,third!:()=>void,startedB!:()=>void
  const overlap=new Promise<void>(r=>{two=r}),newlyReady=new Promise<void>(r=>{third=r}),startedSecond=new Promise<void>(r=>{startedB=r})
  let readyThird=false,basis=1
  const plan={key:{projectId,id:driverId},payload:{entries:prep.map((preparationId,i)=>({preparationId,startId:start[i]}))}}
  const registry={dispatchContext:async()=>({basis:{revision:basis},planJSON:JSON.stringify(plan),attemptsJSON:[],
    activeAssignments:readyThird?[JSON.stringify({key:{id:ids[1]},payload:{task:{taskId:ids[1]}}})]:[],
    entries:ids.map((taskId,i)=>({preparationId:prep[i],startId:start[i],selectionJSON:JSON.stringify({task:{taskId}}),
      taskJSON:JSON.stringify({key:{taskId},payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:i===2?[{selectedResult:readyThird?{id:"exact"}:null}]:[]}})}))})}
  const preparation={runPlannedController:async(_selection:string,id:string)=>{
    started.push(id);if(started.length===2)two();if(id===prep[2])third()
    return gates[prep.indexOf(id)]!.promise
  },restorePlannedController:async()=>{throw Error("unexpected restore")}}
  const initial={runController:async()=>{startedB();return {phase:"active"}},restoreController:async()=>{throw Error("unexpected restore")}}
  const custody={read:async()=>undefined}
  const frontier=new NativeDispatchFrontier(registry as never,preparation as never,initial as never,custody as never,"ses_controller",driverId,3,60000)
  frontier.start();await overlap
  assert.deepEqual(new Set(started),new Set(prep.slice(0,2)))
  gates[1]!.resolve({phase:"binding-confirmed",state:"bound",currentIntent:null,assignmentSelector:{},binding:{}})
  await startedSecond;readyThird=true;basis=2;frontier.wake();await newlyReady
  assert.equal(started.filter(id=>id===prep[0]).length,1)
  assert.equal(started.filter(id=>id===prep[2]).length,1)
  gates[0]!.resolve({phase:"reservation-held"});gates[2]!.resolve({phase:"reservation-held"})
  await frontier.close()
})

test("MOCK frontier retries retained attempt after lost reply at unchanged head",async()=>{
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const taskId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  const plan={key:{projectId,id:driverId},payload:{entries:[{preparationId:prep,startId:start}]}}
  const frame={basis:{revision:1},planJSON:JSON.stringify(plan),attemptsJSON:[],activeAssignments:[],entries:[{
    preparationId:prep,startId:start,selectionJSON:JSON.stringify({task:{taskId}}),
    taskJSON:JSON.stringify({key:{taskId},payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[]}})}]}
  let retained=false,created=0,restored=0,done!:()=>void
  const recovered=new Promise<void>(r=>{done=r})
  const preparation={runPlannedController:async()=>{created++;retained=true;throw Error("lost response")},
    restorePlannedController:async()=>{restored++;done();return {phase:"reservation-held"}}}
  const frontier=new NativeDispatchFrontier({dispatchContext:async()=>frame} as never,preparation as never,{} as never,
    {read:async()=>retained?"retained":undefined} as never,"ses_controller",driverId,1,250)
  frontier.start()
  try {
    await Promise.race([recovered,new Promise<never>((_,reject)=>setTimeout(()=>reject(Error("recovery timeout")),2000))])
    assert.equal(created,1);assert.equal(restored,1)
  } finally {await frontier.close()}
})

test("MOCK frontier holds unknown outcome and retains one successor after definitive refusal",async()=>{
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const taskId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",reservation={operation:"reserve_assignment",payload:{assignmentId:driverId}}
  const plan={key:{projectId,id:driverId},payload:{entries:[{preparationId:prep,startId:start}]}}
  const tip={key:{projectId,id:prep},payload:{preparationId:prep,reservation}}
  const frame={basis:{revision:1},planJSON:JSON.stringify(plan),attemptsJSON:[JSON.stringify(tip)],activeAssignments:[],entries:[{
    preparationId:prep,startId:start,selectionJSON:JSON.stringify({task:{taskId}}),
    taskJSON:JSON.stringify({key:{taskId},payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[]}})}]}
  const records=new Map<string,string>([["preparation-driver"+prep,JSON.stringify({reserveJSON:JSON.stringify(reservation)})]])
  let eligibility="hold",checks=0,firstCheck!:()=>void,success!:()=>void
  const checked=new Promise<void>(r=>{firstCheck=r}),created=new Promise<void>(r=>{success=r})
  const launched:string[]=[]
  const preparation={restorePlannedController:async()=>({phase:"reservation-held"}),
    retryEligibilityController:async()=>{checks++;if(checks===1)firstCheck();return eligibility},
    runPlannedController:async(_selection:string,id:string,binding:any)=>{launched.push(id);assert.equal(binding.rootPreparationId,prep);success();return {phase:"reservation-held"}}}
  const custody={read:async(n:string,k:string)=>records.get(n+k),retain:async(n:string,k:string,v:string)=>{records.set(n+k,v)}}
  const frontier=new NativeDispatchFrontier({dispatchContext:async()=>frame} as never,preparation as never,{} as never,custody as never,
    "ses_controller",driverId,1,250)
  frontier.start()
  try {
    await checked;assert.equal(launched.length,0);assert.equal(records.has("dispatch-successor"+prep),false)
    eligibility="definitive-refusal"
    await Promise.race([created,new Promise<never>((_,reject)=>setTimeout(()=>reject(Error("successor timeout")),2000))])
    const saved=JSON.parse(records.get("dispatch-successor"+prep)!)
    assert.equal(launched[0],saved.preparationId);assert.notEqual(saved.startId,saved.preparationId)
  } finally {await frontier.close()}
})

test("MOCK frontier restart retains successor identity after unknown publication",async()=>{
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const taskId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",reservation={operation:"reserve_assignment",payload:{assignmentId:driverId}}
  const plan={key:{projectId,id:driverId},payload:{entries:[{preparationId:prep,startId:start}]}}
  const tip={key:{projectId,id:prep},payload:{preparationId:prep,reservation}}
  const frame={basis:{revision:1},planJSON:JSON.stringify(plan),attemptsJSON:[JSON.stringify(tip)],activeAssignments:[],entries:[{
    preparationId:prep,startId:start,selectionJSON:JSON.stringify({task:{taskId}}),
    taskJSON:JSON.stringify({key:{taskId},payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[]}})}]}
  const records=new Map<string,string>([["preparation-driver"+prep,JSON.stringify({reserveJSON:JSON.stringify(reservation)})]])
  const custody={read:async(n:string,k:string)=>records.get(n+k),retain:async(n:string,k:string,v:string)=>{
    const old=records.get(n+k);if(old!==undefined&&old!==v)throw Error("conflicting original");records.set(n+k,v)
  }}
  let first!:()=>void,second!:()=>void
  const unknown=new Promise<void>(r=>{first=r}),recovered=new Promise<void>(r=>{second=r}),ids:string[]=[]
  const preparation={retryEligibilityController:async()=>"definitive-refusal",
    restorePlannedController:async(id:string)=>{if(id===prep)return {phase:"reservation-held"};ids.push(id);second();return {phase:"attempt-binding-held"}},
    runPlannedController:async(_selection:string,id:string)=>{ids.push(id);records.set("preparation-driver"+id,"retained");first();throw Error("publication response lost")}}
  const make=()=>new NativeDispatchFrontier({dispatchContext:async()=>frame} as never,preparation as never,{} as never,custody as never,
    "ses_controller",driverId,1,250)
  const initial=make();initial.start();await unknown;await initial.close()
  const resumed=make();resumed.start()
  try {
    await Promise.race([recovered,new Promise<never>((_,reject)=>setTimeout(()=>reject(Error("restart timeout")),2000))])
    assert.equal(ids.length,2);assert.equal(ids[0],ids[1])
    assert.equal(ids[0],JSON.parse(records.get("dispatch-successor"+prep)!).preparationId)
  } finally {await resumed.close()}
})

test("MOCK frontier requests automatic closure and starts only the closed dependent",async()=>{
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const task={projectId,taskId:driverId,revision:0},next={...task,revision:1}
  const records=new Map<string,string>(),operations:string[]=[]
  let closed=false,staleClosure:string|undefined,started!:()=>void
  const done=new Promise<void>(r=>{started=r})
  const planJSON=JSON.stringify({key:{projectId,id:driverId},payload:{entries:[{preparationId:prep,startId:start,futureDependencies:[{}]}]}})
  const frame=()=>({basis:{algorithm:"sha1",hex:"a".repeat(40)},planJSON,attemptsJSON:[],activeAssignments:[],entries:[{
    preparationId:prep,startId:start,futureReady:true,claimsAvailable:true,selectionJSON:JSON.stringify({task}),
    taskJSON:JSON.stringify({key:task,payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[{selectedResult:null}]}}),
    closedJSON:closed?JSON.stringify({materializationJSON:"{}",closureJSON:"{}",manifestJSON:"{}",selectionJSON:JSON.stringify({task:next}),
      taskJSON:JSON.stringify({key:next,payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[{selectedResult:{id:driverId}}]}})}):null}]})
  const channel={scope:"controller",projectID:projectId,send:async(_route:string,raw:string)=>{
    const cmd=JSON.parse(raw);operations.push(cmd.operation)
    if(cmd.operation==="close_dispatch_inputs"){
      if(staleClosure===undefined){
        staleClosure=cmd.requestKey
        return JSON.stringify({kind:"settled",identity:{operation:cmd.operation,projectId,requestKey:cmd.requestKey},
          outcome:{kind:"rejected",domain:"work",code:"STALE_GENERATION"}})
      }
      assert.notEqual(cmd.requestKey,staleClosure)
      assert.deepEqual(cmd.payload.assessment.reference,cmd.payload.materialization)
      assert.equal(cmd.payload.expectedHead.hex,"a".repeat(40));closed=true
    }
    return JSON.stringify({kind:"settled",identity:{operation:cmd.operation,projectId,requestKey:cmd.requestKey},
      outcome:{kind:"success",result:{key:{projectId,id:cmd.requestKey},digest:"b".repeat(64)}}})
  }}
  const preparation={runPlannedController:async(raw:string)=>{
    assert.equal(closed,true);assert.deepEqual(JSON.parse(raw).task,next)
    return {phase:"binding-confirmed",state:"bound",currentIntent:null,assignmentSelector:{},binding:{}}
  }}
  const frontier=new NativeDispatchFrontier({dispatchContext:async()=>frame(),dispatchMaterializationChannel:async()=>channel} as never,
    preparation as never,{runController:async()=>{started();return {phase:"active"}}} as never,
    {read:async(n:string,k:string)=>records.get(n+k),retain:async(n:string,k:string,v:string)=>{records.set(n+k,v)}} as never,
    "ses_controller",driverId,1,250)
  frontier.start()
  try {
    await Promise.race([done,new Promise<never>((_,reject)=>setTimeout(()=>reject(Error("dependent start timeout")),3000))])
    assert.deepEqual(operations,["materialize_dispatch_dependency","close_dispatch_inputs","materialize_dispatch_dependency","close_dispatch_inputs"])
    assert.ok(records.has("dispatch-closure"+prep))
  } finally {await frontier.close()}
})

test("MOCK frontier holds occupied claim and resumes only after it becomes free",async()=>{
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const taskId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",reservation={operation:"reserve_assignment",payload:{assignmentId:driverId}}
  const plan={key:{projectId,id:driverId},payload:{entries:[{preparationId:prep,startId:start}]}}
  const tip={key:{projectId,id:prep},payload:{preparationId:prep,reservation}}
  let free=false,basis=0,checks=0,launched=0,done!:()=>void
  const resumed=new Promise<void>(r=>{done=r})
  const registry={dispatchContext:async()=>({basis:{revision:basis},planJSON:JSON.stringify(plan),attemptsJSON:[JSON.stringify(tip)],activeAssignments:[],entries:[{
    preparationId:prep,startId:start,claimsAvailable:free,selectionJSON:JSON.stringify({task:{taskId}}),
    taskJSON:JSON.stringify({key:{taskId},payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[]}})}]})}
  const records=new Map<string,string>([["preparation-driver"+prep,JSON.stringify({reserveJSON:JSON.stringify(reservation)})]])
  const preparation={restorePlannedController:async()=>({phase:"reservation-held"}),retryEligibilityController:async()=>{checks++;return "definitive-refusal"},
    runPlannedController:async()=>{launched++;done();return {phase:"reservation-held"}}}
  const custody={read:async(n:string,k:string)=>records.get(n+k),retain:async(n:string,k:string,v:string)=>{records.set(n+k,v)}}
  const frontier=new NativeDispatchFrontier(registry as never,preparation as never,{} as never,custody as never,"ses_controller",driverId,1,250)
  frontier.start()
  try {
    await new Promise(resolve=>setTimeout(resolve,600))
    assert.equal(checks,0);assert.equal(launched,0);assert.equal(records.has("dispatch-successor"+prep),false)
    free=true;basis++;frontier.wake()
    await Promise.race([resumed,new Promise<never>((_,reject)=>setTimeout(()=>reject(Error("free claim did not resume")),2000))])
    assert.equal(checks,1);assert.equal(launched,1)
  } finally {await frontier.close()}
})

test("MOCK frontier retains materialization command and never reserves an unchecked manifest",async()=>{
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const taskId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",task={projectId,taskId,revision:0}
  const plan={key:{projectId,id:driverId},payload:{entries:[{preparationId:prep,startId:start,futureDependencies:[{}]}]}}
  let ready=false,done!:()=>void,first!:()=>void,sends=0
  const checked=new Promise<void>(r=>{first=r}),published=new Promise<void>(r=>{done=r})
  const records=new Map<string,string>(),requests:string[]=[]
  const frame=()=>({basis:{revision:1},planJSON:JSON.stringify(plan),attemptsJSON:[],activeAssignments:[],entries:[{
    preparationId:prep,startId:start,futureReady:ready,selectionJSON:JSON.stringify({task}),
    taskJSON:JSON.stringify({key:task,payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[{selectedResult:null}]}})}]})
  const channel={scope:"controller",projectID:projectId,send:async(_route:string,raw:string)=>{
    requests.push(raw);sends++;if(sends<=3){if(sends===3)first();throw Error("MOCK lost publication reply")}
    const cmd=JSON.parse(raw);done();return JSON.stringify({kind:"settled",identity:{operation:cmd.operation,projectId,requestKey:cmd.requestKey},
      outcome:{kind:"success",result:{key:{projectId,id:cmd.requestKey}}}})
  }}
  const registry={dispatchContext:async()=>frame(),dispatchMaterializationChannel:async()=>channel}
  const custody={read:async(n:string,k:string)=>records.get(n+k),retain:async(n:string,k:string,v:string)=>{records.set(n+k,v)}}
  const preparation={runPlannedController:async()=>{throw Error("unchecked manifest was reserved")}}
  const make=()=>new NativeDispatchFrontier(registry as never,preparation as never,{} as never,custody as never,"ses_controller",driverId,1,250)
  const initial=make();initial.start()
  await new Promise(resolve=>setTimeout(resolve,300));assert.equal(sends,0)
  ready=true;initial.wake()
  await Promise.race([checked,new Promise<never>((_,reject)=>setTimeout(()=>reject(Error("materialization timeout")),5000))])
  await initial.close()
  assert.equal(records.has("dispatch-materialization"+prep),true)
  ready=false // Reconcile the original even if a later head is no longer uniquely ready.
  const restored=make();restored.start()
  try {
    await Promise.race([published,new Promise<never>((_,reject)=>setTimeout(()=>reject(Error("recovery timeout")),2000))])
    assert.ok(requests.every(raw=>raw===requests[0]));assert.equal(requests.length,4)
  } finally {await restored.close()}
})

test("MOCK frontier dispatches the exact closed dependent successor",async()=>{
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const taskId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",oldTask={projectId,taskId,revision:0},nextTask={...oldTask,revision:1}
  const oldSelection={task:oldTask},nextSelection={task:nextTask,manifest:{id:"closed"}}
  const plan={key:{projectId,id:driverId},payload:{entries:[{preparationId:prep,startId:start,futureDependencies:[{}]}]}}
  const closedJSON=JSON.stringify({materializationJSON:"{}",closureJSON:"{}",taskJSON:JSON.stringify({key:nextTask,
    payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[{selectedResult:{id:"producer"}}]}}),
    manifestJSON:"{}",selectionJSON:JSON.stringify(nextSelection)})
  const frame={basis:{revision:1},planJSON:JSON.stringify(plan),attemptsJSON:[],activeAssignments:[],entries:[{
    preparationId:prep,startId:start,futureReady:true,claimsAvailable:true,closedJSON,selectionJSON:JSON.stringify(oldSelection),
    taskJSON:JSON.stringify({key:oldTask,payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[{selectedResult:null}]}})}]}
  let dispatched!:()=>void,seen=""
  const started=new Promise<void>(resolve=>{dispatched=resolve})
  const preparation={runPlannedController:async(selection:string)=>{seen=selection;dispatched();return {phase:"reservation-held"}}}
  const frontier=new NativeDispatchFrontier({dispatchContext:async()=>frame} as never,preparation as never,{} as never,
    {read:async()=>undefined} as never,"ses_controller",driverId,1,250)
  frontier.start()
  try {
    await Promise.race([started,new Promise<never>((_,reject)=>setTimeout(()=>reject(Error("dependent dispatch timeout")),2000))])
    assert.deepEqual(JSON.parse(seen),nextSelection)
  } finally {await frontier.close()}
})

test("controller start reuses the retained transition after a lost response",async()=>{
  const records=new Map<string,string>(),commands:string[]=[]
  const custody={initialize:async()=>{},read:async(n:string,k:string)=>records.get(n+k),retain:async(n:string,k:string,v:string)=>{
    const old=records.get(n+k);if(old!==undefined&&old!==v)throw Error("conflicting retained bytes");records.set(n+k,v)
  }}
  const key={projectId,id:driverId},binding={family:"assignment-bindings",key:{projectId,assignmentId:driverId,generation:0}}
  let lose=true,reads=0
  const channel={scope:"controller",projectID:projectId,send:async(route:string,raw:string)=>{
    if(route==="reads"){reads++;return JSON.stringify({kind:"read",data:{key,payload:{binding,state:"bound",currentIntent:null,profile:{projectId}}}})}
    commands.push(raw)
    if(lose)throw Error("MOCK response lost")
    return JSON.stringify({kind:"settled",outcome:{kind:"held"}})
  }}
  const registry={contextChannel:async()=>channel,sourceIdentity:async()=>{}}
  const deployment={read:async()=>"profile"}
  const driver=new NativeInitialStart(registry as never,{} as never,custody as never,deployment as never,"ses_controller",projectId)
  const selection=JSON.stringify({assignment:{family:"assignments",key,generation:0},binding})
  await assert.rejects(driver.runController(selection,driverId,signal))
  lose=false
  const restored=new NativeInitialStart(registry as never,{} as never,custody as never,deployment as never,"ses_controller",projectId)
  assert.equal((await restored.restoreController(driverId,signal)).phase,"start-intent-held")
  assert.equal(reads,1)
  assert.equal(commands.length,4)
  assert.ok(commands.every(raw=>raw===commands[0]))
  await assert.rejects(driver.runController(selection.replace('"generation":0','"generation":1'),driverId,signal))
  await assert.rejects(restored.restoreController("33333333-3333-4333-8333-333333333333",signal))
  assert.equal(commands.length,4)
})

// Merged v3 launch sequence: prepareLaunch witnesses readiness (no wake), the original prompt is
// delivered while the gate is held, the boundary is observed, and release verifies the create-time
// permission set without any post-start write.
async function launchFixture(f:Awaited<ReturnType<typeof fixture>>){
  await f.adapter.prepareLaunch(f.subject,id(3))
  assert.equal(f.wakes(),0,"Preparation must not start a native request")
  await f.adapter.deliver(f.subject,id(3))
  await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
  f.active()
  await f.adapter.release(f.envelope.nativeSessionId)
  await f.boundary()
  assert.equal(f.permissionUpdates(),0,"v3: permissions are applied at create; the adapter never writes them post-start")
}

// ---- feature/import-docs capability tests, adapted to the merged v3 launch protocol ----
test("controller admission checks current chat/profile without imposing historical native lifecycle or metadata holds",async()=>{
  const f=await fixture(),work=path.join(f.root,"work")
  const profileJSON=JSON.parse(f.admission("access")).profileJSON,epoch="b".repeat(64)
  let scope="controller",bound=true,policy=true,variant="default",mutations=0,gets=0,changed=false,explicit=true,defaultModel="no-call",metadataChurn=false
  let sessionPermissions:unknown=primaryPermissionRules
  const agents:any[]=[{id:"build",mode:"primary"}]
  const messages:any[]=[]
  const info=()=>({id:"ses_controller",location:{directory:work},...(explicit?{model:{providerID:"MOCK",id:"no-call",variant}}:{}),
    ...(sessionPermissions!==undefined?{permissions:sessionPermissions}:{}),cost:metadataChurn?gets/1000:0.002,
    time:{updated:gets},...(changed?{revert:{}}:{})})
  let historyReads=0
  const native={session:{get:async()=>{gets++;return info()},context:async()=>{historyReads++;return messages}},
    agent:{list:async()=>({data:agents}),get:async()=>({data:agents[0]})},
    model:{default:async()=>({data:{providerID:"MOCK",id:defaultModel}})},
    config:{get:async()=>[{type:"document",info:{compaction:{auto:policy,keep:{tokens:2048},buffer:1024},
      experimental:{background_compaction:false}}}]}} as unknown as OpenCodeClient
  const registry={bound:()=>bound,scopeKind:()=>scope,boundRecord:()=>({scope,sessionID:"ses_controller",workRoot:work,epoch}),
    inspect:async()=>{throw Error("Admission must not restore registry under service capture")},
    sourceIdentity:async()=>{throw Error("Admission under service capture must not call back into service")}} as unknown as NativeCredentialRegistry
  const deny=async()=>{mutations++;throw Error("Controller admission may not mutate native state")}
  const ctx={app:{version:"2.2.5"},session:{prompt:deny,update:deny,interrupt:deny,
    instructions:{entry:{put:deny}}}} as unknown as Plugin.Context
  const custody=new LinuxNativeCustody(path.join(f.root,"private"),[work])
  const deployment=new LinuxNativeCustody(path.join(f.root,"bootstrap"),[work]);await deployment.initialize()
  const adapter=new NativeInitialAdapter(ctx,native,registry,custody,deployment,"ses_controller")
  const raw=contextJSON({sessionID:"ses_controller",profileJSON,epoch})
  try{
    assert.deepEqual(await adapter.controllerAdmission(raw),{requestDigest:createHash("sha256").update(raw).digest("hex"),epoch})
    // A4 goodwill vs legacy birth: session permission shape is verified without native mutation.
    sessionPermissions=undefined;await assert.doesNotReject(adapter.controllerAdmission(raw),"A4 ordinary birth without session permissions is admitted")
    sessionPermissions=[];await assert.doesNotReject(adapter.controllerAdmission(raw),"Empty session permission overrides are admitted")
    sessionPermissions=[...primaryPermissionRules,{action:"shell",resource:"*",effect:"allow"}]
    await assert.rejects(adapter.controllerAdmission(raw),"An appended session shell:allow rule is refused")
    sessionPermissions=[{action:"edit",resource:"*",effect:"allow"}]
    await assert.rejects(adapter.controllerAdmission(raw),"Non-legacy session allow rules are refused")
    sessionPermissions=primaryPermissionRules
    assert.ok(await adapter.controllerAdmission(raw),"Restoring the exact pre-A4 deny tail is admitted again")
    messages.push({type:"assistant",content:[{type:"tool",state:{status:"running"}}]})
    assert.ok(await adapter.controllerAdmission(raw),"Historical tool status is not service authority; source cuts retain pending inputs")
    messages[0].content[0].state.status="completed";assert.ok(await adapter.controllerAdmission(raw))
    messages.push({type:"shell"});assert.ok(await adapter.controllerAdmission(raw),"Past native shell history is not a permanent service hold");messages.pop()
    metadataChurn=true;assert.ok(await adapter.controllerAdmission(raw),"Cost and UI metadata changes do not revoke authority");metadataChurn=false
    policy=false;await assert.rejects(adapter.controllerAdmission(raw));policy=true
    variant="foreign";await assert.rejects(adapter.controllerAdmission(raw));variant="default"
    explicit=false;assert.ok(await adapter.controllerAdmission(raw),"Native inherited default is observed, not invented")
    defaultModel="foreign";await assert.rejects(adapter.controllerAdmission(raw));defaultModel="no-call"
    agents.push({id:"other-primary",mode:"primary",model:{providerID:"MOCK",id:"foreign"}})
    assert.ok(await adapter.controllerAdmission(raw),"An unused primary agent does not change the session model")
    agents.pop();explicit=true
    changed=true;await assert.rejects(adapter.controllerAdmission(raw));changed=false
    scope="assignment";await assert.rejects(adapter.controllerAdmission(raw));scope="controller"
    bound=false;await assert.rejects(adapter.controllerAdmission(raw));bound=true
    await assert.rejects(adapter.controllerAdmission(raw.replace("ses_controller","ses_other")))
    await assert.rejects(adapter.controllerAdmission(raw.replace(epoch,"c".repeat(64))))
    assert.ok(gets>0);assert.equal(mutations,0);assert.equal(historyReads,0,"Admission must not inspect harness tool-history lifecycle")
  }finally{await adapter.close();await f.adapter.close()}
  await assert.rejects(adapter.controllerAdmission(raw))
})

test("next-generation initial witness restores exact binding and cooperative resume never repeats its prompt",async()=>{
  const f=await fixture("executor-v1",false,false,false,undefined,false,false,1)
  try{
    await assert.rejects(f.adapter.prepare({...f.subject,executionGeneration:"0"},id(3)))
    await launchFixture(f)
    assert.equal(f.wakes(),1)
    await assert.rejects(f.adapter.admission(f.admission("resume")))
    f.cooperative()
    assert.ok(await f.adapter.admission(f.admission("resume")))
    await f.adapter.close()
    const cold=f.restart();await cold.register()
    try{
      const result=await cold.restore(f.envelope.nativeSessionId,true)
      assert.equal(result[0]?.phase,"active-admission-restored")
      await cold.deliver(f.subject,id(3))
      assert.equal(f.wakes(),1)
      await assert.rejects(cold.admission(f.admission("access").replace('"executionGeneration":"1"','"executionGeneration":"0"')))
    }finally{await cold.close()}
  }finally{await f.adapter.close()}
})

test("active native monetary metadata stays opaque and is not forced into canonical Int64 encoding",async()=>{
  const f=await fixture()
  try{
    await launchFixture(f);f.nativeCost(0.002)
    assert.ok(await f.adapter.admission(f.admission("access")))
    assert.ok(await f.adapter.admission(f.admission("retention")))
    assert.equal(f.wakes(),1)
  }finally{await f.adapter.close()}
})

test("initial driver preserves an Int64 replacement generation instead of rewriting it to zero",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"initial-driver-generation-")),work=path.join(area,"work");await fs.mkdir(work)
  const projectId=id(1),key={projectId,id:id(2)},profile={projectId,profileId:id(6),revision:0}
  const bindingRaw=`{"family":"assignment-bindings","key":{"projectId":"${projectId}","assignmentId":"${key.id}","generation":9223372036854775807},"digest":"${"a".repeat(64)}"}`
  const selection=`{"assignment":{"family":"assignments","key":${JSON.stringify(key)},"generation":9},"binding":${bindingRaw}}`
  const generations:string[]=[],commands:string[]=[]
  const channel={scope:"controller",projectID:projectId,send:async(route:string,raw:string)=>{
    if(route==="commands"){commands.push(raw);return '{"kind":"settled","outcome":{"kind":"success"}}'}
    return `{"kind":"read","data":{"family":"assignments","key":${JSON.stringify(key)},"payload":{"binding":${bindingRaw},"state":"bound","currentIntent":null,"profile":${JSON.stringify(profile)}}}}`
  }}
  const registry={sourceIdentity:async()=>({scope:"controller"}),contextChannel:async()=>channel,
    initialContext:async(_sid:string,subject:{executionGeneration:string})=>{
      generations.push(subject.executionGeneration)
      return {active:true,envelopeJSON:'{"nativeSessionId":"ses_replacement_max"}'}
    }}
  const native={prepare:async(subject:{executionGeneration:string})=>{generations.push(subject.executionGeneration)},
    release:async()=>{},deliver:async(subject:{executionGeneration:string})=>{generations.push(subject.executionGeneration)}}
  const custody=new LinuxNativeCustody(path.join(area,"private"),[work]);await custody.initialize()
  const driver=new NativeInitialStart(registry as never,native as never,custody,{read:async()=>"MOCK explicit deployment"} as never,
    "ses_controller",projectId)
  const result=await driver.runController(selection,id(5001),new AbortController().signal)
  assert.equal(result.phase,"active-admission-restored")
  assert.deepEqual(generations,["9223372036854775807","9223372036854775807"],
    "v3 active-replacement restore witnesses and prepares without re-dispatching the original prompt")
  assert.equal(commands.length,1)
  for(const value of ["9223372036854775808","-1","1.5",'{"value":"1"}']){
    await assert.rejects(driver.runController(selection.replace("9223372036854775807",value),id(5002),new AbortController().signal))
  }
  assert.equal(commands.length,1)
})

test("staged context switches from canonical state and stale cached tools hold until fresh context",async()=>{
  const f=await fixture("executor-v1",false,false,false,undefined,false,true)
  try{
    await launchFixture(f)
    await f.adapter.admitTool(f.envelope.nativeSessionId,"read")
    f.advanceStage()
    await assert.rejects(()=>f.adapter.admitTool(f.envelope.nativeSessionId,"read"))
    const event=f.event()
    await f.adapter.configure(event as any)
    assert.match(JSON.stringify(event.system),/Next bounded stage/)
    await f.adapter.admitTool(f.envelope.nativeSessionId,"read")
    assert.equal(f.wakes(),1)
  }finally{await f.adapter.close()}
})

test("staged ACTIVE restart restores the canonical next stage without another model wake",async()=>{
  const f=await fixture("executor-v1",false,false,false,undefined,false,true),restarted=f.restart()
  try{
    await launchFixture(f)
    f.advanceStage();await f.adapter.close()
    await restarted.register()
    const recovered=await restarted.restore()
    assert.deepEqual(recovered,[{sessionID:f.envelope.nativeSessionId,intentId:id(3),phase:"active-admission-restored"}])
    // Restoring ACTIVE is not confirmation that the model saw the new stage.
    await assert.rejects(()=>restarted.admitTool(f.envelope.nativeSessionId,"read"))
    const event=f.event();await restarted.configure(event as any)
    assert.match(JSON.stringify(event.system),/Next bounded stage/)
    await restarted.admitTool(f.envelope.nativeSessionId,"read")
    assert.equal(f.wakes(),1)
  }finally{await f.adapter.close();await restarted.close()}
})

for(const nativeVersion of ["2.2.5","2.4.2"])
test(`private phase-admission transport ${nativeVersion} binds exact request and refuses missing peer proof without a wake`,async()=>{
  const f=await fixture("executor-v1",false,false,false,undefined,false,false,0,nativeVersion)
  const socket=createServer()
  await new Promise<void>(resolve=>socket.listen(0,"127.0.0.1",resolve))
  const port=(socket.address() as {port:number}).port
  await new Promise<void>(resolve=>socket.close(()=>resolve()))
  const origin=`http://127.0.0.1:${port}`,proof=Buffer.alloc(32,31)
  const transport=await listenNativeTransport(origin,proof,{} as never,{} as never,undefined,undefined,f.adapter,
    undefined,undefined,undefined,undefined,undefined,undefined,nativeVersion)
  try{
    const requestJSON=f.admission("start")
    const call=(credential:string)=>fetch(origin+"/native/v1",{method:"POST",headers:{"Content-Type":"application/json","X-Writhelm-Native-Proof":credential},
      body:JSON.stringify({formatVersion:1,operation:"execution-admission",requestJSON})})
    const response=await call(proof.toString("base64url"));assert.equal(response.status,200)
    const body=await response.json() as any
    assert.equal(body.result.requestDigest,createHash("sha256").update(requestJSON).digest("hex"))
    const capability=await fetch(origin+"/native/v1",{method:"POST",
      headers:{"Content-Type":"application/json","X-Writhelm-Native-Proof":proof.toString("base64url")},
      body:JSON.stringify({formatVersion:1,operation:"host-capabilities"})})
    assert.equal((await capability.json() as any).result.version,nativeVersion)
    assert.notEqual((await call(Buffer.alloc(32,32).toString("base64url"))).status,200)
    assert.equal(f.wakes(),0);assert.equal(f.permissionUpdates(),0)
  }finally{await transport.close();await f.adapter.close()}
})

test("unrecognized native versions cannot register initial admission",async()=>{
  await assert.rejects(fixture("executor-v1",false,false,false,undefined,false,false,0,"2.4.3"))
})

test("2.4.2 retains prepare-before-launch and exact cold admission without a repeated prompt",async()=>{
  const f=await fixture("executor-v1",false,false,false,undefined,false,false,0,"2.4.2"),restarted=f.restart()
  try{
    await launchFixture(f);await f.adapter.close();await restarted.register()
    assert.equal((await restarted.restore())[0]?.phase,"active-admission-restored")
    await restarted.admitTool(f.envelope.nativeSessionId,"read")
    assert.equal(f.wakes(),1)
    f.revoke();await assert.rejects(restarted.admitTool(f.envelope.nativeSessionId,"read"))
  }finally{await f.adapter.close();await restarted.close()}
})

test("active worker accepts follow-up input without replaying launch, but still checks current authority",async()=>{
  const f=await fixture()
  const followup={sessionID:f.envelope.nativeSessionId,messageID:"msg_followup",
    prompt:{text:"Clarification: keep the public API unchanged."},metadata:{},delivery:"queue"}
  try{
    await f.adapter.prepare(f.subject,id(3))
    await assert.rejects(f.adapter.admitPrompt(followup as never))
    await f.adapter.prepareLaunch(f.subject,id(3))
    await assert.rejects(f.adapter.admitPrompt(followup as never),"A follow-up cannot replace the initial dispatch")
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active()
    await f.adapter.release(f.envelope.nativeSessionId);await f.boundary()
    await f.adapter.admitPrompt(followup as never)
    assert.equal(f.wakes(),1,"Admitting input must not send the initial prompt again")
    await assert.rejects(f.adapter.admitPrompt({...followup,messageID:f.envelope.messageId} as never),
      "The original launch message ID must still bind its exact envelope")
    f.revoke();await assert.rejects(f.adapter.admitPrompt(followup as never))
  }finally{await f.adapter.close()}
})

test("a follow-up on a still-held gate gets one bounded per-session reconciliation and still fails closed without a re-release",async()=>{
  let adapter!:NativeInitialAdapter,calls=0,mode:"count"|"restore"="count"
  const f=await fixture("executor-v1",false,true,false,undefined,false,false,0,"2.2.5",
    async sessionID=>{calls++
      assert.equal(sessionID,f.envelope.nativeSessionId,"Reconciliation is scoped to exactly the prompted session")
      if(mode==="restore")await adapter.restore(sessionID)})
  adapter=f.adapter
  try{
    await f.adapter.prepare(f.subject,id(3))
    await f.adapter.prepareLaunch(f.subject,id(3))
    await f.adapter.deliver(f.subject,id(3))
    await f.adapter.awaitBoundary(f.envelope.nativeSessionId,new AbortController().signal)
    f.active()
    const followup={sessionID:f.envelope.nativeSessionId,messageID:"msg_reconcile",
      prompt:{text:"Held receiver follow-up after a stale-record restore"},metadata:{},delivery:"queue"}
    // A reconciliation that does not re-release the gate keeps the receiver held: exactly one
    // bounded call, then fail-closed. The lane never widens into an unconditional admit.
    await assert.rejects(f.adapter.admitPrompt(followup as never))
    assert.equal(calls,1,"A held follow-up reconciles exactly once before failing closed")
    // The production-shaped reconciliation (re-running exactly this session's restore against
    // current records) re-releases the active receiver and admits the follow-up — the stale
    // pre-restart serve-record race a load-time recovery can leave behind.
    mode="restore"
    await f.adapter.admitPrompt(followup as never)
    assert.equal(calls,2)
    assert.equal(f.wakes(),1,"Reconciliation must not replay the initial prompt")
    // An open gate never reconciles: the bounded retry exists only for the held lane.
    mode="count"
    await f.adapter.admitPrompt({...followup,messageID:"msg_reconcile_2"} as never)
    assert.equal(calls,2,"An already-admitted follow-up lane does not reconcile")
  }finally{await f.adapter.close()}
})

test("initial adapter replacement disposes its old hooks without deleting the new lifetime",async()=>{
  const f=await fixture(),replacement=f.restart()
  try{
    assert.equal(f.hooks.size,4)
    await assert.rejects(f.adapter.register(),"One lifetime cannot register duplicate admission hooks")
    await f.adapter.close()
    assert.equal(f.hooks.size,0)
    await replacement.register()
    assert.equal(f.hooks.size,4)
    await f.adapter.close()
    assert.equal(f.hooks.size,4,"Repeated old close must not dispose replacement hooks")
    await replacement.close()
    assert.equal(f.hooks.size,0)
  }finally{await f.adapter.close();await replacement.close()}
})

test("MOCK frontier stops re-executing a task after five consecutive failed preparations and surfaces the hold",async()=>{
  // T2 (H1-DISPATCH-REFUSAL-RECOVERY-001): the 2026-12-29 incident loop re-executed a failing
  // prepare forever with no budget, no backoff and no visible hold. Exactly five consecutive
  // thrown failures must stop re-execution, retain a durable hold record and stay stopped.
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const taskId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  const plan={key:{projectId,id:driverId},payload:{entries:[{preparationId:prep,startId:start}]}}
  const frame={basis:{revision:1},planJSON:JSON.stringify(plan),attemptsJSON:[],activeAssignments:[],entries:[{
    preparationId:prep,startId:start,selectionJSON:JSON.stringify({task:{taskId}}),
    taskJSON:JSON.stringify({key:{taskId},payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[]}})}]}
  const records=new Map<string,string>(),retains:string[]=[]
  const custody={initialize:async()=>{},read:async(n:string,k:string)=>records.get(n+k),
    retain:async(n:string,k:string,v:string)=>{records.set(n+k,v);retains.push(n+k)}}
  let attempts=0
  const preparation={runPlannedController:async()=>{attempts++;throw Error("MOCK ingress refusal")},
    restorePlannedController:async()=>{attempts++;throw Error("MOCK ingress refusal")}}
  const frontier=new NativeDispatchFrontier({dispatchContext:async()=>frame} as never,preparation as never,{} as never,
    custody as never,"ses_controller",driverId,1,250)
  frontier.start()
  try {
    await new Promise(resolve=>setTimeout(resolve,2500))
    assert.equal(attempts,5,"exactly the five-attempt budget, then the task is held")
    const observation=frontier.observation
    assert.equal(observation.heldTasks.length,1)
    assert.equal(observation.heldTasks[0]!.taskId,taskId)
    const record=JSON.parse(records.get("frontier-task-hold"+taskId)!)
    assert.equal(record.consecutiveFailures,5)
    await new Promise(resolve=>setTimeout(resolve,600))
    assert.equal(attempts,5,"a held task is not re-executed by later polls")
    assert.equal(retains.filter(key=>key==="frontier-task-hold"+taskId).length,1)
  } finally {await frontier.close()}
})

test("MOCK frontier keeps the last operation failure visible while scans succeed between failures",async()=>{
  // T3: scan success must not erase the frontier's last failure (the measured oscillation made
  // an actively failing loop invisible to recovery_status). Held phases are progress, not failures.
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const taskId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  const plan={key:{projectId,id:driverId},payload:{entries:[{preparationId:prep,startId:start}]}}
  const frame={basis:{revision:1},planJSON:JSON.stringify(plan),attemptsJSON:[],activeAssignments:[],entries:[{
    preparationId:prep,startId:start,selectionJSON:JSON.stringify({task:{taskId}}),
    taskJSON:JSON.stringify({key:{taskId},payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[]}})}]}
  const records=new Map<string,string>()
  const custody={initialize:async()=>{},read:async(n:string,k:string)=>records.get(n+k),
    retain:async(n:string,k:string,v:string)=>{records.set(n+k,v)}}
  let failures=0
  const preparation={runPlannedController:async()=>{failures++;if(failures<=2)throw Error("MOCK transient refusal");
      return {phase:"reservation-held"}},
    restorePlannedController:async()=>({phase:"reservation-held"})}
  const frontier=new NativeDispatchFrontier({dispatchContext:async()=>frame} as never,preparation as never,{} as never,
    custody as never,"ses_controller",driverId,1,250)
  frontier.start()
  try {
    await new Promise(resolve=>setTimeout(resolve,1500))
    const observation=frontier.observation
    assert.equal(observation.failureCount,0,"successful scans reset the consecutive scan-failure count")
    assert.ok(observation.lastFailureAt!==undefined,"the last operation failure stays visible with a timestamp")
    assert.ok(frontier.lastFailure instanceof Error,"lastFailure is retained, not cleared by the next scan")
    assert.equal(observation.heldTasks.length,0,"below-budget failures do not hold the task")
  } finally {await frontier.close()}
})

test("MOCK frontier backs off drain restarts after failing scans",async()=>{
  // T2 (drain side): a failing scan (for example a saturated ingress) must apply an exponential
  // restart backoff instead of re-entering in a tight loop; a recovered scan resets it.
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const taskId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  const plan={key:{projectId,id:driverId},payload:{entries:[{preparationId:prep,startId:start}]}}
  const entries=[{preparationId:prep,startId:start,selectionJSON:JSON.stringify({task:{taskId}}),
    taskJSON:JSON.stringify({key:{taskId},payload:{kind:"implementation",state:"executable",unresolved:[],dependencies:[]}})}]
  let scans=0,failing=true
  const registry={dispatchContext:async()=>{scans++;if(failing)throw Error("MOCK ingress refusal");
    return {basis:{revision:1},planJSON:JSON.stringify(plan),attemptsJSON:[],activeAssignments:[],entries}}}
  const frontier=new NativeDispatchFrontier(registry as never,{} as never,{} as never,
    {read:async()=>undefined} as never,"ses_controller",driverId,1,250)
  frontier.start()
  try {
    await new Promise(resolve=>setTimeout(resolve,1400))
    const during=frontier.observation
    assert.ok(during.failureCount>=2,"consecutive scan failures are counted")
    assert.ok(during.lastFailureAt!==undefined)
    const firstScans=scans
    await new Promise(resolve=>setTimeout(resolve,1000))
    assert.ok(scans-firstScans<=2,`backed-off drain re-scans slowly (delta ${scans-firstScans}), not in a tight loop`)
    failing=false
    frontier.wake()
    await new Promise(resolve=>setTimeout(resolve,2100))
    assert.equal(frontier.observation.failureCount,0,"a recovered scan resets the backoff state")
  } finally {await frontier.close()}
})

test("held preparation phases retain one bounded visibility record per phase",async()=>{
  // T5: held phases used to return silently; the incident loop was invisible in custody too.
  // One bounded record per (preparationId, phase), written once — idempotent re-execution
  // must not rewrite it (no custody churn).
  const records=new Map<string,string>(),retains:string[]=[]
  const custody={initialize:async()=>{},read:async(n:string,k:string)=>records.get(n+k),
    retain:async(n:string,k:string,v:string)=>{records.set(n+k,v);retains.push(n+k)}}
  let lose=true
  const channel={scope:"controller",projectID:projectId,send:async(_route:string,_raw:string)=>{
    if(lose)throw Error("MOCK response lost")
    return JSON.stringify({kind:"settled",outcome:{kind:"held",code:"ASSIGNMENT_HELD"}})}}
  const registry={contextChannel:async()=>channel,sourceIdentity:async()=>{},reservationRetryEligibility:async()=>"hold"}
  const make=()=>new NativeWorkerPreparation(registry as never,{} as never,custody as never,
    "ses_controller",{projectId,controllerId:driverId,hostId:driverId,worktreeParent:"/unused"})
  const selection=JSON.stringify({task:{projectId,taskId:driverId},manifest:{family:"input-manifests",key:{projectId}},profile:{projectId},resources:[{}],reviewSubjects:[]})
  await assert.rejects(make().runController(selection,driverId,signal))
  lose=false
  const driver=make()
  assert.equal((await driver.restoreController(driverId,signal)).phase,"reservation-held")
  const key=driverId+":reservation-held"
  const record=JSON.parse(records.get("preparation-held"+key)!)
  assert.equal(record.phase,"reservation-held")
  assert.equal(record.outcomeKind,"held")
  assert.equal(record.code,"ASSIGNMENT_HELD")
  assert.ok(typeof record.at==="string")
  assert.equal((await driver.restoreController(driverId,signal)).phase,"reservation-held")
  assert.equal(retains.filter(held=>held==="preparation-held"+key).length,1,
    "an identical repeated held outcome never rewrites the record")
})

test("dispatch activation restore retains a durable hold when reads fail and still activates later",async()=>{
  // T4/P3: a transient read failure during restore used to abort restoration with only an
  // in-memory status; the hold must be durable custody and a later pass must activate.
  const records=new Map<string,string>()
  const custody={initialize:async()=>{},read:async(n:string,k:string)=>records.get(n+k),
    retain:async(n:string,k:string,v:string)=>{records.set(n+k,v);return true},
    scan:async(n:string)=>[...records].filter(([k])=>k.startsWith(n)).map(([k,v])=>({keyDigest:k,raw:v,mtimeMs:0}))}
  const planId="77777777-7777-4777-8777-777777777777"
  records.set("dispatch-activation"+planId,JSON.stringify({formatVersion:1,projectId,controllerSessionID:"ses_controller",planId}))
  let readFailures=0,started=0
  const observe=async()=>{if(readFailures<1){readFailures++;throw new NativeRuntimeReadHold(429)}
    return {planJSON:JSON.stringify({family:"dispatch-plans",key:{projectId,id:planId}})}}
  const activation=new CanonicalDispatchActivation(custody as never,projectId,"ses_controller",observe,
    ()=>({start:()=>{started++},wake:()=>{},close:async()=>{}}))
  await activation.restore()
  assert.equal(started,0,"a read-held plan starts no frontier on the failed pass")
  assert.ok(records.get("dispatch-restore-hold"+planId),"durable restore hold retained")
  await activation.restore()
  assert.equal(started,1,"a later restore pass activates the recovered plan")
  await activation.close()
})
