// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { createHash } from "node:crypto"
import path from "node:path"
import { NativeRuntimeClient,ReviewCompatibilityAssessmentRequired,NativeRuntimeReadHold } from "../src/native-runtime-client.js"
import * as fs from "node:fs/promises"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {resultSubmissionPreflight} from "../src/native-runtime.js"
import {nativeTestRoot} from "./native-test-root.js"

const id = "00000000-0000-0000-0000-000000000001"
const token = `wh1.${id}.${id}.${Buffer.alloc(32, 1).toString("base64url")}`
const proof = Buffer.alloc(32, 2).toString("base64url")
const subject = { assignmentId: id, executionGeneration: "9223372036854775807", bindingJSON: "exact retained binding" }

test("result retry after ingress refusal reconciles positive retention read-only; absent/unknown/revoked proofs never redispatch retention",async()=>{
  const base=nativeTestRoot()
  for(const state of ["complete","absent","unknown","conflict","revoked","revoked-during-proof"]){
    const root=await fs.mkdtemp(path.join(base,"result-retry-")),work=path.join(root,"work");await fs.mkdir(work)
    const custody=new LinuxNativeCustody(path.join(root,"private"),[work]);await custody.initialize()
    const snapshot={repositoryId:id,commit:{algorithm:"sha1",hex:"a".repeat(40)},
      tree:{algorithm:"sha1",hex:"b".repeat(40)},dirtyContentDigest:null,retainedLocatorId:id}
    const retained={formatVersion:1,assignmentId:id,generation:"0",executionId:id,snapshot}
    const stored=state==="conflict"?{...retained,executionId:"00000000-0000-0000-0000-000000000002"}:retained
    if(state!=="absent")await custody.retain("result-retention",id,JSON.stringify(stored))
    if(["complete","conflict","revoked","revoked-during-proof"].includes(state))
      await custody.retain("result-retention-receipt",id,JSON.stringify(stored))
    let verifies=0,effects=0,permits=0
    const registry={originalResultReceipt:async()=>"missing",inspect:async()=>({scope:"assignment",
      assignmentId:id,executionGeneration:"0"}),retentionPermit:async()=>{
        permits++;return state!=="revoked"&&(state!=="revoked-during-proof"||permits===1)}}
    const worker={resultDiffProof:async()=>({preparationJSON:JSON.stringify({
      intendedExecution:{nativeSessionId:"ses_result_retry",executionId:id}})}),
      resultRetentionWorktree:async()=>{effects++;throw Error("retry must not observe a new retention effect")}}
    const witness={verifyRetainedRef:async()=>{verifies++},
      qualifySource:async()=>{effects++;throw Error("retry must not qualify another retention")},
      pinRetainedRefOnce:async()=>{effects++;throw Error("retry must not pin another ref")}}
    const preflight=resultSubmissionPreflight(registry as never,custody,work,()=>worker as never,()=>witness as never)
    const raw=JSON.stringify({operation:"submit_result",payload:{data:{
      assignment:{assignmentId:id,generation:0},artifacts:[snapshot]}}})
    const run=()=>preflight(raw,false,{sessionID:"ses_result_retry",signal:new AbortController().signal} as never)
    if(state==="complete")await run()
    else await assert.rejects(run,state)
    assert.equal(effects,0)
    assert.equal(verifies,["complete","revoked-during-proof"].includes(state)?1:0)
    assert.equal(permits,["complete","revoked-during-proof"].includes(state)?2:1)
  }
})

test("v2 progress projections cross ingress only for their declared operation and retain closed shapes",async()=>{
  const taskReferenceJSON=JSON.stringify({family:"task-revisions",key:{projectId:id,taskId:id,revision:0},digest:"a".repeat(64)})
  let value:any={formatVersion:2,basis:{},controllerId:id,taskReferenceJSON,plans:[],integrationStates:[],notices:[]}
  const client=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,
    async()=>new Response(JSON.stringify(value)))
  assert.deepEqual((await client.plannerTaskProgress(token,taskReferenceJSON,new AbortController().signal)).notices,[])
  await assert.rejects(client.identity(token),"v2 is not a blanket relaxation for identity responses")
  value={...value,unexpected:true}
  await assert.rejects(client.plannerTaskProgress(token,taskReferenceJSON,new AbortController().signal))
  delete value.unexpected;value.notices=[{kind:"worker-memory-available",reference:{family:"memory",
    key:{projectId:id,id,revision:0},digest:"b".repeat(64)}}]
  assert.equal((await client.plannerTaskProgress(token,taskReferenceJSON,new AbortController().signal)).notices.length,1)
})

