// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createServer } from "node:http"
import { createHash } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { NativeCredentialRegistry } from "../src/native-credentials.js"
import { NativeRuntimeClient, NativeRuntimeReadHold } from "../src/native-runtime-client.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { LinuxWorkRequestCustody } from "../src/connected-tools.js"
import { ProtectedNativeBridge } from "../src/native-bridge.js"
import { ConnectedNativeAdapter } from "../src/connected-native.js"
import { listenNativeTransport } from "../src/native-transport.js"
import type { SessionApi } from "@opencode/client/promise/api"
import {nativeTestRoot} from "./native-test-root.js"

const id = "00000000-0000-0000-0000-000000000001"
const other = "00000000-0000-0000-0000-000000000002"

test("native read retry exhaustion preserves a sanitized admission hold and original request",async()=>{
  const requests:string[]=[]
  const client=new NativeRuntimeClient("http://127.0.0.1:12345",Buffer.alloc(32,2).toString("base64url"),id,id,id,id,
    (async(_url,init)=>{requests.push(init!.body as string);return new Response("private-response-sentinel",{status:429})}) as typeof fetch)
  await assert.rejects(client.identity(`wh1.${id}.${other}.${Buffer.alloc(32,3).toString("base64url")}`),error=>{
    assert.ok(error instanceof NativeRuntimeReadHold);assert.equal(error.status,429)
    assert.equal(error.message.includes("private-response-sentinel"),false);return true
  })
  assert.equal(requests.length,49,"One read plus the documented finite 48-refusal ingress budget; no widened budget")
  assert.equal(new Set(requests).size,1,"Retry never invents another command/request payload")
})

