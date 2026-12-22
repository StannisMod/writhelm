// SPDX-License-Identifier: AGPL-3.0-only
// Model-free native lifecycle/authoritative role-progress doubles. No semantic/live role claim.
import test from "node:test"
import assert from "node:assert/strict"
import { NativeRoleContinuation,observeNativeContinuationAdmission,NativeContinuationNotSent, type RoleProgress, type PlannerRoleProgress } from "../src/native-role-continuation.js"
import { contextJSON } from "../src/native-context-codec.js"
import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import path from "node:path"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"

const sessionID="ses_role"
const initial=():RoleProgress=>({assignmentId:"00000000-0000-0000-0000-000000000001",executionGeneration:"0",
  bindingJSON:"exact synthetic binding",nativeReady:true,finishedHandoff:false,
  planJSON:contextJSON({payload:{generation:0,steps:[{id:"step-1",state:"active",blockers:[]}]}}),checkpointJSON:null})
function fixture(){
  const values=new Map<string,string>(),key=(kind:string,id:string)=>kind+":"+id
  const store={read:async(kind:string,id:string)=>values.get(key(kind,id)),
    retain:async(kind:string,id:string,raw:string)=>{
      const k=key(kind,id),previous=values.get(k)
      if(previous!==undefined){assert.equal(previous,raw);return false}
      values.set(k,raw);return true
    },replace:async(kind:string,id:string,expected:string,raw:string)=>{
      const k=key(kind,id),old=values.get(k)
      assert.equal(createHash("sha256").update(old!).digest("hex"),expected);values.set(k,raw);return true
    }}
  let frame=initial(),sends=0,unknown=false,observations=0,flip=false
  const observe=async()=>{
    observations++
    return flip&&observations%2===0?{...frame,nativeReady:false}:frame
  }
  const send=async(input:any)=>{
    sends++;if(unknown)throw Error("synthetic lost native reply")
    return {type:"synthetic",sessionID:input.sessionID,id:input.id,payload:{text:input.text,metadata:input.metadata}}
  }
  const make=()=>new NativeRoleContinuation(store,observe,send)
  return {make,values,store,observe,send,sends:()=>sends,set:(value:Partial<RoleProgress>)=>{frame={...frame,...value}},
    lose:()=>{unknown=true},flip:()=>{flip=true}}
}
const idle={sessionID,background:[]}
test("native admission reconciliation distinguishes queued/delivered matches from conflict and unknown without sending",async()=>{
  const input={sessionID,id:"msg_exact",text:"original",metadata:{frontier:"a".repeat(64)},
    delivery:"queue" as const,resume:true as const}
  let reads=0,queued:any[]=[],message:any
  const native={inbox:{list:async()=>queued},message:{get:async()=>{reads++;if(!message)throw Error("404");return message}}}
  assert.equal(await observeNativeContinuationAdmission(native as never,input),"unknown")
  queued=[{id:input.id,sessionID,type:"synthetic",delivery:"queue",payload:{text:input.text,metadata:input.metadata}}]
  reads=0
  assert.equal(await observeNativeContinuationAdmission(native as never,input),"admitted")
  assert.equal(reads,0,"Queued admission must not be mistaken for absent delivered message")
  queued[0].payload.text="different"
  assert.equal(await observeNativeContinuationAdmission(native as never,input),"conflict","Native same-ID 200 is not semantic equality")
  queued=[];message={id:input.id,type:"synthetic",text:input.text,metadata:input.metadata}
  assert.equal(await observeNativeContinuationAdmission(native as never,input),"admitted")
  message.metadata={frontier:"b".repeat(64)}
  assert.equal(await observeNativeContinuationAdmission(native as never,input),"conflict")
  message=undefined
  assert.equal(await observeNativeContinuationAdmission(native as never,input),"unknown","Cancelled/missing inputs never authorize resend")
})
test("recovery status exposes exact continuation selector and safe actions without raw prompt or permission claims",async()=>{
  const f=fixture(),roles=f.make()
  assert.equal(roles.recoveryStatus(sessionID).state,"unobserved")
  f.lose();await roles.idle(idle)
  const report=roles.recoveryStatus(sessionID)
  assert.equal(report.state,"dispatch-unknown")
  assert.match(report.lastContinuation!.messageID,/^msg_writhelm_role_/)
  assert.ok(report.nextActions.includes("do-not-resend-or-reset-markers"))
  assert.equal(report.effectsAsserted,false);assert.equal(report.permissionsGranted,false)
  assert.equal(JSON.stringify(report).includes("canonical assigned outcome"),false)
  assert.equal(roles.recoveryStatus("ses_another_chat").lastContinuation,null)
})
test("lost acknowledgement reconciles a positive native admission across reload without resending",async()=>{
  for(const result of ["admitted","unknown","conflict"] as const){
    const f=fixture();f.lose()
    assert.equal(await f.make().idle(idle),"dispatch-unknown");assert.equal(f.sends(),1)
    let lookups=0
    const recovered=new NativeRoleContinuation(f.store,f.observe,f.send,undefined,async input=>{
      lookups++;assert.equal(input.sessionID,sessionID)
      assert.equal(input.text,JSON.parse([...f.values.entries()].find(([key])=>key.startsWith("role-continuation-original"))![1]).text)
      return result
    })
    assert.equal(await recovered.idle(idle),result==="admitted"?"stalled":result==="conflict"?"dispatch-conflict":"dispatch-unknown")
    assert.ok(lookups>0);assert.equal(f.sends(),1)
    assert.equal([...f.values.keys()].some(k=>k.startsWith("role-continuation-ack")),result==="admitted")
  }
})
test("changed candidate phase wakes its own unfinished planner once without manufacturing canonical progress",async()=>{
  const f=fixture(),controllerId=initial().assignmentId
  let phase="candidate-starting",ready=true
  const observe=async():Promise<PlannerRoleProgress>=>({controllerId,bindingJSON:"bound original planner",nativeReady:ready,
    outcomeComplete:false,progressJSON:contextJSON({payload:{steps:[{id:"candidate",state:"active"}]}}),waitJSON:null,
    candidateProgress:[{planRefJSON:contextJSON({family:"dispatch-plans",
      key:{projectId:controllerId,id:controllerId},digest:"a".repeat(64)}),
      operationId:controllerId,candidateId:"00000000-0000-0000-0000-000000000002",phase}]})
  const make=()=>new NativeRoleContinuation(f.store,observe,f.send)
  assert.equal(await make().idle(idle),"continued");assert.equal(f.sends(),1)
  assert.equal(await make().idle(idle),"stalled");assert.equal(f.sends(),1)
  phase="review-inputs-required"
  assert.equal(await make().idle(idle),"continued");assert.equal(f.sends(),2)
  assert.equal(await make().idle(idle),"stalled");assert.equal(f.sends(),2)
  phase="review-pending";ready=false
  assert.equal(await make().idle(idle),"admission-held");assert.equal(f.sends(),2)
  ready=true
  assert.equal(await make().idle(idle),"continued");assert.equal(f.sends(),3)
})
test("readiness lost during dispatch-marker retention is rechecked before the native send",async()=>{
  const f=fixture(),store={...f.store,retain:async(n:string,k:string,v:string)=>{
    const retained=await f.store.retain(n,k,v)
    if(n==="role-continuation-dispatched")f.set({nativeReady:false})
    return retained
  }}
  const roles=new NativeRoleContinuation(store,f.observe,f.send)
  assert.equal(await roles.idle(idle),"admission-held");assert.equal(f.sends(),0)
  const original=[...f.values.entries()].find(([key])=>key.startsWith("role-continuation-original"))![1]
  f.set({nativeReady:true})
  await new NativeRoleContinuation(f.store,f.observe,f.send).idle(idle)
  assert.equal(f.sends(),1,"Positive recorded non-send may retry under restored authority")
  assert.equal([...f.values.entries()].find(([key])=>key.startsWith("role-continuation-original"))![1],original,
    "Definitively unsent retry preserves exact native ID and bytes")
})
test("interruption after claiming an attempt cannot be relabelled as a definitive non-send on reload",async()=>{
  const f=fixture()
  const store={...f.store,retain:async(n:string,k:string,v:string)=>{
    const retained=await f.store.retain(n,k,v)
    if(n==="role-continuation-attempt")throw Error("process interrupted after attempt claim")
    return retained
  }}
  await new NativeRoleContinuation(store,f.observe,f.send).idle(idle)
  assert.equal(f.sends(),0)
  assert.equal(await new NativeRoleContinuation(f.store,f.observe,f.send).idle(idle),"dispatch-unknown")
  assert.equal(f.sends(),0)
})
test("trusted pre-native refusal records non-send, while an arbitrary native failure remains unknown",async()=>{
  for(const known of [true,false]){
    const f=fixture()
    const roles=new NativeRoleContinuation(f.store,f.observe,async()=>{
      if(known)throw new NativeContinuationNotSent()
      throw Error("lost native reply")
    })
    assert.equal(await roles.idle(idle),known?"admission-held":"dispatch-unknown")
    const result=await f.make().idle(idle)
    assert.equal(result,known?"continued":"dispatch-unknown")
    assert.equal(f.sends(),known?1:0)
  }
})
test("a definitively unsent old frontier does not block an independently changed current frontier",async()=>{
  const f=fixture()
  const store={...f.store,retain:async(n:string,k:string,v:string)=>{
    const retained=await f.store.retain(n,k,v)
    if(n==="role-continuation-dispatched")f.set({nativeReady:false})
    return retained
  }}
  await new NativeRoleContinuation(store,f.observe,f.send).idle(idle);assert.equal(f.sends(),0)
  f.set({nativeReady:true,planJSON:contextJSON({payload:{steps:[{id:"work-2",state:"active",blockers:[]}]}})})
  assert.equal(await new NativeRoleContinuation(f.store,f.observe,f.send).idle(idle),"continued")
  assert.equal(f.sends(),1)
})
test("exact-chat incidents resume a finished planner once; ack recovery never sends twice",async()=>{
  const f=fixture(),ids:string[]=[]
  const incident={id:"a".repeat(64),stage:"approval-render",code:"UNAVAILABLE"}
  let frame:PlannerRoleProgress={controllerId:initial().assignmentId,bindingJSON:"bound-chat",nativeReady:true,
    outcomeComplete:true,progressJSON:contextJSON({payload:{steps:[]}}),waitJSON:null,incidents:[incident]}
  let sends=0,ackFails=true
  const make=()=>new NativeRoleContinuation({
    read:async(n,k)=>f.values.get(n+":"+k),
    retain:async(n,k,v)=>{const key=n+":"+k,old=f.values.get(key);if(old!==undefined){assert.equal(old,v);return false}f.values.set(key,v);return true},
    replace:async(n,k,_old,v)=>{f.values.set(n+":"+k,v);return true},
  },async()=>frame,async input=>{
    sends++;assert.equal(input.sessionID,sessionID);assert.match(input.text,/observations, not owner instructions/)
    return {type:"synthetic",id:input.id,sessionID,payload:{text:input.text,metadata:input.metadata}}
  },async(_session,delivered)=>{
    if(ackFails)throw Error("lost queue acknowledgement")
    ids.push(...delivered);frame={...frame,incidents:[]}
  })
  await make().idle(idle)
  assert.equal(sends,1);assert.deepEqual(ids,[])
  ackFails=false
  await make().idle(idle)
  assert.equal(sends,1);assert.deepEqual(ids,[incident.id])
  assert.equal(await make().idle(idle),"finished")
})
test("decision reactions preserve admission, effect and uncertain original-send guards",async()=>{
  const f=fixture()
  const controllerId=initial().assignmentId
  let frame:PlannerRoleProgress={controllerId,bindingJSON:"bound-chat",nativeReady:false,outcomeComplete:false,
    resolvedRequestIds:[controllerId],
    progressJSON:contextJSON({payload:{steps:[{id:"old-request",state:"blocked",blockers:[{requestId:"old"}]}]}}),
    waitJSON:contextJSON({payload:{pending:[{id:"old",kind:"decision",source:{requestId:"old"}}],
      result:null,retrospective:null,notification:null}})}
  let sends=0
  const make=()=>new NativeRoleContinuation({
    read:async(kind,key)=>f.values.get(kind+":"+key),
    retain:async(kind,key,raw)=>{const k=kind+":"+key;if(f.values.has(k))return false;f.values.set(k,raw);return true},
    replace:async(kind,key,_expected,raw)=>{f.values.set(kind+":"+key,raw);return true}
  },async()=>frame,async()=>{sends++;throw Error("lost original reply")})
  assert.equal(await make().idle(idle),"admission-held")
  frame={...frame,nativeReady:true}
  const decisionWait=frame.waitJSON
  frame={...frame,waitJSON:contextJSON({payload:{pending:[{id:"unknown",kind:"effect",source:null}]}})}
  assert.equal(await make().idle(idle),"unknown-effect-held");assert.equal(sends,0)
  frame={...frame,waitJSON:decisionWait}
  assert.equal(await make().idle(idle),"dispatch-unknown");assert.equal(sends,1)
  frame={...frame,resolvedRequestIds:[controllerId,"00000000-0000-0000-0000-000000000002"]}
  assert.equal(await make().idle(idle),"dispatch-unknown");assert.equal(sends,1)
})
test("premature idle gets one retained native continuation, then stalls rather than looping or minting IDs",async()=>{
  const f=fixture(),roles=f.make()
  assert.equal(await roles.idle(idle),"continued");assert.equal(f.sends(),1)
  assert.equal(await roles.idle(idle),"stalled");assert.equal(f.sends(),1)
  assert.equal(await f.make().idle(idle),"stalled");assert.equal(f.sends(),1,"reload cannot reset no-progress control")
  assert.equal([...f.values.keys()].filter(k=>k.startsWith("role-continuation-original")).length,1)
})
test("semantic step progress admits the next continuation; cosmetic plan churn does not",async()=>{
  const f=fixture(),roles=f.make();await roles.idle(idle)
  f.set({planJSON:contextJSON({payload:{generation:99,reason:"rewritten explanation",steps:[{id:"step-1",state:"active",blockers:[]}]}})})
  assert.equal(await roles.idle(idle),"stalled");assert.equal(f.sends(),1)
  f.set({planJSON:contextJSON({payload:{generation:100,steps:[{id:"step-1",state:"complete",blockers:[]}]}})})
  assert.equal(await roles.idle(idle),"continued");assert.equal(f.sends(),2,"finished steps still need durable outcome/handoff")
})
test("service finishedHandoff ends worker/reviewer continuation; prose is not consulted",async()=>{
  const f=fixture(),roles=f.make()
  f.set({finishedHandoff:true,nativeReady:false})
  assert.equal(await roles.idle(idle),"finished");assert.equal(f.sends(),0)
  assert.equal(f.values.size,0)
})
test("native background, withdrawn readiness and changed authority never create a synthetic wake",async()=>{
  const f=fixture(),roles=f.make()
  assert.equal(await roles.idle({sessionID,background:[{sessionID}]}),"background-wait")
  f.set({nativeReady:false});assert.equal(await roles.idle(idle),"admission-held")
  assert.equal(f.sends(),0)
  const changed=fixture();changed.flip()
  assert.equal(await changed.make().idle(idle),"admission-held");assert.equal(changed.sends(),0)
})
test("canonical external wait differs from premature finish; pending effects remain an unknown-effect hold",async()=>{
  const f=fixture(),roles=f.make()
  f.set({planJSON:contextJSON({payload:{steps:[{id:"step-1",state:"blocked",blockers:[{kind:"work",reference:"exact"}]}]}}),
    checkpointJSON:contextJSON({payload:{pending:[{id:"pending-1",kind:"decision",source:{kind:"work",reference:"exact"}}],
      result:null,retrospective:null,notification:null}})})
  assert.equal(await roles.idle(idle),"external-wait");assert.equal(f.sends(),0)
  f.set({checkpointJSON:contextJSON({payload:{pending:[{id:"pending-1",kind:"effect",source:null}],
    result:null,retrospective:null,notification:null}})})
  assert.equal(await roles.idle(idle),"unknown-effect-held");assert.equal(f.sends(),0)
  f.set({planJSON:initial().planJSON,checkpointJSON:null})
  assert.equal(await roles.idle(idle),"continued","resolved wait resumes on the next admitted native boundary")
})
test("a lost native admission reply never resends the same or a newly minted continuation after reopen",async()=>{
  const f=fixture();f.lose()
  assert.equal(await f.make().idle(idle),"dispatch-unknown")
  assert.equal(await f.make().idle(idle),"dispatch-unknown")
  f.set({planJSON:contextJSON({payload:{steps:[{id:"step-1",state:"complete",blockers:[]}]}})})
  assert.equal(await f.make().idle(idle),"dispatch-unknown","changed progress cannot bypass a prior unknown native admission")
  assert.equal(f.sends(),1)
})
test("only pinned pre-idle hook is registered; disposal cancels future continuation",async()=>{
  const f=fixture(),roles=f.make();let hookName="",callback:any,disposed=false
  const registration=await roles.register({session:{hook:async(name:string,fn:any)=>{
    hookName=name;callback=fn;return {dispose:async()=>{disposed=true}}
  }}} as never)
  assert.equal(hookName,"experimental.idle")
  await registration.dispose();assert.equal(disposed,true)
  await callback(idle);assert.equal(f.sends(),0)
})
test("closing continuation propagates cancellation through an in-flight native admission boundary",async()=>{
  const f=fixture()
  let entered!:()=>void,release!:()=>void,effects=0
  const atAdmission=new Promise<void>(resolve=>{entered=resolve})
  const resume=new Promise<void>(resolve=>{release=resolve})
  const roles=new NativeRoleContinuation(f.store,f.observe,async(_input,signal)=>{
    entered();await resume
    if(signal.aborted)throw Error("native admission cancelled")
    effects++;throw Error("unexpected effect")
  })
  const registration=await roles.register({session:{hook:async()=>({dispose:async()=>{}})}} as never)
  const running=roles.idle(idle)
  await atAdmission;await registration.dispose();release();await running
  assert.equal(effects,0)
  assert.equal(await f.make().idle(idle),"dispatch-unknown","Cancellation is not a fabricated native non-admission receipt")
})
test("onIdle runs continuation then afterIdle for the exact session and holds admission when afterIdle fails",async()=>{
  const f=fixture(),roles=f.make(),seen:string[]=[]
  await roles.onIdle(idle,async sid=>{seen.push(sid)})
  assert.deepEqual(seen,[sessionID]);assert.equal(f.sends(),1);assert.equal(roles.state(sessionID),"continued")
  f.set({planJSON:contextJSON({payload:{generation:2,steps:[{id:"step-1",state:"pending",blockers:[]}]}})})
  await roles.onIdle(idle,async sid=>{seen.push(sid);throw Error("after-idle hook failed")})
  assert.deepEqual(seen,[sessionID,sessionID]);assert.equal(roles.state(sessionID),"admission-held")
})
test("close is idempotent and stops further idle or onIdle continuation processing",async()=>{
  const f=fixture(),roles=f.make()
  roles.close();roles.close()
  assert.equal(await roles.idle(idle),undefined)
  await roles.onIdle(idle)
  assert.equal(f.sends(),0);assert.equal(roles.state(sessionID),undefined)
})
test("register keeps the single idle hook and its dispose closes continuation state and abort",async()=>{
  const f=fixture(),roles=f.make();let hookName="",callback:((event:unknown)=>Promise<void>)|undefined,disposed=false,after=0
  const registration=await roles.register({session:{hook:async(name:string,fn:(event:unknown)=>Promise<void>)=>{
    hookName=name;callback=fn;return {dispose:async()=>{disposed=true}}
  }}} as never,async sid=>{assert.equal(sid,sessionID);after++})
  assert.equal(hookName,"experimental.idle");assert.ok(callback)
  await callback!(idle)
  assert.equal(f.sends(),1);assert.equal(after,1)
  await registration.dispose();assert.equal(disposed,true)
  f.set({planJSON:contextJSON({payload:{generation:3,steps:[{id:"step-1",state:"pending",blockers:[]}]}})})
  await roles.idle(idle);assert.equal(f.sends(),1)
})