test("explicit ingress refusal retries identical read bytes, while cancellation and unavailable never imply an effect",async()=>{
  const requests:string[]=[]
  const client=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,async(_url,init)=>{
    requests.push(String(init!.body))
    return requests.length===1?new Response("",{status:429}):
      new Response(JSON.stringify({formatVersion:1,kind:"passive-preparation-connected"}))
  })
  await client.connectWorkerPreparation(token)
  assert.equal(requests.length,2);assert.equal(requests[0],requests[1])
  const abort=new AbortController();let calls=0
  const cancelled=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,async()=>{
    calls++;abort.abort();return new Response("",{status:429})
  })
  await assert.rejects(cancelled.connectWorkerPreparation(token,abort.signal))
  assert.equal(calls,1)
  const unavailable=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,async()=>{
    calls++;return new Response("",{status:503})
  })
  await assert.rejects(unavailable.connectWorkerPreparation(token),NativeRuntimeReadHold)
  assert.equal(calls,2)
})

test("passive worker connection cannot be mistaken for a full execution runtime",async()=>{
  let kind="runtime-connected"
  const requests:string[]=[]
  const client=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,async(_url,init)=>{
    requests.push(init!.body as string)
    return new Response(JSON.stringify({formatVersion:1,kind}),{status:200})
  })
  await assert.rejects(client.connectWorkerPreparation(token))
  kind="passive-preparation-connected"
  await client.connectWorkerPreparation(token)
  assert.equal(new Set(requests).size,1)
  assert.equal(JSON.parse(requests[0]!).operation,"connect-worker-preparation")
})

test("private worker profile binds the originating chat and a distinct protected host without choosing launch authority",async()=>{
  const work=path.resolve("original-source"),root=path.resolve("separate-worker")
  const profile={formatVersion:1,kind:"worker-host-profile-v1",storeId:id,projectId:id,controllerId:id,
    originHostId:id,originSessionID:"ses_original",originEpoch:"a".repeat(64),workRoot:work,root,
    hostId:"00000000-0000-0000-0000-000000000002",transportOrigin:"http://127.0.0.1:12346",
    serviceProof:Buffer.alloc(32,3).toString("base64url"),transportProof:Buffer.alloc(32,4).toString("base64url")}
  let reply:Record<string,unknown>=profile,calls=0
  const client=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,async(url,init)=>{
    calls++
    assert.equal(url,"http://127.0.0.1:12345/internal/native/v1")
    assert.equal(new Headers(init?.headers).get("authorization"),"Bearer "+token)
    assert.equal(new Headers(init?.headers).get("x-writhelm-native-proof"),proof)
    assert.deepEqual(JSON.parse(init!.body as string),{formatVersion:1,projectId:id,operation:"worker-host-profile"},
      "Model/caller fields cannot select another host, chat, root or credential")
    return new Response(JSON.stringify(reply),{status:200})
  })
  const selected=await client.workerHostProfile(token,"ses_original",work)
  assert.equal(selected.hostId,profile.hostId);assert.ok(Object.isFrozen(selected))
  for(const change of [
    {originSessionID:"ses_other"},{originHostId:profile.hostId},{hostId:id},{projectId:profile.hostId},
    {workRoot:path.resolve("foreign-source")},{root:work},{root:path.join(work,"overlap")},
    {transportOrigin:"http://example.invalid:12346"},{serviceProof:proof},
    {transportProof:profile.serviceProof},{extra:"unaccepted"},
  ]){
    reply={...profile,...change}
    await assert.rejects(client.workerHostProfile(token,"ses_original",work))
  }
  assert.equal(calls,12)
})

