// SPDX-License-Identifier: AGPL-3.0-only
// MOCK native instructions/service frames. Real HTTP and installed-native checks are separate.
import test from "node:test"
import assert from "node:assert/strict"
import {deliverNativeAssignmentContext} from "../src/native-assignment-context.js"

function fixture(){
  const entries=[{key:"writhelm-task",value:"Exact task — обязательный контекст"},
    {key:"writhelm-source",value:"Full mandatory clause, not a summary"}]
  const binding={scope:"assignment",sessionID:"ses_worker",assignmentId:"assignment",executionGeneration:"0",bindingJSON:"exact binding"}
  let packet=JSON.stringify(entries),revoked=false,lost=false,puts=0,reads=0,afterPut=()=>{}
  const stored=new Map<string,string>([["unrelated-native","retain me"]])
  const frame=()=>({assignmentId:"assignment",executionGeneration:"0",bindingJSON:"exact binding",
    profileRecordJSON:'{"permissions":[]}',packet})
  const registry={inspect:async(id:string)=>{assert.equal(id,"ses_worker");return binding},
    assignmentContext:async(id:string)=>{assert.equal(id,"ses_worker");reads++;if(revoked)throw Error("MOCK revoked");return frame()}}
  const native={instructions:{entry:{list:async()=>[...stored].map(([key,value])=>({key,value})),
    put:async({sessionID,key,value}:{sessionID:string;key:string;value:string})=>{
      assert.equal(sessionID,"ses_worker");puts++;stored.set(key,value);afterPut()
      if(lost){lost=false;throw Error("MOCK lost original instruction reply")}
    }}}}
  const deliver=(signal=new AbortController().signal)=>deliverNativeAssignmentContext(native as never,registry as never,"ses_worker",signal)
  return {entries,stored,deliver,get puts(){return puts},get reads(){return reads},
    packet:(value:string)=>{packet=value},revoke:()=>{revoked=true},lose:()=>{lost=true},
    afterPut:(callback:()=>void)=>{afterPut=callback}}
}
test("full service packet arrives before any launch/readiness/tool permission, exact replay does not rewrite instructions",async()=>{
  const f=fixture(),first=await f.deliver()
  assert.equal(first.executionGranted,false);assert.equal(first.entries,2)
  for(const entry of f.entries)assert.equal(f.stored.get(entry.key),entry.value)
  assert.equal(f.stored.get("unrelated-native"),"retain me")
  assert.equal(f.puts,2)
  assert.deepEqual(await f.deliver(),first);assert.equal(f.puts,2)
})
test("malformed, duplicate or conflicting packets refuse before instruction effects",async()=>{
  for(const malformed of ["[]",JSON.stringify([{key:"writhelm-task",value:"ok"},{key:"writhelm-source",value:7}]),
    JSON.stringify([{key:"writhelm-task",value:"a"},{key:"writhelm-task",value:"b"}])]){
    const f=fixture();f.packet(malformed);await assert.rejects(f.deliver());assert.equal(f.puts,0)
  }
  const f=fixture();f.stored.set("writhelm-task","different existing contract")
  await assert.rejects(f.deliver());assert.equal(f.puts,0);assert.equal(f.stored.get("writhelm-task"),"different existing contract")
})
test("lost instruction acknowledgement reconciles exact native content without repeating the put",async()=>{
  const f=fixture();f.lose();await assert.rejects(f.deliver());assert.equal(f.puts,1)
  await f.deliver();assert.equal(f.puts,2,"Only the remaining entry is written")
})
test("revocation, packet change and cancellation stop delivery without claiming success or launch",async()=>{
  const revoked=fixture();revoked.revoke();await assert.rejects(revoked.deliver());assert.equal(revoked.puts,0)
  const during=fixture();during.afterPut(()=>during.revoke())
  await assert.rejects(during.deliver());assert.equal(during.puts,1)
  const changed=fixture();changed.afterPut(()=>changed.packet(JSON.stringify([{key:"writhelm-task",value:"changed"}])))
  await assert.rejects(changed.deliver());assert.equal(changed.puts,1)
  const abort=new AbortController();abort.abort()
  const cancelled=fixture();await assert.rejects(cancelled.deliver(abort.signal));assert.equal(cancelled.puts,0)
})