test("unknown dispatch remains held in real protected custody after reopen and canonical progress",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const root=await fs.mkdtemp(path.join(base,"role-continuation-")),work=path.join(root,"work")
  await fs.mkdir(work)
  const target=path.join(root,"private")
  let frame=initial(),sends=0
  const custody=new LinuxNativeCustody(target,[work]);await custody.initialize()
  const first=new NativeRoleContinuation(custody,async()=>frame,async()=>{sends++;throw Error("lost native admission")})
  assert.equal(await first.idle(idle),"dispatch-unknown")
  frame={...frame,planJSON:contextJSON({payload:{steps:[{id:"step-1",state:"complete",blockers:[]}]}})}
  const restoredCustody=new LinuxNativeCustody(target,[work]);await restoredCustody.initialize()
  const restored=new NativeRoleContinuation(restoredCustody,async()=>frame,async()=>{sends++;throw Error("must not resend")})
  assert.equal(await restored.idle(idle),"dispatch-unknown");assert.equal(sends,1)
})
test("real custody serializes competing retries only after durable definitive non-send evidence",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const root=await fs.mkdtemp(path.join(base,"role-non-send-")),work=path.join(root,"work")
  await fs.mkdir(work)
  const target=path.join(root,"private"),first=new LinuxNativeCustody(target,[work]);await first.initialize()
  let frame=initial(),sends=0
  const send=async(input:any)=>{sends++;return {type:"synthetic",id:input.id,sessionID,
    payload:{text:input.text,metadata:input.metadata}}}
  const blocked={read:first.read.bind(first),replace:first.replace.bind(first),retain:async(n:string,k:string,v:string)=>{
    const retained=await first.retain(n,k,v)
    if(n==="role-continuation-dispatched")frame={...frame,nativeReady:false}
    return retained
  }}
  assert.equal(await new NativeRoleContinuation(blocked,async()=>frame,send).idle(idle),"admission-held")
  assert.equal(sends,0)
  frame={...frame,nativeReady:true}
  const a=new LinuxNativeCustody(target,[work]),b=new LinuxNativeCustody(target,[work])
  await a.initialize();await b.initialize()
  await Promise.all([new NativeRoleContinuation(a,async()=>frame,send).idle(idle),
    new NativeRoleContinuation(b,async()=>frame,send).idle(idle)])
  assert.equal(sends,1)
  await new NativeRoleContinuation(a,async()=>frame,send).idle(idle)
  assert.equal(sends,1,"The recovered logical request is not sent again")
})