test("composed-review hold exposes only the allowlisted reason, without effect retry or server prose",async()=>{
  let mode="required",requests=0
  const server=createServer(async(request,response)=>{
    requests++;for await(const _part of request){}
    response.writeHead(409,{"Content-Type":"application/json"})
    response.end(mode==="oversized"?"x".repeat(5000):JSON.stringify({formatVersion:1,kind:"error",
      code:mode==="required"?"REVIEW_COMPATIBILITY_ASSESSMENT_REQUIRED":"PRIVATE_SERVER_SENTINEL"}))
  })
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve))
  try{
    const address=server.address();assert.ok(address&&typeof address!=="string")
    const client=new NativeRuntimeClient(`http://127.0.0.1:${address.port}`,proof,id,id,id,id)
    await assert.rejects(client.candidateReviewPreparation(token,"{}",id,id),error=>
      error instanceof ReviewCompatibilityAssessmentRequired&&error.message==="REVIEW_COMPATIBILITY_ASSESSMENT_REQUIRED")
    assert.equal(requests,1)
    for(mode of ["private","oversized"]){
      await assert.rejects(client.candidateReviewPreparation(token,"{}",id,id),error=>{
        assert.ok(error instanceof Error);assert.equal(error.message.includes("PRIVATE_SERVER_SENTINEL"),false)
        assert.equal(error instanceof ReviewCompatibilityAssessmentRequired,false);return true
      })
    }
    assert.equal(requests,3)
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))}
})

test("review ticket transport uses authenticated candidate route and rejects changed subject or digest",async()=>{
  const ticketJSON=JSON.stringify({formatVersion:1,reviewId:id,contextId:id}) // Explicit MOCK service ticket, protocol test only.
  let mode="valid",requests=0
  const server=createServer(async(request,response)=>{
    requests++;assert.equal(request.url,"/internal/native/candidate/v1")
    assert.equal(request.headers.authorization,`Bearer ${token}`)
    assert.equal(request.headers["x-writhelm-native-proof"],proof)
    const chunks:Buffer[]=[];for await(const part of request)chunks.push(Buffer.from(part))
    const input=JSON.parse(Buffer.concat(chunks).toString("utf8"))
    assert.equal(input.operation,"candidate-review-ticket");assert.equal(input.ticketJSON,ticketJSON)
    const returned=mode==="changed"?JSON.stringify({formatVersion:1,reviewId:id,contextId:"different"}):ticketJSON
    response.setHeader("Content-Type","application/json")
    response.end(JSON.stringify({formatVersion:1,kind:"candidate-review-ticket",ticketJSON:returned,
      ticketDigest:mode==="bad-digest"?"0".repeat(64):createHash("sha256").update(returned).digest("hex")}))
  })
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve))
  try{
    const address=server.address();assert.ok(address&&typeof address!=="string")
    const client=new NativeRuntimeClient(`http://127.0.0.1:${address.port}`,proof,id,id,id,id)
    assert.equal((await client.issueCandidateReviewTicket(token,ticketJSON)).ticketJSON,ticketJSON)
    mode="changed";await assert.rejects(client.issueCandidateReviewTicket(token,ticketJSON))
    mode="bad-digest";await assert.rejects(client.issueCandidateReviewTicket(token,ticketJSON))
    const before=requests;await assert.rejects(client.issueCandidateReviewTicket(token,"x".repeat(262145)));assert.equal(requests,before)
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))}
})