test("real local credential transport with MOCK service policy/native session: prepare, bind, reopen, current identity loss", async () => {
  const configured =nativeTestRoot()
  assert.ok(configured)
  await fs.mkdir(configured, { recursive: true })
  const area = await fs.mkdtemp(path.join(configured, "native-registry-")), work = path.join(area, "work")
  await fs.mkdir(work)
  const custody = new LinuxNativeCustody(path.join(area, "private"), [work]); await custody.initialize()
  const requests = new LinuxWorkRequestCustody(path.join(area, "requests"), [work])
  const proof = Buffer.alloc(32, 2).toString("base64url")
  const workerProof=Buffer.alloc(32,3).toString("base64url")
  const workerProfile={formatVersion:1,kind:"worker-host-profile-v1",storeId:id,projectId:id,controllerId:id,
    originHostId:id,originSessionID:"ses_controller",originEpoch:"a".repeat(64),workRoot:work,root:path.join(area,"worker"),
    hostId:"00000000-0000-0000-0000-000000000003",transportOrigin:"http://127.0.0.1:43198",
    serviceProof:workerProof,transportProof:Buffer.alloc(32,4).toString("base64url")}
  let workerReads=0,workerConnects=0,initialReads=0,forgedInitialDispatch=false
  const workerKey="00000000-0000-0000-0000-000000000004"
  const workerSubject={assignmentId:"00000000-0000-0000-0000-000000000005",executionGeneration:"0",
    bindingJSON:JSON.stringify({family:"assignment-bindings",key:{projectId:id,assignmentId:"00000000-0000-0000-0000-000000000005",
      generation:0},digest:"b".repeat(64)})}
  let denyWorkerManager=false
  const generation = "9223372036854775807"
  const bindingJSON = `{"family":"assignment-bindings","key":{"projectId":"${id}","assignmentId":"${id}","generation":${generation}},"digest":"${"a".repeat(64)}"}`
  const subject = { assignmentId: id, executionGeneration: generation, bindingJSON }
  let deny = false, readHold=false, principal = id, nativeSessionId = "ses_fixture", location = work, pausing = false
  let envelopeDigest: string | null = null
  let freshEnvelope = false
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const part of request) chunks.push(Buffer.from(part))
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    const peerProof=request.headers["x-writhelm-native-proof"]
    assert.ok(peerProof===proof||peerProof===workerProof)
    const credentialId = request.headers.authorization!.split(".")[2]
    if(readHold){response.writeHead(503);response.end("private-response-sentinel");return}
    if (deny) { response.writeHead(403); response.end("{}"); return }
    response.setHeader("Content-Type", "application/json")
    const controller = credentialId === other
    if(peerProof===workerProof){
      if(["identity","source-identity"].includes(input.operation)){
        response.end(JSON.stringify({formatVersion:1,storeId:id,projectId:id,controllerId:id,nativeHostId:workerProfile.hostId,
          principalId:controller?id:workerKey,credentialId,scope:controller?"controller":"assignment",
          delegationId:controller?null:id,assignmentId:controller?null:workerSubject.assignmentId,
          executionGeneration:controller?null:"0"}));return
      }
      if(input.operation==="status"){
        assert.ok(controller||credentialId===workerKey)
        assert.equal(input.assignmentId,workerSubject.assignmentId)
        response.end(JSON.stringify({formatVersion:1,basis:{},active:false,quiescent:false,
          freshEnvelope:false,freshPause:false,prepare:controller&&!denyWorkerManager,dispatch:false,pause:false,delivery:false,
          bindingJSON:workerSubject.bindingJSON,nativeHostId:workerProfile.hostId,nativeSessionId:"ses_worker_fixture",
          intentId:null,intentOperation:null,attemptId:null,envelopeDigest:null}));return
      }
      if(input.operation==="initial-context"){
        assert.equal(credentialId,workerKey,"Worker reads with its own assignment credential, never a controller key")
        assert.equal(input.assignmentId,workerSubject.assignmentId)
        assert.equal(input.bindingJSON,workerSubject.bindingJSON)
        initialReads++
        response.end(JSON.stringify({formatVersion:1,basis:{},envelopeJSON:"MOCK service initial envelope",
          envelopeDigest:"c".repeat(64),packetJSON:'[{"key":"writhelm-task","value":"MOCK full service packet"}]',
          profileJSON:"MOCK profile without execution permissions",assignmentJSON:"MOCK bound assignment",
          intentJSON:"MOCK pending start",dispatch:forgedInitialDispatch,active:false}));return
      }
      if(input.operation==="assignment-context"){
        assert.equal(credentialId,workerKey)
        assert.deepEqual(Object.keys(input).sort(),["formatVersion","operation","projectId"],
          "No caller-selected assignment, controller or readiness flag")
        response.end(JSON.stringify({formatVersion:1,basis:{},...workerSubject,
          profileRecordJSON:"MOCK profile without tool permission",packet:'[{"key":"writhelm-task","value":"MOCK full service packet"}]'}));return
      }
      assert.equal(controller,true,"Primary coordination uses the actual bounded controller key")
      if(input.operation==="connect-worker-preparation"){
        workerConnects++;response.end(JSON.stringify({formatVersion:1,kind:"passive-preparation-connected"}));return
      }
      assert.equal(input.operation,"preparation-context")
      workerReads++
      response.end(JSON.stringify({formatVersion:1,basis:{},assignmentJSON:"MOCK exact worker assignment",
        intentJSON:"MOCK exact intent",taskJSON:"MOCK task",profileJSON:"MOCK profile",manifestJSON:"MOCK manifest"}));return
    }
    if(input.operation==="worker-host-profile"){assert.equal(controller,true);response.end(JSON.stringify(workerProfile));return}
    response.end(JSON.stringify(["identity","source-identity"].includes(input.operation) ? { formatVersion: 1, storeId: id, projectId: id,
      controllerId: id, nativeHostId: id, principalId: principal, credentialId, scope: controller ? "controller" : "assignment",
      delegationId: controller ? null : id, assignmentId: controller ? null : id,
      executionGeneration: controller ? null : subject.executionGeneration } : input.operation === "packet"
      ? { formatVersion: 1, envelopeDigest, bindingJSON: subject.bindingJSON, nativeHostId: id, nativeSessionId, freshEnvelope,
        instructions: [{ key: "writhelm-task", value: "fixture mandatory task" }] }
      : { formatVersion: 1, basis: {}, active: !pausing && !freshEnvelope, quiescent: false,
      freshEnvelope, freshPause: controller && !pausing, prepare: freshEnvelope, dispatch: !!envelopeDigest && !freshEnvelope,
      pause: pausing, delivery: !!envelopeDigest && !freshEnvelope, bindingJSON: subject.bindingJSON, nativeHostId: id,
      nativeSessionId, intentId: pausing ? id : null, intentOperation: pausing ? "pause" : null,
      attemptId: envelopeDigest ? id : null, envelopeDigest }))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  try {
    const address = server.address(); assert.ok(address && typeof address !== "string")
    const origin = `http://127.0.0.1:${address.port}`
    const service = new NativeRuntimeClient(origin, proof, id, id, id, id)
    let interrupts = 0
    const ctx = { app: { version: "2.2.5" }, session: { get: async ({ sessionID }: { sessionID: string }) =>
      ({ id: sessionID, location: { directory: location } }), interrupt: async () => { interrupts++; throw new Error("MOCK lost interrupt reply") } } } as unknown as Plugin.Context
    const registry = new NativeCredentialRegistry(ctx, custody, service, origin, requests, "a".repeat(64))
    const prepared = await registry.prepare(id, id)
    assert.deepEqual(await registry.prepare(id, id), prepared)
    assert.match(prepared.verifierDigest, /^[0-9a-f]{64}$/)
    assert.equal(Object.hasOwn(prepared, "token"), false)
    await assert.rejects(registry.bind("ses_fixture", id, work)) // assignment requires canonical subject
    nativeSessionId = "ses_other"
    await assert.rejects(registry.bind("ses_fixture", id, work, subject))
    nativeSessionId = "ses_fixture"
    await registry.bind("ses_fixture", id, work, subject)
    let hostReads=0
    const crossLocation=new NativeCredentialRegistry({...ctx,location:{directory:area}} as any,
      custody,service,origin,requests,"a".repeat(64),{get:async input=>{
        hostReads++;return ctx.session.get(input)
      }})
    assert.equal(await crossLocation.restore("ses_fixture"),true)
    assert.equal(hostReads,1,"A receiver outside the plugin location uses authenticated host session reads")
    const sameLocation=new NativeCredentialRegistry({...ctx,location:{directory:work}} as any,
      custody,service,origin,requests,"a".repeat(64),{get:async()=>{throw Error("Unexpected cross-location read")}})
    assert.equal(await sameLocation.restore("ses_fixture"),true)
    const actual = { sessionID: "ses_fixture", messageID: "msg_fixture", id: "call_fixture", signal: new AbortController().signal } as unknown as ToolContext
    const firstChannel=await registry.resolve(actual)
    assert.equal(firstChannel?.scope, "assignment")
    const readScope=JSON.parse(firstChannel!.readBinding!)
    assert.equal(readScope.storeId,id);assert.equal(readScope.projectId,id);assert.equal(readScope.sessionID,"ses_fixture")
    assert.equal(readScope.controllerId,id);assert.equal(readScope.delegationId,id)
    assert.equal(readScope.bindingJSON,subject.bindingJSON);assert.equal(firstChannel!.readBinding!.includes("wh1."),false)
    const reopened = new NativeCredentialRegistry(ctx, custody, service, origin, requests, "a".repeat(64))
    const reopenedChannel=await reopened.resolve(actual)
    assert.equal(reopenedChannel?.scope, "assignment");assert.equal(reopenedChannel!.readBinding,firstChannel!.readBinding)
    readHold=true
    await assert.rejects(reopened.resolve(actual),error=>error instanceof NativeRuntimeReadHold&&error.status===503)
    assert.equal(reopened.bound("ses_fixture"),true,"Transient read refusal is not an unbound session")
    readHold=false
    assert.equal((await reopened.resolve(actual))?.scope,"assignment")
    assert.deepEqual(await reopened.restoreAll(), ["ses_fixture"])
    assert.equal(reopened.managed("ses_fixture"), true)
    assert.equal(await reopened.resolve({ ...actual, sessionID: "ses_unbound" as ToolContext["sessionID"] }), undefined)
    principal = other
    assert.equal(await reopened.resolve(actual), undefined)
    principal = id; deny = true
    assert.equal(await reopened.resolve(actual), undefined)
    deny = false; location = area
    assert.equal(await reopened.resolve(actual), undefined)
    location = work
    const newIncarnation = new NativeCredentialRegistry(ctx, custody, service, origin, requests, "b".repeat(64))
    assert.equal((await newIncarnation.resolve(actual))?.scope,"assignment") // exact binding/current authority, not process epoch
    await registry.prepare(id, other)
    await registry.bind("ses_controller", other, work)
    assert.equal(await crossLocation.restore("ses_controller"),true)
    assert.equal(hostReads,1,"Controller reads stay on their native plugin capability")
    const selectedWorker=await registry.workerHostProfile("ses_controller")
    const coordination=await registry.workerPreparationAuthority(selectedWorker)
    assert.equal(workerConnects,1)
    assert.equal((await coordination.inspect("ses_controller"))?.hostId,id,"inspect remains the ACTUAL primary host")
    assert.equal((await coordination.inspect("ses_controller"))?.sessionID,"ses_controller")
    await assert.rejects(coordination.inspect("ses_fixture"),"Another session cannot use the origin port")
    assert.equal((await coordination.preparationContext("ses_controller",id,"0")).assignmentJSON,"MOCK exact worker assignment")
    assert.equal(workerReads,1)
    await assert.rejects(registry.workerPreparationAuthority({...selectedWorker,hostId:id}))
    deny=true
    await assert.rejects(coordination.preparationContext("ses_controller",id,"0"))
    deny=false;assert.equal(workerReads,1,"Revoked origin cannot make another worker-host request")
    await assert.rejects(registry.bindWorkerAssignment(selectedWorker,registry,"ses_worker_fixture",workerKey,work,
      workerSubject,async()=>{}),"The actual primary registry cannot masquerade as a worker registry")
    const workerWork=path.join(area,"worker-work");await fs.mkdir(workerWork,{mode:0o700})
    const workerCustody=new LinuxNativeCustody(path.join(workerProfile.root,"native"),[work,workerWork]);await workerCustody.initialize()
    const workerRequests=new LinuxWorkRequestCustody(path.join(workerProfile.root,"requests"),[work,workerWork])
    const workerService=new NativeRuntimeClient(origin,workerProof,id,id,id,workerProfile.hostId)
    let workerGets=0
    const workerContext={app:{version:"2.2.5"},session:{get:async({sessionID}:{sessionID:string})=>{
      workerGets++;assert.equal(sessionID,"ses_worker_fixture")
      return {id:sessionID,location:{directory:workerWork}}
    }}} as unknown as Plugin.Context
    const workerEpoch=createHash("sha256").update(JSON.stringify(["native-logical-host-v2",id,id,workerProfile.hostId])).digest("hex")
    const workerRegistry=new NativeCredentialRegistry(workerContext,workerCustody,workerService,origin,workerRequests,workerEpoch)
    await assert.rejects(registry.bindWorkerAssignment(selectedWorker,workerRegistry,"ses_worker_fixture",other,workerWork,
      workerSubject,async()=>{}),"Even the genuine primary key cannot be copied into the worker")
    assert.equal((await workerCustody.scan("credential")).length,0)
    await registry.prepare(workerKey,workerKey)
    await registry.bindWorkerAssignment(selectedWorker,workerRegistry,"ses_worker_fixture",workerKey,workerWork,workerSubject,async()=>{})
    const mapped=await workerRegistry.inspect("ses_worker_fixture")
    assert.equal(mapped?.scope,"assignment");assert.equal(mapped?.hostId,workerProfile.hostId)
    assert.equal(mapped?.assignmentId,workerSubject.assignmentId)
    assert.equal(workerRegistry.bound("ses_controller"),false)
    assert.equal(registry.bound("ses_worker_fixture"),false,"No primary-local copy of the worker session mapping")
    assert.equal(await workerCustody.read("credential",other),undefined,"Controller credential remains only in its primary registry")
    assert.match((await workerRegistry.assignmentContext("ses_worker_fixture")).packet,/full service packet/)
    const initial=await workerRegistry.initialContext("ses_worker_fixture",workerSubject,id)
    assert.match(initial.packetJSON,/full service packet/)
    assert.equal(initial.active,false);assert.equal(initial.dispatch,false)
    const beforeInitial=initialReads
    await assert.rejects(workerRegistry.initialContext("ses_worker_fixture",{...workerSubject,assignmentId:id},id))
    await assert.rejects(workerRegistry.initialContext("ses_worker_fixture",{...workerSubject,executionGeneration:"1"},id))
    await assert.rejects(workerRegistry.initialContext("ses_worker_fixture",{...workerSubject,bindingJSON:"foreign binding"},id))
    assert.equal(initialReads,beforeInitial,"Wrong assignment refuses locally before requesting another packet")
    forgedInitialDispatch=true
    await assert.rejects(workerRegistry.initialContext("ses_worker_fixture",workerSubject,id),
      "A worker context read cannot smuggle controller dispatch authority")
    forgedInitialDispatch=false;deny=true
    const beforeRevoked=initialReads
    await assert.rejects(workerRegistry.initialContext("ses_worker_fixture",workerSubject,id))
    deny=false
    assert.equal(initialReads,beforeRevoked,"Revoked recipient cannot read protected initial context")
    const beforeWorkerGets=workerGets
    denyWorkerManager=true
    await assert.rejects(registry.bindWorkerAssignment(selectedWorker,workerRegistry,"ses_worker_fixture",workerKey,workerWork,workerSubject,async()=>{}))
    denyWorkerManager=false
    assert.equal(workerGets,beforeWorkerGets,"Lost originating dispatch rights refuse before native worker lookup")
    const originalController=await custody.read("session","ses_controller")
    const controllerAfterRestart=new NativeCredentialRegistry(ctx,custody,service,origin,requests,"b".repeat(64))
    const resumed=await controllerAfterRestart.inspect("ses_controller")
    assert.equal(resumed?.principalId,id);assert.equal(resumed?.credentialId,other)
    assert.equal(resumed?.scope,"controller");assert.equal(resumed?.epoch,"b".repeat(64))
    assert.equal(await custody.read("session","ses_controller"),originalController) // historical epoch is not rewritten
    assert.equal((await custody.scan("controller-connection")).length,1)
    assert.deepEqual(await controllerAfterRestart.restoreAll(),["ses_fixture"])
    assert.equal(controllerAfterRestart.bound("ses_controller"),true)
    assert.equal(controllerAfterRestart.bound("ses_fixture"),true)
    assert.equal((await controllerAfterRestart.inspect("ses_fixture"))?.epoch,"a".repeat(64),"Historical operation namespace is retained, not admission")
    for(const failure of ["principal","revocation","location"]){
      principal=failure==="principal"?other:id;deny=failure==="revocation";location=failure==="location"?area:work
      const refused=new NativeCredentialRegistry(ctx,custody,service,origin,requests,"c".repeat(64))
      await assert.rejects(refused.inspect("ses_controller"))
    }
    principal=id;deny=false;location=work
    assert.equal((await custody.scan("controller-connection")).length,1) // rejected identities never publish a connection
    const oldReview='{"formatVersion":1,"projectId":"'+id+'","requestKey":"'+id+'","operation":"request_approval","payload":{"requestId":"'+other+'"}}'
    const oldNamespace=JSON.stringify([id,id,"a".repeat(64),"ses_controller","primary-knowledge-v1"])+":request_approval"
    await requests.retain(oldNamespace,id,oldReview)
    await requests.retain(JSON.stringify([id,id,"a".repeat(64),"ses_other_controller","primary-knowledge-v1"])+":request_approval",other,"other chat original")
    const planning=await controllerAfterRestart.planningKnowledgeChannel({...actual,sessionID:"ses_controller" as ToolContext["sessionID"]})
    assert.equal(await planning.originalReview!(id),oldReview,"Restart must recover the exact legacy route, not submit_review")
    assert.equal(await planning.originalReview!(other),undefined,"No original may be adopted from another chat")
    assert.equal(await requests.original(oldNamespace,id),oldReview,"Historical original is not rewritten")
    deny=true
    await assert.rejects(controllerAfterRestart.planningKnowledgeChannel({...actual,sessionID:"ses_controller" as ToolContext["sessionID"]}))
    deny=false
    const bridge = new ProtectedNativeBridge(registry, custody, "ses_controller", id)
    assert.equal(bridge.managed("ses_fixture"), true) // freshly bound sessions are guarded before a first envelope
    const rawJSON = `{"assignment":{"assignmentId":"${id}","generation":${generation}},"binding":${bindingJSON},"nativeHostId":"${id}","nativeSessionId":"ses_fixture"}`
    const target = { key: "binding", rawJSON, digest: createHash("sha256").update(rawJSON).digest("hex"),
      bindingJSON: subject.bindingJSON, hostID: id, sessionID: "ses_fixture" }
     await bridge.retainOriginal("binding", subject, target)
     assert.deepEqual(await bridge.recoveryInventory("ses_fixture"),{envelopeKeys:[],connected:true},
       "A pause original cannot fall back to initial admission when continuation proof is absent")
    assert.equal(bridge.managed("ses_fixture"), true)
    await assert.rejects(bridge.claimPauseDispatch(target.key, target.digest, id))
    pausing = true
    assert.equal(await bridge.claimPauseDispatch(target.key, target.digest, id), true)
    assert.equal(await bridge.claimPauseDispatch(target.key, target.digest, id), false)
    const restoredBridge = new ProtectedNativeBridge(reopened, custody, "ses_controller", id)
    await restoredBridge.manage("ses_fixture")
    assert.equal(await restoredBridge.claimPauseDispatch(target.key, target.digest, id), false)
    await bridge.retainObservation(target.key, '{"kind":"binding-pause-outcome-unknown"}')
    deny = true // immutable native observations must not reenter current service authority
    assert.deepEqual(await restoredBridge.observations(target.key), ['{"kind":"binding-pause-outcome-unknown"}'])
    deny = false; pausing = false
    const metadata = { continuationId: id, assignmentId: id, executionGeneration: subject.executionGeneration }
    const nativeJSON = JSON.stringify({ nativeHostId: id, nativeSessionId: "ses_fixture", nativeMessageId: "msg_fixture",
      text: "Blocker B resolved; continue.", metadata, delivery: "steer", resume: true })
    const envelope = { key: "envelope", rawJSON: nativeJSON, digest: createHash("sha256").update(nativeJSON).digest("hex"),
      bindingJSON: subject.bindingJSON, hostID: id, sessionID: "ses_fixture", messageID: "msg_fixture",
      text: "Blocker B resolved; continue.", metadata, instructions: [{ key: "writhelm-task", value: "fixture mandatory task" }] }
    envelopeDigest = envelope.digest
    freshEnvelope = true
     await bridge.retainOriginal("envelope", subject, envelope)
     assert.deepEqual(await restoredBridge.envelopeKeys("ses_fixture"),["envelope"])
     const oldBinding=subject.bindingJSON.replace(generation,"0")
     const oldMetadata={...metadata,executionGeneration:"0"},oldNativeJSON=JSON.stringify({
       nativeHostId:id,nativeSessionId:"ses_fixture",nativeMessageId:"msg_prior_generation",
       text:envelope.text,metadata:oldMetadata,delivery:"steer",resume:true})
     const oldRecord=JSON.stringify({formatVersion:1,kind:"envelope",
       subject:{...subject,executionGeneration:"0",bindingJSON:oldBinding},
       target:{...envelope,key:"prior-envelope",rawJSON:oldNativeJSON,
         digest:createHash("sha256").update(oldNativeJSON).digest("hex"),bindingJSON:oldBinding,
         messageID:"msg_prior_generation",metadata:oldMetadata}})
     await custody.retain("native-original","prior-envelope",oldRecord)
     assert.deepEqual(await restoredBridge.envelopeKeys("ses_fixture"),["envelope"])
     assert.equal(await custody.read("native-original","prior-envelope"),oldRecord)
     deny=true;await assert.rejects(restoredBridge.envelopeKeys("ses_fixture"));deny=false
     freshEnvelope = false
    assert.equal(await bridge.current(envelope), "active")
    assert.equal(await bridge.claimDispatch(envelope.key, envelope.digest), true)
    assert.equal(await restoredBridge.claimDispatch(envelope.key, envelope.digest), false)
    pausing = true
    assert.equal(await bridge.current(envelope), "held") // paused/interrupt is never qualified quiescence
    assert.equal(await bridge.absentAndQuiescent(envelope), false)
    await assert.rejects(bridge.retainOriginal("envelope", subject, { ...envelope, text: "forged lowering" }))
    // Actual protected transport -> concrete bridge -> native adapter; only external SDK effect is
    // mocked. This is not an installed host, JVM engine composition or physical writer test.
    const reserve = createServer()
    await new Promise<void>(resolve => reserve.listen(0, "127.0.0.1", resolve))
    const reserved = reserve.address(); assert.ok(reserved && typeof reserved !== "string")
    await new Promise<void>((resolve, reject) => reserve.close(error => error ? reject(error) : resolve()))
    const nativeOrigin = `http://127.0.0.1:${reserved.port}`, peerProof = Buffer.alloc(32, 3)
    const transport = await listenNativeTransport(nativeOrigin, peerProof, restoredBridge,
      new ConnectedNativeAdapter(ctx, {} as Pick<SessionApi, "inbox" | "message" | "context">, restoredBridge, id),
      undefined, undefined, undefined, () => ({ pid: process.pid, nativeOrigin: origin }))
    try {
      const selector = (auth: string, extra = {}) => fetch(nativeOrigin + "/native/v1", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Writhelm-Native-Proof": auth },
        body: JSON.stringify({ formatVersion: 1, operation: "host-capabilities", ...extra }) })
      assert.equal((await selector("A".repeat(43))).status, 403)
      assert.equal((await selector(peerProof.toString("base64url"), { pid: process.pid })).status, 403)
      const observed=await selector(peerProof.toString("base64url"))
      assert.equal(observed.status, 200)
      assert.deepEqual((await observed.json() as any).result, {version:"2.2.5",protocol:"native-logical-host-v2"})
      const legacySelector=await fetch(nativeOrigin+"/native/v1",{method:"POST",
        headers:{"Content-Type":"application/json","X-Writhelm-Native-Proof":peerProof.toString("base64url")},
        body:JSON.stringify({formatVersion:1,operation:"process-selector"})})
      assert.equal(legacySelector.status,403,"Removed OS-process selector is not an authority API")
      const call = (auth: string, operation: string, extra = {}) => fetch(nativeOrigin + "/native/v1", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Writhelm-Native-Proof": auth },
        body: JSON.stringify({ formatVersion: 1, operation, key: target.key, digest: target.digest, ...extra }) })
      assert.equal((await call("A".repeat(43), "pause", { intent: id })).status, 403)
      assert.equal((await call(peerProof.toString("base64url"), "pause", { intent: other })).status, 403)
      // The earlier pause claim survives transport startup: no second interrupt after lost reply.
      assert.equal((await call(peerProof.toString("base64url"), "pause", { intent: id })).status, 200)
      assert.equal(interrupts, 0)
      assert.equal((await call(peerProof.toString("base64url"), "rehold")).status, 200)
      // Custody loss cannot be mistaken for a fresh original dispatch, even with a canonical
      // pending permit. Neither claim nor prepare is allowed to silently rebuild these guards.
      const removeGuard = (kind: string, key: string) => fs.unlink(path.join(custody.root,
        `${kind}-${createHash("sha256").update(key).digest("hex")}.json`))
      await removeGuard("native-delivery-guard", envelope.key)
      await assert.rejects(bridge.claimDispatch(envelope.key, envelope.digest))
      await assert.rejects(bridge.retainOriginal("envelope", subject, envelope))
      await removeGuard("native-pause-guard", target.key)
      await assert.rejects(bridge.claimPauseDispatch(target.key, target.digest, id))
      await assert.rejects(bridge.retainOriginal("binding", subject, target))
    } finally { await transport.close(); await bridge.close(); await restoredBridge.close() }
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }
})