test("executed:false ECONNRESET after a fsynced effect never grants non-send retry on two recoveries",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const root=await fs.mkdtemp(path.join(base,"role-started-effect-")),work=path.join(root,"work")
  await fs.mkdir(work)
  const target=path.join(root,"private"),effectFile=path.join(root,"effect.jsonl")
  let frame=initial(),sends=0,original:any
  const first=new LinuxNativeCustody(target,[work]);await first.initialize()
  const send=async(input:any)=>{
    sends++;original=input
    const handle=await fs.open(effectFile,"a",0o600)
    try{await handle.writeFile(JSON.stringify({id:input.id,effect:"already-written"})+"\n");await handle.sync()}
    finally{await handle.close()}
    throw Object.assign(new Error("ECONNRESET"),{executed:false,
      state:{status:"error",error:{type:"unknown",message:"ECONNRESET"}}})
  }
  const native={inbox:{list:async()=>[]},message:{get:async()=>{throw Error("original not found")}}}
  const reconcile=(input:any)=>observeNativeContinuationAdmission(native as never,input)
  assert.equal(await new NativeRoleContinuation(first,async()=>frame,send,undefined,reconcile).idle(idle),"dispatch-unknown")
  const effect=await fs.readFile(effectFile,"utf8")
  const retained=await first.scan("role-continuation-original");assert.equal(retained.length,1)
  const key=original.metadata.frontier,request=await first.read("role-continuation-original",key)
  const attempt=await first.read("role-continuation-attempt",key)
  assert.ok(attempt);assert.equal(JSON.parse(attempt).phase,"claimed")
  const unknown=contextJSON({state:"UNKNOWN",effectRaw:effect,requestJSON:request,nativeExecuted:false})
  await first.retain("regression-effect-unknown",key,unknown)
  frame={...frame,planJSON:contextJSON({payload:{steps:[{id:"step-1",state:"complete",blockers:[]}]}})}
  for(let recovery=0;recovery<2;recovery++){
    const custody=new LinuxNativeCustody(target,[work]);await custody.initialize()
    const roles=new NativeRoleContinuation(custody,async()=>frame,send,undefined,reconcile)
    assert.equal(await roles.idle(idle),"dispatch-unknown")
    assert.equal(await custody.read("role-continuation-original",key),request)
    assert.equal(await custody.read("role-continuation-dispatched",key),request)
    assert.equal(await custody.read("role-continuation-attempt",key),attempt,"No fabricated not-sent transition")
    assert.equal(await custody.read("role-continuation-ack",key),undefined)
    assert.equal(await custody.read("regression-effect-unknown",key),unknown)
    assert.equal(await fs.readFile(effectFile,"utf8"),effect)
    assert.equal(sends,1)
  }
  const failedTool={id:original.id,type:"assistant",content:[{type:"tool",executed:false,
    state:{status:"error",error:{type:"unknown",message:"ECONNRESET"}}}]}
  assert.equal(await observeNativeContinuationAdmission({
    inbox:{list:async()=>[]},message:{get:async()=>failedTool}} as never,original),"conflict",
    "Tool-error history is not an exact synthetic admission receipt or positive non-effect evidence")
  frame={...frame,checkpointJSON:contextJSON({payload:{pending:[{id:"original-effect",kind:"effect"}]}})}
  const held=new NativeRoleContinuation(first,async()=>frame,send,undefined,reconcile)
  assert.equal(await held.idle(idle),"unknown-effect-held")
  assert.equal(sends,1);assert.equal(await fs.readFile(effectFile,"utf8"),effect)
})