test("real local HTTP client preserves exact generation and refuses inconsistent service permits", async () => {
  let reply: Record<string, unknown> = { formatVersion: 1, basis: {}, active: true, prepare: false,
    dispatch: false, pause: false, delivery: false, quiescent: false, freshEnvelope: false, freshPause: false, bindingJSON: subject.bindingJSON, nativeHostId: id,
    nativeSessionId: "ses_fixture", intentId: null, intentOperation: null, attemptId: null, envelopeDigest: null }
  let received: Record<string, unknown> | undefined
  let rateLimited = 0
  const server = createServer(async (request, response) => {
    assert.equal(request.url, "/internal/native/v1")
    assert.equal(request.headers.authorization, `Bearer ${token}`)
    assert.equal(request.headers["x-writhelm-native-proof"], proof)
    const parts: Buffer[] = []
    for await (const part of request) parts.push(Buffer.from(part))
    received = JSON.parse(Buffer.concat(parts).toString("utf8"))
    if (rateLimited > 0) { rateLimited--; response.writeHead(429); response.end("{}"); return }
    response.setHeader("Content-Type", "application/json")
    response.end(JSON.stringify(reply))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  try {
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    const client = new NativeRuntimeClient(`http://127.0.0.1:${address.port}`, proof, id, id, id, id)
    assert.equal((await client.status(token, subject)).active, true)
    assert.equal(received?.executionGeneration, subject.executionGeneration)
    const valid = { ...reply }
    for (const invalid of [
      { bindingJSON: null }, { bindingJSON: "different binding" }, { nativeHostId: null },
      { intentOperation: "invented" }, { intentOperation: "pause" },
      { quiescent: true },
    ]) {
      reply = { ...valid, ...invalid }
      await assert.rejects(client.status(token, subject), /unavailable or forbidden/)
    }
    reply = { ...valid, active: false, bindingJSON: null, nativeHostId: null, nativeSessionId: null }
    assert.equal((await client.status(token, subject)).active, false)
    reply = valid; rateLimited = 3 // more than the former two retries; read-only admission still recovers
    assert.equal((await client.status(token, subject)).active, true) // bounded read recapture, not an effect retry
    const preparationId="11111111-1111-4111-8111-111111111111",startId="22222222-2222-4222-8222-222222222222"
    const task={projectId:id,taskId:id,revision:0},manifest={family:"input-manifests",key:{projectId:id,id},digest:"a".repeat(64)},profile={projectId:id,profileId:id,revision:0},resource={projectId:id,resourceId:id}
    const plan={family:"dispatch-plans",key:{projectId:id,id},payload:{projectId:id,planId:id,controllerId:id,entries:[{preparationId,startId,task,manifest,profile,resources:[resource]}]}}
    const entry={preparationId,startId,futureReady:false,claimsAvailable:true,closedJSON:null,taskJSON:JSON.stringify({family:"task-revisions",key:task}),selectionJSON:JSON.stringify({task,manifest,profile,resources:[{resource,expectedGeneration:null}],reviewSubjects:[]})}
    const digest=createHash("sha256").update(JSON.stringify(plan)).digest("hex")
    const attempt={family:"dispatch-attempts",key:{projectId:id,id:preparationId},payload:{preparationId,plan:{family:"dispatch-plans",key:{projectId:id,id},digest}}}
    reply={formatVersion:1,basis:{},planJSON:JSON.stringify(plan),entries:[entry],activeAssignments:[],attemptsJSON:[JSON.stringify(attempt)]}
    assert.equal((await client.dispatchContext(token,id)).entries[0].preparationId,preparationId)
    assert.equal(received?.operation,"dispatch-context")
    reply={...reply,attemptsJSON:[JSON.stringify({...attempt,key:{projectId:id,id:startId}})]}
    await assert.rejects(client.dispatchContext(token,id),/unavailable or forbidden/)
    reply={...reply,attemptsJSON:[JSON.stringify(attempt)]}
    reply={...reply,entries:[{...entry,startId:preparationId}]}
    await assert.rejects(client.dispatchContext(token,id),/unavailable or forbidden/)
    reply={...reply,entries:[{...entry,selectionJSON:JSON.stringify({task,manifest,profile,resources:[],reviewSubjects:[]})}]}
    await assert.rejects(client.dispatchContext(token,id),/unavailable or forbidden/)
    reply={...reply,planJSON:JSON.stringify({...plan,key:{projectId:id,id:preparationId}}),entries:[entry]}
    await assert.rejects(client.dispatchContext(token,id),/unavailable or forbidden/)
    reply={formatVersion:1,kind:"hold"}
    assert.equal(await client.reservationRetryEligibility(token,"original reservation"),"hold")
    assert.equal(received?.operation,"reservation-retry");assert.equal(received?.reservationJSON,"original reservation")
    reply={formatVersion:1,kind:"definitive-refusal"}
    assert.equal(await client.reservationRetryEligibility(token,"original reservation"),"definitive-refusal")
    reply={formatVersion:1,kind:"retry-now"}
    await assert.rejects(client.reservationRetryEligibility(token,"original reservation"),/unavailable or forbidden/)
    const cancel = new AbortController(); cancel.abort()
    await assert.rejects(client.status(token, subject, null, cancel.signal))
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }
})

test("receipt channel is separately bounded and carries escaped full-size commands",async()=>{
  let requests=0,route="",received=""
  const fetcher=(async(url,init)=>{
    requests++;route=String(url);received=String(init?.body)
    return new Response(JSON.stringify({formatVersion:1,kind:"missing"}),{status:200})
  }) as typeof fetch
  const client=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,fetcher)
  const command="\\".repeat(2*1024*1024)
  assert.equal(await client.originalResultReceipt(token,command),"missing")
  assert.equal(route,"http://127.0.0.1:12345/internal/native/receipt/v1")
  assert.equal(JSON.parse(received).commandJSON,command)
  assert.ok(Buffer.byteLength(received)>2*1024*1024)
  await assert.rejects(client.originalResultReceipt(token,command+"x"))
  assert.equal(requests,1)
})

test("dependent projection checks the exact plan, materialization, closure and successor manifest",async()=>{
  const prep="11111111-1111-4111-8111-111111111111",start="22222222-2222-4222-8222-222222222222"
  const matId="33333333-3333-4333-8333-333333333333",closeId="44444444-4444-4444-8444-444444444444"
  const task={projectId:id,taskId:id,revision:0},nextTask={...task,revision:1}
  const originalManifest={family:"input-manifests",key:{projectId:id,id},digest:"a".repeat(64)}
  const profile={projectId:id,profileId:id,revision:0},resource={projectId:id,resourceId:id}
  const plan={family:"dispatch-plans",key:{projectId:id,id},payload:{projectId:id,planId:id,controllerId:id,
    entries:[{preparationId:prep,startId:start,task,manifest:originalManifest,profile,resources:[resource],futureDependencies:[{producer:task,readiness:"implemented"}]}]}}
  const planJSON=JSON.stringify(plan),ref=(family:string,key:unknown,raw:string)=>({family,key,digest:createHash("sha256").update(raw).digest("hex")})
  const materialization={family:"dispatch-materializations",key:{projectId:id,id:matId},payload:{requestKey:matId,operation:"materialize_dispatch_dependency",
    payload:{plan:ref("dispatch-plans",plan.key,planJSON),task,newTask:nextTask}}}
  const materializationJSON=JSON.stringify(materialization),manifest={family:"input-manifests",key:{projectId:id,id:closeId},payload:{task:nextTask,knownGaps:[]}}
  const manifestJSON=JSON.stringify(manifest),closure={family:"dispatch-closures",key:{projectId:id,id:closeId},payload:{command:{requestKey:closeId,
    operation:"close_dispatch_inputs",payload:{materialization:ref("dispatch-materializations",materialization.key,materializationJSON),manifest:manifest.key}}}}
  const next={task:nextTask,manifest:ref("input-manifests",manifest.key,manifestJSON),profile,resources:[{resource,expectedGeneration:null}],reviewSubjects:[]}
  const closed={materializationJSON,closureJSON:JSON.stringify(closure),taskJSON:JSON.stringify({family:"task-revisions",key:nextTask}),manifestJSON,selectionJSON:JSON.stringify(next)}
  const entry={preparationId:prep,startId:start,futureReady:true,claimsAvailable:true,closedJSON:JSON.stringify(closed),
    taskJSON:JSON.stringify({family:"task-revisions",key:task}),selectionJSON:JSON.stringify({task,manifest:originalManifest,profile,resources:[{resource,expectedGeneration:null}],reviewSubjects:[]})}
  let reply={formatVersion:1,basis:{},planJSON,entries:[entry],activeAssignments:[],attemptsJSON:[]}
  const client=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,(async()=>new Response(JSON.stringify(reply))) as typeof fetch)
  assert.equal((await client.dispatchContext(token,id)).entries[0].closedJSON,entry.closedJSON)
  reply={...reply,entries:[{...entry,closedJSON:JSON.stringify({...closed,manifestJSON:JSON.stringify({...manifest,payload:{...manifest.payload,knownGaps:["open"]}})})}]}
  await assert.rejects(client.dispatchContext(token,id))
  reply={...reply,entries:[{...entry,closedJSON:JSON.stringify({...closed,materializationJSON:materializationJSON.replace('"revision":1','"revision":2')})}]}
  await assert.rejects(client.dispatchContext(token,id))
})