test("memoized verification witness: one identity per unchanged binding, refreshed at effect and failure boundaries",async()=>{
  const configured =nativeTestRoot()
  assert.ok(configured)
  await fs.mkdir(configured, { recursive: true })
  const area = await fs.mkdtemp(path.join(configured, "native-memo-")), work = path.join(area, "work")
  await fs.mkdir(work)
  const custody = new LinuxNativeCustody(path.join(area, "private"), [work]); await custody.initialize()
  const requests = new LinuxWorkRequestCustody(path.join(area, "requests"), [work])
  const proof = Buffer.alloc(32, 5).toString("base64url")
  const replacement = "00000000-0000-0000-0000-000000000003"
  const counts: Record<string, number> = {}, seenAuth: Record<string, string> = {}
  let deny = false
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const part of request) chunks.push(Buffer.from(part))
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    counts[input.operation] = (counts[input.operation] ?? 0) + 1
    seenAuth[input.operation] = request.headers.authorization!.split(".")[2]!
    if (deny) { response.writeHead(403); response.end("{}"); return }
    response.setHeader("Content-Type", "application/json")
    if (input.operation === "identity" || input.operation === "source-identity") {
      response.end(JSON.stringify({ formatVersion: 1, storeId: id, projectId: id, controllerId: id, nativeHostId: id,
        principalId: id, credentialId: seenAuth[input.operation], scope: "controller", delegationId: null,
        assignmentId: null, executionGeneration: null })); return
    }
    if (input.operation === "import-mode") {
      response.end(JSON.stringify({ formatVersion: 1, importId: null, phase: null, version: null, generation: null,
        role: "planner", onboardingEligible: false })); return
    }
    if (input.operation === "connect") {
      response.end(JSON.stringify({ formatVersion: 1, kind: "runtime-connected" })); return
    }
    response.writeHead(400); response.end("{}")
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  try {
    const address = server.address(); assert.ok(address && typeof address !== "string")
    const origin = `http://127.0.0.1:${address.port}`
    const service = new NativeRuntimeClient(origin, proof, id, id, id, id)
    const ctx = { app: { version: "2.2.5" }, session: { get: async ({ sessionID }: { sessionID: string }) =>
      ({ id: sessionID, location: { directory: work } }) } } as unknown as Plugin.Context
    const registry = new NativeCredentialRegistry(ctx, custody, service, origin, requests, "d".repeat(64))
    await registry.prepare(id, id)
    await registry.prepare(id, replacement)
    await registry.bind("ses_memo", id, work)
    assert.equal(counts["identity"], 1, "Binding itself verifies the new key exactly once")
    for (let round = 0; round < 3; round++) assert.equal((await registry.importMode("ses_memo")).role, "planner")
    assert.equal(counts["identity"], 2, "One memoized verification per unchanged binding")
    assert.equal(counts["import-mode"], 3, "Every observation read is still served and authenticated by the service")
    await Promise.all([registry.importMode("ses_memo"), registry.importMode("ses_memo")])
    assert.equal(counts["identity"], 2, "In-flight calls share one verification roundtrip")
    assert.equal(counts["import-mode"], 5)
    assert.equal(await registry.connectRuntime("ses_memo"), true)
    assert.equal(counts["identity"], 2, "An effect op runs under the memoized pre-check")
    await registry.importMode("ses_memo")
    assert.equal(counts["identity"], 3, "An effect boundary re-establishes verification freshness")
    assert.equal(counts["import-mode"], 6)
    deny = true
    await assert.rejects(registry.importMode("ses_memo"))
    assert.equal(counts["import-mode"], 7, "A revoked key is rejected by the service, never trusted locally")
    await assert.rejects(registry.importMode("ses_memo"))
    assert.equal(counts["import-mode"], 7, "After the refusal the pre-check re-verifies before the next send")
    assert.equal(counts["identity"], 4)
    deny = false
    assert.equal((await registry.importMode("ses_memo")).role, "planner")
    assert.equal(counts["identity"], 5)
    const raw = await custody.read("session", "ses_memo"); assert.ok(raw)
    await custody.replace("session", "ses_memo", createHash("sha256").update(raw).digest("hex"),
      JSON.stringify({ ...JSON.parse(raw), credentialId: replacement }))
    assert.equal((await registry.importMode("ses_memo")).role, "planner")
    assert.equal(counts["identity"], 6, "A rewritten binding digest invalidates the witness")
    assert.equal(counts["import-mode"], 9)
    assert.equal(seenAuth["import-mode"], replacement, "The replacement key serves later reads")
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }
})
