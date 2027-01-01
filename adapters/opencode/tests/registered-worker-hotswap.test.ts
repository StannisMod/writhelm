// SPDX-License-Identifier: AGPL-3.0-only
// AC6: two module generations over one process-global globalThis context cache and delegate box.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {createHash,randomBytes,randomUUID} from "node:crypto"
import type {Plugin} from "@opencode/plugin"
import type {ToolContext} from "@opencode/plugin/promise/tool"
import type {OpenCodeClient} from "@opencode/client"
import {registerRegisteredSessionsRuntime} from "../src/registered-runtime.js"
import {registeredSessionDirectory,registeredSessionBinding} from "../src/registered-sessions.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {LinuxGitWitness} from "../src/linux-git-witness.js"
import {NativePassiveWorkers} from "../src/native-passive-worker.js"
import {CanonicalDispatchActivation} from "../src/native-plan-activation.js"
import {CanonicalCandidateActivation} from "../src/native-candidate-activation.js"
import * as baseRw from "../src/registered-workers.js"
import type {RegisteredWorkerContext,RegisteredWorkerDelegates} from "../src/registered-workers.js"
import type {CandidateDeliveryProfile} from "../src/native-result-retention.js"
import {contextJSON} from "../src/native-context-codec.js"
import {nativeTestRoot} from "./native-test-root.js"

type RwModule=typeof import("../src/registered-workers.js")