test("admission-held refusals are not re-entered in a sub-second spread and recover on one recheck",async()=>{
  // T1 + cross-table pin (H1-DISPATCH-REFUSAL-RECOVERY-001). The closed service wire table is
  // pinned server-side in HttpAdapterRefusalWirePinTest (HttpAdapter.refusalWire); this is the
  // adapter-side half: exactly these four 429 body codes mean held leases/budget, so the client
  // allows one bounded second-scale recheck, then a read-only NativeRuntimeReadHold — never the
  // historical 48-attempt sub-second spread that fed the measured 2026-12-29 saturation loop.
  const heldCodes=["ADMISSION_TOTAL","ADMISSION_STATEFUL","ADMISSION_CONTROL","ADMISSION_BYTES"]
  for(const code of heldCodes.slice(0,2)){
    let calls=0
    const client=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,async()=>{
      calls++
      return new Response(JSON.stringify({formatVersion:1,kind:"error",code}),{status:429})
    })
    await assert.rejects(client.connectWorkerPreparation(token),NativeRuntimeReadHold)
    assert.equal(calls,2,`sustained ${code} permits exactly one bounded recheck`)
  }
  let calls=0
  const recovered=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,async()=>{
    calls++
    return calls===1?new Response(JSON.stringify({formatVersion:1,kind:"error",code:"ADMISSION_BYTES"}),{status:429}):
      new Response(JSON.stringify({formatVersion:1,kind:"passive-preparation-connected"}))
  })
  await recovered.connectWorkerPreparation(token)
  assert.equal(calls,2,"a transient admission-held refusal recovers on the single recheck")
  for(const legacy of [JSON.stringify({formatVersion:1,kind:"error",code:"RATE_LIMIT"}),"","not json"]){
    let legacyCalls=0
    const spread=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,async()=>{
      legacyCalls++
      return legacyCalls<3?new Response(legacy,{status:429}):
        new Response(JSON.stringify({formatVersion:1,kind:"passive-preparation-connected"}))
    })
    await spread.connectWorkerPreparation(token)
    assert.equal(legacyCalls,3,`legacy/unparseable refusal body ${JSON.stringify(legacy)} keeps the spread semantics`)
  }
  // FENCED completes the shared cross-table (K1 pins UNAVAILABLE→503 server-side): a 503 is
  // never spread and never admission-held — one attempt, then a read hold.
  let fencedCalls=0
  const fenced=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,async()=>{
    fencedCalls++
    return fencedCalls<3?new Response(JSON.stringify({formatVersion:1,kind:"error",code:"UNAVAILABLE"}),{status:503}):
      new Response(JSON.stringify({formatVersion:1,kind:"passive-preparation-connected"}))
  })
  await assert.rejects(fenced.connectWorkerPreparation(token),NativeRuntimeReadHold)
  assert.equal(fencedCalls,1,"an UNAVAILABLE (503) refusal holds the read immediately, no spread")
})

