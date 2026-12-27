// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {createHash} from "node:crypto"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {Effect} from "effect"
import {Message} from "@opencode/ai/effect"
import type {Plugin} from "@opencode/plugin"
import type {OpenCodeClient} from "@opencode/client"
import {validateExecutionBaseURL,NativeExecutionBaseUrlRefused,NATIVE_EXECUTION_BASE_URL_REFUSED_CODE} from "../src/execution-base-url.js"
import {decodeNativeExecutionDeployment,NativeInitialAdapter,receiverCreatePermissions} from "../src/native-initial.js"
import {NativeContextExtraction,type ContextExtractionProfile} from "../src/native-context-extraction.js"
import {provisionExecutionDeployment} from "../src/primary-bootstrap.js"
import {ProjectPreparation,preparationIdentity,type PreparationScope} from "../src/project-preparation.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {LinuxGitWitness} from "../src/linux-git-witness.js"
import {contextJSON} from "../src/native-context-codec.js"

const internalHttp = "http://litellm.appfactory-system.k8s.maaip.selectel.org/v1"
const acceptedBaseURLs:ReadonlyArray<string|null>=[null,"https://api.example.com/v1",internalHttp,"http://127.0.0.1:18321/v1","http://[::1]:18321/v1"]

const refusedCases:ReadonlyArray<{value:unknown;expect:string;forbiddenInMessage?:string}>=[
  {value:"ftp://example.invalid/v1",expect:"http: or https:"},
  {value:"ws://127.0.0.1:1234/v1",expect:"http: or https:"},
  {value:"file:///tmp/socket",expect:"http: or https:"},
  {value:"not-a-valid-url",expect:"not a valid URL"},
  {value:"",expect:"non-empty URL string"},
  {value:" https://example.com/v1",expect:"non-empty URL string"},
  {value:42,expect:"non-empty URL string"},
  {value:"https://user:password@example.invalid/v1",expect:"username or password",forbiddenInMessage:"user:password"},
  {value:"http://user@127.0.0.1:8080/v1",expect:"username or password"},
  {value:"https://example.invalid/v1?token=wh1.querysecret999",expect:"query string",forbiddenInMessage:"wh1.querysecret999"},
  {value:"http://litellm.example.invalid/v1#tokenfrag",expect:"fragment",forbiddenInMessage:"tokenfrag"},
  {value:"https://example.invalid/v1?",expect:"query string"},
  {value:"https://example.invalid/v1#",expect:"fragment"},
]

const expectBaseUrlRefused=(run:()=>unknown,expectedText:string,forbiddenInMessage?:string)=>{
  assert.throws(run,(error:unknown)=>{
    assert.ok(error instanceof Error)
    assert.equal((error as {code?:unknown}).code,NATIVE_EXECUTION_BASE_URL_REFUSED_CODE,"error.code must be NATIVE_EXECUTION_BASE_URL_REFUSED")
    assert.ok(error.message.startsWith("NATIVE_EXECUTION_BASE_URL_REFUSED:"),error.message)
    assert.ok(error.message.includes(expectedText),`expected specific reason "${expectedText}" in "${error.message}"`)
    assert.ok(error.message!=="native runtime unavailable or forbidden"&&!error.message.includes("native runtime unavailable"))
    if(forbiddenInMessage)assert.ok(!error.message.includes(forbiddenInMessage),"refusal message must not echo URL secret/query")
    return true
  })
}

test("shared execution baseURL validator admits G1 URLs and refuses malformed/credential/query/fragment URLs specifically",()=>{
  for(const value of acceptedBaseURLs)assert.equal(validateExecutionBaseURL(value),value)
  for(const row of refusedCases)expectBaseUrlRefused(()=>validateExecutionBaseURL(row.value),row.expect,row.forbiddenInMessage)
  assert.throws(()=>validateExecutionBaseURL("http://[::1"),(e:unknown)=>e instanceof NativeExecutionBaseUrlRefused)
})

