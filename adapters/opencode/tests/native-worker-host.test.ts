// SPDX-License-Identifier: AGPL-3.0-only
// Real protected custody/private HTTP; native SDK hooks are explicit MOCK, not host qualification.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {createServer} from "node:http"
import {installUnassignedWorkerBootstrap,startUnassignedWorkerHost} from "../src/native-worker-host.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import type {NativeWorkerHostProfile} from "../src/native-runtime-client.js"
import {NativeWorkerMachineClient} from "../src/native-worker-coordinator.js"
import {createHash} from "node:crypto"
import {nativeTestRoot} from "./native-test-root.js"

test("unassigned worker startup has its own identity but cannot enroll a planner or execute any native boundary",async()=>{
  const base=nativeTestRoot()
  const area=await fs.mkdtemp(path.join(base,"worker-host-bootstrap-")),work=path.join(area,"source"),root=path.join(area,"worker")
  await fs.mkdir(work,{mode:0o700});await fs.mkdir(root,{mode:0o700})
  const probe=createServer();await new Promise<void>(resolve=>probe.listen(0,"127.0.0.1",resolve))
  const address=probe.address();assert.ok(address&&typeof address!=="string")
  await new Promise<void>(resolve=>probe.close(()=>resolve()))
  const id="00000000-0000-0000-0000-000000000001"
  const selected:NativeWorkerHostProfile={formatVersion:1,kind:"worker-host-profile-v1",storeId:id,projectId:id,controllerId:id,
    originHostId:id,originSessionID:"ses_origin",originEpoch:"a".repeat(64),workRoot:work,root,
    hostId:"00000000-0000-0000-0000-000000000002",transportOrigin:`http://127.0.0.1:${address.port}`,
    serviceProof:Buffer.alloc(32,3).toString("base64url"),transportProof:Buffer.alloc(32,4).toString("base64url")}
  await installUnassignedWorkerBootstrap(selected);await installUnassignedWorkerBootstrap(selected)
  await assert.rejects(installUnassignedWorkerBootstrap({...selected,originSessionID:"ses_other"}))
  const hooks=new Map<string,(event:any)=>Promise<unknown>>()
  const hook=(prefix:string,selected=hooks)=>async(name:string,callback:(event:any)=>Promise<unknown>)=>{
    const key=prefix+name;selected.set(key,callback)
    return {dispose:async()=>{selected.delete(key)}}
  }
  let nativeCreates=0
  const ctx={app:{version:"2.2.5"},location:{directory:work},session:{hook:hook("session."),
    create:async()=>{nativeCreates++;throw Error("Unassigned host must not create a native session")}},
    tool:{hook:hook("tool.")},permission:{hook:hook("permission.")}}
  const close=await startUnassignedWorkerHost(ctx as never,root)
  try{
    for(const name of ["prompt","context","model.request","generate","compaction"])
      await assert.rejects(hooks.get("session."+name)!({sessionID:"ses_unbound"}))
    await assert.rejects(hooks.get("tool.execute.before")!({sessionID:"ses_unbound",tool:"shell"}))
    const permission:any={sessionID:"ses_unbound",action:"shell",effect:"allow"}
    await hooks.get("permission.evaluate")!(permission);assert.equal(permission.effect,"deny")
    const query=async(operation:string,authenticated=true)=>{
      const response=await fetch(selected.transportOrigin+"/native/v1",{method:"POST",headers:{"Content-Type":"application/json",
        ...(authenticated?{"X-Writhelm-Native-Proof":selected.transportProof}:{})},
        body:JSON.stringify({formatVersion:1,operation})})
      return {status:response.status,body:await response.json() as any}
    }
    const identity=await query("worker-startup-identity")
    assert.equal(identity.status,200)
    assert.equal(identity.body.result.hostId,selected.hostId)
    assert.equal(identity.body.result.originSessionID,"ses_origin")
    assert.equal(identity.body.result.assignmentReady,false)
    assert.equal(Object.hasOwn(identity.body.result,"sessionID"),false,"No invented worker-side controller session")
    const machine=new NativeWorkerMachineClient(selected)
    assert.equal((await machine.startup()).hostId,selected.hostId)
    await assert.rejects(machine.nativeApi(),"No discovery outside the explicitly supported native-profile layout")
    await assert.rejects(new NativeWorkerMachineClient({...selected,originSessionID:"ses_foreign"}).startup())
    assert.equal((await query("worker-startup-identity",false)).status,403)
    for(const operation of ["identity","identity-immutable","deliver","release","worker-proof","worker-native-api",
       "worker-runtime-identity","worker-assignment-attach","worker-assignment-restore","worker-initial-prepare","worker-initial-deliver",
      "worker-initial-release","execution-admission","initial-proof"])
       assert.equal((await query(operation)).status,403)
    await assert.rejects(machine.attach("ses_unbound",id,"0",new AbortController().signal),
      "An authenticated machine proof is not an assignment binding or an installed runtime")
    const absent=await fetch(selected.transportOrigin+"/native/v1",{method:"POST",
      headers:{"Content-Type":"application/json","X-Writhelm-Native-Proof":selected.transportProof},
      body:JSON.stringify({formatVersion:1,operation:"worker-proof",assignmentId:id,executionGeneration:"0"})})
    assert.equal(absent.status,200)
    assert.equal((await absent.json() as any).result,null,"A running host cannot manufacture a missing passive receiver")
    assert.equal(nativeCreates,0)
    const custody=new LinuxNativeCustody(path.join(root,"bootstrap"),[work]);await custody.initialize()
    assert.equal((await custody.scan("automatic-session")).length,0,"No planner-enrollment intent is retained")
    assert.equal(await custody.read("worker-service-link","current"),undefined,"A machine request cannot choose its own service or credential")
    const otherWork=path.join(area,"another-location");await fs.mkdir(otherWork,{mode:0o700})
    const otherHooks=new Map<string,(event:any)=>Promise<unknown>>()
    const other={...ctx,location:{directory:otherWork},session:{...ctx.session,hook:hook("session.",otherHooks)},
      tool:{hook:hook("tool.",otherHooks)},permission:{hook:hook("permission.",otherHooks)}}
     const closeOther=await startUnassignedWorkerHost(other as never,root)
     try{
       const retained=new LinuxNativeCustody(path.join(root,"native"),[work]);await retained.initialize()
       const epoch=createHash("sha256").update(JSON.stringify(["native-logical-host-v2",
         selected.storeId,selected.projectId,selected.hostId])).digest("hex")
       await retained.retain("session","ses_retained",JSON.stringify({kind:"native-session-v1",
         sessionID:"ses_retained",scope:"assignment",hostId:selected.hostId,epoch}))
       const pending=hooks.get("session.context")!({sessionID:"ses_retained"})
       const rejected=assert.rejects(pending,/worker-runtime-recovery-readiness-held/)
       await close()
       await rejected
       assert.equal(hooks.size,0)
      assert.equal((await query("worker-startup-identity")).status,200,
        "Another native location shares only the operational host listener, not a planner")
      await assert.rejects(otherHooks.get("session.prompt")!({sessionID:"ses_other_location"}))
    }finally{await closeOther()}
    assert.equal(otherHooks.size,0)
  }finally{await close()}
  assert.equal(hooks.size,0)
})