test("final read-hold exhaustion writes exactly one bounded redacted stderr line",async()=>{
  // P1c (H1-DISPATCH-REFUSAL-RECOVERY-001): the incident loop was invisible on every surface,
  // including the plugin's own stderr. Final ReadHold exhaustion must write exactly one fixed,
  // credential-free line; nothing else in this module writes stderr.
  let calls=0
  const seen:string[]=[]
  const originalWrite=process.stderr.write
  process.stderr.write=((chunk:unknown)=>{ try{
    const text=typeof chunk==="string"?chunk:Buffer.from(chunk as ArrayBuffer).toString("utf-8")
    if(text.startsWith("Writhelm native ingress"))seen.push(text)
  }catch{/* never fail the test on stderr capture */} return true }) as unknown as typeof process.stderr.write
  try{
    const client=new NativeRuntimeClient("http://127.0.0.1:12345",proof,id,id,id,id,async()=>{
      calls++
      return new Response(JSON.stringify({formatVersion:1,kind:"error",code:"ADMISSION_TOTAL"}),{status:429})
    })
    await assert.rejects(client.connectWorkerPreparation(token),NativeRuntimeReadHold)
  }finally{process.stderr.write=originalWrite}
  assert.equal(calls,2)
  assert.equal(seen.length,1)
  assert.equal(seen[0],"Writhelm native ingress read held (429) after 2 attempt(s); the read stopped pending admission recovery\n")
  assert.ok(!seen[0]!.includes("wh1."), "never a credential in the log line")
})
