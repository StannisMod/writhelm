// SPDX-License-Identifier: AGPL-3.0-only
// Ordered reconstruction ports are model-free doubles, not native fencing evidence.
import test from "node:test"
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {restoreRetainedWorkerSessions} from "../src/native-worker-coordinator.js"

function fixture(){
  const sessions=["ses_recovery_a","ses_recovery_b"],events:string[]=[],holds:string[]=[]
  const abort=new AbortController()
  const records=new Map(sessions.map(sessionID=>[sessionID,{sessionID,scope:"assignment",hostId:"host",
    assignmentId:sessionID,executionGeneration:"0",bindingJSON:"original",workRoot:"original",epoch:"original"}]))
  let edge:(stage:string,session?:string)=>void=()=>{}
  const custody={async scan(){return sessions.map(sessionID=>({raw:JSON.stringify({sessionID,scope:"assignment"}),
    keyDigest:createHash("sha256").update(sessionID).digest("hex")}))},
    async retain(_kind:string,key:string){holds.push(key)}}
  const registry={async inspect(sessionID:string){events.push("inspect:"+sessionID);edge("inspect",sessionID);return records.get(sessionID)}}
  const machine={async attach(sessionID:string){events.push("attach:"+sessionID);edge("attach",sessionID)},
    async restore(sessionID:string){events.push("restore:"+sessionID);edge("restore",sessionID)
      return [{sessionID,intentId:"original",phase:"active-admission-restored"}]}}
  const run=()=>restoreRetainedWorkerSessions({custody: custody as never,registry:registry as never,
    machine:machine as never,hostId:"host",signal:abort.signal,connect:async()=>{events.push("connect");edge("connect")}})
  return {sessions,events,holds,records,abort,run,edge(fn:typeof edge){edge=fn}}
}
test("retained recovery rechecks bindings after connection, preserves selectors and can reopen twice",async()=>{
  const f=fixture(),before=JSON.stringify([...f.records])
  for(let i=0;i<2;i++){
    const result=await f.run()
    assert.deepEqual(result.restored,f.sessions);assert.deepEqual(result.held,[])
  }
  assert.equal(JSON.stringify([...f.records]),before)
  assert.equal(f.events.filter(e=>e==="connect").length,2)
  assert.ok(f.events.indexOf("restore:"+f.sessions[0])>f.events.indexOf("connect"))
})
test("changed binding, host, epoch or work area at connection holds only the affected session",async()=>{
  for(const field of ["bindingJSON","hostId","epoch","workRoot","executionGeneration","assignmentId"]){
    const f=fixture()
    f.edge(stage=>{if(stage==="connect")Object.assign(f.records.get(f.sessions[0]!)!,{[field]:"changed"})})
    const result=await f.run()
    assert.deepEqual(result.restored,[f.sessions[1]])
    assert.deepEqual(result.held,[{sessionID:f.sessions[0],stage:"initial-admission-restoration"}])
    assert.ok(!f.events.includes("restore:"+f.sessions[0]))
  }
})
test("missing session and failed attach are scoped; failed connection never releases initial admission",async()=>{
  for(const mode of ["missing","attach","connect"]){
    const f=fixture()
    if(mode==="missing")f.records.delete(f.sessions[0]!)
    f.edge((stage,sid)=>{if(stage===mode&&(mode==="connect"||sid===f.sessions[0]))throw Error("unavailable")})
    const result=await f.run()
    assert.deepEqual(result.restored,mode==="connect"?[]:[f.sessions[1]])
    if(mode==="connect")assert.ok(!f.events.some(e=>e.startsWith("restore:")))
  }
})
test("interruption at each awaited stage aborts recovery without releasing later stages; reopening retains identities",async()=>{
  for(const boundary of ["inspect","attach","connect","restore"]){
    const f=fixture(),before=JSON.stringify([...f.records])
    f.edge(stage=>{if(stage===boundary)f.abort.abort(Error("interrupted"))})
    await assert.rejects(f.run,/interrupted/)
    assert.equal(JSON.stringify([...f.records]),before)
    if(boundary!=="restore")assert.ok(!f.events.some(e=>e.startsWith("restore:")))
    assert.deepEqual(f.holds,[])
  }
})