function deploymentFixture(baseURL:string|null,nativeOptions:Record<string,unknown>={effort:"bounded",maxTokens:64}){
  const key={projectId:"00000000-0000-4000-8000-0000000000a1",profileId:"00000000-0000-4000-8000-0000000000a2",revision:0}
  const profile={formatVersion:1,family:"profiles",key,payload:{
    nativeProfileId:"explicit-test-native",qualificationEvidence:[],model:{providerId:"MOCK",modelId:"no-call",variant:null},
    platform:"linux",qualification:"unqualified",contextTokens:8192,outputReserveTokens:512,toolReserveTokens:512,compactionReserveTokens:512,
    compactionPolicyId:"explicit-test-foreground",requestAccountingProfileId:"test-no-call",executionAssurance:"E-COOP-1",
    effort:"bounded",route:"no-call",permissions:[{tool:"read",action:"allow",scope:"workspace"}]}}
  const execution={formatVersion:1,profileKeyJSON:contextJSON(key),model:{providerID:"MOCK",id:"no-call"},baseURL,
    routeID:"no-call",effortOptionKey:"effort",nativeOptions}
  return {key,profile,profileJSON:contextJSON(profile),executionJSON:contextJSON(execution)}
}

test("decodeNativeExecutionDeployment uses the shared baseURL validator and keeps nativeOptions filter",()=>{
  for(const baseURL of acceptedBaseURLs){
    const f=deploymentFixture(baseURL)
    const decoded=decodeNativeExecutionDeployment(f.profileJSON,f.executionJSON)
    assert.equal(decoded.d.baseURL,baseURL)
  }
  for(const row of refusedCases){
    const f=deploymentFixture(row.value as string|null)
    expectBaseUrlRefused(()=>decodeNativeExecutionDeployment(f.profileJSON,f.executionJSON),row.expect,row.forbiddenInMessage)
  }
  // nativeOptions secret keys and profile mismatches still refuse.
  for(const key of ["apiKey","headers","authorization","credentials","secret"]){
    const f=deploymentFixture(internalHttp,{effort:"bounded",maxTokens:64,[key]:"never-allowed"})
    assert.throws(()=>decodeNativeExecutionDeployment(f.profileJSON,f.executionJSON))
  }
  const f=deploymentFixture(internalHttp,{effort:"bounded",maxTokens:4096})
  assert.throws(()=>decodeNativeExecutionDeployment(f.profileJSON,f.executionJSON),/NATIVE_EXECUTION_PROFILE_MISMATCH/)
})

const extractionProfile=(baseURL:string|null,nativeOptions:Record<string,string|number|boolean>={maxTokens:64,effort:"bounded"}):ContextExtractionProfile=>({
  profileJSON:'{"profile":"fixture"}',model:{providerID:"MOCK",id:"no-call"},baseURL,routeID:"no-call",effortOptionKey:"effort",nativeOptions})

test("NativeContextExtraction constructor uses the same validator and never masks baseURL refusal as generic nativeUnavailable",()=>{
  for(const baseURL of acceptedBaseURLs){
    const instance=new NativeContextExtraction({app:{version:"2.4.2"}} as never,{} as never,extractionProfile(baseURL))
    assert.ok(instance)
  }
  for(const row of refusedCases){
    assert.throws(()=>new NativeContextExtraction({app:{version:"2.4.2"}} as never,{} as never,extractionProfile(row.value as string|null)),(error:unknown)=>{
      assert.ok(error instanceof Error)
      assert.equal((error as {code?:unknown}).code,"NATIVE_EXECUTION_BASE_URL_REFUSED")
      assert.ok(error.message.includes(row.expect))
      assert.ok(!error.message.includes("native runtime unavailable"))
      if(row.forbiddenInMessage)assert.ok(!error.message.includes(row.forbiddenInMessage))
      return true
    })
  }
  assert.throws(()=>new NativeContextExtraction({app:{version:"2.4.2"}} as never,{} as never,extractionProfile("not-a-url")))
  assert.throws(()=>new NativeContextExtraction({app:{version:"2.2.5"}} as never,{} as never,extractionProfile(internalHttp,{maxTokens:64,apiKey:"x"})))
})