test("AC6 hot-swap: two module generations share globalThis context, rebind provisionExecution/canonicalCandidate/prepare_checks to gen2, with zero custody/permission writes and zero timers",async t=>{
  if(process.platform!=="linux")return t.skip("Linux hot-swap custody test")
  const base=nativeTestRoot()

  // Fresh ESM module instances via query strings = two real evaluations of registered-workers.ts in one process.
  const importGen=async(tag:string):Promise<RwModule>=>
    await import("../src/registered-workers.js?ac6-generation="+tag) as RwModule
  const gen1=await importGen("g1-"+randomUUID())
  const gen2=await importGen("g2-"+randomUUID())
  assert.notEqual(gen1.ensureRegisteredWorkerContext,gen2.ensureRegisteredWorkerContext,"distinct module generations evaluated")

  const area=await fs.realpath(await fs.mkdtemp(path.join(base,"ac6-hotswap-")))
  const root=path.join(area,"primary"),serveDir=path.join(area,"serve"),workRoot=path.join(area,"work"),worktreeParent=path.join(area,"worktrees")
  await fs.mkdir(root,{mode:0o700});await fs.mkdir(serveDir,{mode:0o700});await fs.mkdir(workRoot,{mode:0o700});await fs.mkdir(worktreeParent,{mode:0o700})

  const storeId=randomUUID(),projectId=randomUUID(),controllerId=randomUUID(),agentCredentialId=randomUUID(),sessionID="ses_ac6_hotswap_controller"
  const agentToken=`wh1.${storeId}.${agentCredentialId}.${randomBytes(32).toString("base64url")}`
  const enrollmentDir=registeredSessionDirectory(root,sessionID)
  await fs.mkdir(enrollmentDir,{recursive:true,mode:0o700})
  await fs.writeFile(path.join(enrollmentDir,"binding.json"),JSON.stringify({controllerId,directory:workRoot,
    formatVersion:1,projectId,projectRoot:workRoot,sessionId:sessionID,storeId}))
  await fs.writeFile(path.join(enrollmentDir,"profile.json"),JSON.stringify({
    active:{credentialId:randomUUID(),token:`wh1.${storeId}.${randomUUID()}.${randomBytes(32).toString("base64url")}`},
    agent:{credentialId:agentCredentialId,principalId:randomUUID(),token:agentToken},
    formatVersion:1,origin:"http://127.0.0.1:18777",pending:null,principalId:randomUUID(),projectId,storeId}))
  const binding=(await registeredSessionBinding(root,sessionID))!
  assert.ok(binding)

  const custody=new LinuxNativeCustody(path.join(root,"native"),[workRoot,worktreeParent])
  const deployment=new LinuxNativeCustody(path.join(root,"bootstrap"),[workRoot,worktreeParent])
  await custody.initialize();await deployment.initialize()

  // Zero-write / zero-permission / zero-timer counters (armed only during hot-swap measurement windows).
  const metrics={custodyWrites:0,permissionCalls:0,timers:0}
  let measure=false
  const wrapCustodyWrites=(target:LinuxNativeCustody)=>{
    for(const method of ["retain","replace"] as const){
      const original=target[method].bind(target)
      Object.defineProperty(target,method,{configurable:true,value:async(...args:unknown[])=>{
        if(measure)metrics.custodyWrites++
        return (original as (...a:unknown[])=>Promise<unknown>)(...args)
      }})
    }
  }
  wrapCustodyWrites(custody);wrapCustodyWrites(deployment)

  let permissionCounterTarget:any
  const mockClient={
    session:{
      get:async()=>({id:sessionID,location:{directory:workRoot}}),
      permission:async(...args:unknown[])=>{if(measure)metrics.permissionCalls++;void args;return {}},
      update:async()=>{if(measure)metrics.permissionCalls++;return {}},
    },
    permission:{update:async()=>{if(measure)metrics.permissionCalls++;return {}}},
  } as unknown as OpenCodeClient
  permissionCounterTarget=mockClient

  const tools=new Map<string,{name:string;execute:(input:unknown,actual:ToolContext)=>Promise<{content?:unknown}>}>()
  const ctx={
    app:{version:"2.4.2"},
    location:{directory:serveDir},
    session:{
      get:async({sessionID:sid}:{sessionID:string})=>{
        assert.equal(sid,sessionID)
        return {id:sessionID,location:{directory:workRoot}}
      },
      hook:async()=>({dispose:async()=>{}}),
      update:async()=>{if(measure)metrics.permissionCalls++},
    },
    tool:{
      reload:async()=>{},
      hook:async()=>({dispose:async()=>{}}),
      transform:async(cb:(editor:unknown)=>void)=>{
        cb({add:(tool:{name:string})=>{tools.set(tool.name,tool as never)}})
        return {dispose:async()=>{}}
      },
    },
    permission:{hook:async()=>({dispose:async()=>{}}),update:async()=>{if(measure)metrics.permissionCalls++}},
    rpc:{register:async()=>({dispose:async()=>{}})},
  } as unknown as Plugin.Context
  void permissionCounterTarget

  // Pre-seed process-global satelliteOwnServe cache so ProjectPreparation construction never does Service.discover/network.
  const g=globalThis as unknown as Record<symbol,any>
  const serveMapKey=Symbol.for("dev.writhelm.registered-satellite-serve-v1")
  if(!g[serveMapKey])Object.defineProperty(globalThis,serveMapKey,{configurable:true,value:new Map()})
  const serveMap:Map<string,Promise<unknown>>=g[serveMapKey]
  const savedServe=serveMap.get("2.4.2")
  serveMap.set("2.4.2",Promise.resolve(Object.freeze({client:mockClient,origin:"http://127.0.0.1:18778"})))

  // Process-global worker context map (Symbol.for shared by both generations).
  const contextsKey=Symbol.for("dev.writhelm.registered-worker-contexts-v1")
  const contextsMap:Map<string,{context:RegisteredWorkerContext;binding:typeof binding}>=
    g[contextsKey]??(Object.defineProperty(globalThis,contextsKey,{configurable:true,value:new Map()}),g[contextsKey])
  assert.equal((gen2 as never as Record<symbol,unknown>)[contextsKey]??contextsMap,contextsMap)
  const statesKey=Symbol.for("dev.writhelm.registered-worker-context-delegate-states-v1")
  const statesMap:Map<string,unknown>|undefined=g[statesKey]
  const savedEntry=contextsMap.get(binding.controllerId)
  const savedState=statesMap?.get(binding.controllerId)

  const calls={gen1Provision:0,gen2Provision:0,gen1ChecksCreate:0,gen2ChecksCreate:0,gen1CheckRun:0,gen2CheckRun:0,
    gen1Prepare:0,gen2Prepare:0,gen1Decode:0,gen2Decode:0,gen1Loop:0,gen2Loop:0}
  const preparationScope={storeId,projectId,controllerId,sessionID,root:path.join(root,"controllers","controller-"+controllerId),
    workRoot,worktreeParent,repositoryId:randomUUID()}
  const nodeDir="/opt/staged-node/bin"
  const checkPath=`${nodeDir}:/usr/bin:/bin`
  const selectedProfile={formatVersion:2 as const,platform:"linux" as const,nativeProjectId:"native-proj-ac6",sourceRoot:workRoot,worktreeParent,
    envExecutable:{path:"/usr/bin/env",sha256:"a".repeat(64),compatibility:"linux-env-v1" as const},
    checks:[{id:"node-test",executable:{path:path.join(nodeDir,"node"),sha256:"b".repeat(64),compatibility:"linux-node-test-v1" as const},
      args:["--test"],environment:{PATH:checkPath},timeoutMillis:60000,outputBytes:65536}]}
  const rawProfile=contextJSON(selectedProfile)
  const profileDigest=createHash("sha256").update(rawProfile).digest("hex")
  await deployment.retain("project-check-profile","current",rawProfile) // BEFORE measurement window

  const witness=new LinuxGitWitness({path:"/usr/bin/git",sha256:"c".repeat(64)})
  const controllerEpoch="d".repeat(64)
  const passive=new NativePassiveWorkers(mockClient,{} as never,custody,sessionID,{
    sourceRoot:workRoot,worktreeParent,nativeProjectId:"native-proj-ac6",repositoryId:preparationScope.repositoryId,
    controllerId,hostId:randomUUID(),agents:{"executor-v1":"executor-v1","reviewer-v1":"reviewer-v1"},
  },witness,async()=>{ /* gen1 constructor callback — hot-swap must NOT rely on re-running this closure */ })

  // Seed a live frontier entry inside canonicalDispatch.active so we measure that active frontiers are NOT recreated.
  const canonicalDispatch=new CanonicalDispatchActivation(custody,projectId,sessionID,
    async()=>({planJSON:"{}"}),()=>({wake(){}}) as never)
  const frontierPlanId=randomUUID()
  const activeMap=(canonicalDispatch as unknown as {active:Map<string,unknown>}).active
  const liveFrontierSentinel={wake(){},sentinel:"live-gen1-frontier"}
  activeMap.set(frontierPlanId,liveFrontierSentinel)

  let gen1FactoryCalls=0
  const canonicalCandidate=new CanonicalCandidateActivation(custody,projectId,sessionID,
    async()=>null,async()=>({}),
    (()=>{gen1FactoryCalls++;return {status:"stale-gen1-candidate-factory"}}) as never)

  const registryStub={
    controllerPlanningAdmission:async()=>true,
    resolve:async()=>({scope:"controller",projectID:projectId,send:async()=>"{}"}),
    sourceIdentity:async()=>({}),
    planningKnowledgeChannel:async()=>({scope:"controller",projectID:projectId,send:async()=>"{}"}),
  }
  const context={
    controllerId,storeId,projectId,sessionId:sessionID,sourceRoot:workRoot,
    custody,deployment,registry:registryStub,witness,preparationScope,
    plannerActivity:{},passive,canonicalDispatch,canonicalCandidate,
    initial:{deploymentModel:()=>({generation:"initial-gen1"})},
    candidateReview:{advance:async()=>({})},launchAdmission:{},roles:{},plannerWait:undefined,
    cycleReady:Promise.resolve(),orderStatus:"waiting-owner-order",
    resolveNativeProjectId:async()=>"native-proj-ac6",
    resolvePreparationView:async()=>({preparations:undefined,preparationHeldReason:"unit"}),
    getProjectChecks:()=>({profile:selectedProfile,digest:profileDigest}),
    refreshProjectChecks:async()=>{},
    getRecoveryObservation:()=>({selectedWorkerObservation:"not-selected",plannerWaitHold:null,workerRecoveryStage:"unobserved",lastWorkerReconstruction:null}),
    close:async()=>{},
  } as unknown as RegisteredWorkerContext

  const makeCheckRunner=(generation:"gen1"|"gen2")=>({
    run:async()=>{if(generation==="gen1")calls.gen1CheckRun++;else calls.gen2CheckRun++
      return {outcome:"passed",output:generation==="gen1"?"gen1-check-run":"gen2-check-run"}},
    current:async()=>true,
  })

  const gen1Overrides:Partial<RegisteredWorkerDelegates>={
    provisionHarnessExecutionDeployment:(async()=>{calls.gen1Provision++;return {kind:"deployment-provisioned"}}) as unknown as RegisteredWorkerDelegates["provisionHarnessExecutionDeployment"],
    createProjectChecks:((...args:unknown[])=>{calls.gen1ChecksCreate++
      const profile=args[3] as typeof selectedProfile
      assert.equal(profile.checks[0]!.environment.PATH,checkPath)
      return makeCheckRunner("gen1")}) as unknown as RegisteredWorkerDelegates["createProjectChecks"],
    prepareProjectChecks:(async()=>{calls.gen1Prepare++;return {kind:"project-checks-prepared",generation:"gen1"}}) as unknown as RegisteredWorkerDelegates["prepareProjectChecks"],
    decodeNativeExecutionDeployment:((..._args:unknown[])=>{calls.gen1Decode++;return {generation:"gen1"}}) as unknown as RegisteredWorkerDelegates["decodeNativeExecutionDeployment"],
    startCandidateDeliveryLoop:((_s:unknown,_c:unknown,_w:unknown,_r:unknown,_id:unknown,opts:any)=>{
      calls.gen1Loop++
      return {status:"gen1-loop",__opts:opts} as never
    }) as unknown as RegisteredWorkerDelegates["startCandidateDeliveryLoop"],
  }
  const gen2Overrides:Partial<RegisteredWorkerDelegates>={
    provisionHarnessExecutionDeployment:(async()=>{calls.gen2Provision++;return {kind:"deployment-provisioned"}}) as unknown as RegisteredWorkerDelegates["provisionHarnessExecutionDeployment"],
    createProjectChecks:((...args:unknown[])=>{calls.gen2ChecksCreate++
      const profile=args[3] as typeof selectedProfile
      assert.equal(profile.checks[0]!.environment.PATH,checkPath)
      assert.notEqual(profile.checks[0]!.environment.PATH,"/usr/bin:/bin")
      return makeCheckRunner("gen2")}) as unknown as RegisteredWorkerDelegates["createProjectChecks"],
    prepareProjectChecks:(async()=>{calls.gen2Prepare++;return {kind:"project-checks-prepared",generation:"gen2"}}) as unknown as RegisteredWorkerDelegates["prepareProjectChecks"],
    decodeNativeExecutionDeployment:((..._args:unknown[])=>{calls.gen2Decode++;return {generation:"gen2"}}) as unknown as RegisteredWorkerDelegates["decodeNativeExecutionDeployment"],
    startCandidateDeliveryLoop:((_s:unknown,_c:unknown,_w:unknown,_r:unknown,_id:unknown,opts:any)=>{
      calls.gen2Loop++
      return {status:"gen2-loop",__opts:opts} as never
    }) as unknown as RegisteredWorkerDelegates["startCandidateDeliveryLoop"],
  }

  const candidateProfile:CandidateDeliveryProfile={
    planRefJSON:contextJSON({family:"dispatch-plans",key:{projectId,id:randomUUID()},digest:"a".repeat(64)}),
    operationId:randomUUID(),candidateId:randomUUID(),
    head:{repositoryId:randomUUID(),commit:{algorithm:"sha1",hex:"1".repeat(40)},tree:{algorithm:"sha1",hex:"2".repeat(40)},dirtyContentDigest:null,retainedLocatorId:randomUUID()},
    time:"1700000000 +0000",testPlanId:randomUUID(),capacity:4,
  }
  const projectJob={runId:randomUUID(),candidate:candidateProfile.head,checkId:"node-test",
    command:["project-check-v1","node-test"],safeRepeat:false,previousRunId:null}
  const actual={sessionID,messageID:"msg_ac6",id:"call_ac6",signal:new AbortController().signal} as unknown as ToolContext

  let runtime:{dispose:()=>Promise<void>}|undefined
  const origSetInterval=globalThis.setInterval,origSetTimeout=globalThis.setTimeout
  try{
    contextsMap.set(binding.controllerId,{context,binding})

    // --- Generation 1 active ---
    gen1.refreshRegisteredWorkerDelegates()
    const gen1DefaultCreateChecks=gen1.currentRegisteredWorkerDelegates().createProjectChecks
    gen1.refreshRegisteredWorkerDelegates(gen1Overrides)

    await (context.passive as unknown as {provisionExecution:(s:string)=>Promise<void>}).provisionExecution("{}")
    assert.equal(calls.gen1Provision,1);assert.equal(calls.gen2Provision,0)
    assert.deepEqual((context as unknown as {initial:{deploymentModel:()=>unknown}}).initial.deploymentModel(),{generation:"gen1"})
    const delivery1=(context.canonicalCandidate as unknown as {create:(p:CandidateDeliveryProfile)=>{status:string;__opts:{execute:(j:unknown,s:AbortSignal)=>Promise<{outcome:string;output:string}>}}}).create(candidateProfile)
    assert.equal(delivery1.status,"gen1-loop")
    const run1=await delivery1.__opts.execute(projectJob,new AbortController().signal)
    assert.equal(run1.output,"gen1-check-run")
    assert.equal(calls.gen1ChecksCreate,1);assert.equal(calls.gen1CheckRun,1)
    assert.equal(calls.gen2ChecksCreate,0)

    // Real satellite runtime layer registers prepare_checks ONCE (before hot-swap), with DI context resolution.
    await deployment.retain("automatic-bootstrap","current",JSON.stringify({
      formatVersion:1,storeId,serviceOrigin:"http://127.0.0.1:18777",nativeOrigin:"http://127.0.0.1:18778",
      nativeRegistrationFile:path.join(area,"registration.json"),enrollmentProof:randomBytes(32).toString("base64url"),
      clientPolicyFile:path.join(area,"policy.json"),schemas:{}}))
    runtime=await registerRegisteredSessionsRuntime(ctx,root,{ensureWorkerContext:async()=>context})
    // Publish gen1 spies through the base module instance that registered-runtime's getContext guard checks,
    // so its ensureRegisteredWorkerDelegatesCurrent() token matches and preserves box.current across getContext.
    baseRw.refreshRegisteredWorkerDelegates(gen1Overrides)
    const prepareChecksTool=tools.get("writhelm_prepare_checks")!
    assert.ok(prepareChecksTool,"writhelm_prepare_checks tool registered before hot-swap")
    const preSwapResult=JSON.parse(String((await prepareChecksTool.execute({intentId:"intent-before-swap",recipes:["node-test"]},actual)).content))
    assert.equal(preSwapResult.generation,"gen1")
    assert.equal(calls.gen1Prepare,1);assert.equal(calls.gen2Prepare,0)

    // --- Hot-swap to generation 2 (measure window: zero custody writes, zero permission calls, zero timers) ---
    measure=true
    globalThis.setInterval=((...args:unknown[])=>{metrics.timers++;return (origSetInterval as (...a:unknown[])=>unknown)(...args)}) as typeof setInterval
    globalThis.setTimeout=((...args:unknown[])=>{metrics.timers++;return (origSetTimeout as (...a:unknown[])=>unknown)(...args)}) as typeof setTimeout
    let afterSwap:RegisteredWorkerContext
    let gen2DefaultDelegates:RegisteredWorkerDelegates
    try{
      afterSwap=await gen2.ensureRegisteredWorkerContext(ctx,root,binding)
      gen2DefaultDelegates=gen2.currentRegisteredWorkerDelegates()
      gen2.refreshRegisteredWorkerDelegates(gen2Overrides)
    }finally{
      globalThis.setInterval=origSetInterval;globalThis.setTimeout=origSetTimeout
      measure=false
    }

    assert.equal(afterSwap,context,"hot-swap ensureRegisteredWorkerContext returns the SAME RegisteredWorkerContext instance")
    assert.equal(afterSwap.canonicalDispatch,canonicalDispatch,"canonicalDispatch identity unchanged (no second frontier stack)")
    assert.equal(afterSwap.passive,passive,"NativePassiveWorkers instance unchanged")
    assert.equal(afterSwap.canonicalCandidate,canonicalCandidate,"CanonicalCandidateActivation instance unchanged")
    assert.equal(activeMap.size,1,"frontier map still holds exactly the one pre-swap active frontier")
    assert.equal(activeMap.get(frontierPlanId),liveFrontierSentinel,"original live frontier object untouched, no replacement")
    assert.notEqual(gen2DefaultDelegates.createProjectChecks,gen1DefaultCreateChecks,"gen2 default delegates carry gen2 createProjectChecks closure")
    assert.deepEqual(metrics,{custodyWrites:0,permissionCalls:0,timers:0},"delegate refresh/hot-swap did 0 custody writes, 0 permission calls, 0 timers")
    void statesMap

    // (1) Previously created NativePassiveWorkers provisionExecution now calls gen2 provisionHarnessExecutionDeployment.
    await (afterSwap.passive as unknown as {provisionExecution:(s:string)=>Promise<void>}).provisionExecution("{}")
    assert.equal(calls.gen2Provision,1);assert.equal(calls.gen1Provision,1,"gen1 provision no longer invoked after hot-swap")
    assert.deepEqual((afterSwap as unknown as {initial:{deploymentModel:()=>unknown}}).initial.deploymentModel(),{generation:"gen2"})

    // (2) Candidate check creation through existing canonicalCandidate uses gen2 createProjectChecks + runs gen2 checks.
    const delivery2=(afterSwap.canonicalCandidate as unknown as {create:(p:CandidateDeliveryProfile)=>{status:string;__opts:{execute:(j:unknown,s:AbortSignal)=>Promise<{outcome:string;output:string}>;checkAdmission:(j:unknown)=>Promise<boolean>}}}).create(candidateProfile)
    assert.equal(delivery2.status,"gen2-loop")
    assert.equal(gen1FactoryCalls,0,"original stale gen1 candidate factory closure never called")
    const run2=await delivery2.__opts.execute(projectJob,new AbortController().signal)
    assert.equal(run2.output,"gen2-check-run")
    assert.equal(calls.gen2ChecksCreate,1);assert.equal(calls.gen2CheckRun,1)
    assert.equal(calls.gen1CheckRun,1,"gen1 check runner not called after hot-swap")

    // (3) Already-registered writhelm_prepare_checks tool closure dispatches prepareProjectChecks of generation 2.
    // Publish gen2 overrides on the shared globalThis delegate box; getContext's guard must not route back to stale context closures.
    baseRw.refreshRegisteredWorkerDelegates(gen2Overrides)
    const postSwapResult=JSON.parse(String((await prepareChecksTool.execute({intentId:"intent-after-swap",recipes:["node-test"]},actual)).content))
    assert.equal(postSwapResult.generation,"gen2")
    assert.equal(calls.gen2Prepare,1);assert.equal(calls.gen1Prepare,1,"gen1 prepareProjectChecks not called after hot-swap")
    // Same context / delegates remain gen2 even after prepare_checks getContext ran:
    await (afterSwap.passive as unknown as {provisionExecution:(s:string)=>Promise<void>}).provisionExecution("{}")
    assert.equal(calls.gen2Provision,2);assert.equal(calls.gen1Provision,1)
    assert.equal(contextsMap.get(binding.controllerId)?.context,context,"context map entry never deleted/replaced by hot-swap")
  }finally{
    measure=false
    globalThis.setInterval=origSetInterval;globalThis.setTimeout=origSetTimeout
    await runtime?.dispose().catch(()=>{})
    if(savedEntry)contextsMap.set(binding.controllerId,savedEntry);else contextsMap.delete(binding.controllerId)
    if(statesMap){if(savedState)statesMap.set(binding.controllerId,savedState);else statesMap.delete(binding.controllerId)}
    if(savedServe)serveMap.set("2.4.2",savedServe);else serveMap.delete("2.4.2")
  }
})