test("native-initial provision, prepare and admitModel accept internal http baseURL and enforce exact event.baseURL match",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const root=await fs.mkdtemp(path.join(base,"exec-baseurl-initial-")),work=path.join(root,"work");await fs.mkdir(work)
  const instructions:Array<{key:string;value:string}>=[]
  const hooks=new Map<string,(e:any)=>Promise<void>>()
  const template="executor-v1"
  const binding={family:"assignment-bindings",key:{projectId:"00000000-0000-4000-8000-000000000001",assignmentId:"00000000-0000-4000-8000-000000000002",generation:0},digest:"a".repeat(64)}
  const envelope={formatVersion:1,kind:"initial-start",projectId:binding.key.projectId,assignmentId:binding.key.assignmentId,executionGeneration:"0",binding,
    intentId:"00000000-0000-4000-8000-000000000003",correlationId:"00000000-0000-4000-8000-000000000004",nativeHostId:"00000000-0000-4000-8000-000000000005",
    nativeSessionId:"ses_exec_http_receiver",messageId:"msg_exec_http_original",text:"Begin exact bounded task",
    metadata:{nativeIntentId:"00000000-0000-4000-8000-000000000003"},delivery:"queue",resume:true}
  const raw=contextJSON(envelope)
  const packet=contextJSON([{key:"writhelm-task",value:"EXACT pinned contract"},
    {key:"writhelm-record-binding",value:contextJSON({family:"assignment-bindings",key:binding.key,payload:{intendedExecution:{template}}})}].sort((a,b)=>a.key.localeCompare(b.key)))
  const f=deploymentFixture(internalHttp)
  const createdPermissions=receiverCreatePermissions(f.profile.payload,template)
  const permissions=structuredClone(createdPermissions)
  let active=false
  const hook=(domain:string)=>(name:string,callback:(e:any)=>Promise<void>)=>{hooks.set(domain+":"+name,callback);return Promise.resolve({dispose:async()=>{hooks.delete(domain+":"+name)}})}
  const ctx={app:{version:"2.4.2"},session:{hook:hook("session"),instructions:{entry:{
    list:async()=>instructions,put:async({key,value}:any)=>{instructions.push({key,value})}}}},
    tool:{hook:hook("tool")}} as unknown as Plugin.Context
  const native={session:{get:async()=>({id:envelope.nativeSessionId,location:{directory:work},model:{providerID:"MOCK",id:"no-call"},permissions,cost:0}),
    context:async()=>[],inbox:{list:async()=>[]}}} as unknown as OpenCodeClient
  const retainedScope=()=>({scope:"assignment",assignmentId:binding.key.assignmentId,executionGeneration:"0",bindingJSON:contextJSON(binding),workRoot:work,epoch:"b".repeat(64)})
  const registry={inspect:async()=>retainedScope(),scopeForPrivateProof:retainedScope,
    initialContext:async()=>({envelopeJSON:raw,envelopeDigest:createHash("sha256").update(raw).digest("hex"),packetJSON:packet,
      profileJSON:f.profileJSON,assignmentJSON:contextJSON({payload:{intendedExecution:{template},state:active?"active":"bound",currentIntent:null,binding}}),
      intentJSON:contextJSON({key:{projectId:binding.key.projectId,id:envelope.intentId},payload:{operation:"start",outcome:"pending",assignment:{assignmentId:binding.key.assignmentId,generation:0}}}),
      active,dispatch:true})} as never
  const custody=new LinuxNativeCustody(path.join(root,"private"),[work]);await custody.initialize()
  const deployment=new LinuxNativeCustody(path.join(root,"bootstrap"),[work]);await deployment.initialize()
  await provisionExecutionDeployment({root,projectId:f.key.projectId,forbiddenAreas:[work],profileRecordJSON:f.profileJSON,
    executionJSON:f.executionJSON,contextPolicyJSON:contextJSON({formatVersion:1,profileKeyJSON:contextJSON(f.key),policyId:f.profile.payload.compactionPolicyId,
      nativeProfileId:f.profile.payload.nativeProfileId,auto:true,background:false,keepTokens:2048,bufferTokens:1024})})
  const adapter=new NativeInitialAdapter(ctx,native,registry,custody,deployment,"ses_controller")
  try{
    const subject={assignmentId:binding.key.assignmentId,executionGeneration:"0",bindingJSON:contextJSON(binding)}
    await adapter.prepare(subject,envelope.intentId)
    const gate=(adapter as unknown as {gates:Map<string,{closed:boolean}>}).gates.get(envelope.nativeSessionId)
    assert.ok(gate,"prepare established an initial gate")
    gate.closed=false;active=true
    // Matching internal non-loopback http baseURL is admitted on primary model request.
    await adapter.admitModel({sessionID:envelope.nativeSessionId,kind:"primary",model:{providerID:"MOCK",id:"no-call"},headers:{},baseURL:internalHttp} as never)
    // A different http:// host (still plaintext, even loopback vs non-loopback) must refuse by exact binding.
    await assert.rejects(adapter.admitModel({sessionID:envelope.nativeSessionId,kind:"primary",model:{providerID:"MOCK",id:"no-call"},headers:{},baseURL:"http://other-litellm.internal.invalid/v1"} as never))
    await assert.rejects(adapter.admitModel({sessionID:envelope.nativeSessionId,kind:"primary",model:{providerID:"MOCK",id:"no-call"},headers:{},baseURL:"http://127.0.0.1:8080/v1"} as never))
    await assert.rejects(adapter.admitModel({sessionID:envelope.nativeSessionId,kind:"primary",model:{providerID:"MOCK",id:"no-call"},headers:{}} as never))
  }finally{await adapter.close()}
})

test("NativeContextExtraction real Effect model.request hook binds http baseURL exactly on every extraction request",async()=>{
  const callbacks=new Map<string,Array<(event:any)=>Effect.Effect<void,unknown>>>()
  const hook=(name:string,callback:any)=>Effect.acquireRelease(Effect.sync(()=>{
    callbacks.set(name,[...(callbacks.get(name)??[]),callback])
    return {dispose:Effect.sync(()=>callbacks.set(name,(callbacks.get(name)??[]).filter(c=>c!==callback)))}
  }),registration=>registration.dispose)

  const runExtraction=async(requestBaseURL:string|null)=>{
    callbacks.clear()
    const profile=extractionProfile(internalHttp)
    const sessionID="ses_extract_http_unit"
    const source={prompt:"Extract exact residual knowledge",system:"Extraction system",scope:{cut:1},nativeMessages:[]}
    const ctx={app:{version:"2.4.2"},session:{hook,
      generate:({sessionID:generateSessionID,prompt}:any)=>Effect.gen(function*(){
        const generated={sessionID:generateSessionID,model:profile.model,messages:[Message.user(prompt)],system:[],tools:{},options:{}}
        for(const callback of callbacks.get("generate")??[])yield* callback(generated)
        for(const callback of callbacks.get("model.request")??[])
          yield* callback({sessionID:generateSessionID,model:profile.model,kind:"generate",baseURL:requestBaseURL})
        return {text:contextJSON({formatVersion:1,entries:[],gaps:[],pending:[]})}
      })}}
    const sources={scopeKind:()=>"assignment",currentScope:async()=>source.scope,
      capture:()=>Effect.succeed({artifact:source,digest:"c".repeat(64),proof:{renderedRequestDigest:"r",packetDigest:"p"}})}
    const extraction=new NativeContextExtraction(ctx as never,sources as never,profile)
    return Effect.runPromise(Effect.scoped(Effect.gen(function*(){
      yield* extraction.register()
      return yield* extraction.extract({sessionID,model:profile.model} as never,"basis","packet",[])
    })))
  }

  const ok=await runExtraction(internalHttp)
  assert.deepEqual(ok.entries,[])
  await assert.rejects(runExtraction("http://other-litellm.internal.invalid/v1"),/extraction model\/route mismatch/)
  await assert.rejects(runExtraction("https://litellm.appfactory-system.k8s.maaip.selectel.org/v1"),/extraction model\/route mismatch/)
  await assert.rejects(runExtraction(null),/extraction model\/route mismatch/)
})

test("prepare_project executionDeployment held reason preserves specific code, redacts wh1.*, keeps compaction code and accepts internal http",async()=>{
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"exec-baseurl-prep-")),workRoot=path.join(area,"source"),worktreeParent=path.join(area,"areas")
  await fs.mkdir(workRoot);await fs.mkdir(worktreeParent)
  const call=promisify(execFile)
  const gitEnv={PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",
    GIT_AUTHOR_NAME:"Synthetic",GIT_AUTHOR_EMAIL:"fixture@example.invalid",GIT_COMMITTER_NAME:"Synthetic",GIT_COMMITTER_EMAIL:"fixture@example.invalid"}
  await call("/usr/bin/git",["-c","core.hooksPath=/dev/null","-C",workRoot,"init","-b","main"],{env:gitEnv})
  await call("/usr/bin/git",["-c","core.hooksPath=/dev/null","-C",workRoot,"commit","--allow-empty","--no-gpg-sign","-m","root"],{env:gitEnv})
  const gitReal=await fs.realpath("/usr/bin/git")
  const witness=new LinuxGitWitness({path:gitReal,sha256:createHash("sha256").update(await fs.readFile(gitReal)).digest("hex")})
  const s:PreparationScope={storeId:"00000000-0000-4000-8000-0000000000b1",projectId:"00000000-0000-4000-8000-0000000000b2",
    controllerId:"00000000-0000-4000-8000-0000000000b3",sessionID:"ses_exec_url_prep",root:path.join(area,"private"),
    workRoot,worktreeParent,repositoryId:"00000000-0000-4000-8000-0000000000b4"}
  const custody=new LinuxNativeCustody(path.join(s.root,"native"),[workRoot,worktreeParent]);await custody.initialize()
  const work:any={scope:"controller",projectID:s.projectId,send:async(route:string)=>route==="reads"?'{"kind":"read"}':'{"kind":"settled","outcome":{"kind":"success"}}'}

  const makeNative=(baseURL:string,configError?:string)=>{
    const info={id:s.sessionID,location:{directory:workRoot},model:{providerID:"MOCK",id:"no-call"}}
    return {
      session:{get:async()=>info},
      model:{list:async()=>({data:[{providerID:"MOCK",id:"no-call",enabled:true,variants:[],limit:{context:32768,output:8192},
        settings:{baseURL}}]}),default:async()=>({data:{providerID:"MOCK",id:"no-call"}})},
      config:{get:async()=>{
        if(configError)throw new Error(configError)
        return [{type:"document",info:{experimental:{background_compaction:false},compaction:{auto:true,background:false,keep:{tokens:2048},buffer:1024}}}]
      }},
    } as any
  }

  const good=new ProjectPreparation(s,custody,witness,makeNative(internalHttp))
  const prepared=await good.prepare("intent-http-good",work,new AbortController().signal)
  assert.equal(prepared.executionDeployment.kind,"prepared",JSON.stringify(prepared.executionDeployment))

  for(const [intent,badURL,fragment] of [
    ["intent-bad-creds","https://user:password@litellm.invalid/v1","username or password"],
    ["intent-bad-query","https://litellm.invalid/v1?api_key=wh1.querysecret","query string"],
    ["intent-bad-scheme","ftp://litellm.invalid/v1","http: or https:"],
  ] as const){
    const prep=new ProjectPreparation(s,custody,witness,makeNative(badURL))
    const result=await prep.prepare(intent,work,new AbortController().signal)
    assert.equal(result.executionDeployment.kind,"held")
    assert.equal(result.executionDeployment.code,"NATIVE_EXECUTION_SETTINGS_UNAVAILABLE")
    assert.equal(result.executionDeployment.reasonCode,"NATIVE_EXECUTION_BASE_URL_REFUSED")
    const reason=result.executionDeployment.reason
    assert.ok(reason)
    assert.ok(reason.includes("NATIVE_EXECUTION_BASE_URL_REFUSED"))
    assert.ok(reason.includes(fragment),reason)
    assert.ok(!reason.includes("wh1."),"wh1 token never leaks into held reason")
  }

  const leaky=new ProjectPreparation(s,custody,witness,makeNative(internalHttp,
    `NATIVE_EXECUTION_BASE_URL_REFUSED: ${"detail ".repeat(120)} token wh1.supersecretcredentialvalue123 must-not-leak`))
  const leakyResult=await leaky.prepare("intent-leaky",work,new AbortController().signal)
  assert.equal(leakyResult.executionDeployment.kind,"held")
  assert.equal(leakyResult.executionDeployment.reasonCode,"NATIVE_EXECUTION_BASE_URL_REFUSED")
  assert.ok(leakyResult.executionDeployment.reason && leakyResult.executionDeployment.reason.length<=512)
  assert.ok(!leakyResult.executionDeployment.reason.includes("wh1")&&!leakyResult.executionDeployment.reason.includes("supersecret"))

  const compaction=new ProjectPreparation(s,custody,witness,makeNative(internalHttp,"foreground compaction policy keep/buffer mismatch"))
  const compactionResult=await compaction.prepare("intent-compaction",work,new AbortController().signal)
  assert.equal(compactionResult.executionDeployment.kind,"held")
  assert.equal(compactionResult.executionDeployment.code,"NATIVE_COMPACTION_POLICY_REQUIRED")
  assert.ok(preparationIdentity(s,"intent-http-good","profile"))
})
