// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import dev.writhelm.core.codec.*
import dev.writhelm.core.auth.*
import dev.writhelm.core.auth2.*
import dev.writhelm.core.workflow.Capability
import dev.writhelm.core.knowledge.*
import dev.writhelm.core.work.*
import dev.writhelm.core.store.*
import dev.writhelm.service.*
import io.ktor.server.cio.*
import io.ktor.server.engine.*
import kotlinx.coroutines.runBlocking
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import kotlin.test.*

/** Actual canonical reserve/enrollment/bind, Git bytes and bidirectional HTTP; native SDK/profile
 * qualification is an explicit fixture, never operational/native writer fencing evidence. */
class NativeWorkerPreparationJourneyTest {
    @Test @Timeout(180) fun canonicalAuthorityRaceWithRealNativePermissionStorage()=cycle(true,canonicalRecoveryRace=true)
    @Test @Timeout(180) fun canonicalRestorationInterruptionsPreserveOriginalHistoryAndEffects()=cycle(true,canonicalInterruption=true)
    @Test @Timeout(180) fun canonicalRestorationAfterAdapterProcessDeathRecoversTwice()=cycle(true,canonicalProcessDeath=true)
    @Test @Timeout(180) fun canonicalRestorationAfterNativeServerDeathRecoversTwice()=cycle(true,canonicalProcessDeath=true,canonicalNativeDeath=true)
    @Test @Timeout(180) fun canonicalBindingRevocationAndUnfencedRebindCannotReleaseStaleAdmission()=cycle(true,canonicalBindingRace=true)
    @Test @Timeout(180) fun canonicalStartupCreationAckLossRecoversTwice()=cycle(true,canonicalStartupFault="creation-ack")
    @Test @Timeout(180) fun canonicalStartupArmingAckLossRecoversTwice()=cycle(true,canonicalStartupFault="arming-ack")
    @Test @Timeout(180) fun canonicalStartupDispatchAckLossRecoversTwice()=cycle(true,canonicalStartupFault="dispatch-ack")
    private fun copyAdapterSources(source:Path,target:Path) {
        Files.walk(source).use {paths->paths.forEach {file->
            require(!Files.isSymbolicLink(file))
            val destination=target.resolve(source.relativize(file))
            if(Files.isDirectory(file))Files.createDirectories(destination)
            else if(Files.isRegularFile(file))Files.copy(file,destination)
        }}
    }
    @Test @Timeout(180) fun nativeReviewerPolicyShellEndpointProbeWithoutModelCalls() {
        LocalH1SetupTest().runEnrolledComposition(true,true,reviewerSurfaceChecks=true)
    }
    @Test @Timeout(180) fun installedStagedInitialHoldsBeforeProviderAndRestoresWithoutAnotherPrompt()=installedStagedInitial(false)
    @Test @Timeout(180) fun installedStagedToolLoopRefreshesTheNextStageWithOnlyALocalResponseFixture()=installedStagedInitial(true)
    @Test @Timeout(180) fun installedSnapshotInterruptResumeProbeNeverDispatchesToAProvider()=installedStagedInitial(false,true)
    @Test @Timeout(180) fun installedHeldSnapshotInterruptResumeProbeNeverDispatchesToAProvider()=installedStagedInitial(false,false,true)
    @Test @Timeout(180) fun installedInterruptedOriginalRetryProbeNeverDuplicatesInputOrDispatchesToAProvider()=installedStagedInitial(false,false,true,true)
    @Test @Timeout(180) fun installedNextGenerationCooperativeResumeRestoresExactBindingWithoutRepeatingPrompt()=
        installedStagedInitial(false,nextGeneration=true)
    private fun installedStagedInitial(loop:Boolean,interruptProbe:Boolean=false,heldInterruptProbe:Boolean=false,originalRetryProbe:Boolean=false,nextGeneration:Boolean=false) {
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_TEST_ROOT"))),"installed-stage-initial-")
        val build=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_ADAPTER")))
        val plugin=Files.createDirectory(root.resolve("plugin"))
        copyAdapterSources(build.resolve("src"),Files.createDirectory(plugin.resolve("src")))
        Files.createSymbolicLink(plugin.resolve("node_modules"),build.parent.resolve("node_modules"))
        Files.writeString(plugin.resolve("package.json"),"""{"name":"writhelm-installed-stage-initial-fixture","type":"module","exports":{".":"./probe.js"}}""")
        Files.writeString(plugin.resolve("probe.js"),"""
            // Actual native hooks/storage/permissions; canonical frames are synthetic.
            // A local HTTP trap plus a pre-provider hook forbid inference.
            import fs from 'node:fs/promises';
            import {createHash} from 'node:crypto';
            import {createServer} from 'node:http';
            import {Model,Provider} from '@opencode/plugin';
            import {OpenCode} from '@opencode/client';
             import {NativeInitialAdapter,receiverCreatePermissions} from './src/native-initial.js';
             import {ConnectedNativeAdapter} from './src/connected-native.js';
            import {LinuxNativeCustody} from './src/native-runtime-custody.js';
            import {contextJSON} from './src/native-context-codec.js';
            import {provisionExecutionDeployment} from './src/primary-bootstrap.js';
            const root=${StrictJson.encode(str(root.toString())).decodeToString()};
            const id=n=>'00000000-0000-0000-0000-'+n.toString(16).padStart(12,'0');
            export default {id:'writhelm-installed-stage-initial-fixture',async setup(ctx){
              const loop=$loop;
              const interruptProbe=$interruptProbe;
              const heldInterruptProbe=$heldInterruptProbe;
               const originalRetryProbe=$originalRetryProbe;
               const nextGeneration=$nextGeneration,generation=nextGeneration?1:0;
               let providerRequests=0,prompts=0,cuts=0,busy=false,done=false,adapter,restarted,cooperativeAdapter,recoveredCooperative,stageToolCalls=0,staleStageAtTool=false,requestShape;
              const toolAttempts=[],permissionObservations=[],nativeContextTools=[];
              const trap=createServer(async(request,response)=>{
                providerRequests++;
                if(!loop){response.writeHead(503);response.end('NO MODEL');return}
                try{
                  let raw='';for await(const chunk of request)raw+=chunk;
                  requestShape={url:request.url,method:request.method,byteLength:raw.length};
                  const input=JSON.parse(raw);
                  requestShape={...requestShape,keys:Object.keys(input),stream:input.stream,toolNames:input.tools?.map(t=>t.function?.name??t.name)};
                  const tool=input.tools?.find(t=>t.function?.name?.includes('stage_fixture_checkpoint'));
                  requestShape.tool=tool?.function?.name;
                  if(!tool||providerRequests!==1)throw Error('Unexpected local response-fixture request');
                  const call={id:'call_native_stage_fixture',type:'function',function:{name:tool.function.name,arguments:'{}'}};
                  if(input.stream){
                    response.writeHead(200,{'Content-Type':'text/event-stream'});
                    for(const [delta,finish] of [[{role:'assistant',tool_calls:[{index:0,...call}]},null],[{},'tool_calls']]){
                      response.write('data: '+JSON.stringify({id:'chatcmpl_stage_fixture',object:'chat.completion.chunk',
                        created:0,model:'no-call',choices:[{index:0,delta,finish_reason:finish}]})+'\n\n');
                    }
                    response.end('data: [DONE]\n\n');
                  }else{
                    response.writeHead(200,{'Content-Type':'application/json'});
                    response.end(JSON.stringify({id:'chatcmpl_stage_fixture',object:'chat.completion',created:0,model:'no-call',
                      choices:[{index:0,message:{role:'assistant',content:null,tool_calls:[call]},finish_reason:'tool_calls'}],
                      usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}));
                  }
                }catch{response.writeHead(503);response.end('LOCAL FIXTURE REFUSED')}
              });
              await new Promise(resolve=>trap.listen(0,'127.0.0.1',resolve));
              trap.unref();
              const baseURL='http://127.0.0.1:'+trap.address().port+'/v1';
              const providerID=Provider.ID.make('stage-fixture');
               await ctx.provider.transform(editor=>editor.add({
                info:{...Provider.Info.empty(providerID),activation:'enabled',package:'@opencode/ai/providers/openai-compatible',
                  settings:{baseURL}},
                models:[{...Model.Info.default(providerID,Model.ID.make('no-call')),limit:{context:8192,output:512}}]
              }));
              await ctx.session.hook('title',async e=>{e.result='Model-free staged initial fixture'});
              const timer=setInterval(async()=>{
                if(busy||done)return;busy=true;
                try{
                  const {sessionID,origin,headers}=JSON.parse(await fs.readFile(root+'/go.json','utf8'));
                  const native=OpenCode.make({baseUrl:origin,headers});
                  const info=await ctx.session.get({sessionID}),work=info.location.directory;
                  const custody=new LinuxNativeCustody(root+'/custody',[work]);await custody.initialize();
                  const deployment=new LinuxNativeCustody(root+'/deployment/bootstrap',[work]);
                   const binding={family:'assignment-bindings',key:{projectId:id(1),assignmentId:id(2),generation},digest:'a'.repeat(64)};
                   const envelope={formatVersion:1,kind:'initial-start',projectId:id(1),assignmentId:id(2),executionGeneration:String(generation),
                    binding,intentId:id(3),correlationId:id(4),nativeHostId:id(5),nativeSessionId:sessionID,
                    messageId:'msg_installed_staged_original',text:'Begin exact synthetic staged task',
                     metadata:{nativeIntentId:id(3),assignmentId:id(2),executionGeneration:String(generation)},delivery:'queue',resume:true};
                  const raw=contextJSON(envelope);
                  const packet=contextJSON([
                    {key:'writhelm-task',value:'EXACT synthetic task contract; no canonical execution authority'},
                    {key:'writhelm-record-binding',value:contextJSON({family:'assignment-bindings',key:binding.key,
                      payload:{intendedExecution:{template:'executor-v1'}}})},
                    {key:'writhelm-task-stage-fixture',value:'Exact planner-defined stages; producer reports are not acceptance'}
                  ].sort((a,b)=>a.key.localeCompare(b.key)));
                  const profile={formatVersion:1,family:'profiles',key:{projectId:id(1),profileId:id(6),revision:0},payload:{
                    nativeProfileId:'installed-stage-fixture',qualificationEvidence:[],model:{providerId:'stage-fixture',modelId:'no-call',variant:null},
                    platform:'linux',qualification:'unqualified',contextTokens:8192,outputReserveTokens:512,toolReserveTokens:512,
                    compactionReserveTokens:512,compactionPolicyId:'fixture-foreground',requestAccountingProfileId:'no-model',
                    executionAssurance:'E-COOP-1',effort:'native-default',route:'fixture',
                    permissions:[{tool:'read',action:'allow',scope:'workspace'}]}};
                  const expectedCreatePermissions=receiverCreatePermissions(profile.payload,'executor-v1');
                  await provisionExecutionDeployment({root:root+'/deployment',projectId:id(1),forbiddenAreas:[work],
                    profileRecordJSON:contextJSON(profile),executionJSON:contextJSON({formatVersion:1,
                      profileKeyJSON:contextJSON(profile.key),model:{providerID:'stage-fixture',id:'no-call'},
                      baseURL,routeID:'fixture',effortOptionKey:null,nativeOptions:{maxTokens:64}}),
                    contextPolicyJSON:contextJSON({formatVersion:1,profileKeyJSON:contextJSON(profile.key),
                      policyId:'fixture-foreground',nativeProfileId:'installed-stage-fixture',
                      auto:true,background:false,keepTokens:2048,bufferTokens:1024})});
                  await deployment.initialize();
                  let active=false,dispatch=true,stageJSON=contextJSON({currentStage:{id:id(70),result:'First installed boundary'},
                    completedStageIds:[],cleanCommits:[]});
                    const boundRecord=()=>({scope:'assignment',assignmentId:id(2),executionGeneration:String(generation),
                     bindingJSON:contextJSON(binding),workRoot:work,epoch:'b'.repeat(64)});
                    const registry={inspect:async()=>boundRecord(),scopeForPrivateProof:boundRecord,boundRecord,retainedBinding:async()=>boundRecord(),
                    stageContext:async()=>({formatVersion:1,stageJSON}),
                    initialContext:async()=>({envelopeJSON:raw,envelopeDigest:createHash('sha256').update(raw).digest('hex'),
                      packetJSON:packet,profileJSON:contextJSON(profile),assignmentJSON:contextJSON({
                        payload:{intendedExecution:{template:'executor-v1'}}}),active,dispatch})};
                   let bridgeState='held',connectedEnvelope,pauseClaims=0,deliveryClaims=0;
                   const observations=new Map(),bindingJSON=contextJSON(binding);
                   const connectedBridge={managed:sid=>sid===sessionID,binding:async()=>bindingJSON,
                     retained:async key=>{
                       if(key==='old-binding'){
                         const oldBinding={...binding,key:{...binding.key,generation:0},digest:'b'.repeat(64)},old=contextJSON(oldBinding);
                         const metadata={...connectedEnvelope.metadata,executionGeneration:'0'},messageID='msg_stale_generation_zero';
                         const rawJSON=contextJSON({assignment:{assignmentId:id(2),generation:0},binding:oldBinding,
                           nativeHostId:id(5),nativeSessionId:sessionID,nativeMessageId:messageID,
                           text:connectedEnvelope.text,delivery:'steer',resume:true,metadata});
                         return {...connectedEnvelope,key,rawJSON,digest:createHash('sha256').update(rawJSON).digest('hex'),messageID,
                           bindingJSON:old,metadata};
                       }
                       if(!connectedEnvelope||key!==connectedEnvelope.key)throw Error('Unknown fixture original');return connectedEnvelope;
                     },
                     current:async()=>bridgeState,
                     observations:async key=>observations.get(key)??[],
                     retainObservation:async(key,raw)=>observations.set(key,[...observations.get(key)??[],raw]),
                     claimPauseDispatch:async()=>++pauseClaims===1,
                     claimDispatch:async()=>++deliveryClaims===1,
                     absentAndQuiescent:async()=>false};
                   if(nextGeneration){
                     cooperativeAdapter=new ConnectedNativeAdapter(ctx,native.session,connectedBridge,id(5));
                     await cooperativeAdapter.register(sid=>sid===sessionID&&cooperativeAdapter.owns(sid));
                   }
                   const make=()=>new NativeInitialAdapter(ctx,native,registry,custody,deployment,'ses_fixture_controller',
                     sid=>cooperativeAdapter?.owns(sid)===true,undefined,undefined,
                     (sid,binding)=>cooperativeAdapter?.sameBindingCooperativelyPaused(sid,binding),
                     (sid,binding)=>cooperativeAdapter?.continuedPacketMatches(sid,binding),undefined,undefined,true);
                  // Registered before the adapter's holding context hook so the held snapshot is recorded
                  // before adapter.admitContext parks on gate.wait (hooks run sequentially in registration order).
                  if(heldInterruptProbe)await ctx.session.hook('context',async e=>{
                    if(e.sessionID===sessionID&&nativeContextTools.length===0)nativeContextTools.push(Object.keys(e.tools));
                  });
                  adapter=make();await adapter.register();
                  await ctx.tool.hook('execute.before',async e=>{if(e.sessionID===sessionID)toolAttempts.push(e.tool)});
                  await ctx.permission.hook('evaluate',async e=>{if(e.sessionID===sessionID)permissionObservations.push({action:e.action,effect:e.effect})});
                  if(loop)await ctx.tool.transform(editor=>editor.add({
                    name:'writhelm_stage_fixture_checkpoint',description:'Advance only the synthetic fixture stage; no code/store/effect authority.',
                    input:{type:'object',properties:{},additionalProperties:false},options:{codemode:false,permission:'read'},
                    execute:async(input,actual)=>{
                      if(actual.sessionID!==sessionID||++stageToolCalls!==1)throw Error('Wrong fixture tool binding');
                      stageJSON=contextJSON({currentStage:{id:id(71),result:'Second installed boundary'},completedStageIds:[id(70)],cleanCommits:[]});
                      try{await adapter.admitTool(sessionID,'read')}catch{staleStageAtTool=true}
                      if(!staleStageAtTool)throw Error('Stage-changing tool left stale cached admission open');
                      return {content:'Synthetic stage boundary recorded; not an implementation result or independent acceptance.'};
                    }
                  }));
                  if(loop)await ctx.tool.reload();
                  await ctx.session.hook('prompt',async e=>{if(e.sessionID===sessionID)prompts++});
                  let observe;
                  const observed=new Promise(resolve=>{observe=resolve});
                  let unblock;
                  const blocked=new Promise(resolve=>{unblock=resolve});
                  let secondResolve;
                  const secondObserved=new Promise(resolve=>{secondResolve=resolve});
                  let cutResolve;
                  const cutReached=new Promise(resolve=>{cutResolve=resolve});
                  await ctx.session.hook('context',async e=>{if(e.sessionID===sessionID){
                    nativeContextTools.push(Object.keys(e.tools));
                    observe(e);if(JSON.stringify(e.system).includes('Second installed boundary'))secondResolve(e)
                    if(heldInterruptProbe&&nativeContextTools.length===1)await blocked;
                  }});
                  await ctx.session.hook('model.request',async e=>{
                    if(e.sessionID===sessionID){
                      cuts++;if(loop&&cuts===1)return;
                      cutResolve(e);throw Error('Deterministic pre-provider qualification cut')
                    }
                  });
                   const subject={assignmentId:id(2),executionGeneration:String(generation),bindingJSON:contextJSON(binding)};
                  await adapter.prepareLaunch(subject,id(3));
                  if(prompts!==0||cuts!==0||providerRequests!==0)
                    throw Error('Preparation launched the native session before readiness');
                  const heldPermissions=(await ctx.session.get({sessionID})).permissions;
                  if(contextJSON(heldPermissions)!==contextJSON(expectedCreatePermissions))
                    throw Error('Initial native boundary did not retain exact create-time permission set');
                  let held=false;try{await adapter.admitTool(sessionID,'read')}catch{held=true}
                  if(!held)throw Error('Native tool admitted before ACTIVE fixture observation');
                  // v3: create-time permissions never change post-start. deliver queues the original while
                  // the closed context gate holds before any model request; canonical ACTIVE then opens it.
                  const delivery=adapter.deliver(subject,id(3));void delivery.catch(()=>{});
                  const holdUntil=Date.now()+15000;let heldWitness;
                  while(Date.now()<holdUntil){heldWitness=await adapter.witness(id(3));if(heldWitness?.heldJSON)break;await new Promise(r=>setTimeout(r,50))}
                  if(!heldWitness?.heldJSON)throw Error('Initial native context did not reach held boundary');
                  if(cuts!==0||providerRequests!==0)throw Error('Held initial boundary reached provider before ACTIVE');
                  if(!heldInterruptProbe){
                    active=true;dispatch=false;await adapter.release(sessionID);
                    const event=await Promise.race([observed,new Promise((_,reject)=>setTimeout(()=>reject(Error('Native context not observed')),10000))]);
                    if(!JSON.stringify(event.system).includes('First installed boundary'))throw Error('Native context lost exact current stage');
                  }
                  if(heldInterruptProbe){
                    if(cuts!==0||providerRequests!==0)throw Error('Held request already reached dispatch boundary');
                    const witnessBefore=await adapter.witness(id(3));
                    const permissionsBefore=(await native.session.get({sessionID})).permissions;
                    let interruption;
                    try{
                      interruption=await Promise.race([native.session.interrupt({sessionID,resume:true}),
                        new Promise((_,reject)=>setTimeout(()=>reject(Error('Held interrupt did not settle')),5000))]);
                    }finally{unblock();active=true;dispatch=false;await adapter.release(sessionID).catch(()=>{})}
                    await native.session.wait({sessionID});
                    await delivery;
                    let originalRetry;
                    let publicSessionOperations;
                    if(originalRetryProbe){
                      const schemaResponse=await fetch(origin+'/openapi.json',{headers});
                      if(!schemaResponse.ok)throw Error('Installed native OpenAPI unavailable');
                      const schema=await schemaResponse.json();
                      publicSessionOperations=Object.entries(schema.paths).flatMap(([path,methods])=>
                        path.includes('/session/')?Object.entries(methods).flatMap(([method,operation])=>
                          ['post','patch'].includes(method)?[{path,method,operationId:operation.operationId,
                            description:operation.description}]:[]):[]);
                      const before=await native.session.inbox.list({sessionID});
                      originalRetry=await native.session.prompt({sessionID,id:envelope.messageId,text:envelope.text,
                        metadata:envelope.metadata,delivery:envelope.delivery,resume:envelope.resume});
                      await native.session.wait({sessionID});
                      const after=await native.session.inbox.list({sessionID});
                      if(contextJSON(before)!==contextJSON(after)||originalRetry.id!==envelope.messageId)
                        throw Error('Exact original retry changed inbox identity/state');
                    }
                    const messages=await ctx.session.context({sessionID});
                    if(prompts!==1||providerRequests!==0||messages.filter(m=>m.id===envelope.messageId).length!==1)
                      throw Error('Held interrupt changed original input or dispatched to provider');
                    if(contextJSON(witnessBefore)!==contextJSON(await adapter.witness(id(3)))||
                      contextJSON(permissionsBefore)!==contextJSON((await native.session.get({sessionID})).permissions))
                      throw Error('Held interrupt changed original witness or permissions');
                    for(const action of ['shell','edit','execute','subagent','external_directory']){
                      if((await native.permission.create({sessionID,action,resources:[work+'/source.txt']})).effect!=='deny')
                        throw Error('Held interrupt widened '+action);
                    }
                    await fs.writeFile(root+'/result.json',JSON.stringify({passed:true,realNative:true,syntheticCanonicalFrames:true,
                      researchOnly:true,heldInterruptProbe:true,originalRetryProbe,originalRetry,publicSessionOperations,interruption,preProviderCuts:cuts,nativeContextTools,
                      originalBindingPreserved:true,nativePolicyRestricted:true,normalPrompts:prompts,providerRequests,
                      snapshotRefreshQualified:false}),{mode:0o600,flag:'wx'});
                    done=true;return;
                  }
                  const request=await Promise.race([cutReached,new Promise((_,reject)=>setTimeout(()=>reject(Error('Primary pre-provider cut not reached')),10000))]);
                   if(request.kind!=='primary'||request.baseURL!==baseURL)throw Error('Wrong native request reached the cut');
                   if(nextGeneration){
                     await delivery;await native.session.wait({sessionID});
                     const targetRaw=contextJSON({assignment:{assignmentId:id(2),generation},binding,nativeHostId:id(5),nativeSessionId:sessionID});
                     const target={key:'fixture-pause-binding',rawJSON:targetRaw,digest:createHash('sha256').update(targetRaw).digest('hex'),
                       bindingJSON,hostID:id(5),sessionID};
                     await cooperativeAdapter.reholdBinding(target);
                     await cooperativeAdapter.pauseBinding(target,id(88));
                     if(!await cooperativeAdapter.sameBindingCooperativelyPaused(sessionID,bindingJSON))throw Error('Actual cooperative pause did not settle');
                     const admission=purpose=>contextJSON({subject,sessionID,profileJSON:contextJSON(profile),purpose,epoch:'b'.repeat(64)});
                     await adapter.admission(admission('resume'));
                     let staleHeld=false;
                     try{await adapter.admission(contextJSON({subject:{...subject,executionGeneration:'0'},sessionID,
                       profileJSON:contextJSON(profile),purpose:'access',epoch:'b'.repeat(64)}))}catch{staleHeld=true}
                     if(!staleHeld)throw Error('Old generation phase admission was accepted');
                     const metadata={continuationId:id(77),assignmentId:id(2),executionGeneration:String(generation)};
                     const connectedRaw=contextJSON({assignment:{assignmentId:id(2),generation},binding,nativeHostId:id(5),nativeSessionId:sessionID,
                       nativeMessageId:'msg_cooperative_generation_one',text:'Blocker resolved; continue this exact binding.',delivery:'steer',resume:true,metadata});
                     connectedEnvelope={key:'fixture-connected-resume',rawJSON:connectedRaw,digest:createHash('sha256').update(connectedRaw).digest('hex'),
                       bindingJSON,hostID:id(5),sessionID,messageID:'msg_cooperative_generation_one',text:'Blocker resolved; continue this exact binding.',
                       metadata,instructions:JSON.parse(packet)};
                     bridgeState='qualified-quiescent';
                     if(!await cooperativeAdapter.prepare(connectedEnvelope.key))throw Error('Connected packet preparation refused');
                     await cooperativeAdapter.deliver(connectedEnvelope.key);
                     bridgeState='active';await cooperativeAdapter.release(connectedEnvelope.key);
                     await native.session.wait({sessionID});
                     recoveredCooperative=new ConnectedNativeAdapter(ctx,native.session,connectedBridge,id(5));
                     if(!await recoveredCooperative.restoreActive(sessionID,[connectedEnvelope.key]))throw Error('Active original was not restored');
                     await recoveredCooperative.admitTool(sessionID,'read');
                     await recoveredCooperative.restoreActive(sessionID,[connectedEnvelope.key]);
                     let oldOriginalHeld=false;try{await recoveredCooperative.restoreActive(sessionID,['old-binding'])}catch{oldOriginalHeld=true}
                     if(!oldOriginalHeld)throw Error('Old binding original was accepted');
                     const messages=await native.session.context({sessionID});
                     if(prompts!==1||providerRequests!==0||messages.filter(m=>m.id===envelope.messageId).length!==1||
                       messages.filter(m=>m.id===connectedEnvelope.messageID).length!==1||toolAttempts.length||
                       pauseClaims!==1||deliveryClaims!==1)throw Error('Resume/recovery repeated an input, dispatch or effect');
                     await fs.writeFile(root+'/result.json',JSON.stringify({passed:true,realNative:true,syntheticCanonicalFrames:true,
                       executionGeneration:String(generation),cooperativePause:true,exactBindingRestored:true,oldGenerationHeld:true,oldBindingOriginalHeld:true,
                       normalPrompts:prompts,originalSyntheticInputs:1,providerRequests,toolEffects:toolAttempts.length,
                       pauseDispatches:pauseClaims,continuationDispatches:deliveryClaims,recoveryIssuedInput:false}),{mode:0o600,flag:'wx'});
                     done=true;return;
                   }
                  if(interruptProbe){
                    await delivery;
                    const before=cuts;
                    const interruption=await native.session.interrupt({sessionID,resume:true});
                    await native.session.wait({sessionID});
                    const messages=await ctx.session.context({sessionID});
                    if(prompts!==1||providerRequests!==0||messages.filter(m=>m.id===envelope.messageId).length!==1)
                      throw Error('Interrupt probe changed original input or dispatched to provider');
                    await fs.writeFile(root+'/result.json',JSON.stringify({passed:true,realNative:true,syntheticCanonicalFrames:true,
                      researchOnly:true,interruption,cutsBeforeInterrupt:before,cutsAfterInterrupt:cuts,nativeContextTools,
                      normalPrompts:prompts,providerRequests,snapshotRefreshQualified:false}),{mode:0o600,flag:'wx'});
                    done=true;return;
                  }
                  if(loop){
                    if(!requestShape?.tool)throw Error('Installed initial tool snapshot was captured under deny-all: first native request has no stage fixture tool');
                    await Promise.race([secondObserved,new Promise((_,reject)=>setTimeout(()=>reject(Error('Next native stage context not observed')),10000))]);
                    if(stageToolCalls!==1||!staleStageAtTool)throw Error('Native stage tool/context loop not exercised');
                    await adapter.admitTool(sessionID,'read');
                  }
                  await delivery;
                  await adapter.deliver(subject,id(3));
                  if(prompts!==1)throw Error('Original retry dispatched another normal prompt');
                  stageJSON=contextJSON(loop?{currentStage:null,completedStageIds:[id(70),id(71)],cleanCommits:[]}:
                    {currentStage:{id:id(71),result:'Second installed boundary'},completedStageIds:[id(70)],cleanCommits:[]});
                  held=false;try{await adapter.admitTool(sessionID,'read')}catch{held=true}
                  if(!held)throw Error('Stale stage tools admitted');
                  await adapter.close();restarted=make();await restarted.register();
                  const restored=await restarted.restore();
                  if(restored[0]?.phase!=='active-admission-restored')throw Error('Original native admission did not restore');
                  held=false;try{await restarted.admitTool(sessionID,'read')}catch{held=true}
                  if(!held)throw Error('Restore invented observation of the next stage');
                  for(const action of ['shell','edit','execute','subagent','external_directory']){
                    const decision=await native.permission.create({sessionID,action,resources:[work+'/source.txt']});
                    if(decision.effect!=='deny')throw Error('Actual native '+action+' policy was widened');
                  }
                  const read=await native.permission.create({sessionID,action:'read',resources:[work+'/source.txt']});
                  if(read.effect!=='allow')throw Error('Actual native read policy was not installed');
                  const current=await native.session.get({sessionID});
                  const ownerPermissions=[...current.permissions,{action:'read',resource:work+'/protected.txt',effect:'deny'}];
                  await native.session.update({sessionID,permissions:ownerPermissions});
                  held=false;try{await restarted.release(sessionID)}catch{held=true}
                  if(!held||contextJSON((await native.session.get({sessionID})).permissions)!==contextJSON(ownerPermissions))
                    throw Error('Reconciliation overwrote a native owner restriction');
                  if(prompts!==1||providerRequests!==(loop?1:0))throw Error('Unexpected prompt or provider request');
                  const messages=await ctx.session.context({sessionID});
                  if(messages.filter(m=>m.id===envelope.messageId).length!==1)throw Error('Native original prompt identity not retained');
                  await fs.writeFile(root+'/result.json',JSON.stringify({passed:true,realNative:true,syntheticCanonicalFrames:true,
                     preparedBeforeLaunch:true,stagePacketObserved:true,staleStageHeld:true,coldAdapterHeld:true,
                    nativePolicyRestricted:true,ownerRestrictionPreserved:true,
                    localResponseFixture:loop,stageToolCalls,staleStageAtTool,
                    normalPrompts:prompts,providerRequests,preProviderCuts:cuts}),{mode:0o600,flag:'wx'});done=true;
                 }catch(e){if(e?.code!=='ENOENT'){
                  await fs.writeFile(root+'/result.json',JSON.stringify({passed:false,error:String(e?.message).slice(0,512),
                    providerRequests,prompts,cuts,stageToolCalls,staleStageAtTool,requestShape,toolAttempts,permissionObservations,nativeContextTools,
                    nativeMessages:await ctx.session.context({sessionID:'ses_installed_staged_initial_probe'}).catch(()=>[])
                  }),{mode:0o600,flag:'wx'}).catch(()=>{});done=true;
                 }}finally{if(done){await adapter?.close();await restarted?.close();await cooperativeAdapter?.close(true);await recoveredCooperative?.close(true)}busy=false}
              },100);
              timer.unref();
               return async()=>{clearInterval(timer);await adapter?.close();await restarted?.close();await cooperativeAdapter?.close(true);await recoveredCooperative?.close(true);await new Promise(resolve=>trap.close(resolve))};
            }};
        """.trimIndent())
        val runner="""
            import fs from 'node:fs/promises';
            import path from 'node:path';
            import {Service} from '@opencode/client/service';
            import {OpenCode} from '@opencode/client';
            import {execFile,execFileSync} from 'node:child_process';
            import {promisify} from 'node:util';
            import {createServer} from 'node:net';
            import {primaryPolicyStatements} from './src/primary-policy.js';
            import {receiverCreatePermissions} from './src/native-initial.js';
            let input='';for await(const chunk of process.stdin)input+=chunk;
            const c=JSON.parse(input);
            const env={PATH:'/usr/bin:/bin',HOME:c.root+'/home',XDG_CONFIG_HOME:c.root+'/config',
              XDG_DATA_HOME:c.root+'/data',XDG_STATE_HOME:c.root+'/state',XDG_CACHE_HOME:c.root+'/cache',
              XDG_RUNTIME_DIR:c.root+'/runtime',OPENCODE_DB:c.root+'/data/native.db',OPENCODE_DESKTOP_TEST_ROOT:c.root};
            for(const dir of ['home','config/opencode','data','state','cache','runtime','work'])
              await fs.mkdir(c.root+'/'+dir,{recursive:true,mode:0o700});
            await fs.writeFile(c.root+'/config/opencode/opencode.json',JSON.stringify({plugins:[c.plugin],
              policies:primaryPolicyStatements}),{mode:0o600});
            const socket=createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));
            const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
            execFileSync(c.cli,['service','set','port',String(port)],{env,stdio:'pipe'});
            const endpoint=await Service.ensure({file:c.root+'/state/opencode/service.json',version:'2.2.5',
              command:[c.cli,'serve','--service'],env});
            try{
              const native=OpenCode.make({baseUrl:endpoint.url,headers:{...Service.headers(endpoint),'x-opencode-directory':c.root+'/work'}});
              await native.agent.list();
              const session=await native.session.create({id:'ses_installed_staged_initial_probe',location:{directory:c.root+'/work'},
                model:{providerID:'stage-fixture',id:'no-call'},
                permissions:receiverCreatePermissions({platform:'linux',permissions:[{tool:'read',action:'allow',scope:'workspace'}]},'executor-v1')});
              await fs.writeFile(c.root+'/go.json',JSON.stringify({sessionID:session.id,origin:endpoint.url,
                headers:Service.headers(endpoint)}),{mode:0o600,flag:'wx'});
              const until=Date.now()+65000;
              while(Date.now()<until){
                try{const result=JSON.parse(await fs.readFile(c.root+'/result.json','utf8'));
                  console.log(JSON.stringify(result));if(!result.passed)process.exitCode=1;break}
                catch(e){if(e.code!=='ENOENT')throw e}
                await new Promise(resolve=>setTimeout(resolve,100));
              }
              if(Date.now()>=until)throw Error('Installed staged initial probe timed out');
            }finally{await promisify(execFile)(c.cli,['service','stop'],{env})}
        """.trimIndent()
        val child=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),"--input-type=module","-e",runner)
            .directory(plugin.toFile()).redirectErrorStream(true).redirectOutput(root.resolve("runner.log").toFile()).start()
        child.outputStream.use {it.write(StrictJson.encode(obj("root" to str(root.toString()),"plugin" to str(plugin.toString()),
            "cli" to str(requireNotNull(System.getenv("WRITHELM_NATIVE_CLI"))))))}
        assertTrue(child.waitFor(110,TimeUnit.SECONDS),"Installed staged initial fixture timed out; inspect $root")
        val output=Files.readString(root.resolve("runner.log"))
        assertEquals(0,child.exitValue(),output)
        val result=StrictJson.decode(Files.readAllBytes(root.resolve("result.json"))) as JObject
        assertEquals(JBoolean(true),result.entries.getValue("passed"))
        assertEquals(1L,result.entries.getValue("normalPrompts").long())
        assertEquals(if(loop)1L else 0L,result.entries.getValue("providerRequests").long())
        if(nextGeneration){
            assertEquals(str("1"),result.entries.getValue("executionGeneration"))
            for(key in listOf("cooperativePause","exactBindingRestored","oldGenerationHeld","oldBindingOriginalHeld"))
                assertEquals(JBoolean(true),result.entries.getValue(key))
            assertEquals(1L,result.entries.getValue("originalSyntheticInputs").long())
            assertEquals(0L,result.entries.getValue("toolEffects").long())
            assertEquals(1L,result.entries.getValue("pauseDispatches").long())
            assertEquals(1L,result.entries.getValue("continuationDispatches").long())
            assertEquals(JBoolean(false),result.entries.getValue("recoveryIssuedInput"))
        }else if(heldInterruptProbe){
            assertEquals(JBoolean(true),result.entries.getValue("heldInterruptProbe"))
            assertEquals(JBoolean(true),result.entries.getValue("originalBindingPreserved"))
            assertEquals(JBoolean(true),result.entries.getValue("nativePolicyRestricted"))
            assertEquals(JBoolean(false),result.entries.getValue("snapshotRefreshQualified"))
            assertEquals(JBoolean(true),(result.entries.getValue("interruption") as JObject).entries.getValue("interrupted"))
            assertEquals(0L,result.entries.getValue("preProviderCuts").long())
            val contexts=result.entries.getValue("nativeContextTools").list()
            assertEquals(1,contexts.size)
            assertEquals(setOf("read"),contexts.single().list().map { it.string() }.toSet())
            if(originalRetryProbe){
                assertEquals(JBoolean(true),result.entries.getValue("originalRetryProbe"))
                assertEquals("msg_installed_staged_original",(result.entries.getValue("originalRetry") as JObject).entries.getValue("id").string())
                assertTrue(result.entries.getValue("publicSessionOperations").list().isNotEmpty())
            }
        }else if(interruptProbe){
            assertEquals(JBoolean(true),result.entries.getValue("researchOnly"))
            assertEquals(JBoolean(false),result.entries.getValue("snapshotRefreshQualified"))
            assertEquals(1L,result.entries.getValue("cutsBeforeInterrupt").long())
            assertEquals(1L,result.entries.getValue("cutsAfterInterrupt").long())
            assertEquals(JBoolean(false),(result.entries.getValue("interruption") as JObject).entries.getValue("interrupted"))
        }else{
            assertEquals(if(loop)2L else 1L,result.entries.getValue("preProviderCuts").long())
            assertEquals(if(loop)1L else 0L,result.entries.getValue("stageToolCalls").long())
            assertEquals(JBoolean(true),result.entries.getValue("ownerRestrictionPreserved"))
        }
        assertFalse(Files.exists(root.resolve("state/opencode/service.json")))
    }
    @Test @Timeout(180) fun registeredCandidateRemediationRejectsPriorChecksAndReviewWithoutModelCalls() {
        LocalH1SetupTest().runEnrolledComposition(true,true,remediationChecks=true)
    }
    @Test @Timeout(180) fun registeredDispatchDisplaysReadHoldAndResumesOriginalPlanWithoutModelCalls() {
        LocalH1SetupTest().runEnrolledComposition(true,true,dispatchChecks=true,readHoldChecks=true)
    }
    @Test @Timeout(180) fun nativeEnrolledRegisteredDispatchObservesReadinessAndMissingExecutionProfileWithoutModelCalls() {
        LocalH1SetupTest().runEnrolledComposition(true,true,dispatchChecks=true)
    }
    @Test @Timeout(180) fun nativeEnrolledCandidateRestartPreservesPassedRunAndJobWithoutModelCalls() {
        LocalH1SetupTest().runEnrolledComposition(true,true,"passed")
    }
    @Test @Timeout(180) fun nativeEnrolledCandidateRestartPreservesUnknownRunAndJobWithoutModelCalls() {
        LocalH1SetupTest().runEnrolledComposition(true,true,"unknown")
    }
    @Test @Timeout(180) fun nativeEnrolledControllerRegisteredCandidateToolRunsChecksWithoutModelCalls() {
        LocalH1SetupTest().runEnrolledComposition(true,true)
    }
    @Test @Timeout(180) fun enrolledStoreCanonicalExecutorResultRunsActualProjectChecksWithoutModelCalls() {
        LocalH1SetupTest().runEnrolledComposition(true)
    }
    @Test @Timeout(240) fun automaticReviewerUsesInstalledNativePreparationWithoutModelCalls()=candidateReviewServiceJourney(true)
    // Scripted journey methods :505-:526 moved one-to-one into the
    // NativeScripted*JourneyTest partition classes (H1-TEST-RUNTIME-001 item D,
    // parallel execution pools balanced by measured journey weights).
    @Test @Timeout(180) fun authenticatedReviewIssuancePacketReportRestartAndRevocationWithoutModelCalls()=candidateReviewServiceJourney()
    @Test @Timeout(180) fun contractCoverageReviewerIncludesTestAdequacyAndRefusesOmittedGate()=
        candidateReviewServiceJourney(verificationProcedure=true)
    @Test @Timeout(120) fun contractCoveragePreparationUsesExactClausesAndPreservesHistoricalCommands()=
        contractVerificationPreparationJourney()
    @Test @Timeout(120) fun independentlyAuthoredProducerInputsExposeGroupedReviewCompatibilityGap()=
        contractVerificationPreparationJourney(independentProducers=true)
    @Test @Timeout(180) fun attributedComposedInputsUseOrdinaryCommandsAndActualReviewTicketFlow()=
        candidateReviewServiceJourney(verificationProcedure=true,composedInputs=true)
    @Test @Timeout(90) fun serviceIndependentlyObservesActualCandidateAssemblyAndCheckReceipts() {
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_TEST_ROOT"))),"candidate-review-receipts-")
        val git=Path.of("/usr/bin/git").toRealPath();val pin=Digest.of(Files.readAllBytes(git))
        val script=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_ADAPTER"))).resolve("tests/candidate-review-receipts-client.js")
        val output=root.resolve("fixture.json")
        val process=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),script.toString(),root.toString(),git.toString(),pin.hex)
            .redirectOutput(output.toFile()).redirectError(root.resolve("fixture.log").toFile()).start()
        assertTrue(process.waitFor(60,TimeUnit.SECONDS));assertEquals(0,process.exitValue(),"Actual assembly/check fixture failed; inspect $root")
        val frame=StrictJson.decode(Files.readAllBytes(output)).fields("projectId","assemblyId","testPlanId","checks","candidateId")
        val project=uuid(frame.getValue("projectId"));val assembly=uuid(frame.getValue("assemblyId"));val testPlan=uuid(frame.getValue("testPlanId"))
        val checks=frame.getValue("checks").list().map {
            val f=it.fields("checkId","command","safeRepeat","dependencies")
            DispatchCandidateCheck(f.getValue("checkId").string(),f.getValue("command").list().map {it.string()},false,emptyList())
        }
        val plan=DispatchPlanCandidate(project,java.util.UUID.randomUUID(),java.util.UUID.randomUUID(),emptyList(),checks)
        val observer=NativeCandidateReviewReceipts(root.resolve("native"))
        val observed=assertNotNull(observer.observe(project,assembly,testPlan,plan))
        assertEquals(uuid(frame.getValue("candidateId")),observed.candidate.retainedLocatorId)
        assertEquals(checks.map {it.checkId},observed.checks.map {it.checkId})
        assertEquals(observed,observer.observe(project,assembly,testPlan,plan))
        assertNull(observer.observe(java.util.UUID.randomUUID(),assembly,testPlan,plan))
        assertNull(observer.observe(project,assembly,java.util.UUID.randomUUID(),plan))
        assertNull(observer.observe(project,assembly,testPlan,plan.copy(candidateChecks=checks.map {it.copy(command=listOf("different-check"))})))
        val run=observed.checks.single().runId
        val receipt=root.resolve("native/candidate-test-result-${Digest.of(run.toString().toByteArray()).hex}.json")
        val original=Files.readAllBytes(receipt)
        Files.writeString(receipt,String(original).replace("\"passed\"","\"unknown\""))
        assertNull(observer.observe(project,assembly,testPlan,plan))
        Files.write(receipt,original)
        Files.setPosixFilePermissions(receipt,java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--"))
        assertNull(observer.observe(project,assembly,testPlan,plan))
        assertEquals("implemented\n",Files.readString(root.resolve("source/result.txt")))
    }
    @Test @Timeout(240) fun unifiedClientLauncherOwnsProvisioningServiceAndNativeRestart()=unifiedClientJourney(false)
    @Test @Timeout(180) fun installedNoGitOnboardingRefusalPreservesSourceWithoutModelCalls()=unifiedClientJourney(true)
    @Test @Timeout(180) fun installedNoGitImporterReopensDiscoversAndReadsCanonicalStateWithoutModelCalls()=unifiedClientJourney(true,true)
    @Test @Timeout(180) fun installedNoGitImportCompletesOwnedCleanupAndColdAuditWithoutModelCalls()=unifiedClientJourney(true,true,true)
    @Test @Timeout(240) fun installedGitImportReturnsToProductionPlannerPreparationWithoutModelCalls()=unifiedClientJourney(false,true,true)
    @Test @Timeout(240) fun installedImportedTaskDispatchPublishesResultAndColdRestoresWithLocalResponses()=
        unifiedClientJourney(false,true,true,fullWorker=true)
    @Test @Timeout(300)
    @org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable(named="WRITHELM_DESKTOP",matches=".+")
    fun installedDesktopOwnerUsesProductionMainEnrollmentAndSDKIPCWithoutCleanup()=unifiedClientJourney(true,desktopOwner=true)
    @Test @Timeout(420)
    @org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable(named="WRITHELM_DESKTOP",matches=".+")
    fun installedDistinctDesktopOwnerTransfersAcrossColdRestartAndHoldsOldChat()=
        unifiedClientJourney(true,desktopOwner=true,desktopDistinct=true)
    @Test @Timeout(480)
    @org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable(named="WRITHELM_DESKTOP",matches=".+")
    fun installedDistinctDesktopRecoversOriginalPendingCleanupOnlyAfterExplicitClick()=
        unifiedClientJourney(true,desktopOwner=true,desktopDistinct=true,desktopPending=true)
    @Test @Timeout(480)
    @org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable(named="WRITHELM_DESKTOP",matches=".+")
    fun installedDistinctDesktopHoldsLiveCleanupWriterAcrossRestartThenExplicitlyRecovers()=
        unifiedClientJourney(true,desktopOwner=true,desktopDistinct=true,desktopPending=true,desktopWriter=true)
    @Test @Timeout(480)
    @org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable(named="WRITHELM_IMPORT_EXTERNAL_TRACE",matches=".+")
    fun installedDistinctDesktopProductionDeadlineHoldsAcrossColdRestartWithoutRunOverride()=
        unifiedClientJourney(true,desktopOwner=true,desktopDistinct=true,desktopPending=true,desktopWriter=true,productionDeadline=true)
    private fun unifiedClientJourney(noGit:Boolean,beginImport:Boolean=false,completeImport:Boolean=false,desktopOwner:Boolean=false,desktopDistinct:Boolean=false,desktopPending:Boolean=false,desktopWriter:Boolean=false,productionDeadline:Boolean=false,fullWorker:Boolean=false) {
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_TEST_ROOT"))),"owned-client-launch-")
        val providerRequests=java.util.concurrent.atomic.AtomicInteger()
        val resumeProviderRequests=java.util.concurrent.atomic.AtomicInteger()
        var requestsBeforeCold=0
        val provider=if(fullWorker)com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1",0),0).also {server->
            server.createContext("/v1"){exchange->
                val body=exchange.requestBody.use {it.readAllBytes()}
                val request=(StrictJson.decode(body) as JObject).entries
                val cold=body.decodeToString().contains("Resume the same fixture worker and read unrelated.txt")
                val count=providerRequests.incrementAndGet()
                if(cold)resumeProviderRequests.incrementAndGet()
                val messages=request.getValue("messages").list()
                val afterTool=(messages.last() as JObject).entries.getValue("role").string()=="tool"
                val delta=if(afterTool)obj("role" to str("assistant"),"content" to str(
                    if(cold)"Mechanical imported-task response; cold resume read complete." else
                        "Mechanical imported-task response; no semantic completion or acceptance asserted."))
                else obj("role" to str("assistant"),"tool_calls" to JArray(listOf(obj("index" to num(0),
                    "id" to str("call_import_read_$count"),"type" to str("function"),"function" to obj(
                        "name" to str("read"),"arguments" to str("""{"path":"unrelated.txt"}"""))))))
                val chunk=obj("id" to str("chatcmpl_imported_fixture"),"object" to str("chat.completion.chunk"),
                    "created" to num(0),"model" to str("no-call"),"choices" to JArray(listOf(obj("index" to num(0),
                        "delta" to delta,"finish_reason" to str(if(afterTool)"stop" else "tool_calls")))))
                val response=("data: "+StrictJson.encode(chunk).decodeToString()+"\n\ndata: [DONE]\n\n").toByteArray()
                exchange.responseHeaders.set("Content-Type","text/event-stream")
                exchange.sendResponseHeaders(200,response.size.toLong());exchange.responseBody.use {it.write(response)};exchange.close()
            };server.start()
        }else null
        try{
        val build=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_ADAPTER")))
        val plugin=Files.createDirectory(root.resolve("plugin"));val pluginSources=Files.createDirectories(plugin.resolve("build/src"))
        val writerControl=if(productionDeadline)Path.of(requireNotNull(System.getenv("WRITHELM_IMPORT_EXTERNAL_TRACE"))).toRealPath()
            else root.resolve("writer-control")
        copyAdapterSources(build.resolve("src"),pluginSources)
        if(desktopWriter){
            val main=pluginSources.resolve("main.js")
            val original=Files.readString(main)
            require(original.contains("export const main ="))
            Files.writeString(main,"import {appendFile as traceAppend} from 'node:fs/promises';\n"+
                original.replace("export const main =","const productionMain =")+"""

                export const main=async(ctx)=>{
                  const log=async(kind,value)=>traceAppend(${StrictJson.encode(str(root.resolve("desktop-ipc-trace.jsonl").toString())).decodeToString()},
                    JSON.stringify({at:Date.now(),kind,value})+'\n');
                  const client=new Proxy(ctx.client,{get(target,key){
                    if(key!=='rpc')return Reflect.get(target,key);
                    return (...args)=>{
                      const api=target.rpc(...args);
                      return new Proxy(api,{get(a,k){
                        const method=Reflect.get(a,k);
                        if(k!=='admitController')return typeof method==='function'?method.bind(a):method;
                        return async(...input)=>{
                          try{const result=await method.apply(a,input);await log('admission',result);return result}
                          catch(error){await log('admission-error',String(error?.stack??error));throw error}
                        };
                      }});
                    };
                  }});
                  const observed=new Proxy(ctx,{get(target,key){
                    if(key==='client')return client;
                    if(key==='provide')return (contract,handlers)=>target.provide(contract,
                      Object.fromEntries(Object.entries(handlers).map(([name,handler])=>[name,async(...input)=>{
                        const result=await handler(...input);
                        if(name!=='view'||!result.ok)await log(name+'-reply',{ok:result.ok,code:result.code});
                        return result;
                      }])));
                    return Reflect.get(target,key);
                  }});
                  return productionMain(observed);
                };
                """.trimIndent())
        }
        Files.createSymbolicLink(plugin.resolve("node_modules"),build.parent.resolve("node_modules"))
        // Test-only driver of the actual installed tool registry. It supplies a synthetic call
        // context, not native model/tool-execution evidence, and never installs a profile or permit.
        Files.writeString(pluginSources.resolve("probe-server.js"),"""
             import {promisePrimaryServer as primary,nativePrimaryPlugin} from './primary-server.js';
             import contextServer,{registerAutomaticControllerContext} from './context-server.js';
             import {Effect} from 'effect';
            import fs from 'node:fs/promises';
             import {Model,Provider} from '@opencode/plugin';
              import {NativeImportOwner} from './native-import-owner.js';
              import {NativeOwnerOrder} from './native-owner-order.js';
              import {LinuxGitWitness} from './linux-git-witness.js';
             import {nativeRuntimeForSession} from './native-runtime.js';
             import {createHash,randomUUID} from 'node:crypto';
             import {AutomaticEnrollmentClient} from './primary-bootstrap.js';
             import {LinuxNativeCustody} from './native-runtime-custody.js';
             import {contextJSON} from './native-context-codec.js';
             import {prepareKnowledgeDocument} from './knowledge-preparation.js';
             import {setTimeout as wait} from 'node:timers/promises';
             import {ServerResponse} from 'node:http';
             import childProcess from 'node:child_process';
             import {NativeImportCleanup} from './native-import-cleanup.js';
             import {NativeImportOwnership} from './native-import-ownership.js';
             import * as syncFS from 'node:fs';
             const probe={...primary,async setup(ctx){
              // Actual native registry fixture; no server/protocol doubles and no provider calls.
              const providerID=Provider.ID.make('no-provider');
              await ctx.provider.transform(editor=>editor.add({
                info:{...Provider.Info.empty(providerID),activation:'enabled',package:'@opencode/ai/providers/openai-compatible',
                   settings:{baseURL:${StrictJson.encode(str(provider?.let {"http://127.0.0.1:${it.address.port}/v1"}?:"http://127.0.0.1:1/v1")).decodeToString()}}},
                models:[{...Model.Info.default(providerID,Model.ID.make('no-call')),
                  limit:{context:8192,output:512}},
                  {...Model.Info.default(providerID,Model.ID.make('no-preparation-call')),
                    limit:{context:131072,output:32768}}]
              }));
                if(!$fullWorker)await ctx.session.hook('model.request',async()=>{throw Error('Model dispatch forbidden in model-free import fixture')});
               if($desktopOwner)await ctx.session.hook('model.request',async()=>{
                 await fs.writeFile(${StrictJson.encode(str(root.resolve("desktop-model-attempt.json").toString())).toString(Charsets.UTF_8)},
                   JSON.stringify({attempted:true}),{mode:0o600});
                 throw Error('Installed owner acceptance forbids every model dispatch');
               });
               if($desktopWriter&&!NativeImportCleanup.prototype[Symbol.for('writhelm-fixture-cleanup-trace')]){
                 NativeImportCleanup.prototype[Symbol.for('writhelm-fixture-cleanup-trace')]=true;
                 const originalRun=NativeImportCleanup.prototype.run;
                 const control=${StrictJson.encode(str(writerControl.toString())).decodeToString()};
                 const originalFence=NativeImportOwnership.prototype.fence;
                 if($productionDeadline){
                   const execute=NativeImportCleanup.prototype.execute;
                   NativeImportCleanup.prototype.execute=async function(intentId,mode){
                     const started=performance.now();
                     if(NativeImportCleanup.prototype.run!==originalRun)throw Error('Production run unexpectedly replaced');
                     try{
                       const result=await execute.call(this,intentId,mode);
                       await fs.appendFile(control+'/execute-outcomes.jsonl',JSON.stringify({intentId,mode,
                         elapsedMillis:Math.round(performance.now()-started),result,runUnmodified:NativeImportCleanup.prototype.run===originalRun})+'\n');
                       return result;
                     }catch(error){
                       await fs.appendFile(control+'/execute-outcomes.jsonl',JSON.stringify({intentId,mode,
                         elapsedMillis:Math.round(performance.now()-started),error:String(error?.message??error),
                         runUnmodified:NativeImportCleanup.prototype.run===originalRun})+'\n');
                       throw error;
                     }
                   };
                 }
                 const ownerCleanup=NativeImportOwner.prototype.cleanup;
                 NativeImportOwner.prototype.cleanup=async function(...args){
                   const send=this.send;
                   this.send=async function(...input){
                     const reply=await send.apply(this,input);
                     if(input[0]==='commands')await fs.appendFile(control+'/owner-command-replies.jsonl',String(reply)+'\n');
                     return reply;
                   };
                   try{return await ownerCleanup.apply(this,args)}
                   catch(error){await fs.appendFile(control+'/owner-errors.log',String(error?.stack??error)+'\n');throw error}
                   finally{this.send=send}
                 };
                 NativeImportOwnership.prototype.fence=async function(...args){
                   const result=await originalFence.apply(this,args);
                   await fs.appendFile(control+'/fence-results.jsonl',JSON.stringify({at:Date.now(),result})+'\n');
                   return result;
                 };
                 if(!$productionDeadline)NativeImportCleanup.prototype.run=async function(request){
                   await fs.appendFile(control+'/run-commands.jsonl',JSON.stringify({at:Date.now(),command:request.readUInt32BE(8)})+'\n');
                   const arm=control+'/arm';
                   if(request.readUInt32BE(8)===2&&syncFS.existsSync(arm)){
                     const helper=this.config.helper;
                     const bytes=await fs.readFile(helper);
                     if(createHash('sha256').update(bytes).digest('hex')!==this.config.helperDigest)throw Error('Fixture helper digest mismatch');
                     const child=childProcess.spawn(control+'/trace',[helper,control],
                       {env:{LANG:'C',LC_ALL:'C'},stdio:['pipe','pipe','pipe'],detached:true});
                     child.stdin.end(request);
                     return new Promise((resolve,reject)=>{
                       const timer=setTimeout(()=>reject(Error('test-supervised cleanup outcome unknown')),8000);
                       child.on('error',error=>{clearTimeout(timer);reject(error)});
                       child.on('close',()=>{clearTimeout(timer);reject(Error('supervised writer terminated without AFTER'))});
                     });
                   }
                   return originalRun.call(this,request);
                 };
               }
               if($desktopPending&&!$desktopWriter&&!globalThis[Symbol.for('writhelm-fixture-cleanup-reply-drop')]){
                 globalThis[Symbol.for('writhelm-fixture-cleanup-reply-drop')]=true;
                 const originalEnd=ServerResponse.prototype.end;
                 const arm=${StrictJson.encode(str(root.resolve("drop-cleanup-response").toString())).toString(Charsets.UTF_8)};
                 ServerResponse.prototype.end=function(chunk,...args){
                   let result;try{result=JSON.parse(Buffer.isBuffer(chunk)?chunk.toString('utf8'):String(chunk))}catch{}
                   if(this.req?.url==='/native/v1'&&result?.kind==='native-result'&&
                     result.result?.status==='AFTER'&&syncFS.existsSync(arm)){
                     syncFS.unlinkSync(arm);
                     syncFS.writeFileSync(${StrictJson.encode(str(root.resolve("dropped-cleanup-response.json").toString())).toString(Charsets.UTF_8)},
                       JSON.stringify({status:result.result.status,receiptDigest:result.result.receiptDigest}),{mode:0o600,flag:'wx'});
                     this.destroy();return this;
                   }
                   return originalEnd.call(this,chunk,...args);
                 };
               }
               const close=await primary.setup(ctx);let busy=false,done=false;
              const request=${StrictJson.encode(str(root.resolve("check-discovery-request.json").toString())).toString(Charsets.UTF_8)};
               const result=${StrictJson.encode(str(root.resolve("check-discovery-result.json").toString())).toString(Charsets.UTF_8)};
               let probePhase='native-registry';
              const timer=setInterval(async()=>{
                if(busy||done)return;busy=true;
                try{
                    const {sessionID,resume,desktopPrepare}=JSON.parse(await fs.readFile(request,'utf8'));
                  const tools=await ctx.tool.list();
                  const tool=tools.find(t=>t.name==='writhelm_project_checks');
                  if(!tool)return;
                   const actual={sessionID,messageID:'msg_model_free_probe',id:'call_model_free_probe',
                      signal:new AbortController().signal,progress:async()=>{}};
                     const actualSession=await ctx.session.get({sessionID});
                     if($fullWorker&&actualSession.model?.providerID!=='no-provider'){
                       await ctx.session.switchModel({sessionID,model:{providerID:'no-provider',id:'no-call'}});
                       return;
                     }
                    const agentReply=await ctx.agent.list();
                    const agents=Array.isArray(agentReply)?agentReply:agentReply.data;
                    if(!Array.isArray(agents))throw Error('Native agent inventory unavailable');
                    actual.agent=actualSession.agent??agents.find(a=>a.name==='build')?.id??agents[0]?.id;
                    const directory=actualSession.location.directory;
                    const runtime=nativeRuntimeForSession(sessionID)?.runtime;
                     // Registry availability precedes asynchronous per-chat admission on cold
                     // startup. Wait within the parent's deadline; absence is not a ready runtime.
                     if(!runtime)return;
                     probePhase='controller-identity';
                     const identity=await runtime.registry.sourceIdentity(sessionID);
                    const sessionHash=createHash('sha256').update(sessionID).digest('hex');
                    const profile=JSON.parse(await fs.readFile(process.env.WRITHELM_PRIMARY_ROOT+
                      '/enrollment/approval-clients/'+sessionHash+'/profile.json','utf8'));
                    const bootstrap=new LinuxNativeCustody(process.env.WRITHELM_PRIMARY_ROOT+'/bootstrap',[directory]);
                    await bootstrap.initialize();
                    const cfg=JSON.parse(await bootstrap.read('automatic-bootstrap','current'));
                    const enrollment=new AutomaticEnrollmentClient(cfg.serviceOrigin,Buffer.from(cfg.enrollmentProof,'base64url'),cfg.storeId);
                     probePhase='controller-enrollment';
                     const selected=await enrollment.activateSession(await enrollment.openSession(sessionID));
                    const importer=new NativeImportOwner({storeId:identity.storeId,projectId:identity.projectId,
                      controllerId:identity.controllerId,sessionID},runtime.custody,
                      ()=>runtime.registry.importMode(sessionID),()=>runtime.registry.importEnrollment(sessionID),
                      async(route,body)=>{
                        for(let attempt=0;attempt<3;attempt++){
                          const response=await fetch(profile.origin+'/api/v1/'+route,{method:'POST',
                            headers:{'Content-Type':'application/json',Authorization:'Bearer '+profile.active.token},body});
                          if(response.status===429&&attempt<2){await response.text();await wait(1100);continue}
                          if(!response.ok)throw Error('Owner fixture request refused: '+response.status);
                          return response.text();
                        }
                        throw Error('Owner fixture retry exhausted');
                      },async(operation,payload)=>{
                        const response=await fetch(selected.transportOrigin+'/native/v1',{method:'POST',
                          headers:{'Content-Type':'application/json','X-Writhelm-Native-Proof':selected.transportProof},
                          body:contextJSON({formatVersion:1,operation,...payload})});
                        if(!response.ok)throw Error('Native owner effect refused: '+response.status);
                        return JSON.parse(await response.text()).result;
                      },selected.hostId);
                     const preparationTool=tools.find(t=>t.name==='writhelm_prepare_project');
                     if(!preparationTool)throw Error('Preparation tool missing');
                     const readImportedKnowledge=async view=>{
                       const target=view.state.state.mappings[0]?.targets[0];
                       if(!target||target.kind!=='clause')throw Error('Exact imported target missing');
                       const reader=(await ctx.tool.list()).find(t=>t.name==='writhelm_knowledge_read');
                       if(!reader)throw Error('Planner knowledge reader missing');
                       const result=await reader.execute({json:JSON.stringify({formatVersion:1,projectId:identity.projectId,
                         operation:'read_revision',subject:{revisionKey:target.revision,revisionDigest:target.revisionDigest}})},actual);
                       if(!result.content.includes('Synthetic agent rule: retain exact source wording.'))
                         throw Error('Planner cannot consume exact imported wording through canonical service: '+result.content);
                       return true;
                     };
                     const prepareImportedTask=async view=>{
                       let phase='task';try{
                       const target=view.state.state.mappings[0].targets[0];
                       const writer=(await ctx.tool.list()).find(t=>t.name==='writhelm_prepare_task');
                       if(!writer)throw Error('Production task preparation missing');
                       const terms={intentId:'imported-task-v1',projectIntentId:'native-preparation-v1',
                         taskId:null,revision:'0',title:'Task from imported fixture knowledge',
                         approvalRequestIds:[],inheritedDecisionReferences:[target],
                         objective:'Preserve the exact imported fixture rule while implementing the fixture task',
                         scope:{read:'Imported fixture rule and selected source base',write:'Assigned fixture worktree',
                           decision:'Implementation within the imported fixture rule',exclusions:['Changing imported meaning']},
                         constraints:['Preserve exact normative wording'],criteria:['Imported rule provenance remains exact'],
                         escalation:['Hold on ambiguous imported scope'],expectedOutput:'Exact result with source provenance',
                         dependencies:[],assessmentRationale:'Explicit fixture owner scope answer covers this task and worker implementation role'};
                       const result=JSON.parse((await writer.execute(terms,actual)).content);
                       const replay=JSON.parse((await writer.execute(terms,actual)).content);
                       if(contextJSON(result)!==contextJSON(replay)||result.kind!=='task-prepared'||result.launchAuthorized!==false)
                         throw Error('Imported task preparation/replay did not preserve its exact original');
                       const knowledge=await runtime.registry.planningKnowledgeChannel(actual);
                       const trace=JSON.parse(await knowledge.send('reads',contextJSON({formatVersion:1,
                         projectId:identity.projectId,operation:'read_approval_trace',subject:target}),actual.signal));
                       const source=view.state.state.sources[0],mapping=view.state.state.mappings[0];
                       if(trace.data.observation!=='IMPORTED'||trace.data.trace.kind!=='imported'||
                         trace.data.trace.sourceId!==source.id||trace.data.trace.sourceDigest!==source.digest||
                         trace.data.trace.importId!==view.mode.importId||!trace.data.trace.scopeDecisionId)
                         throw Error('Imported authority was replaced by owner approval or lost exact source provenance');
                       const scope=view.state.state.questions.find(q=>q.id===trace.data.trace.scopeDecisionId);
                       if(scope?.kind!=='RULE_SCOPE'||scope.answer!==
                         'Only the synthetic fixture task; worker implementation role; trigger: preparing and executing the fixture task.'||
                         contextJSON({start:trace.data.trace.start,end:trace.data.trace.end})!==contextJSON(mapping.range))
                         throw Error('Task consumption lost the actual owner scope/trigger answer or exact source range');
                       const work=await runtime.registry.resolve(actual);
                       if(!work)throw Error('Planner work channel unavailable');
                       const manifest=JSON.parse(await work.send('reads',contextJSON({formatVersion:2,
                         projectId:identity.projectId,operation:'read_input_manifests',
                         subject:{key:result.manifest.key,digest:result.manifest.digest}}),actual.signal));
                       const payload=manifest.data.payload??manifest.data.record?.payload;
                       if(!payload?.items.some(item=>item.mandatory&&item.source.kind==='knowledge'&&
                         contextJSON(item.source.reference)===contextJSON(mapping.targets[0])))
                         throw Error('Task input manifest omitted the exact imported source');
                       const task=JSON.parse(await work.send('reads',contextJSON({formatVersion:2,
                         projectId:identity.projectId,operation:'read_task_revisions',
                         subject:{key:result.task,digest:result.taskReference.digest}}),actual.signal));
                       const contract=task.data.payload??task.data.record?.payload;
                       if(contextJSON(contract?.approvedDesign)!==contextJSON([target])||
                         !contract?.criteria.every(c=>c.clauses.some(s=>s.kind==='knowledge'&&
                           contextJSON(s.reference)===contextJSON(target))))
                         throw Error('Task contract changed the inherited normative subject');
                       if(!$fullWorker)return {task:result.task,manifest:result.manifest,observation:trace.data.observation,
                         sourceId:source.id,scopeDecisionId:trace.data.trace.scopeDecisionId,launchAuthorized:false};
                       phase='dispatch';
                       const dispatchTool=(await ctx.tool.list()).find(t=>t.name==='writhelm_prepare_dispatch');
                       const dispatchInput={intentId:'imported-dispatch-v1',taskIntentIds:['imported-task-v1'],
                         checks:[{id:'project-node-test',safeRepeat:true,after:[]}]};
                       const dispatch=JSON.parse((await dispatchTool.execute(dispatchInput,actual)).content);
                       const dispatchReplay=JSON.parse((await dispatchTool.execute(dispatchInput,actual)).content);
                       if(dispatch.kind!=='dispatch-prepared'||contextJSON(dispatch)!==contextJSON(dispatchReplay)||
                         contextJSON(dispatch.tasks)!==contextJSON([result.task]))
                         throw Error('Dispatch did not retain the exact imported task');
                       const frame=await runtime.registry.dispatchContext(sessionID,dispatch.planId,actual.signal);
                       const orderStore=new LinuxNativeCustody(process.env.WRITHELM_PRIMARY_ROOT+'/owner-orders',[directory]);
                       await orderStore.initialize();
                       const order=new NativeOwnerOrder(orderStore,{storeId:identity.storeId,projectId:identity.projectId,
                         controllerId:identity.controllerId,sessionID});
                       let selectedOrder;
                       try{selectedOrder=await order.current()}catch{}
                       if(!selectedOrder){
                         const proposal=await order.propose({proposalId:randomUUID(),planRefJSON:contextJSON(dispatch.planReference),
                           tasks:[{taskJSON:contextJSON(result.taskReference),after:[]}]});
                         // Explicit test-only owner selection, never a model tool or fabricated service fact.
                         await order.select(proposal.proposalId,proposal.proposalDigest,null);
                       }
                       phase='worker';
                       const entry=frame.entries[0];
                       let assignment;
                       await wait(2000);
                       for(let retry=0;retry<60;retry++){
                         let current;
                         try{current=await runtime.registry.dispatchContext(sessionID,dispatch.planId,actual.signal)}
                         catch(error){
                           if(!String(error?.message??error).includes('native runtime read held (429)'))throw error;
                           await wait(1000);continue;
                         }
                         assignment=current.activeAssignments.map(raw=>JSON.parse(raw)).find(a=>
                           contextJSON(a.payload.task)===contextJSON(result.task)&&a.payload.state==='active');
                         if(assignment)break;
                         await wait(1000);
                       }
                       if(!assignment)throw Error('Automatic production dispatch did not activate the imported task');
                       const a=assignment.payload,workerSession=a.execution.nativeSessionId;
                       if(resume===true){
                         const key=result.task.taskId;
                         let raw=await runtime.custody.read('fixture-cold-resume',key);
                         if(raw===undefined){
                           raw=contextJSON({id:'msg_fixture_resume_'+randomUUID().replaceAll('-',''),
                             text:'Resume the same fixture worker and read unrelated.txt. Preserve the existing result and assignment.'});
                           await runtime.custody.retain('fixture-cold-resume',key,raw);
                           const input=JSON.parse(raw);
                           await ctx.session.prompt({sessionID:workerSession,...input,metadata:{fixture:'explicit-cold-resume'},delivery:'queue',resume:true});
                         }
                       }
                       const expectedResponse=resume===true?'Mechanical imported-task response; cold resume read complete.':
                         'Mechanical imported-task response;';
                       let nativeMessages;
                       for(let retry=0;retry<300;retry++){
                         nativeMessages=await ctx.session.context({sessionID:workerSession});
                         if(JSON.stringify(nativeMessages).includes(expectedResponse))break;
                         await wait(200);
                       }
                       if(!JSON.stringify(nativeMessages).includes(expectedResponse)){
                         await fs.writeFile(request+'.native.json',JSON.stringify(nativeMessages),{mode:0o600});
                         throw Error('Canonical ACTIVE did not yet produce the actual local native response');
                       }
                       await ctx.session.wait({sessionID:workerSession});
                       const worker={assignmentId:assignment.key.id,binding:a.binding,execution:a.execution,
                         executionGeneration:String(a.executionGeneration),nativeSessionId:workerSession,
                         workspaceId:a.workspaceId,preparationId:entry.preparationId,state:a.state,
                         normalPrompts:nativeMessages.filter(m=>m.type==='user'&&String(m.id).startsWith('msg_wh_start_')).length};
                       if(worker.normalPrompts!==1)throw Error('Worker initial prompt was missing or duplicated');
                       await fs.writeFile(request+'.worker.json',contextJSON(worker),{mode:0o600});
                       phase='result';
                       const profileFrame=await runtime.registry.controllerContext(sessionID,contextJSON(result.profile),actual.signal);
                       try{await runtime.initial.admission(contextJSON({subject:{assignmentId:worker.assignmentId,
                         executionGeneration:'0',bindingJSON:contextJSON(worker.binding)},sessionID:workerSession,
                         profileJSON:profileFrame.profileRecordJSON,purpose:'retention',epoch:runtime.registry.boundRecord(sessionID).epoch}))}
                       catch(error){throw Error('Native retention observation: '+String(error?.stack??error))}
                       const workerActual={...actual,sessionID:workerSession};
                       const workerChannel=await runtime.registry.contextChannel(workerSession,actual.signal);
                       const outputKey=result.task.taskId;
                       let output=await runtime.custody.read('imported-worker-output',outputKey);
                       if(output===undefined){
                         const area=(await ctx.session.get({sessionID:workerSession})).location.directory;
                         const gitPath=await fs.realpath('/usr/bin/git');
                         const witness=new LinuxGitWitness({path:gitPath,sha256:createHash('sha256').update(await fs.readFile(gitPath)).digest('hex')});
                         const base=contract.base.code[0],snapshot={...base,retainedLocatorId:randomUUID()};
                         const diff=await witness.observeDiff(area,directory,base,snapshot,actual.signal);
                         const subject={assignmentId:worker.assignmentId,generation:0};
                         const retroJSON=contextJSON({formatVersion:3,projectId:identity.projectId,requestKey:randomUUID(),
                           operation:'record_retrospective',payload:{key:{projectId:identity.projectId,id:randomUUID()},
                             data:{task:result.task,assignment:subject,result:null,outcome:'no-significant-new-findings',observations:[]},bodies:[]}});
                         const retro=JSON.parse(await workerChannel.send('commands',retroJSON,actual.signal));
                         if(retro.outcome?.kind!=='success')throw Error('Actual worker retrospective refused');
                         const resultJSON=contextJSON({formatVersion:3,projectId:identity.projectId,requestKey:randomUUID(),operation:'submit_result',
                           payload:{key:{projectId:identity.projectId,id:randomUUID()},data:{task:result.task,assignment:subject,
                             manifest:result.manifest,artifacts:[snapshot],changes:{digest:diff.sha256,byteLength:diff.byteLength},
                             claimedCriteria:[],evidence:[],retrospective:{family:'retrospectives',
                               key:retro.outcome.result.key,digest:retro.outcome.result.digest},pending:[]},
                             bodies:[{digest:diff.sha256,body:new TextDecoder().decode(diff.bytes)}]}});
                         output=contextJSON({resultJSON});
                         await runtime.custody.retain('imported-worker-output',outputKey,output);
                       }
                       const resultJSON=JSON.parse(output).resultJSON;
                       const submit=(await ctx.tool.list()).find(t=>t.name==='writhelm_work_command');
                       const published=JSON.parse((await submit.execute({json:resultJSON},workerActual)).content);
                       if(published.outcome?.kind!=='success')throw Error('Actual worker result refused: '+contextJSON(published));
                       const receipt=await runtime.registry.originalResultReceipt(workerSession,resultJSON,actual.signal);
                       if(receipt!=='match')throw Error('Published original result receipt missing');
                       await runtime.admitTool(workerSession,'read');
                       const reads=nativeMessages.filter(m=>m.type==='assistant').flatMap(m=>m.content??[])
                         .filter(p=>p.type==='tool'&&p.name==='read'&&p.state?.status==='completed'&&
                           JSON.stringify(p.state).includes('UNRELATED_APPLICATION_BYTES'));
                       if(reads.length<(resume===true?2:1))throw Error('Native worker read did not actually execute in its own location');
                       return {task:result.task,manifest:result.manifest,dispatch:dispatch.planReference,
                         worker,result:published.outcome.result,originalResultReceipt:receipt,nativeReadExecuted:true,
                         ownerSelected:true,workerStarted:true,observation:trace.data.observation,
                         sourceId:source.id,scopeDecisionId:trace.data.trace.scopeDecisionId,launchAuthorized:false};
                       }catch(error){throw Error('Imported task flow '+phase+': '+String(error?.message??error))}
                     };
                    let onboarding;
                     if(resume===true){
                       probePhase='cold-import-view';
                       const restored=await importer.view();
                      if(restored.mode.role!==($completeImport?'planner':'importer'))throw Error('Original chat role did not restore');
                      const retained=restored.state.state.sources.find(s=>s.path==='notes/arbitrary/agent-rule.md');
                      const expected=Buffer.from('Synthetic agent rule: retain exact source wording.\n');
                      if(retained?.content!==expected.toString('base64'))throw Error('Restart lost original source bytes');
                      if($completeImport){
                         if(restored.mode.phase!=='COMPLETED')throw Error('Completed import did not survive cold audit');
                          probePhase='cold-planner-knowledge';
                          await readImportedKnowledge(restored);
                        await fs.stat(directory+'/notes/arbitrary/agent-rule.md').then(()=>{throw Error('Cleaned source reappeared')},
                          e=>{if(e.code!=='ENOENT')throw e});
                      }else{
                        const current=await fs.readFile(directory+'/notes/arbitrary/agent-rule.md');
                        if(!current.equals(expected))throw Error('Source changed during restart');
                      }
                       probePhase='cold-task-worker';
                       const importedTask=$completeImport&&!$noGit?await prepareImportedTask(restored):null;
                       await fs.writeFile(result,JSON.stringify({restoredImporter:true,version:restored.mode.version,
                         sourceRetained:true,plannerCanonicalKnowledgeRead:$completeImport,importedTask}),{mode:0o600,flag:'wx'});done=true;return;
                    }
                    {
                      // Synthetic explicit owner clicks through the real protected
                      // owner/service/native path, not GUI rendering qualification.
                      const offered=await importer.onboard();
                       if(offered.mode.role!==(desktopPrepare?'importer':'awaiting-consent'))throw Error('Import choice/explicit Desktop consent missing');
                       const declined=desktopPrepare?offered:await importer.decline(offered.warningDigest,offered.mode.version);
                       if(!desktopPrepare&&declined.mode.role!=='planner')throw Error('Explicit refusal did not open planner');
                       onboarding={before:offered.mode.role,after:declined.mode.role};
                       if($beginImport||desktopPrepare){
                         const begun=desktopPrepare?await importer.view():await importer.start(declined.startIntentId,declined.warningDigest,true);
                        if(begun.mode.role!=='importer')throw Error('Explicit reopen/consent did not bind importer');
                         const retried=desktopPrepare?await importer.view():await importer.start(declined.startIntentId,declined.warningDigest,true);
                        if(JSON.stringify(retried.mode)!==JSON.stringify(begun.mode))throw Error('Consent retry changed import state');
                        const importRead=(await ctx.tool.list()).find(t=>t.name==='writhelm_import_read');
                        if(!importRead)throw Error('Registered import reader missing');
                        const canonical=await importRead.execute({read:{formatVersion:1,projectId:identity.projectId,
                          operation:'read_import',subject:{importId:begun.mode.importId}}},actual);
                        if(JSON.parse(canonical.content).kind!=='read')throw Error('Canonical importer read refused');
                        const glob=(await ctx.tool.list()).find(t=>t.name==='glob');
                        if(!glob)throw Error('Native discovery tool missing');
                        const found=await glob.execute({pattern:'**/*.md',path:directory,hidden:true},actual);
                        if(!JSON.stringify(found).includes('notes/arbitrary/agent-rule.md'))throw Error('Arbitrary-folder source not discovered');
                        const grep=(await ctx.tool.list()).find(t=>t.name==='grep');
                        if(!grep)throw Error('Native content discovery tool missing');
                        const matched=await grep.execute({pattern:'Synthetic agent rule',path:directory,include:'*.md',literal:true},actual);
                        if(!JSON.stringify(matched).includes('agent-rule.md'))throw Error('Source wording not found by native grep');
                        const importCommand=(await ctx.tool.list()).find(t=>t.name==='writhelm_import_command');
                        if(!importCommand)throw Error('Registered import writer missing');
                        const bytes=await fs.readFile(directory+'/notes/arbitrary/agent-rule.md');
                        const requestKey=randomUUID(),sourceId=randomUUID(),digest=createHash('sha256').update(bytes).digest('hex');
                        const source={id:sourceId,path:'notes/arbitrary/agent-rule.md',kind:'AGENT_FILE',
                          content:bytes.toString('base64'),digest,ranges:[{start:0,end:bytes.length}],boundaryDecision:null};
                        const command={formatVersion:3,projectId:identity.projectId,requestKey,operation:'import_record_source',
                          payload:{command:{formatVersion:1,projectId:identity.projectId,importId:begun.mode.importId,
                            requestKey,expectedVersion:begun.mode.version,expectedOwnershipGeneration:begun.mode.generation,
                            operation:'record_source',payload:source}}};
                        const recorded=await importCommand.execute({command},actual);
                        if(JSON.parse(recorded.content).outcome?.kind!=='success')throw Error('Source retention refused');
                        const retained=await importer.view();
                        const sourceRecord=retained.state.state.sources.find(s=>s.id===sourceId);
                        if(sourceRecord?.content!==source.content||sourceRecord?.digest!==digest)throw Error('Exact source bytes not retained');
                        await importCommand.execute({command},actual);
                        if((await importer.view()).mode.version!==retained.mode.version)throw Error('Source replay created a second effect');
                         if($completeImport||desktopPrepare){
                          // Deterministic synthetic extraction fixture; not an
                          // assertion of arbitrary-text model understanding.
                          const clauses=[{id:'IMPORT-FIXTURE-01',title:'Exact retained rule',text:bytes.toString('utf8')}];
                          const propose=(await ctx.tool.list()).find(t=>t.name==='writhelm_propose_document');
                          const proposed=JSON.parse((await propose.execute({intentId:'installed-import-rule',clauses,context:''},actual)).content);
                          const prepared=prepareKnowledgeDocument(identity.projectId,proposed.documentId,proposed.revisionId,clauses);
                          const span=prepared.structure.clauses[0].span;
                          const target={kind:'clause',revision:prepared.revisionKey,revisionDigest:prepared.revisionDigest,
                            clauseId:clauses[0].id,contentDigest:createHash('sha256').update(
                              Buffer.from(prepared.body).subarray(span.start,span.endExclusive)).digest('hex')};
                          const step=async(operation,payload)=>{
                            const mode=(await importer.view()).mode,requestKey=randomUUID();
                            const command={formatVersion:3,projectId:identity.projectId,requestKey,operation:'import_'+operation,
                              payload:{command:{formatVersion:1,projectId:identity.projectId,importId:mode.importId,
                                requestKey,expectedVersion:mode.version,expectedOwnershipGeneration:mode.generation,operation,payload}}};
                            const result=JSON.parse((await importCommand.execute({command},actual)).content);
                            if(result.outcome?.kind!=='success')throw Error('Import step refused: '+operation+': '+result.outcome?.code);
                          };
                          const range={start:0,end:bytes.length},scopeId=randomUUID();
                          const subject=createHash('sha256').update(contextJSON(target)).digest('hex');
                           const scopeAnswer=$noGit?'Only the synthetic fixture task; importer role; trigger: fixture source reconciliation.':
                             'Only the synthetic fixture task; worker implementation role; trigger: preparing and executing the fixture task.';
                           await step('ask_import_question',{id:scopeId,kind:'RULE_SCOPE',subject,
                            evidence:'The exact synthetic source rule has no role/task/stage scope or trigger.',
                             alternatives:[scopeAnswer],answer:null});
                          const questionMode=(await importer.view()).mode;
                          await importer.answer(randomUUID(),questionMode.importId,questionMode.version,questionMode.generation,
                             scopeId,subject,scopeAnswer);
                          await step('record_mapping',{sourceId,sourceDigest:digest,range,targets:[target]});
                          await step('inherit_rule',{importId:begun.mode.importId,sourceId,sourceDigest:digest,range,target,scopeDecisionId:scopeId});
                          await step('record_survey',{visitedAreas:['.','notes','notes/arbitrary'],
                            candidates:[{sourceId,digest}],excluded:[{path:'unrelated.txt',
                              reason:'Synthetic application data only, not agent documentation; exact bytes must remain.'}],unresolved:[]});
                          await step('record_reconciliation',{selfCheck:createHash('sha256').update('Exact synthetic fixture coverage').digest('hex')});
                           await step('prepare_cleanup',{intents:[{sourceId,intentId:randomUUID()}]});
                           if(desktopPrepare){
                             const ready=await importer.view(),item=ready.state.state.cleanup.find(v=>v.sourceId===sourceId);
                             await fs.writeFile(result,JSON.stringify({desktopPrepared:true,sourceId,intentId:item.intentId,
                               importId:ready.mode.importId}),{mode:0o600,flag:'wx'});done=true;return;
                           }
                          const cleaning=(await importer.view()).mode;
                          const cleaned=await importer.cleanup(sourceId,cleaning.version,false);
                          if(cleaned.effect.status!=='AFTER')throw Error('Owned source cleanup held');
                          await step('finish_cleanup',{});
                          const finalizing=(await importer.view()).mode;
                          await importer.checkpoint(finalizing.version);
                          await step('finalize_import',{summary:createHash('sha256').update('Synthetic installed import completed').digest('hex')});
                          const completed=await importer.view();
                           if(completed.mode.role!=='planner'||completed.mode.phase!=='COMPLETED')throw Error('Fresh planner role not restored');
                           onboarding.plannerCanonicalKnowledgeRead=await readImportedKnowledge(completed);
                          let discoveryHeld=false,importReadHeld=false;
                          try{await glob.execute({pattern:'**/*',path:directory},actual)}catch{discoveryHeld=true}
                          try{await importRead.execute({read:{formatVersion:1,projectId:identity.projectId,
                            operation:'read_import',subject:{importId:begun.mode.importId}}},actual)}catch{importReadHeld=true}
                          if(!discoveryHeld||!importReadHeld)throw Error('Cached importer tools survived return to planner');
                          onboarding.completed=true;
                          onboarding.plannerCachedToolsHeld=true;
                        }
                        onboarding.importer=begun.mode.role;onboarding.sourceFound=true;onboarding.consentReplayStable=true;
                        onboarding.sourceRetained=true;
                        onboarding.version=(await importer.view()).mode.version;
                      }
                    }
                    const value=($beginImport&&!$completeImport)?null:await tool.execute({},actual);
                    if($noGit){
                      let held=false;
                      try{await preparationTool.execute({intentId:'no-git-code-preparation'},actual)}catch{held=true}
                      if(!held)throw Error('Non-Git code preparation unexpectedly admitted');
                      await fs.writeFile(result,JSON.stringify({syntheticCallContext:true,value,onboarding,nonGitHeld:true}),
                        {mode:0o600,flag:'wx'});done=true;return;
                    }
                   const preparation=await preparationTool.execute({intentId:'native-preparation-v1'},actual);
                   const replay=await preparationTool.execute({intentId:'native-preparation-v1'},actual);
                    if(preparation.content!==replay.content)throw Error('Original preparation changed');
                    if($completeImport)onboarding.importedTask=await prepareImportedTask(await importer.view());
                    await fs.writeFile(result,JSON.stringify({syntheticCallContext:true,value,preparation,onboarding}),{mode:0o600,flag:'wx'});done=true;
                }catch(e){if(e?.code!=='ENOENT'){
                  await fs.writeFile(result,JSON.stringify({held:true,error:String(e?.message??'unknown').slice(0,256),
                     cause:String(e?.error?.message??'').slice(0,256),probePhase,stack:String(e?.stack??'').slice(0,4096)}),{mode:0o600,flag:'wx'}).catch(()=>{});done=true;
                }}finally{busy=false}
              },100);
              return async()=>{clearInterval(timer);await close?.()};
             }};
              export default nativePrimaryPlugin(probe,ctx=>contextServer.effect(ctx),
               ctx=>registerAutomaticControllerContext(ctx,process.env.WRITHELM_PRIMARY_ROOT).pipe(Effect.orDie));
        """.trimIndent())
        if(desktopOwner){
            Files.createDirectories(plugin.resolve("dist"))
            Files.copy(build.parent.resolve("dist/gui-experimental.cjs"),plugin.resolve("dist/gui-experimental.cjs"))
            if(desktopWriter){
                val bundle=plugin.resolve("dist/gui-experimental.cjs")
                val raw=Files.readString(bundle)
                val needle="const main = async (ctx) => {"
                require(raw.split(needle).size==2)
                val wrapper=Files.readString(pluginSources.resolve("main.js")).substringAfter("export const main=async(ctx)=>")
                require(wrapper.isNotBlank())
                val catchNeedle="return reply(e instanceof Fault ? e.code : \"UNAVAILABLE\");"
                require(raw.contains(catchNeedle))
                val statusNeedle="if (response.status < 200 || response.status >= 300)"
                require(raw.contains(statusNeedle))
                val statusTraced=raw.replace(statusNeedle,"await traceAppend("+
                    StrictJson.encode(str(root.resolve("desktop-http-status.jsonl").toString())).decodeToString()+
                    ", JSON.stringify({at:Date.now(),route,status:response.status})+'\\n'); "+statusNeedle)
                val traced=statusTraced.replace(catchNeedle,"await traceAppend("+
                    StrictJson.encode(str(root.resolve("desktop-handler-errors.jsonl").toString())).decodeToString()+
                    ", JSON.stringify({at:Date.now(),error:String(e?.stack??e)})+'\\n'); "+catchNeedle)
                Files.writeString(bundle,traced.replace(needle,
                    "const traceAppend = require('node:fs/promises').appendFile;\nconst main=async(ctx)=>"+
                        wrapper+"\nconst productionMain = async (ctx) => {"))
            }
        }
        val exports=mutableMapOf<String,JsonValue>("." to str("./build/src/probe-server.js"),
            "./tui" to str("./build/src/primary-tui.js"),"./bootstrap" to str("./build/src/primary-bootstrap.js"))
        if(desktopOwner)exports["./gui-experimental"]=str("./dist/gui-experimental.cjs")
        Files.write(plugin.resolve("package.json"),StrictJson.encode(obj("name" to str("writhelm-owned-client-launch-test"),
            "type" to str("module"),"exports" to JObject(exports))))
        fun hash(file:Path):Digest {
            val md=java.security.MessageDigest.getInstance("SHA-256")
            Files.newInputStream(file).use {input ->val bytes=ByteArray(65536);while(true){val n=input.read(bytes);if(n<0)break;md.update(bytes,0,n)}}
            return Digest.parse(md.digest().joinToString(""){"%02x".format(it)})
        }
        val node=Path.of(requireNotNull(System.getenv("WRITHELM_NODE"))).toRealPath()
        val cli=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_CLI"))).toRealPath();val git=Path.of("/usr/bin/git").toRealPath()
         val projectRoot=Files.createDirectory(root.resolve("project"))
         val sourceDoc=Files.createDirectories(projectRoot.resolve("notes/arbitrary")).resolve("agent-rule.md")
         val originalSource="Synthetic agent rule: retain exact source wording.\n"
         Files.writeString(sourceDoc,originalSource)
         val unrelated=projectRoot.resolve("unrelated.txt")
         val unrelatedBytes="UNRELATED_APPLICATION_BYTES\n"
         Files.writeString(unrelated,unrelatedBytes)
         if(!noGit){
             // Explicit fixture-owner Git setup before launch, never an importer
             // or refusal side effect. The separate no-Git case does not do this.
             fun git(vararg args:String) {
                 val child=ProcessBuilder(listOf("/usr/bin/git","-c","core.hooksPath=/dev/null","-C",projectRoot.toString())+args)
                     .redirectErrorStream(true).apply {
                         environment()["GIT_CONFIG_GLOBAL"]="/dev/null";environment()["GIT_CONFIG_NOSYSTEM"]="1"
                     }.start()
                 val output=child.inputStream.bufferedReader().readText();assertEquals(0,child.waitFor(),output)
             }
             git("init","-b","main");git("add","notes/arbitrary/agent-rule.md","unrelated.txt")
             git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--no-gpg-sign","-m","Synthetic source baseline")
         }
        val env=Path.of("/usr/bin/env").toRealPath()
        val approvedChecks=obj("formatVersion" to num(1),"platform" to str("linux"),"sourceRoot" to str(projectRoot.toString()),
            "envExecutable" to obj("path" to str(env.toString()),"sha256" to digest(hash(env))),"checks" to JArray(listOf(obj(
                "id" to str("project-node-test"),"executable" to obj("path" to str(node.toString()),"sha256" to digest(hash(node))),
                "args" to JArray(listOf(str("--test"))),"environment" to obj(),"timeoutMillis" to num(10000),"outputBytes" to num(32768)))))
        val profile=LinuxAutomaticClientProfile(root.resolve("client"),plugin,node,hash(node),cli,hash(cli),git,hash(git),
            PackagedClientContracts.load())
        val installed=AutomaticTestClientInstall.install(profile,Path.of(requireNotNull(System.getenv("WRITHELM_CLIENT_LAUNCHER"))).toRealPath(),listOf(approvedChecks))
        assertTrue(Files.isExecutable(installed))
        val wrapperBytes=Files.readAllBytes(installed)
        assertEquals(installed,AutomaticTestClientInstall.install(profile,Path.of(requireNotNull(System.getenv("WRITHELM_CLIENT_LAUNCHER"))).toRealPath()))
        assertContentEquals(wrapperBytes,Files.readAllBytes(installed))
        assertFails {AutomaticTestClientInstall.install(profile.copy(schemas=mapOf("work-command3" to "synthetic replacement")),
            Path.of(requireNotNull(System.getenv("WRITHELM_CLIENT_LAUNCHER"))).toRealPath())}
        assertFails {AutomaticTestClientInstall.install(profile.copy(root=root.resolve("bare-native-launcher")),cli)}
        assertFalse(Files.exists(root.resolve("bare-native-launcher")),"A bare native binary must not be installed as an unmanaged launcher")
        val unsafe=Files.createDirectory(root.resolve("unsafe-parent"))
        Files.setPosixFilePermissions(unsafe,java.nio.file.attribute.PosixFilePermissions.fromString("rwxrwxrwx"))
        try{
            assertFails {AutomaticTestClientInstall.install(profile.copy(root=unsafe.resolve("client")),
                Path.of(requireNotNull(System.getenv("WRITHELM_CLIENT_LAUNCHER"))).toRealPath())}
            assertFalse(Files.exists(unsafe.resolve("client")),"Unsafe parent must hold before creating an installation/owner store")
        }finally{Files.setPosixFilePermissions(unsafe,java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"))}
        val incomplete=Files.createDirectory(root.resolve("incomplete-plugin"))
        Files.copy(pluginSources.resolve("primary-server.js"),incomplete.resolve("main.js"))
        Files.copy(pluginSources.resolve("primary-bootstrap.js"),incomplete.resolve("bootstrap.js"))
        Files.writeString(incomplete.resolve("package.json"),"""{"type":"module","exports":{".":"./main.js","./bootstrap":"./bootstrap.js"}}""")
        assertFails {AutomaticTestClientInstall.install(profile.copy(root=root.resolve("incomplete-install"),plugin=incomplete),
            Path.of(requireNotNull(System.getenv("WRITHELM_CLIENT_LAUNCHER"))).toRealPath())}
        assertFalse(Files.exists(root.resolve("incomplete-install")),"Missing mandatory TUI export must hold before installation")
        val http=java.net.http.HttpClient.newHttpClient()
        fun request(client:LinuxAutomaticTestClient,method:String,path:String,body:JsonValue?=null):java.net.http.HttpResponse<String> {
            val registration=StrictJson.decode(Files.readAllBytes(client.nativeRegistration)) as JObject
            val auth="Basic "+Base64.getEncoder().encodeToString(("opencode:"+registration.entries.getValue("password").string()).toByteArray())
            val builder=java.net.http.HttpRequest.newBuilder(java.net.URI(client.nativeOrigin+path)).header("Authorization",auth)
                .header("x-opencode-directory",java.net.URLEncoder.encode(projectRoot.toString(),Charsets.UTF_8).replace("+","%20"))
                .timeout(java.time.Duration.ofSeconds(30))
            if(body!=null)builder.header("Content-Type","application/json")
            return http.send(builder.method(method,if(body==null)java.net.http.HttpRequest.BodyPublishers.noBody()
                else java.net.http.HttpRequest.BodyPublishers.ofByteArray(StrictJson.encode(body))).build(),java.net.http.HttpResponse.BodyHandlers.ofString())
        }
        var session="";var controller:java.util.UUID?=null;var origin="";var passiveBytes=ByteArray(0);var checkBytes=ByteArray(0)
        var executionDeployment:JsonValue?=null;var executionKey=""
        try { LinuxAutomaticTestClient.start(profile).use {client ->
            origin=client.nativeOrigin
            assertTrue(LinuxAutomaticTestClient.discover(profile),"Existing owned service/native process must be discoverable without opening another store")
            val refused=http.send(java.net.http.HttpRequest.newBuilder(java.net.URI(client.serviceOrigin+"/internal/enrollment/v1"))
                .header("X-Writhelm-Enrollment-Proof",Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32)))
                .GET().build(),java.net.http.HttpResponse.BodyHandlers.ofString())
            assertEquals(403,refused.statusCode(),"Readiness discovery must not bypass private admission")
            assertEquals(200,request(client,"GET","/api/agent").statusCode())
            // Goodwill (H1-PLANNER-REGISTRATION-001 A4, owner decision 3): the chat is born an
            // ORDINARY client-side create — only the location and the model-free pin, no pre-start
            // deny set and no agent pin. Enrollment is registration-bound: the paired-serve broker
            // activates the chat without any permission condition, and nobody mutates its rights.
            val created=request(client,"POST","/api/session",obj("location" to obj("directory" to str(projectRoot.toString())),
                "model" to obj("providerID" to str("no-provider"),"id" to str("no-preparation-call"))))
            assertEquals(200,created.statusCode())
            session=(StrictJson.decode(created.body().toByteArray()).fields("data").getValue("data") as JObject).entries.getValue("id").string()
            val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(40)
            while(client.connectedControllers.isEmpty()&&System.nanoTime()<deadline)Thread.sleep(100)
            assertEquals(1,client.connectedControllers.size,"Unified client launch activation held; inspect $root")
            controller=client.connectedControllers.single()
            if(desktopOwner){
                val desktop=requireNotNull(System.getenv("WRITHELM_DESKTOP")){"Explicit isolated OpenCode Desktop 2.2.5 required"}
                val environment=mutableMapOf("HOME" to profile.root.resolve("home").toString(),"PATH" to "/usr/bin:/bin","LANG" to "C.UTF-8",
                    "XDG_CONFIG_HOME" to profile.root.resolve("config").toString(),"XDG_DATA_HOME" to profile.root.resolve("data").toString(),
                    "XDG_STATE_HOME" to profile.root.resolve("state").toString(),"XDG_CACHE_HOME" to profile.root.resolve("cache").toString(),
                    "XDG_RUNTIME_DIR" to profile.root.resolve("runtime").toString(),"OPENCODE_DESKTOP_TEST_ROOT" to profile.root.toString(),
                    "OPENCODE_DB" to profile.root.resolve("data/opencode/client.db").toString(),
                    "WRITHELM_PRIMARY_ROOT" to profile.root.resolve("private").toString())
                for(key in listOf("DISPLAY","XAUTHORITY","DBUS_SESSION_BUS_ADDRESS"))System.getenv(key)?.let {environment[key]=it}
                val sessionHash=Digest.of(session.toByteArray()).hex
                val ownerDirectory=profile.root.resolve("private/enrollment/approval-clients/$sessionHash")
                val enrollmentBinding=Files.readAllBytes(ownerDirectory.resolve("binding.json"))
                val ownerProfileBytes=Files.readAllBytes(ownerDirectory.resolve("profile.json"))
                fun runDesktop(phase:String?=null,chat:String=session,target:String?=null):JObject {
                    val label=phase?:"full"
                    val port=ServerSocket(0,1,InetAddress.getByName("127.0.0.1")).use {it.localPort}
                    val config=root.resolve("desktop-$label-driver.json")
                    Files.write(config,StrictJson.encode(obj("desktopOwner" to JBoolean(true),"traceIPC" to JBoolean(desktopWriter),"root" to str(root.toString()),
                        "desktop" to str(desktop),"source" to str(projectRoot.toString()),"sessionId" to str(chat),
                        "desktopPhase" to (phase?.let {str(it)}?:JNull),"targetSessionId" to (target?.let {str(it)}?:JNull),
                        "debugPort" to num(port),"environment" to JObject(environment.mapValues {str(it.value)}))))
                    val child=ProcessBuilder(node.toString(),build.resolve("tests/import-owner-driver.js").toString(),config.toString())
                        .redirectErrorStream(true).redirectOutput(root.resolve("desktop-$label-driver.log").toFile()).start()
                    assertTrue(child.waitFor(110,TimeUnit.SECONDS),"Desktop owner driver did not settle; inspect $root")
                    assertEquals(0,child.exitValue(),Files.readString(root.resolve("desktop-$label-driver.log")))
                    val name=if(phase==null)"desktop-result.json" else "desktop-$phase-result.json"
                    return StrictJson.decode(Files.readAllBytes(root.resolve(name))) as JObject
                }
                if(desktopDistinct){
                    val createdTarget=request(client,"POST","/api/session",obj("location" to obj("directory" to str(projectRoot.toString()))))
                    assertEquals(200,createdTarget.statusCode())
                    val targetSession=(StrictJson.decode(createdTarget.body().toByteArray()).fields("data").getValue("data") as JObject).entries.getValue("id").string()
                    assertNotEquals(session,targetSession)
                    val targetHash=Digest.of(targetSession.toByteArray()).hex
                    val targetDirectory=profile.root.resolve("private/enrollment/approval-clients/$targetHash")
                    val targetDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(40)
                    // A held target must not connect an ordinary work engine. Its protected
                    // enrollment is enough to request the separately checked model-free GUI admission.
                    while((!Files.exists(targetDirectory.resolve("binding.json"))||!Files.exists(targetDirectory.resolve("profile.json")))&&System.nanoTime()<targetDeadline)Thread.sleep(100)
                    val targetEnrollment=Files.readAllBytes(targetDirectory.resolve("binding.json"))
                    val targetProfile=Files.readAllBytes(targetDirectory.resolve("profile.json"))
                    val targetController=uuid((StrictJson.decode(targetEnrollment) as JObject).entries.getValue("controllerId"))
                    assertNotEquals(controller,targetController)
                    var pendingIntent:java.util.UUID?=null
                    var pendingSource:java.util.UUID?=null
                    var pendingReceipt:String?=null
                    val nativeOriginals=linkedMapOf<Path,ByteArray>()
                    fun dispatches()=Files.walk(profile.root.resolve("private")).use {paths->
                        paths.filter {it.fileName.toString().startsWith("import-cleanup-dispatch-")&&Files.isRegularFile(it)}.toList()
                    }
                    val receipt=if(desktopPending){
                        runDesktop("consent",session,targetSession)
                        val preparationRequest=root.resolve("check-discovery-request.json")
                        Files.write(preparationRequest,StrictJson.encode(obj("sessionID" to str(session),"desktopPrepare" to JBoolean(true))))
                        val result=root.resolve("check-discovery-result.json")
                        val prepareDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(45)
                        while(!Files.exists(result)&&System.nanoTime()<prepareDeadline)Thread.sleep(100)
                        assertTrue(Files.exists(result),"Deterministic source reconstruction did not finish")
                        val prepared=StrictJson.decode(Files.readAllBytes(result)) as JObject
                        assertEquals(JBoolean(true),prepared.entries["desktopPrepared"],Files.readString(result))
                        Files.delete(preparationRequest) // Cold startup must not rerun the extraction fixture.
                        pendingIntent=uuid(prepared.entries.getValue("intentId"))
                        pendingSource=uuid(prepared.entries.getValue("sourceId"))
                        if(desktopWriter){
                            val control=writerControl
                            if(productionDeadline){
                                val helpers=Files.walk(profile.root.resolve("installation/import-cleanup")).use {paths->paths.filter {
                                    Files.isRegularFile(it)&&it.fileName.toString().matches(Regex("import-cleanup-[0-9a-f]{64}"))
                                }.toList()}
                                assertEquals(1,helpers.size)
                                Files.writeString(control.resolve("arm"),helpers.single().toRealPath().toString()+"\n")
                            }else{
                                H1ImportCleanupPlansTest().writerTracer(control)
                                Files.writeString(control.resolve("arm"),"trace actual helper capture\n")
                            }
                        }else Files.writeString(root.resolve("drop-cleanup-response"),"one actual AFTER reply only\n")
                        val applyStarted=System.nanoTime()
                        runDesktop("apply")
                        if(desktopWriter){
                            assertTrue(Files.exists(writerControl.resolve("paused.json")))
                            if(productionDeadline){
                                assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime()-applyStarted)>=8000)
                                val timeout=(StrictJson.decode(Files.readAllLines(writerControl.resolve("execute-outcomes.jsonl")).first().toByteArray()) as JObject).entries
                                assertEquals(str("apply"),timeout.getValue("mode"))
                                assertEquals(str("import cleanup outcome unknown"),timeout.getValue("error"))
                                assertEquals(JBoolean(true),timeout.getValue("runUnmodified"))
                                assertTrue(timeout.getValue("elapsedMillis").long()>=8000)
                                fun execCount()=Files.list(writerControl).use {paths->paths.filter {
                                    it.fileName.toString().matches(Regex("exec-[0-9]+.json"))
                                }.count()}
                                val beforeDuplicate=execCount()
                                assertEquals(2,beforeDuplicate)
                                runDesktop("apply") // Separate explicit retry must be refused before helper dispatch.
                                assertEquals(beforeDuplicate,execCount())
                            }
                            val nativeRequest=Files.walk(profile.root.resolve("private")).use {paths->paths.filter {
                                it.fileName.toString()=="request"&&it.parent.fileName.toString()==pendingIntent.toString().replace("-","")
                            }.toList().single()}
                            nativeOriginals[nativeRequest]=Files.readAllBytes(nativeRequest)
                            if(!productionDeadline)Files.delete(writerControl.resolve("arm"))
                            assertEquals(originalSource,Files.readString(sourceDoc))
                        }else{
                            val dropped=StrictJson.decode(Files.readAllBytes(root.resolve("dropped-cleanup-response.json"))) as JObject
                            assertEquals("AFTER",dropped.entries.getValue("status").string())
                            pendingReceipt=dropped.entries.getValue("receiptDigest").string()
                            assertFalse(Files.exists(sourceDoc),"The explicit original APPLY must really complete before reply loss")
                        }
                        assertEquals(1,dispatches().size)
                        val key=Digest.of(pendingIntent.toString().toByteArray()).hex
                        for(kind in if(desktopWriter)listOf("intent","dispatch")else listOf("intent","dispatch","receipt")){
                            val name="import-cleanup-$kind-$key.json"
                            val original=Files.walk(profile.root.resolve("private")).use {it.filter {p->p.fileName.toString()==name}.toList().single()}
                            nativeOriginals[original]=Files.readAllBytes(original)
                        }
                        runDesktop("freeze-only",session,targetSession)
                    }else runDesktop("freeze",session,targetSession)
                    val selected=receipt.entries.getValue("targetBinding") as JObject
                    assertEquals(targetController,uuid(selected.entries.getValue("controllerId")))
                    assertEquals(targetSession,selected.entries.getValue("sessionId").string())
                    val intentDirectory=profile.root.resolve("private/import-owner/$sessionHash")
                    val startPath=Files.list(intentDirectory).use {it.filter {p->p.fileName.toString().startsWith("import-owner-start-")}.toList().single()}
                    val importId=uuid((StrictJson.decode(Files.readAllBytes(startPath)) as JObject).entries.getValue("importId"))
                    val ownerProfile=StrictJson.decode(ownerProfileBytes) as JObject
                    val credential=(ownerProfile.entries.getValue("active") as JObject).entries.getValue("token").string()
                    fun canonical(current:LinuxAutomaticTestClient):dev.writhelm.core.importing.ImportState {
                        val read=obj("formatVersion" to num(1),"projectId" to ownerProfile.entries.getValue("projectId"),
                            "operation" to str("read_import"),"subject" to obj("importId" to uuid(importId)))
                        fun fetch()=http.send(java.net.http.HttpRequest.newBuilder(java.net.URI(current.serviceOrigin+"/api/v1/reads"))
                            .header("Authorization","Bearer $credential").header("Content-Type","application/json")
                            .POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(StrictJson.encode(read))).build(),
                            java.net.http.HttpResponse.BodyHandlers.ofString())
                        var response=fetch()
                        // Desktop's concurrent read-only panels can exhaust ingress burst tokens.
                        // Recapture only this read; no owner command/effect is replayed here.
                        for(attempt in 0 until 4){
                            if(response.statusCode()!=429)break
                            Thread.sleep(1100);response=fetch()
                        }
                        assertEquals(200,response.statusCode())
                        val data=(StrictJson.decode(response.body().toByteArray()) as JObject).entries.getValue("data") as JObject
                        return dev.writhelm.core.importing.ImportCodec.decode(StrictJson.encode(data.entries.getValue("state")))
                    }
                    val frozen=canonical(client)
                    assertTrue(frozen.ownershipFrozen);assertEquals(controller,frozen.owner.controllerId)
                    if(desktopPending){
                        assertEquals(pendingIntent,frozen.cleanup.getValue(pendingSource!!).intentId)
                        assertNull(frozen.cleanup.getValue(pendingSource).confirmedEvidence)
                    }
                    assertEquals(targetController,frozen.ownership.last().target.controllerId)
                    assertEquals(targetSession,frozen.ownership.last().target.sessionId)
                    assertEquals(uuid(selected.entries.getValue("hostId")),frozen.ownership.last().host)
                    val frozenBytes=dev.writhelm.core.importing.ImportCodec.encode(frozen)
                    if(desktopWriter){
                        runDesktop("writer-held",targetSession)
                        assertContentEquals(frozenBytes,dev.writhelm.core.importing.ImportCodec.encode(canonical(client)))
                    }
                    client.close() // Cold publisher, native service and Desktop main; retain only protected records.
                    assertFalse(LinuxAutomaticTestClient.discover(profile))
                    LinuxAutomaticTestClient.start(profile).use {cold->
                        assertEquals(200,request(cold,"GET","/api/agent").statusCode())
                        assertContentEquals(frozenBytes,dev.writhelm.core.importing.ImportCodec.encode(canonical(cold)))
                        runDesktop("old-refusal")
                        assertContentEquals(frozenBytes,dev.writhelm.core.importing.ImportCodec.encode(canonical(cold)))
                        if(desktopWriter){
                            runDesktop("writer-held",targetSession)
                            val fences=Files.readAllLines(writerControl.resolve("fence-results.jsonl")).map {
                                (StrictJson.decode(it.toByteArray()) as JObject).entries.getValue("result") as JObject
                            }
                            assertEquals(2,fences.count {it.entries["status"]==str("HELD")&&it.entries["evidence"]===JNull})
                            val fenceTimes=Files.readAllLines(writerControl.resolve("fence-results.jsonl")).map {
                                (StrictJson.decode(it.toByteArray()) as JObject).entries.getValue("at").long()
                            }
                            assertTrue(fenceTimes.first()-Files.getLastModifiedTime(writerControl.resolve("paused.json")).toMillis()>=8000)
                            val commands=if(productionDeadline)emptyList() else Files.readAllLines(writerControl.resolve("run-commands.jsonl")).map {
                                (StrictJson.decode(it.toByteArray()) as JObject).entries.getValue("command").long()
                            }
                            if(!productionDeadline)assertEquals(1,commands.count {it==2L})
                            assertEquals(0,commands.count {it==4L},"No CONTINUE before explicit Recovery")
                            assertContentEquals(frozenBytes,dev.writhelm.core.importing.ImportCodec.encode(canonical(cold)))
                            assertEquals(originalSource,Files.readString(sourceDoc))
                            assertEquals(1,dispatches().size)
                            nativeOriginals.forEach {(file,bytes)->assertContentEquals(bytes,Files.readAllBytes(file))}
                            val control=writerControl
                            Files.writeString(control.resolve("terminate"),"explicit termination of test-owned helper\n")
                            val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(15)
                            while(!Files.exists(control.resolve("closed.json"))&&System.nanoTime()<deadline)Thread.sleep(25)
                            val closed=StrictJson.decode(Files.readAllBytes(control.resolve("closed.json"))) as JObject
                            val paused=StrictJson.decode(Files.readAllBytes(control.resolve("paused.json"))) as JObject
                            assertEquals(paused.entries.getValue("pid"),closed.entries.getValue("pid"))
                            assertEquals(JBoolean(true),closed.entries.getValue("reaped"))
                            assertEquals(9,closed.entries.getValue("signal").long())
                        }
                        val activatedReceipt=if(productionDeadline){
                            val attempt=runDesktop("activate-attempt",targetSession)
                            if((attempt.entries.getValue("actionReply") as JObject).entries.getValue("ok")==JBoolean(true))attempt
                            else{
                                val statuses=Files.readAllLines(root.resolve("desktop-http-status.jsonl")).map {
                                    (StrictJson.decode(it.toByteArray()) as JObject).entries
                                }
                                assertEquals(num(429),statuses.lastOrNull {it["route"]==str("commands")}?.get("status"),
                                    "Only measured pre-admission 429 permits the separate fixture-owner activation retry")
                                assertContentEquals(frozenBytes,dev.writhelm.core.importing.ImportCodec.encode(canonical(cold)))
                                // A separate owner click retries the retained activation command.
                                // No automatic command or cleanup retry is added to production.
                                runDesktop("activate",targetSession)
                            }
                        }else runDesktop("activate",targetSession)
                        assertEquals(targetController,uuid((activatedReceipt.entries.getValue("binding") as JObject).entries.getValue("controllerId")))
                        val active=canonical(cold)
                        assertEquals(targetController,active.owner.controllerId);assertEquals(targetSession,active.owner.sessionId)
                        assertEquals(1,active.owner.generation);assertFalse(active.ownershipFrozen)
                        assertNotNull(active.ownership.last().fence)
                        if(desktopPending){
                            assertEquals(pendingIntent,active.cleanup.getValue(pendingSource!!).intentId)
                            assertNull(active.cleanup.getValue(pendingSource).confirmedEvidence)
                            assertEquals(1,dispatches().size,"Restart/freeze/fence/activation must not dispatch APPLY")
                            nativeOriginals.forEach {(file,bytes)->assertContentEquals(bytes,Files.readAllBytes(file))}
                        }else assertTrue(active.cleanup.isEmpty())
                        val activeBytes=dev.writhelm.core.importing.ImportCodec.encode(active)
                        runDesktop("old-held")
                        assertContentEquals(activeBytes,dev.writhelm.core.importing.ImportCodec.encode(canonical(cold)))
                        if(desktopPending){
                            if(productionDeadline){
                                val attempt=runDesktop("recover-attempt",targetSession)
                                if((attempt.entries.getValue("actionReply") as JObject).entries.getValue("ok")!=JBoolean(true)){
                                    val statuses=Files.readAllLines(root.resolve("desktop-http-status.jsonl")).map {
                                        (StrictJson.decode(it.toByteArray()) as JObject).entries
                                    }
                                    assertEquals(num(429),statuses.lastOrNull {it["route"]==str("commands")}?.get("status"))
                                    assertNull(canonical(cold).cleanup.getValue(pendingSource!!).confirmedEvidence)
                                    val execs=Files.list(writerControl).use {it.filter {p->p.fileName.toString().matches(Regex("exec-[0-9]+.json"))}.count()}
                                    runDesktop("recover",targetSession) // Separate explicit publication retry from retained AFTER.
                                    assertEquals(execs,Files.list(writerControl).use {it.filter {p->p.fileName.toString().matches(Regex("exec-[0-9]+.json"))}.count()},
                                        "Publication retry must reuse AFTER, not execute another helper")
                                }
                            }else runDesktop("recover",targetSession)
                            val recovered=canonical(cold)
                            val item=recovered.cleanup.getValue(pendingSource!!)
                            assertEquals(pendingIntent,item.intentId)
                            if(desktopWriter)assertNotNull(item.confirmedEvidence)else assertEquals(pendingReceipt,item.confirmedEvidence?.hex)
                            assertEquals(targetController,recovered.owner.controllerId);assertEquals(1,recovered.owner.generation)
                            assertEquals(if(desktopWriter)2 else 1,dispatches().size,
                                "Recovery adds only a transferred CONTINUE dispatch, never a second original APPLY")
                            if(desktopWriter&&!productionDeadline){
                                val commands=Files.readAllLines(writerControl.resolve("run-commands.jsonl")).map {
                                    (StrictJson.decode(it.toByteArray()) as JObject).entries.getValue("command").long()
                                }
                                assertEquals(1,commands.count {it==2L})
                                assertEquals(1,commands.count {it==4L})
                            }
                            nativeOriginals.forEach {(file,bytes)->assertContentEquals(bytes,Files.readAllBytes(file))}
                            assertContentEquals(originalSource.toByteArray(),recovered.sources.getValue(pendingSource).bytes())
                            val originals=Files.walk(profile.root.resolve("private")).use {it.filter {p->p.fileName.toString()=="before"&&Files.isRegularFile(p)}.toList()}
                            assertTrue(originals.any {Files.readAllBytes(it).contentEquals(originalSource.toByteArray())},
                                "Packaged helper's protected original must survive transfer/recovery")
                        }
                        for((chat,effect)in listOf(session to "deny",targetSession to "allow")){
                            val decision=request(cold,"POST","/api/session/$chat/permission",
                                obj("action" to str("read"),"resources" to JArray(listOf(str(sourceDoc.toString())))))
                            assertEquals(200,decision.statusCode())
                            val value=StrictJson.decode(decision.body().toByteArray()) as JObject
                            assertEquals(effect,(value.entries.getValue("data") as JObject).entries.getValue("effect").string())
                            val context=request(cold,"GET","/api/session/$chat/context")
                            assertTrue(StrictJson.decode(context.body().toByteArray()).fields("data").getValue("data").list().isEmpty())
                        }
                        assertContentEquals(enrollmentBinding,Files.readAllBytes(ownerDirectory.resolve("binding.json")))
                        assertContentEquals(ownerProfileBytes,Files.readAllBytes(ownerDirectory.resolve("profile.json")))
                        assertContentEquals(targetEnrollment,Files.readAllBytes(targetDirectory.resolve("binding.json")))
                        assertContentEquals(targetProfile,Files.readAllBytes(targetDirectory.resolve("profile.json")))
                        for((hash,tags)in listOf(sessionHash to listOf("import_begin_import","import_freeze_ownership"),
                            targetHash to if(desktopPending)listOf("import_activate_ownership","import_observe_cleanup_effect")else listOf("import_activate_ownership"))){
                            val folder=profile.root.resolve("private/import-owner/$hash")
                            val actual=Files.list(folder).use {it.filter {p->p.fileName.toString().startsWith("import-owner-command-")}.toList()}.map {
                                (StrictJson.decode(Files.readAllBytes(it)) as JObject).entries.getValue("operation").string()
                            }.sorted()
                            assertEquals(tags,actual)
                        }
                        Files.write(root.resolve("desktop-distinct-canonical-result.json"),StrictJson.encode(obj(
                            "canonicalPublication" to JBoolean(true),"coldRestart" to JBoolean(true),"oldOwnerRefused" to JBoolean(true),
                            "sourceSession" to str(session),"targetSession" to str(targetSession),"generation" to num(1),
                            "automaticCleanupInvocations" to num(0),"pendingRecovery" to JBoolean(desktopPending),
                            "originalIntent" to (pendingIntent?.let {uuid(it)}?:JNull),
                             "nativeApplyDispatches" to num(if(desktopPending)1 else 0),
                             "retainedCleanupDispatches" to num(if(desktopPending)dispatches().size else 0),
                             "liveWriterCampaign" to JBoolean(desktopWriter),"productionDeadline" to JBoolean(productionDeadline),
                            "exactEnrollmentBindingsPreserved" to JBoolean(true))))
                    }
                    if(desktopPending)assertFalse(Files.exists(sourceDoc))else assertEquals(originalSource,Files.readString(sourceDoc))
                    assertEquals(unrelatedBytes,Files.readString(unrelated))
                    assertFalse(Files.exists(projectRoot.resolve(".git")))
                    assertFalse(Files.exists(root.resolve("desktop-model-attempt.json")))
                    return@use
                }
                val receipt=runDesktop()
                assertEquals(JBoolean(true),receipt.entries.getValue("realSDKIPC"))
                assertEquals(JBoolean(true),receipt.entries.getValue("productionMain"))
                assertEquals(session,receipt.entries.getValue("sessionId").string())
                val guiBinding=receipt.entries.getValue("binding") as JObject
                assertEquals(controller,uuid(guiBinding.entries.getValue("controllerId")))
                assertEquals(session,guiBinding.entries.getValue("sessionId").string())
                assertContentEquals(enrollmentBinding,Files.readAllBytes(ownerDirectory.resolve("binding.json")))
                assertContentEquals(ownerProfileBytes,Files.readAllBytes(ownerDirectory.resolve("profile.json")))
                val ownerProfile=StrictJson.decode(ownerProfileBytes) as JObject
                val intentDirectory=profile.root.resolve("private/import-owner/$sessionHash")
                val intentFiles=Files.list(intentDirectory).use {it.toList()}
                val startIntent=StrictJson.decode(Files.readAllBytes(intentFiles.single {it.fileName.toString().startsWith("import-owner-start-")})) as JObject
                val importId=uuid(startIntent.entries.getValue("importId"))
                val commandTags=intentFiles.filter {it.fileName.toString().startsWith("import-owner-command-")}.map {
                    (StrictJson.decode(Files.readAllBytes(it)) as JObject).entries.getValue("operation").string()
                }.sorted()
                assertEquals(listOf("import_activate_ownership","import_begin_import","import_freeze_ownership"),commandTags)
                val ownerCredential=(ownerProfile.entries.getValue("active") as JObject).entries.getValue("token").string()
                val read=obj("formatVersion" to num(1),"projectId" to ownerProfile.entries.getValue("projectId"),
                    "operation" to str("read_import"),"subject" to obj("importId" to uuid(importId)))
                val canonical=http.send(java.net.http.HttpRequest.newBuilder(java.net.URI(client.serviceOrigin+"/api/v1/reads"))
                    .header("Authorization","Bearer $ownerCredential").header("Content-Type","application/json")
                    .POST(java.net.http.HttpRequest.BodyPublishers.ofByteArray(StrictJson.encode(read))).build(),
                    java.net.http.HttpResponse.BodyHandlers.ofString())
                assertEquals(200,canonical.statusCode())
                val data=((StrictJson.decode(canonical.body().toByteArray()) as JObject).entries.getValue("data") as JObject)
                val importState=dev.writhelm.core.importing.ImportCodec.decode(StrictJson.encode(data.entries.getValue("state")))
                assertEquals(importId,importState.importId);assertEquals(1,importState.owner.generation)
                assertEquals(controller,importState.owner.controllerId);assertEquals(session,importState.owner.sessionId)
                assertFalse(importState.ownershipFrozen);assertNotNull(importState.ownership.last().fence)
                assertTrue(importState.cleanup.isEmpty())
                assertFalse(Files.exists(root.resolve("desktop-model-attempt.json")),"No native model request may reach dispatch")
                Files.write(root.resolve("desktop-canonical-result.json"),StrictJson.encode(obj("importId" to uuid(importId),
                    "generation" to str(importState.owner.generation.toString()),"canonicalPublication" to JBoolean(true),
                    "cleanupInvocations" to num(0),"exactEnrollmentBindingPreserved" to JBoolean(true))))
                assertEquals(originalSource,Files.readString(sourceDoc))
                assertEquals(unrelatedBytes,Files.readString(unrelated))
                assertFalse(Files.exists(projectRoot.resolve(".git")))
                val context=request(client,"GET","/api/session/$session/context")
                assertEquals(200,context.statusCode())
                assertTrue(StrictJson.decode(context.body().toByteArray()).fields("data").getValue("data").list().isEmpty())
                return@use
            }
            Files.write(root.resolve("check-discovery-request.json"),StrictJson.encode(obj("sessionID" to str(session))))
            val discoveryResult=root.resolve("check-discovery-result.json")
            // Complete-import exercises publication, owned cleanup and readiness,
            // not merely registry enumeration. Keep the same assertions but
            // allow that full model-free operation its own bounded test budget.
            val discoveryDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(if(fullWorker)120 else if(completeImport)60 else 15)
            while(!Files.exists(discoveryResult)&&System.nanoTime()<discoveryDeadline)Thread.sleep(100)
            assertTrue(Files.exists(discoveryResult),"Installed registry discovery must complete without model calls")
            val discovery=(StrictJson.decode(Files.readAllBytes(discoveryResult)) as JObject).entries
             assertEquals(JBoolean(true),discovery["syntheticCallContext"],"Actual registered handler must admit the enrolled controller")
             val onboarding=(discovery.getValue("onboarding") as JObject).entries
             assertEquals(str("awaiting-consent"),onboarding.getValue("before"))
             assertEquals(str("planner"),onboarding.getValue("after"))
             if(beginImport){
                 assertEquals(str("importer"),onboarding.getValue("importer"))
                 assertEquals(JBoolean(true),onboarding.getValue("sourceFound"))
                 assertEquals(JBoolean(true),onboarding.getValue("consentReplayStable"))
                 assertEquals(JBoolean(true),onboarding.getValue("sourceRetained"))
                 if(completeImport){
                     assertEquals(JBoolean(true),onboarding.getValue("completed"))
                      assertEquals(JBoolean(true),onboarding.getValue("plannerCachedToolsHeld"))
                      assertEquals(JBoolean(true),onboarding.getValue("plannerCanonicalKnowledgeRead"))
                 }
             }
             if(completeImport)assertFalse(Files.exists(sourceDoc),"Only consented reconciled source must be removed")
             else assertEquals(originalSource,Files.readString(sourceDoc),"Refusal/source retention must not change source documents")
             assertEquals(unrelatedBytes,Files.readString(unrelated))
          if(noGit){
                 assertFalse(Files.exists(projectRoot.resolve(".git")),"Onboarding/refusal must not initialize source Git")
                 assertEquals(JBoolean(true),discovery.getValue("nonGitHeld"))
                 val context=request(client,"GET","/api/session/$session/context")
                 assertEquals(200,context.statusCode())
                 assertTrue(StrictJson.decode(context.body().toByteArray()).fields("data").getValue("data").list().isEmpty(),
                     "Owner choice must not create native inference messages")
                 return@use
             }
            val toolResult=(discovery.getValue("value") as JObject).entries
            val discovered=(StrictJson.decode(toolResult.getValue("content").string().toByteArray()) as JObject).entries
            assertEquals(JBoolean(true),discovered["available"])
            assertEquals("project-node-test",(discovered.getValue("checks").list().single() as JObject).entries.getValue("id").string())
             assertTrue(discovered.getValue("profileDigest").string().matches(Regex("[0-9a-f]{64}")))
             val prepared=StrictJson.decode((discovery.getValue("preparation") as JObject).entries.getValue("content").string().toByteArray()) as JObject
             assertEquals(str("project-prepared"),prepared.entries.getValue("kind"))
             assertEquals(JBoolean(false),prepared.entries.getValue("launchAuthorized"))
             assertEquals(str("unqualified"),(prepared.entries.getValue("settings") as JObject).entries.getValue("qualification"))
             assertEquals(str("prepared"),(prepared.entries.getValue("executionDeployment") as JObject).entries.getValue("kind"))
            // Real installed native HTTP/process observation; deployment input only, not a
            // qualification registration and never permission to dispatch a worker/model call.
            val observerRoot=profile.root.resolve("private")
            val observerController=observerRoot.resolve("controllers/controller-$controller")
            val passive=assertNotNull(PassiveRuntimeLayout.read(observerController),"Automatic deployment must precede native controller activation")
            passiveBytes=passive.bytes
            val bootstrap=observerController.resolve("bootstrap")
            val pin=StrictJson.decode(protectedRuntimeBytes(bootstrap,
                bootstrap.resolve("primary-controller-${Digest.of(controller.toString().toByteArray()).hex}.json"),65536)) as JObject
            val key=obj("projectId" to pin.entries.getValue("projectId"),"profileId" to uuid(java.util.UUID.randomUUID()),"revision" to num(0))
            executionKey=StrictJson.encode(key).toString(Charsets.UTF_8)
            val record=obj("formatVersion" to num(1),"family" to str("profiles"),"key" to key,"payload" to obj(
                "nativeProfileId" to str("isolated-model-free"),"qualificationEvidence" to JArray(emptyList()),
                "model" to obj("providerId" to str("no-provider"),"modelId" to str("no-call"),"variant" to JNull),
                "route" to str("no-call"),"effort" to str("bounded"),"contextTokens" to num(8192),
                "outputReserveTokens" to num(512),"toolReserveTokens" to num(512),"compactionReserveTokens" to num(512),
                "compactionPolicyId" to str("isolated-foreground"),"requestAccountingProfileId" to str("no-call"),
                "executionAssurance" to str("E-COOP-1"),"permissions" to JArray(listOf(obj("tool" to str("shell"),"scope" to str("workspace"),"action" to str("allow")))),
                "platform" to str("linux"),"qualification" to str("unqualified")))
            executionDeployment=obj("profileRecordJSON" to str(StrictJson.encode(record).toString(Charsets.UTF_8)),
                "executionJSON" to str(StrictJson.encode(obj("formatVersion" to num(1),"profileKeyJSON" to str(executionKey),
                    "model" to obj("providerID" to str("no-provider"),"id" to str("no-call")),"baseURL" to JNull,
                    "routeID" to str("no-call"),"effortOptionKey" to str("effort"),
                    "nativeOptions" to obj("effort" to str("bounded"),"maxTokens" to num(64)))).toString(Charsets.UTF_8)),
                "contextPolicyJSON" to str(StrictJson.encode(obj("formatVersion" to num(1),"profileKeyJSON" to str(executionKey),
                    "policyId" to str("isolated-foreground"),"nativeProfileId" to str("isolated-model-free"),
                    "auto" to JBoolean(true),"background" to JBoolean(false),"keepTokens" to num(2048),"bufferTokens" to num(1024))).toString(Charsets.UTF_8)))
            checkBytes=protectedRuntimeBytes(bootstrap,bootstrap.resolve("project-check-template-${Digest.of("current".toByteArray()).hex}.json"),1024*1024)
            val checkTemplate=StrictJson.decode(checkBytes).fields("formatVersion","platform","sourceRoot","envExecutable","checks","worktreeParent")
            assertEquals(projectRoot.toString(),checkTemplate.getValue("sourceRoot").string())
            assertEquals(passive.worktreeParent.toString(),checkTemplate.getValue("worktreeParent").string())
            assertEquals("project-node-test",checkTemplate.getValue("checks").list().single().fields("id","executable","args","environment","timeoutMillis","outputBytes").getValue("id").string())
            assertTrue(passive.worktreeParent.startsWith(profile.root.resolve("worktrees")))
            assertEquals(if(fullWorker)1L else 0L,Files.list(passive.worktreeParent).use {it.count()},
                "Only the explicitly prepared imported-task worker may allocate a worktree")
            assertFalse(Files.exists(observerController.resolve("profile-qualification/registry.json")),"Deployment must not fabricate qualification")
            val nativeInfo=StrictJson.decode(request(client,"GET","/api/info").body().toByteArray()) as JObject
            // Mirror production currentNativeVersion(): the pinned native executable version comes
            // from the protected registration, so the observation follows whichever pinned CLI
            // (2.2.5 or 2.4.2) this journey actually launched.
            val pinnedVersion=(StrictJson.decode(Files.readAllBytes(client.nativeRegistration)) as JObject).entries.getValue("version").string()
            val epoch=Digest.of("configuration observation; not process identity".toByteArray()).hex
            LinuxNativeRuntimeEnvironment(client.nativeOrigin,client.nativeRegistration,projectRoot,plugin,observerController,
                PinnedNativeExecutable(pinnedVersion,profile.cliDigest),observerRoot).use { observer ->
                val observed=assertNotNull(observer.observe(epoch),"Actual installed native configuration observation held; inspect $root")
                assertEquals(observed,observer.observe(epoch),"Unchanged installed native environment must have stable observation")
                assertEquals(observed,observer.observe("0".repeat(64)),"Historical epoch does not gate configuration observation")
            }
        }
        }finally{
            val control=writerControl
            if(desktopWriter&&Files.exists(control.resolve("paused.json"))&&!Files.exists(control.resolve("closed.json"))){
                Files.writeString(control.resolve("terminate"),"explicit teardown of test-owned helper\n")
                val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10)
                while(!Files.exists(control.resolve("closed.json"))&&System.nanoTime()<deadline)Thread.sleep(25)
                assertTrue(Files.exists(control.resolve("closed.json")),"Test-owned helper must be reaped on failure too")
            }
        }
        assertFalse(Files.exists(profile.root.resolve("state/opencode/service.json")),"Launcher must stop its own isolated native process")
        requestsBeforeCold=providerRequests.get()
          assertFalse(LinuxAutomaticTestClient.discover(profile))
          if(noGit||beginImport){
             if(beginImport){
                 val result=root.resolve("check-discovery-result.json")
                 val before=StrictJson.decode(Files.readAllBytes(result)) as JObject
                 val version=(before.entries.getValue("onboarding") as JObject).entries.getValue("version").string()
                 Files.move(result,root.resolve("discovery-before-restart.json"))
                 Files.write(root.resolve("check-discovery-request.json"),StrictJson.encode(obj(
                     "sessionID" to str(session),"resume" to JBoolean(true))))
                  LinuxAutomaticTestClient.start(profile).use {client->
                      assertEquals(200,request(client,"GET","/api/agent").statusCode())
                      val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(if(fullWorker)120 else 40)
                     while(!Files.exists(result)&&System.nanoTime()<deadline)Thread.sleep(100)
                     assertTrue(Files.exists(result),"Installed importer restart did not produce a retained-source observation")
                      val restored=(StrictJson.decode(Files.readAllBytes(result)) as JObject).entries
                      assertNotEquals(JBoolean(true),restored["held"],Files.readString(result))
                      assertEquals(JBoolean(true),restored.getValue("restoredImporter"))
                      if(completeImport)assertEquals(JBoolean(true),restored.getValue("plannerCanonicalKnowledgeRead"))
                       if(completeImport&&!noGit){
                           val importedTask=(restored.getValue("importedTask") as JObject).entries
                           assertEquals(str("IMPORTED"),importedTask.getValue("observation"))
                           assertEquals(JBoolean(false),importedTask.getValue("launchAuthorized"))
                           assertContentEquals(StrictJson.encode((before.entries.getValue("onboarding") as JObject).entries.getValue("importedTask")),
                               StrictJson.encode(restored.getValue("importedTask")),"Cold replay must preserve task/plan/assignment/binding/native session/workspace identities")
                       }
                     assertEquals(str(version),restored.getValue("version"),"Restart must not publish another import operation")
                      assertEquals(JBoolean(true),restored.getValue("sourceRetained"))
                      // Read-only importer restoration may finish before passive native
                      // runtime connection. Observe that independent readiness boundary.
                      while(client.connectedControllers!=setOf(controller)&&System.nanoTime()<deadline)Thread.sleep(100)
                      assertEquals(setOf(controller),client.connectedControllers)
                     val context=request(client,"GET","/api/session/$session/context")
                     assertEquals(200,context.statusCode())
                     if(!fullWorker)assertTrue(StrictJson.decode(context.body().toByteArray()).fields("data").getValue("data").list().isEmpty())
                 }
                 assertFalse(LinuxAutomaticTestClient.discover(profile))
                 if(completeImport)assertFalse(Files.exists(sourceDoc))else assertEquals(originalSource,Files.readString(sourceDoc))
                 assertEquals(unrelatedBytes,Files.readString(unrelated))
                  assertEquals(!noGit,Files.exists(projectRoot.resolve(".git")),"Import must preserve whether source Git existed")
             }
              if(fullWorker){
                  assertTrue(requestsBeforeCold>=1,"The actual local worker request must execute")
                  assertEquals(2,resumeProviderRequests.get(),"Only the explicit cold resume's read call and final response may execute")
                  assertEquals(requestsBeforeCold+2,providerRequests.get(),"Cold restore must not replay initial worker or planner prompts")
                  Files.write(root.resolve("provider-counts.json"),StrictJson.encode(obj(
                      "beforeCold" to num(requestsBeforeCold),"afterCold" to num(providerRequests.get()),
                      "explicitResumeRequests" to num(resumeProviderRequests.get()))))
              }
              return
         }
        AutomaticTestClientInstall.install(profile,Path.of(requireNotNull(System.getenv("WRITHELM_CLIENT_LAUNCHER"))).toRealPath(),
            executionDeployments=listOf(assertNotNull(executionDeployment)))
        // Explicit isolated native settings, not inferred defaults or provisioning side effects.
        Files.writeString(projectRoot.resolve("opencode.json"),"""{"compaction":{"auto":true,"background":false,"keep":{"tokens":2048},"buffer":1024},"experimental":{"background_compaction":false}}""")
        LinuxAutomaticTestClient.start(profile).use {client ->
            assertEquals(origin,client.nativeOrigin)
            assertEquals(200,request(client,"GET","/api/agent").statusCode())
            val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(40)
            while(client.connectedControllers.isEmpty()&&System.nanoTime()<deadline)Thread.sleep(100)
            assertEquals(setOf(controller),client.connectedControllers,"Launcher restart must recover the same controller")
            assertContentEquals(passiveBytes,PassiveRuntimeLayout.read(profile.root.resolve("private/controllers/controller-$controller"))!!.bytes,
                "Restart must reuse original passive deployment bytes")
            val bootstrap=profile.root.resolve("private/controllers/controller-$controller/bootstrap")
            val deployment=assertNotNull(executionDeployment).fields("profileRecordJSON","executionJSON","contextPolicyJSON")
            for((kind,field)in listOf("execution-profile" to "executionJSON","native-context-policy" to "contextPolicyJSON")){
                assertEquals(deployment.getValue(field).string(),protectedRuntimeBytes(bootstrap,
                    bootstrap.resolve("$kind-${Digest.of(executionKey.toByteArray()).hex}.json"),262144).toString(Charsets.UTF_8))
            }
            val probe="""
                import fs from 'node:fs';
                import {OpenCode} from '@opencode/client';
                import {LinuxNativeCustody} from './build/src/native-runtime-custody.js';
                import {NativeContextPolicy} from './build/src/native-context-policy.js';
                import {provisionHarnessExecutionDeployment} from './build/src/primary-bootstrap.js';
                const c=JSON.parse(fs.readFileSync(0,'utf8')),r=JSON.parse(fs.readFileSync(c.registration,'utf8'));
                const native=OpenCode.make({baseUrl:c.origin,headers:{Authorization:'Basic '+Buffer.from('opencode:'+r.password).toString('base64')}});
                const custody=new LinuxNativeCustody(c.bootstrap,[c.workRoot]);await custody.initialize();
                await new NativeContextPolicy(native,custody).check(c.sessionID,c.workRoot,c.profileRecordJSON);
                await native.session.switchModel({sessionID:c.sessionID,model:{providerID:'no-provider',id:'no-call'}});
                const inherited=JSON.parse(c.profileRecordJSON);inherited.payload.effort='native-default';
                await provisionHarnessExecutionDeployment({root:c.harnessRoot,projectId:c.projectId,forbiddenAreas:[c.workRoot],
                  sessionID:c.sessionID,workRoot:c.workRoot,profileRecordJSON:JSON.stringify(inherited)},native);
                const inheritedCustody=new LinuxNativeCustody(c.harnessRoot+'/bootstrap',[c.workRoot]);await inheritedCustody.initialize();
                const rows=await inheritedCustody.scan('execution-profile');
                if(rows.length!==1)throw Error('Missing inherited deployment');
                const inheritedDeployment=JSON.parse(rows[0].raw);
                if(inheritedDeployment.effortOptionKey!==null||Object.keys(inheritedDeployment.nativeOptions).join()!=='maxTokens')
                  throw Error('Native default must not inject an effort override');
                console.log('REAL_NATIVE_CONTEXT_PREFLIGHT_PASS');
                console.log('REAL_NATIVE_HARNESS_PROFILE_PASS');
            """.trimIndent()
            val process=ProcessBuilder(node.toString(),"--input-type=module","-e",probe).directory(plugin.toFile()).redirectErrorStream(true).start()
            process.outputStream.use {it.write(StrictJson.encode(obj("registration" to str(client.nativeRegistration.toString()),
                "origin" to str(client.nativeOrigin),"bootstrap" to str(bootstrap.toString()),"workRoot" to str(projectRoot.toString()),
                "sessionID" to str(session),"profileRecordJSON" to deployment.getValue("profileRecordJSON"),
                "projectId" to (StrictJson.decode(deployment.getValue("profileRecordJSON").string().toByteArray()) as JObject)
                    .entries.getValue("key").let {(it as JObject).entries.getValue("projectId")},
                "harnessRoot" to str(root.resolve("harness-profile-probe").toString()))))}
            assertTrue(process.waitFor(30,TimeUnit.SECONDS))
            val output=process.inputStream.bufferedReader().readText()
            assertEquals(0,process.exitValue(),output);assertTrue(output.contains("REAL_NATIVE_CONTEXT_PREFLIGHT_PASS"),output)
            assertTrue(output.contains("REAL_NATIVE_HARNESS_PROFILE_PASS"),output)
            assertContentEquals(checkBytes,protectedRuntimeBytes(bootstrap,bootstrap.resolve("project-check-template-${Digest.of("current".toByteArray()).hex}.json"),1024*1024),
                "Restart must reuse the enrolled approved project-check policy")
            val context=request(client,"GET","/api/session/$session/context")
            assertEquals(200,context.statusCode())
            val messages=StrictJson.decode(context.body().toByteArray()).fields("data").getValue("data").list()
            assertEquals(listOf("model-switched"),messages.map {(it as JObject).entries.getValue("type").string()},
                "Model selection control only: no user/assistant/compaction inference messages")
        }
        val instanceDescriptor=Files.list(profile.root.resolve("private/instance")).use {paths ->
            paths.filter {it.fileName.toString().endsWith(".command")}.findFirst().orElseThrow()
        }
        val originalInstance=Files.readAllBytes(instanceDescriptor)
        val lifecycle=profile.root.resolve("lifecycle");LinuxConnectedCustody(lifecycle)
        fun heldLauncher(argument:String):Int {
            val builder=ProcessBuilder(installed.toString(),argument).redirectErrorStream(true)
                .redirectOutput(ProcessBuilder.Redirect.appendTo(root.resolve("lifecycle-refusal.log").toFile()))
            builder.environment().clear();builder.environment().putAll(mapOf("PATH" to "/usr/bin:/bin","LANG" to "C.UTF-8","HOME" to profile.root.resolve("home").toString()))
            val child=builder.start();assertTrue(child.waitFor(35,TimeUnit.SECONDS));return child.exitValue()
        }
        for(name in listOf("service-owner.json","service-ready.json")){
            val unknown=lifecycle.resolve(name);val original="Explicit test-owned unknown lifecycle marker".toByteArray()
            Files.write(unknown,original,StandardOpenOption.CREATE_NEW)
            Files.setPosixFilePermissions(unknown,java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"))
            assertEquals(2,heldLauncher(projectRoot.toString()),"Unknown lifecycle ownership must refuse before launching a UI/native service")
            assertEquals(2,heldLauncher("--stop-service"),"Unknown lifecycle ownership cannot authorize process termination")
            assertEquals(2,heldLauncher("--audit-store"),"Offline audit cannot bypass retained management ownership")
            assertContentEquals(original,Files.readAllBytes(unknown))
            assertFalse(Files.exists(profile.root.resolve("state/opencode/service.json")))
            Files.move(unknown,root.resolve("preserved-$name")) // preserve only this exact test-created marker
        }
        for(name in listOf("automatic-ui-client.py","parallel-ui-client.py")){
            val target=root.resolve(name)
            javaClass.getResourceAsStream("/h1/$name").use {input ->Files.copy(checkNotNull(input),target)}
            Files.setPosixFilePermissions(target,java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"))
        }
        val acceptance=ProcessBuilder("/usr/bin/python3",root.resolve("parallel-ui-client.py").toString(),root.toString())
            .redirectErrorStream(true).redirectOutput(root.resolve("parallel-ui-driver.log").toFile()).start()
        assertTrue(acceptance.waitFor(100,TimeUnit.SECONDS),"Installed parallel UI acceptance timed out; inspect $root")
        assertEquals(0,acceptance.exitValue(),"Installed same-folder/first-view-exit acceptance held; inspect $root")
        assertFalse(Files.exists(profile.root.resolve("state/opencode/service.json")))
        assertFalse(Files.exists(profile.root.resolve("lifecycle/service-owner.json")))
        assertFalse(Files.exists(profile.root.resolve("lifecycle/service-ready.json")))
        assertContentEquals(originalInstance,Files.readAllBytes(instanceDescriptor),"Normal background lifetime must reuse original store/owner identities")
        val stateRef=profile.root.resolve("private/instance/store/data.git/refs/heads/state")
        val beforeAudit=Files.readAllBytes(stateRef)
        assertEquals(0,heldLauncher("--audit-store"),"Explicit offline audit must be usable after normal stop")
        assertContentEquals(beforeAudit,Files.readAllBytes(stateRef),"Audit must not publish a canonical command")
        // Controlled legacy STARTING failure, not a killed process or inferred dead PID.
        val descriptor=Files.list(profile.root.resolve("installation")).use {paths->
            paths.filter {p->p.fileName.toString().endsWith(".command")}.filter {p->
                val v=StrictJson.decode(Files.readAllBytes(p)) as JObject
                v.entries["root"]==str(profile.root.toString()) && v.entries.containsKey("plugin")
            }.findFirst().orElseThrow()
        }
        val owner=lifecycle.resolve("service-owner.json")
        val legacy=com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1",0),4)
        val generation=java.util.UUID.randomUUID().toString()
        val capability=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(
            ByteArray(32).also {java.security.SecureRandom().nextBytes(it)})
        val originalOwner=StrictJson.encode(obj("formatVersion" to num(2),
            "origin" to str("http://127.0.0.1:${legacy.address.port}"),"capability" to str(capability),
            "generation" to str(generation),"profile" to str(descriptor.toRealPath().toString())))
        Files.write(owner,originalOwner,StandardOpenOption.CREATE_NEW)
        Files.setPosixFilePermissions(owner,java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"))
        legacy.createContext("/control/"){e->e.use {it.sendResponseHeaders(503,-1)}}
        legacy.start()
        val bootstrapModule=pluginSources.resolve("primary-bootstrap.js")
        val originalModule=Files.readAllBytes(bootstrapModule)
        try {
            assertEquals(2,heldLauncher("--recover-service"),"A live original control resource cannot be taken over")
            assertContentEquals(originalOwner,Files.readAllBytes(owner))
            assertFalse(Files.exists(profile.root.resolve("state/opencode/service.json")))
            legacy.stop(0) // Positive close of this test's original logical control resource.
            Files.writeString(bootstrapModule,"throw new Error('Controlled offline bootstrap refusal'); export default {};\n")
            assertEquals(0,heldLauncher("--recover-service"))
            fun awaitPhase(expected:String){
                val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(100)
                while(System.nanoTime()<deadline){
                    val state=try{StrictJson.decode(Files.readAllBytes(lifecycle.resolve("service-status.json"))) as JObject}
                        catch(_:java.nio.file.NoSuchFileException){null}
                    if(state?.entries?.get("phase")==str(expected) &&
                        (expected!="READY" || Files.exists(lifecycle.resolve("service-ready.json"))))return
                    Thread.sleep(50)
                }
                fail("Managed lifecycle did not reach $expected; inspect retained private status in $root")
            }
            awaitPhase("FAILED")
            val failedState=StrictJson.decode(Files.readAllBytes(lifecycle.resolve("service-status.json"))) as JObject
            assertEquals(str("BOOTSTRAP_REFUSED"),failedState.entries.getValue("problem"))
            assertEquals(str("bootstrap-preparation"),failedState.entries.getValue("stage"))
            assertEquals(0,heldLauncher("--service-status"),"Application failure must not kill management")
            assertContentEquals(originalOwner,Files.readAllBytes(owner),"Recovery preserves the exact logical generation")
            assertFalse(Files.exists(lifecycle.resolve("service-ready.json")))
            Files.write(bootstrapModule,originalModule)
            assertEquals(0,heldLauncher("--retry-service"))
            awaitPhase("READY")
            assertContentEquals(originalOwner,Files.readAllBytes(lifecycle.resolve("service-ready.json")))
            assertTrue(Files.exists(profile.root.resolve("state/opencode/service.json")))
            assertEquals(2,heldLauncher("--audit-store"),"Do not audit through a second active instance")
            assertEquals(0,heldLauncher("--stop-service"))
            assertFalse(Files.exists(owner))
            assertContentEquals(originalOwner,Files.readAllBytes(lifecycle.resolve("closed-$generation.json")))
            assertContentEquals(originalInstance,Files.readAllBytes(instanceDescriptor))
        }finally{
            legacy.stop(0)
            Files.write(bootstrapModule,originalModule)
            if(Files.exists(owner))heldLauncher("--stop-service")
        }

        }finally{provider?.stop(0)}
    }
    @Test @Timeout(240) fun automaticClientActivatesTwoProjectsWithoutAnyModelRequest() = automaticClientJourney(false)
    @Test @Timeout(300) fun automaticClientRestartsExistingGitProjectWithoutDuplicateEnrollment() = automaticClientJourney(true)
    @Test @Timeout(300) fun automaticControllerNoTaskContinuationPreservesProgressAcrossColdRestartWithoutPromptReplay() =
        automaticClientJourney(true,true)
    private fun automaticClientJourney(restart:Boolean,controllerContinuation:Boolean=false) {
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_TEST_ROOT"))),"automatic-client-")
        val executable=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_CLI")))
        val adapterBuild=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_ADAPTER")))
        val privateRoot=root.resolve("private");LinuxConnectedCustody(privateRoot)
        fun directory(name:String)=Files.createDirectories(root.resolve(name),java.nio.file.attribute.PosixFilePermissions.asFileAttribute(java.nio.file.attribute.PosixFilePermissions.fromString("rwx------")))
        val home=directory("home");val config=directory("config/opencode");directory("data");directory("state");directory("cache");directory("runtime")
        val plugin=directory("plugin");Files.createDirectory(plugin.resolve("src"))
        copyAdapterSources(adapterBuild.resolve("src"),plugin.resolve("src"))
        Files.createSymbolicLink(plugin.resolve("node_modules"),adapterBuild.parent.resolve("node_modules"))
        Files.writeString(plugin.resolve("package.json"),"""{"name":"writhelm-automatic-native-test","type":"module","exports":{".":"./src/primary-server.js"}}""")
        val policyFile=config.resolve("opencode.json")
        fun port()=ServerSocket(0,1,InetAddress.getByName("127.0.0.1")).use {it.localPort}
        val nativeOrigin="http://127.0.0.1:${port()}";val serviceOrigin="http://127.0.0.1:${port()}"
        val providerRequests=java.util.concurrent.atomic.AtomicInteger()
        val primaryProviderRequests=java.util.concurrent.atomic.AtomicInteger()
        val extractionProviderRequests=java.util.concurrent.atomic.AtomicInteger()
        val provider=if(controllerContinuation)com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1",0),8).also { fixture ->
            fixture.createContext("/v1") { exchange ->
                val number=providerRequests.incrementAndGet()
                try {
                    check(number<=2){"Unexpected extra fixture provider request"}
                    val input=(StrictJson.decode(exchange.requestBody.readNBytes(1024*1024)) as JObject).entries
                    val user=(input.getValue("messages") as JArray).values.map { (it as JObject).entries }.last {it.getValue("role").string()=="user"}
                    val text=when(val value=user.getValue("content")){
                        is JString ->value.string()
                        is JArray ->value.values.map { (it as JObject).entries }.single {it.getValue("type").string()=="text"}.getValue("text").string()
                        else ->error("Unexpected native fixture content")
                    }
                    val source=runCatching { (StrictJson.decode(text.toByteArray()) as JObject).entries }.getOrNull()
                    val content=if(source?.containsKey("sourceLocatorId")!=true){
                        primaryProviderRequests.incrementAndGet()
                        "Reported completed: inspected fixture note. Remaining: prepare the next owner answer. No task or effect was created."
                    }
                    else {
                        extractionProviderRequests.incrementAndGet()
                        val ids=(source.getValue("nativeMessages") as JArray).values.map { (it as JObject).entries.getValue("messageId") }
                        fun entry(status:String,text:String)=obj("status" to str(status),"text" to str(text),
                            "sourceMessageIds" to JArray(ids),"obligationIds" to JArray(emptyList()),
                            "uncertainty" to str("Local deterministic fixture; no independent verification or approval"),"exactFragments" to JArray(emptyList()))
                        StrictJson.encode(obj("formatVersion" to num(2),"entries" to JArray(listOf(
                            entry("reported","Inspected fixture note; result is reported, not independently verified"),
                            entry("proposed","Prepare the next owner answer; no task was created"))),
                            "gaps" to JArray(emptyList()),"pending" to JArray(emptyList()),
                            "completedWork" to JArray(listOf(num(0))),"remainingWork" to JArray(listOf(num(1))))).decodeToString()
                    }
                    fun chunk(delta:JsonValue,finish:JsonValue)=StrictJson.encode(obj("id" to str("chatcmpl_controller_fixture"),
                        "object" to str("chat.completion.chunk"),"created" to num(0),"model" to str("no-call"),
                        "choices" to JArray(listOf(obj("index" to num(0),"delta" to delta,"finish_reason" to finish))))).decodeToString()
                    val body="data: "+chunk(obj("role" to str("assistant"),"content" to str(content)),JNull)+"\n\n"+
                        "data: "+chunk(obj(),str("stop"))+"\n\ndata: [DONE]\n\n"
                    exchange.responseHeaders.set("Content-Type","text/event-stream")
                    exchange.sendResponseHeaders(200,body.toByteArray().size.toLong());exchange.responseBody.use {it.write(body.toByteArray())}
                }catch(_:Exception){exchange.close()}
            };fixture.start()
        }else null
        val fixtureOrigin=provider?.let {"http://127.0.0.1:${it.address.port}/v1"}
        if(controllerContinuation){
            Files.writeString(plugin.resolve("package.json"),"""{"name":"writhelm-automatic-controller-fixture","type":"module","exports":{".":"./src/controller-probe.js"}}""")
            Files.writeString(plugin.resolve("src/controller-probe.js"),"""
                import fs from 'node:fs/promises';
                import {Model,Provider} from '@opencode/plugin';
                import {Effect} from 'effect';
                import {promisePrimaryServer,nativePrimaryPlugin} from './primary-server.js';
                import contextServer,{registerAutomaticControllerContext} from './context-server.js';
                import {nativeRuntimeForSession} from './native-runtime.js';
                import {NativeControllerRestoration} from './native-controller-restoration.js';
                const root=${StrictJson.encode(str(root.toString())).decodeToString()};
                const primary={id:promisePrimaryServer.id,async setup(ctx){
                  const providerID=Provider.ID.make('controller-fixture'),id=Model.ID.make('no-call');
                  await ctx.provider.transform(editor=>editor.add({info:{...Provider.Info.empty(providerID),activation:'enabled',
                    package:'@opencode/ai/providers/openai-compatible',settings:{baseURL:${StrictJson.encode(str(requireNotNull(fixtureOrigin))).decodeToString()}}},
                    models:[{...Model.Info.default(providerID,id),limit:{context:131072,output:1024}}]}));
                  await ctx.model.transform(editor=>editor.default.set(providerID,id));
                  const close=await promisePrimaryServer.setup(ctx);
                  await ctx.session.hook('prompt',async e=>fs.appendFile(root+'/controller-prompts','1',{mode:0o600}));
                  await ctx.session.hook('context',async e=>{
                    for(const part of e.system){
                      if(part.type!=='text'||!part.text.includes('restored-controller-residual-not-norms'))continue;
                      const value=JSON.parse(part.text);
                      if(value.kind!=='restored-controller-residual-not-norms')continue;
                      if(value.progress.completedWork.length!==1||value.progress.remainingWork.length!==1||
                        !value.entries.some(e=>e.status==='reported')||!value.entries.some(e=>e.status==='proposed'))
                        throw Error('Automatic source context lost progress or changed knowledge status');
                      try{await fs.writeFile(root+'/controller-rendered-context.json',JSON.stringify(value),{mode:0o600,flag:'wx'})}
                      catch(error){if(error.code!=='EEXIST')throw error}
                    }
                  });
                  await ctx.tool.hook('execute.before',async()=>{await fs.appendFile(root+'/controller-effects','1',{mode:0o600});throw Error('No-task fixture forbids effects')});
                  await ctx.session.hook('model.request',async e=>{
                    let cold=false;try{const phase=JSON.parse(await fs.readFile(root+'/controller-probe-phase.json','utf8'));cold=phase.phase==='cold'}catch{}
                    if(cold){await fs.appendFile(root+'/controller-cold-model-attempts','1',{mode:0o600});throw Error('Cold restore must not wake a model')}
                    if(e.kind!=='primary')return;
                    await fs.appendFile(root+'/controller-primary-attempts','1',{mode:0o600});
                    if((await fs.readFile(root+'/controller-primary-attempts','utf8')).length>1)throw Error('Deterministic cut after compaction; no repeated provider dispatch');
                  });
                  let busy=false,last;
                  const timer=setInterval(async()=>{if(busy)return;busy=true;
                    try{
                      const q=JSON.parse(await fs.readFile(root+'/controller-probe-phase.json','utf8'));
                      if(q.phase===last)return;
                      const found=nativeRuntimeForSession(q.sessionID);if(!found)return;
                      const raw=await found.runtime.deployment.read('controller-context','current');if(!raw)return;
                      const profile=JSON.parse(raw).profileKeyJSON;
                      const frame=await found.runtime.registry.controllerContext(q.sessionID,profile);
                      if(frame.previousReferenceJSON===null)return;
                      const recovered=await new NativeControllerRestoration(found.runtime.registry,found.runtime.sources,profile)
                        .recover(q.sessionID,AbortSignal.timeout(30000));
                      const residual=JSON.parse(recovered.residual);
                      if(!recovered.residual.includes('Inspected fixture note')||!recovered.residual.includes('Prepare the next owner answer')||
                        residual.progress.completedWork.length!==1||residual.progress.remainingWork.length!==1||
                        'originalFrontier' in residual||residual.currentPlans.length)throw Error('No-task restoration lost progress or invented task-bound state');
                      const record=JSON.stringify({reference:recovered.reference,residual:recovered.residual,packet:recovered.packet});
                      try{await fs.writeFile(root+'/controller-restored-'+q.phase+'.json',record,{mode:0o600,flag:'wx'})}
                      catch(e){
                        if(e.code!=='EEXIST')throw e;
                        // A service restart re-incarnates this probe with forgotten phase memory while
                        // the restoration record for the still-current phase survives on disk from the
                        // previous incarnation. Accept the surviving record only when it satisfies the
                        // same restoration contract verified above; anything else keeps failing closed.
                        const prior=JSON.parse(await fs.readFile(root+'/controller-restored-'+q.phase+'.json','utf8'));
                        const priorResidual=JSON.parse(prior.residual);
                        if(typeof prior.reference!=='object'||prior.reference===null||typeof prior.packet!=='string'||
                          !prior.residual.includes('Inspected fixture note')||!prior.residual.includes('Prepare the next owner answer')||
                          priorResidual.progress?.completedWork?.length!==1||priorResidual.progress?.remainingWork?.length!==1||
                          'originalFrontier' in priorResidual||priorResidual.currentPlans?.length)throw e;
                      }
                      last=q.phase;
                    }catch(e){if(e.code!=='ENOENT')await fs.writeFile(root+'/controller-probe-failure.json',JSON.stringify({error:String(e.stack??e)}),{mode:0o600})}
                    finally{busy=false}
                  },100);timer.unref();
                  return async()=>{clearInterval(timer);await close?.()};
                }};
                export default nativePrimaryPlugin(primary,ctx=>contextServer.effect(ctx),
                  ctx=>registerAutomaticControllerContext(ctx,${StrictJson.encode(str(privateRoot.toString())).decodeToString()}).pipe(Effect.orDie));
            """.trimIndent())
        }
        val registration=root.resolve("state/opencode/service.json")
        val environment=mapOf("HOME" to home.toString(),"PATH" to "/usr/bin:/bin","LANG" to "C.UTF-8",
            "XDG_CONFIG_HOME" to root.resolve("config").toString(),"XDG_DATA_HOME" to root.resolve("data").toString(),
            "XDG_STATE_HOME" to root.resolve("state").toString(),"XDG_CACHE_HOME" to root.resolve("cache").toString(),
            "XDG_RUNTIME_DIR" to root.resolve("runtime").toString(),"OPENCODE_DESKTOP_TEST_ROOT" to root.toString(),
            "OPENCODE_DB" to root.resolve("data/opencode/test.db").toString(),"WRITHELM_PRIMARY_ROOT" to privateRoot.toString(),"OPENCODE_LOG_LEVEL" to "DEBUG")
        fun cli(vararg args:String):Int {
            val process=ProcessBuilder(executable.toString(),*args).directory(home.toFile()).redirectOutput(ProcessBuilder.Redirect.appendTo(root.resolve("cli.log").toFile()))
                .redirectError(ProcessBuilder.Redirect.appendTo(root.resolve("cli.log").toFile()))
            process.environment().clear();process.environment().putAll(environment)
            val child=process.start();assertTrue(child.waitFor(35,TimeUnit.SECONDS));return child.exitValue()
        }
        val firstProject=directory("first-project");val secondProject=directory("second-project")
        val facts=SharedH1ControllerFacts()
        fun options()=facts.options()
        var instance=LinuxTestClientInstance.open(privateRoot.resolve("instance"),options())
        val ownedStoreId=instance.storeId;val ownedAnchorProject=instance.anchorProjectId
        try {
        val provision=obj("root" to str(privateRoot.toString()),"forbiddenAreas" to JArray(listOf(str(firstProject.toString()),str(secondProject.toString()))),
            "storeId" to uuid(ownedStoreId),"serviceOrigin" to str(serviceOrigin),"nativeOrigin" to str(nativeOrigin),
            "nativeRegistrationFile" to str(registration.toString()),"clientPolicyFile" to str(policyFile.toString()),"plugin" to str(plugin.toString()),
            "schemas" to JObject(PackagedClientContracts.load().mapValues {str(it.value)}))
        fun provisionClient(){
            val code="const {readFileSync}=await import('node:fs');const {provisionAutomaticPrimary}=await import(process.argv[1]);await provisionAutomaticPrimary(JSON.parse(readFileSync(0,'utf8')))"
            val builder=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),"--input-type=module","-e",code,plugin.resolve("src/primary-bootstrap.js").toUri().toString())
                .redirectOutput(root.resolve("provision.log").toFile()).redirectError(ProcessBuilder.Redirect.appendTo(root.resolve("provision.log").toFile()))
            builder.environment().clear();builder.environment().putAll(environment)
            val child=builder.start();child.outputStream.use {it.write(StrictJson.encode(provision))}
            assertTrue(child.waitFor(35,TimeUnit.SECONDS));assertEquals(0,child.exitValue(),"Trusted automatic provisioning failed; inspect private test log")
        }
        provisionClient()
        val bootstrapFile=privateRoot.resolve("bootstrap/automatic-bootstrap-${Digest.of("current".toByteArray()).hex}.json")
        val originalBootstrap=Files.readAllBytes(bootstrapFile)
        val proof=Base64.getUrlDecoder().decode((StrictJson.decode(originalBootstrap) as JObject).entries.getValue("enrollmentProof").string())
        Files.writeString(firstProject.resolve("owner.txt"),"preserve owner bytes\n")
        fun git(vararg args:String):String {
            val builder=ProcessBuilder("/usr/bin/git","-c","core.hooksPath=/dev/null","-C",firstProject.toString(),*args)
                .redirectError(root.resolve("git.stderr").toFile())
            builder.environment().clear();builder.environment().putAll(environment+mapOf("GIT_CONFIG_GLOBAL" to "/dev/null","GIT_CONFIG_NOSYSTEM" to "1"))
            val child=builder.start();val output=child.inputStream.readNBytes(8192)
            assertTrue(child.waitFor(20,TimeUnit.SECONDS));assertEquals(0,child.exitValue(),"Isolated project Git preparation failed")
            return output.decodeToString().trim()
        }
        if(restart){
            git("init","-b","main");git("add","owner.txt")
            git("-c","user.name=Owner fixture","-c","user.email=owner@example.invalid","commit","--no-gpg-sign","-m","Existing owner project")
            Files.writeString(firstProject.resolve("staged.txt"),"staged owner bytes\n");git("add","staged.txt")
            Files.writeString(firstProject.resolve("owner.txt"),"preserve owner bytes\n")
        }
        val originalHead=if(restart)git("rev-parse","HEAD") else null
        val originalIndex=if(restart)Files.readAllBytes(firstProject.resolve(".git/index")) else null
        var app=instance.app
            val nativeSessions:(String)->LinuxTestClientEnrollment.ObservedTestClientSession={ session ->
                val selected=StrictJson.decode(Files.readAllBytes(registration)) as JObject
                assertEquals(nativeOrigin,selected.entries.getValue("url").string())
                val authorization="Basic "+Base64.getEncoder().encodeToString(("opencode:"+selected.entries.getValue("password").string()).toByteArray())
                TestClientNativeSessions(nativeOrigin,authorization).observe(session)
            }
            val git=Path.of("/usr/bin/git")
            var broker=LinuxTestClientEnrollment(app,privateRoot.resolve("enrollment"),ownedStoreId,ownedAnchorProject,instance.ownerToken,
                LinuxTestClientRepository(git,Digest.of(Files.readAllBytes(git))),nativeSessions)
            var router=NativeRuntimeEndpointRouter();var manager=SharedH1ControllerRuntime(app,router,privateRoot.resolve("controllers"),facts)
            var endpoint=TestClientEnrollmentEndpoint(broker,proof,manager::configure)
            var http=HttpAdapter(WrithelmService(app),HttpProfile(serviceOrigin),enrollmentEndpoint=endpoint,nativeEndpoints=router)
            var server=embeddedServer(CIO,host="127.0.0.1",port=java.net.URI(serviceOrigin).port){http.install(this)}.start(wait=false)
            try {
                assertEquals(0,cli("service","set","port",java.net.URI(nativeOrigin).port.toString()))
                assertEquals(0,cli("service","start"))
                assertTrue(Files.isRegularFile(registration),"Isolated native service registration missing; inspect private test log")
                val selected=StrictJson.decode(Files.readAllBytes(registration)) as JObject
                var authorization="Basic "+Base64.getEncoder().encodeToString(("opencode:"+selected.entries.getValue("password").string()).toByteArray())
                val client=java.net.http.HttpClient.newHttpClient()
                fun request(method:String,path:String,body:JsonValue?=null,location:Path?=null):java.net.http.HttpResponse<String> {
                    val builder=java.net.http.HttpRequest.newBuilder(java.net.URI(nativeOrigin+path)).header("Authorization",authorization)
                        .timeout(java.time.Duration.ofSeconds(30))
                    if(body!=null)builder.header("Content-Type","application/json")
                    if(location!=null)builder.header("x-opencode-directory",java.net.URLEncoder.encode(location.toString(),Charsets.UTF_8).replace("+","%20"))
                    return client.send(builder.method(method,if(body==null)java.net.http.HttpRequest.BodyPublishers.noBody()
                        else java.net.http.HttpRequest.BodyPublishers.ofByteArray(StrictJson.encode(body))).build(),java.net.http.HttpResponse.BodyHandlers.ofString())
                }
                // Linux-only operational evidence: the advertised loopback URL alone is not proof
                // that the real native process did not also bind the selected port on a wildcard.
                val serverInfo=request("GET","/api/info")
                assertEquals(200,serverInfo.statusCode())
                val pid=(StrictJson.decode(serverInfo.body().toByteArray()) as JObject).entries.getValue("pid").long()
                val descriptors=Path.of("/proc/$pid/fd")
                val sockets=Files.list(descriptors).use { paths ->paths.map { Files.readSymbolicLink(it).toString() }
                    .filter {it.startsWith("socket:[")}.map {it.removePrefix("socket:[").removeSuffix("]")}.toList().toSet() }
                val portHex=java.net.URI(nativeOrigin).port.toString(16).uppercase().padStart(4,'0')
                val listeners=listOf("tcp","tcp6").flatMap { protocol ->
                    Files.readAllLines(Path.of("/proc/$pid/net/$protocol")).drop(1).map {it.trim().split(Regex("\\s+"))}
                        .filter {it[3]=="0A" && it[9] in sockets && it[1].substringAfter(':')==portHex}.map {it[1]}
                }
                assertEquals(listOf("0100007F:$portHex"),listeners,"Native listener must bind only IPv4 loopback, not wildcard/external interfaces")
                // Goodwill (H1-PLANNER-REGISTRATION-001 A4, owner decision 3): automatic client
                // chats are born ORDINARY — plain client-side create, no pre-start deny set. The
                // activation gate is gone; enrollment is registration-bound through the in-test
                // broker and never conditions on (or mutates) the chat's own rights.
                val sessions=listOf(firstProject,secondProject).map { folder ->
                    assertEquals(200,request("GET","/api/agent",location=folder).statusCode(),"Native location/plugin activation failed")
                    val response=request("POST","/api/session",obj("location" to obj("directory" to str(folder.toString()))),folder)
                    assertEquals(200,response.statusCode(),"Native session creation failed; inspect private test log")
                    (StrictJson.decode(response.body().toByteArray()).fields("data").getValue("data") as JObject).entries.getValue("id").string()
                }
                val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(40)
                while(facts.connectedControllers().size<2 && System.nanoTime()<deadline)Thread.sleep(100)
                sessions.forEach { session ->
                    val enrolled=broker.session(session)
                    app.coordinationCapture(enrolled.token,enrolled.projectId)
                }
                assertEquals(2,facts.connectedControllers().size,"Automatic native session activation did not complete; inspect private test logs at $root")
                val thirdResponse=request("POST","/api/session",obj("location" to obj("directory" to str(firstProject.toString()))),firstProject)
                assertEquals(200,thirdResponse.statusCode())
                val third=(StrictJson.decode(thirdResponse.body().toByteArray()).fields("data").getValue("data") as JObject).entries.getValue("id").string()
                val thirdDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(40)
                while(facts.connectedControllers().size<3 && System.nanoTime()<thirdDeadline)Thread.sleep(100)
                assertEquals(3,facts.connectedControllers().size,"Second session in the first project must activate independently; inspect $root")
                val allSessions=sessions+third
                val bindings=allSessions.map(broker::session)
                assertNotEquals(bindings[0].projectId,bindings[1].projectId);assertNotEquals(bindings[0].controllerId,bindings[1].controllerId)
                assertEquals(bindings[0].projectId,bindings[2].projectId)
                assertEquals(3,bindings.map {it.controllerId}.toSet().size)
                assertEquals(3,bindings.map {it.credentialId}.toSet().size)
                bindings.forEach {assertTrue(it.controllerId in facts.connectedControllers())}
                var warmController:JObject?=null
                fun awaitControllerProbe(phase:String):JObject {
                    val until=System.nanoTime()+TimeUnit.SECONDS.toNanos(45)
                    val file=root.resolve("controller-restored-$phase.json")
                    while(System.nanoTime()<until){
                        assertFalse(Files.exists(root.resolve("controller-probe-failure.json")),"Controller restore failed; inspect $root")
                        if(Files.exists(file))return StrictJson.decode(Files.readAllBytes(file)) as JObject
                        Thread.sleep(100)
                    }
                    error("Controller continuation probe timed out; inspect $root")
                }
                if(controllerContinuation){
                    val binding=bindings.first();val profileKey=WorkKey.Profile(binding.projectId,id(59701),0)
                    val workCodec=WorkCodec()
                    val profile=WProfile("controller-no-task-fixture",emptyList(),WorkModelReference("controller-fixture","no-call",null),
                        "fixture","native-default",131072,1024,512,1024,"native-fixture","fixture","E-COOP-1",emptyList(),"linux","unqualified")
                    val created=app.execute(binding.token,workCodec.encodeCommand(WorkCommand(id(59702),binding.projectId,
                        CCreateProfileOperation(CCreateProfile(profileKey,profile,emptyList())))))
                    assertIs<dev.writhelm.core.store.LogicalOutcome.Success>(assertIs<dev.writhelm.core.store.CommandResult.Settled>(created).receipt.outcome)
                    val record=app.coordinationCapture(binding.token,binding.projectId).work.record(WorkFamily.PROFILES,profileKey)
                    val config=obj("root" to str(root.toString()),"privateRoot" to str(privateRoot.toString()),"sourceRoot" to str(firstProject.toString()),
                        "sessionID" to str(sessions.first()),"controllerId" to uuid(binding.controllerId),"projectId" to uuid(binding.projectId),
                        "profileRecordJSON" to str(workCodec.encodeRecord(record,true).decodeToString()),"fixtureOrigin" to str(requireNotNull(fixtureOrigin)))
                    val code="""
                        import fs from 'node:fs/promises';
                        import {OpenCode} from '@opencode/client';
                        import {provisionExecutionDeployment} from './src/primary-bootstrap.js';
                        import {LinuxNativeCustody} from './src/native-runtime-custody.js';
                        let input='';for await(const chunk of process.stdin)input+=chunk;
                        const c=JSON.parse(input),profileKeyJSON=JSON.stringify(JSON.parse(c.profileRecordJSON).key);
                        const entries=await fs.readdir(c.privateRoot+'/bootstrap');
                        let locator;
                        for(const file of entries.filter(f=>f.startsWith('automatic-worker-runtime-'))){
                          const value=JSON.parse(await fs.readFile(c.privateRoot+'/bootstrap/'+file,'utf8'));
                          if(value.controllerId===c.controllerId)locator=value;
                        }
                        if(!locator||locator.controllerSessionID!==c.sessionID||locator.sourceRoot!==c.sourceRoot)throw Error('Wrong exact controller locator');
                        await provisionExecutionDeployment({root:locator.root,projectId:c.projectId,forbiddenAreas:[c.sourceRoot],
                          profileRecordJSON:c.profileRecordJSON,
                          executionJSON:JSON.stringify({formatVersion:1,profileKeyJSON,model:{providerID:'controller-fixture',id:'no-call'},
                            baseURL:c.fixtureOrigin,routeID:'fixture',effortOptionKey:null,nativeOptions:{maxTokens:1024}}),
                          contextPolicyJSON:JSON.stringify({formatVersion:1,profileKeyJSON,policyId:'native-fixture',nativeProfileId:'controller-no-task-fixture',
                            auto:true,background:false,keepTokens:2048,bufferTokens:1024})});
                        const custody=new LinuxNativeCustody(locator.root+'/bootstrap',[c.sourceRoot]);await custody.initialize();
                        await custody.retain('controller-context','current',JSON.stringify({formatVersion:2,profileKeyJSON,governingTaskJSON:null}));
                        const registered=JSON.parse(await fs.readFile(c.root+'/state/opencode/service.json','utf8'));
                        const client=OpenCode.make({baseUrl:registered.url,headers:{Authorization:'Basic '+Buffer.from('opencode:'+registered.password).toString('base64'),
                          'x-opencode-directory':c.sourceRoot}});
                        await fs.writeFile(c.root+'/controller-probe-phase.json',JSON.stringify({phase:'warm',sessionID:c.sessionID}),{mode:0o600,flag:'wx'});
                        await client.session.prompt({sessionID:c.sessionID,id:'msg_controller_fixture_original',
                          text:'Reported completed: inspected fixture note. Remaining: prepare the next owner answer. This is chat work without a task. Do not execute tools or invent verification/approval.'});
                        await client.session.wait({sessionID:c.sessionID});
                        await client.session.compact({sessionID:c.sessionID,delivery:'queue'});
                        await client.session.wait({sessionID:c.sessionID});
                        const messages=await client.session.context({sessionID:c.sessionID});
                        if(!messages.some(m=>m.type==='compaction'&&m.metadata?.writhelm?.controllerContinuation))
                          throw Error('Native controller compaction replacement was not installed');
                    """.trimIndent()
                    val script=plugin.resolve("controller-driver.mjs");Files.writeString(script,code)
                    val builder=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),script.toString())
                        .directory(plugin.toFile()).redirectError(root.resolve("controller-driver.stderr").toFile()).redirectOutput(root.resolve("controller-driver.stdout").toFile())
                    val driver=builder.start();driver.outputStream.use {it.write(StrictJson.encode(config))}
                    assertTrue(driver.waitFor(100,TimeUnit.SECONDS));assertEquals(0,driver.exitValue(),"Inspect controller driver at $root")
                    warmController=awaitControllerProbe("warm")
                    assertEquals(2,providerRequests.get())
                    assertEquals(1,primaryProviderRequests.get());assertEquals(1,extractionProviderRequests.get())
                    assertEquals("1",Files.readString(root.resolve("controller-prompts")))
                    assertFalse(Files.exists(root.resolve("controller-effects")))
                    if(Files.readString(root.resolve("controller-primary-attempts")).length>1)
                        assertTrue(Files.exists(root.resolve("controller-rendered-context.json")),"A next actual native context must render the canonical restored residual")
                    val current=app.coordinationCapture(binding.token,binding.projectId).work
                    assertTrue(current.records.values.none { it.payload is WTaskRevisionsPayload || it.payload is WAssignmentsPayload || it.payload is WPlansPayload })
                    val row=current.records.values.single {it.payload is WControllerContinuationsPayload}
                    val value=(row.payload as WControllerContinuationsPayload).value
                    assertTrue(value.frontier.isEmpty());assertTrue(requireNotNull(value.progress).completedWork.isNotEmpty());assertTrue(requireNotNull(value.progress).remainingWork.isNotEmpty())
                }
                if(restart){
                    val before=app.coordinationCapture(bindings[0].token,bindings[0].projectId).basis
                    assertEquals(0,cli("service","stop"))
                    if(controllerContinuation)Files.write(root.resolve("controller-probe-phase.json"),StrictJson.encode(obj("phase" to str("cold"),"sessionID" to str(sessions.first()))))
                    endpoint.close();manager.close();server.stop(0,5000);runBlocking {http.mcp.close()}
                    assertTrue(facts.connectedControllers().isEmpty(),"Old connected facts must not mask missing recovery")
                    instance.close()
                    instance=LinuxTestClientInstance.open(privateRoot.resolve("instance"),options())
                    assertEquals(ownedStoreId,instance.storeId);assertEquals(ownedAnchorProject,instance.anchorProjectId)
                    app=instance.app
                    provisionClient()
                    assertContentEquals(originalBootstrap,Files.readAllBytes(bootstrapFile),"Provisioning must reuse the original private proof and descriptor")
                    broker=LinuxTestClientEnrollment(app,privateRoot.resolve("enrollment"),ownedStoreId,ownedAnchorProject,instance.ownerToken,
                        LinuxTestClientRepository(git,Digest.of(Files.readAllBytes(git))),nativeSessions)
                    router=NativeRuntimeEndpointRouter();manager=SharedH1ControllerRuntime(app,router,privateRoot.resolve("controllers"),facts)
                    endpoint=TestClientEnrollmentEndpoint(broker,proof,manager::configure)
                    http=HttpAdapter(WrithelmService(app),HttpProfile(serviceOrigin),enrollmentEndpoint=endpoint,nativeEndpoints=router)
                    server=embeddedServer(CIO,host="127.0.0.1",port=java.net.URI(serviceOrigin).port){http.install(this)}.start(wait=false)
                    assertEquals(0,cli("service","start"))
                    val reopened=StrictJson.decode(Files.readAllBytes(registration)) as JObject
                    authorization="Basic "+Base64.getEncoder().encodeToString(("opencode:"+reopened.entries.getValue("password").string()).toByteArray())
                    listOf(firstProject,secondProject).forEach {assertEquals(200,request("GET","/api/agent",location=it).statusCode())}
                    val recoveryDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(40)
                    while(facts.connectedControllers().size<3 && System.nanoTime()<recoveryDeadline)Thread.sleep(100)
                    val restored=allSessions.map(broker::session)
                    bindings.zip(restored).forEach { (old,current) ->
                        assertEquals(old.projectId,current.projectId);assertEquals(old.controllerId,current.controllerId)
                        assertEquals(old.principalId,current.principalId);assertEquals(old.credentialId,current.credentialId)
                    }
                    assertEquals(before,app.coordinationCapture(restored[0].token,restored[0].projectId).basis,"Reopen/replay must not publish duplicate operations")
                    assertEquals(originalHead,git("rev-parse","HEAD"));assertContentEquals(originalIndex,Files.readAllBytes(firstProject.resolve(".git/index")))
                    assertEquals(3,facts.connectedControllers().size,"Existing scoped runtimes must restore on reopen before any prompt/model request; inspect $root")
                    if(controllerContinuation){
                        val cold=awaitControllerProbe("cold")
                        assertContentEquals(StrictJson.encode(requireNotNull(warmController)),StrictJson.encode(cold),
                            "Cold restore must preserve the exact completed/remaining residual and source reference")
                        assertEquals(2,providerRequests.get())
                        assertEquals("1",Files.readString(root.resolve("controller-prompts")))
                        assertFalse(Files.exists(root.resolve("controller-effects")))
                        assertFalse(Files.exists(root.resolve("controller-cold-model-attempts")))
                        Files.write(root.resolve("controller-continuation-result.json"),StrictJson.encode(obj(
                            "automaticController" to JBoolean(true),"noTask" to JBoolean(true),
                            "originalPrompts" to num(1),"providerFixtureRequests" to num(providerRequests.get()),
                            "primaryProviderFixtureRequests" to num(primaryProviderRequests.get()),"extractionFixtureRequests" to num(extractionProviderRequests.get()),
                            "effects" to num(0),"coldRestored" to JBoolean(true),
                            "continuation" to cold.entries.getValue("reference"))))
                    }
                }
                for(session in allSessions) {
                    val info=request("GET","/api/session/$session")
                    assertEquals(200,info.statusCode())
                    val sessionData=(StrictJson.decode(info.body().toByteArray()).fields("data").getValue("data") as JObject).entries
                    // A4 goodwill (H1-PLANNER-REGISTRATION-001 owner decision 3): these chats were created with only
                    // {location} and ordinary birth; enrollment, compaction, cold restart and reopen must never inject
                    // or mutate permission rules on owner chats. Any injected rule (e.g. edit:deny) fails here.
                    val rawPermissions=sessionData["permissions"]
                    assertTrue(rawPermissions==null || rawPermissions==JNull || (rawPermissions as? JArray)?.values.isNullOrEmpty(),
                        "Owner chat permissions must remain uninjected after enrollment and reopen, got $rawPermissions")
                    val context=request("GET","/api/session/$session/context")
                    assertEquals(200,context.statusCode())
                    val messages=StrictJson.decode(context.body().toByteArray()).fields("data").getValue("data").list()
                    if(controllerContinuation&&session==sessions.first())assertTrue(messages.any { (it as JObject).entries["type"]==str("compaction") })
                    else assertEquals(emptyList(),messages)
                }
                assertEquals("preserve owner bytes\n",Files.readString(firstProject.resolve("owner.txt")))
            } finally {
                try {assertEquals(0,cli("service","stop"))}finally {
                    endpoint.close();manager.close();server.stop(0,5000);runBlocking {http.mcp.close()}
                }
            }
        }finally{instance.close();provider?.stop(0)}
    }
    @Test @Timeout(180) fun observedRealGitDiffReachesServiceAndPlannerOnlyWithRetainedFixtureFact() {
        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_TEST_ROOT"))),"diff-result-journey-")
        val source=Files.createDirectory(root.resolve("source"));val worker=root.resolve("worker")
        fun git(dir:Path,vararg args:String):String {
            val process=ProcessBuilder("/usr/bin/git","-c","core.hooksPath=/dev/null","-C",dir.toString(),*args)
                .redirectError(root.resolve("git.stderr").toFile())
            process.environment().clear();process.environment().putAll(mapOf("PATH" to "/usr/bin:/bin","GIT_CONFIG_GLOBAL" to "/dev/null","GIT_CONFIG_NOSYSTEM" to "1"))
            val p=process.start();val bytes=p.inputStream.readNBytes(8192);assertTrue(p.waitFor(20,TimeUnit.SECONDS))
            assertEquals(0,p.exitValue(),Files.readString(root.resolve("git.stderr")));return bytes.decodeToString().trim()
        }
        git(source,"init","-b","main");Files.writeString(source.resolve("result.txt"),"before\n");git(source,"add","result.txt")
        git(source,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--no-gpg-sign","-m","fixture base")
        val base=WSnapshot(id(59600),WorkGitOid("sha1",git(source,"rev-parse","HEAD")),WorkGitOid("sha1",git(source,"rev-parse","HEAD^{tree}")),null,id(59601))
        git(source,"worktree","add","--detach",worker.toString(),requireNotNull(base.commit).hex)
        Files.writeString(worker.resolve("result.txt"),"after\n");git(worker,"add","result.txt")
        git(worker,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--no-gpg-sign","-m","fixture result")
        val result=base.copy(commit=WorkGitOid("sha1",git(worker,"rev-parse","HEAD")),tree=WorkGitOid("sha1",git(worker,"rev-parse","HEAD^{tree}")),retainedLocatorId=id(59602))
        val witness=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_JS"))).resolve("src/linux-git-witness.js").toUri()
        val script="""
            import {LinuxGitWitness} from ${StrictJson.encode(str(witness.toString())).decodeToString()};
            import {readFile} from 'node:fs/promises'; import {createHash} from 'node:crypto';
            let raw=''; for await (const c of process.stdin) raw+=c; const x=JSON.parse(raw);
            const git='/usr/bin/git', sha256=createHash('sha256').update(await readFile(git)).digest('hex');
            const proof=await new LinuxGitWitness({path:git,sha256}).observeDiff(x.worker,x.source,x.base,x.result,new AbortController().signal);
            process.stdout.write(proof.bytes.toString('base64'));
        """.trimIndent()
        fun observe(baseSnapshot:WSnapshot=base,resultSnapshot:WSnapshot=result):ByteArray {
            val process=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),"--max-old-space-size=128","--input-type=module","-e",script)
                .redirectError(root.resolve("observer.stderr").toFile()).start()
            val payload=obj("worker" to str(worker.toString()),"source" to str(source.toString()),"base" to encodeWSnapshot(baseSnapshot),"result" to encodeWSnapshot(resultSnapshot))
            process.outputStream.use { it.write(StrictJson.encode(payload)) }
            val output=process.inputStream.readNBytes(2*1024*1024);assertTrue(process.waitFor(30,TimeUnit.SECONDS))
            if(process.exitValue()!=0)throw IllegalStateException("diff observation unavailable")
            return Base64.getDecoder().decode(output)
        }
        val bytes=Utf8Content.fromBytes(observe());assertTrue(bytes.text().contains("+after"))
        val f=JointFixture(base);val subject=WAssignmentSubject(f.assignment,0);val body=WorkBodyReference(bytes.digest,bytes.sizeBytes)
        var observations=0
        val control=NativeResultDiffProofControl { state,command ->
            observations++
            val actual=observe()
            NativeResultDiffProof(state.basis,project,WorkCodec().fingerprint(command),subject,f.intended.executionId,
                f.task,f.manifest,base,result,WorkBodyReference(Digest.of(actual),actual.size))
        }
        f.publishedActiveApp(diffControl=control).use { app ->
            val service=WrithelmService(app);val workerToken=token(f.workerKey)
            val retrospective=WorkCommand(id(59603),project,CRecordRetrospectiveOperation(CRecordRetrospective(WorkKey.Id(project,id(59604)),
                CRecordRetrospectiveData(f.task,subject,null,"no-significant-new-findings",emptyList()),emptyList())))
            assertEquals(200,service.command(workerToken,WorkCodec().encodeCommand(retrospective)).status)
            val state=app.coordinationCapture(plannerToken,project).work
            val retro=state.reference(WorkFamily.RETROSPECTIVES,WorkKey.Id(project,id(59604)))
            val data=CSubmitResultData(f.task,subject,f.manifest,listOf(result),body,listOf(id(96)),emptyList(),retro,emptyList())
            val command=WorkCommand(id(59605),project,CSubmitResultOperation(CSubmitResult(WorkKey.Id(project,id(59606)),data,
                listOf(CSubmitResultBodiesItem(bytes.digest,bytes.text())))))
            assertEquals(409,service.command(workerToken,WorkCodec().encodeCommand(command)).status)
            assertEquals(0,observations) // Git presence is not retention.
            f.runtimeFacts=f.runtimeFacts.copy(retainedSnapshots=f.runtimeFacts.retainedSnapshots+result) // explicitly SYNTHETIC retention
            Files.writeString(worker.resolve("result.txt"),"uncommitted tampering\n")
            assertEquals(409,service.command(workerToken,WorkCodec().encodeCommand(command.copy(requestKey=id(59608)))).status)
            assertTrue(observations>0)
            Files.writeString(worker.resolve("result.txt"),"after\n")
            val submitted=service.command(workerToken,WorkCodec().encodeCommand(command.copy(requestKey=id(59607))))
            assertEquals(200,submitted.status);assertTrue(observations>0)
            val row=app.coordinationCapture(plannerToken,project).work.reference(WorkFamily.RESULTS,WorkKey.Id(project,id(59606)))
            val selector=WorkRead.Exact(project,row.identity,row.digest,null)
            val planner=service.read(plannerToken,WorkCodec().encodeRead(WorkRead.Body(project,bytes.digest,selector)))
            assertEquals(200,planner.status)
            assertEquals(bytes.text(),((planner.value as JObject).entries.getValue("data") as JObject).entries.getValue("body").string())
            val resultRead=service.read(plannerToken,WorkCodec().encodeRead(selector));assertEquals(200,resultRead.status)
            val resultRecord=WorkCodec().decodeRecord(StrictJson.encode((resultRead.value as JObject).entries.getValue("data")))
            val resultValue=(resultRecord.payload as WResultsPayload).value
            val current=app.coordinationCapture(plannerToken,project).work
            val taskRef=current.reference(WorkFamily.TASK_REVISIONS,resultValue.task)
            val taskRead=service.read(plannerToken,WorkCodec().encodeRead(WorkRead.Exact(project,taskRef.identity,taskRef.digest,null)))
            assertEquals(200,taskRead.status)
            val taskRecord=WorkCodec().decodeRecord(StrictJson.encode((taskRead.value as JObject).entries.getValue("data")))
            val recordedBase=requireNotNull((taskRecord.payload as WTaskRevisionsPayload).value.base).code.single()
            val independent=observe(recordedBase,resultValue.artifacts.single())
            assertEquals(resultValue.changes.digest,Digest.of(independent))
            assertEquals(resultValue.changes.byteLength,independent.size)
            assertContentEquals(bytes.bytes(),independent)
            val wrong=WorkRead.Exact(project,row.identity,Digest.of("wrong digest".toByteArray()),null)
            assertNotEquals(200,service.read(plannerToken,WorkCodec().encodeRead(wrong)).status)
        }
        assertEquals("before\n",Files.readString(source.resolve("result.txt")))
    }
    @Test @Timeout(180) fun reservedTaskGetsExactPassiveReceiverAndScopedCredentialWithoutModelWake()=cycle(false)
    @Test @Timeout(180) fun firstNormalPromptLostReplyPreparesBeforeActiveAndNeverWakesTwice()=cycle(true)
    @Test @Timeout(180) fun plannedPreparationPersistsAttemptBeforeRealReservationAndRecoversLostReceiver()=cycle(false,true)
    @Test @Timeout(180) fun plannedPreparationAndStartUseRetainedControllerAttempts()=cycle(true,true)
    @Test @Timeout(180) fun frontierUsesRealPreparationAndFullContextStart()=cycle(true,true,frontierStart=true)
    @Test @Timeout(240) fun installedCanonicalStagesPrepareBeforeLaunchPublishCheckpointAndColdRecover()=
        cycle(true,installedStages=true)
    @Test @Timeout(240) fun productionAutomaticWorkerLocationStagesRunWithoutFixtureRelayAndColdRecover()=
        cycle(true,true,installedStages=true,productionRouting=true)
    @Test @Timeout(300) fun productionWorkerCompactionRetainsContextAndColdRestoresWithoutPromptReplay()=
        cycle(true,true,installedStages=true,productionRouting=true,workerCompaction=true)
    @Test @Timeout(180) fun producerResultAutomaticallyStartsDependentSuccessor()=cycle(true,true,diff=true,dependent=true)
    @Test @Timeout(180) fun currentResultPublicationControlSucceeds()=cycle(true,true,diff=true,holdRetention=true,resultControl=true)
    @Test @Timeout(180) fun currentResultPublicationRevokeAfterPreflightRefuses()=cycle(true,true,diff=true,holdRetention=true,resultRevoke=true)
    @Test @Timeout(180) fun frontierRestoresSuccessorAfterLostPublicationReply()=cycle(false,true,true)
    @Test @Timeout(180) fun frontierRunsTwoIndependentPreparedWorktreesConcurrently()=cycle(false,true,false,true)
    @Test @Timeout(180) fun frontierHoldsConflictingClaimWithoutRetryStorm()=cycle(false,true,false,true,true)
    @Test @Timeout(180) fun actualNativeDiffTransportSuppliesResultFactAndPlannerReadsReport()=cycle(true,true,false,false,false,true)
    @Test @Timeout(180) fun actualNativeResultPreflightHoldsWithoutEffectQualification()=cycle(true,true,false,false,false,true,true)
    @Test @Timeout(300) fun canonicalRebindPreparesExactInstalledSuccessorWithoutRecreatingWorkspaceOrWakingModel()=
        cycle(true,planned=true,installedStages=true,productionRouting=true,successorPreparation=true)
    @Test @Timeout(300) fun canonicalSuccessorRequiresExplicitNativeHandoffBeforeRestoringCurrentGenerationContext()=
        cycle(true,planned=true,installedStages=true,productionRouting=true,successorPreparation=true,successorHandoff=true)
    @Test @Timeout(300) fun canonicalSuccessorAdvancesOnlyItsRemainingInstalledStageThroughProductionRetention()=
        cycle(true,planned=true,installedStages=true,productionRouting=true,successorPreparation=true,successorHandoff=true,successorStages=true)
    @Test @Timeout(420) fun canonicalSuccessorCooperativeContinuationColdRestoresExactOriginalWithoutDuplicatePromptOrStage()=
        cycle(true,planned=true,installedStages=true,productionRouting=true,successorPreparation=true,successorHandoff=true,successorStages=true,successorCooperative=true)
    private fun cycle(start:Boolean,planned:Boolean=false,frontier:Boolean=false,parallel:Boolean=false,conflict:Boolean=false,diff:Boolean=false,holdRetention:Boolean=false,frontierStart:Boolean=false,dependent:Boolean=false,installedStages:Boolean=false,productionRouting:Boolean=false,workerCompaction:Boolean=false,successorPreparation:Boolean=false,successorHandoff:Boolean=false,successorStages:Boolean=false,successorCooperative:Boolean=false,canonicalRecoveryRace:Boolean=false,canonicalInterruption:Boolean=false,canonicalProcessDeath:Boolean=false,canonicalNativeDeath:Boolean=false,canonicalBindingRace:Boolean=false,canonicalStartupFault:String?=null,resultRevoke:Boolean=false,resultControl:Boolean=false) {        val root=Files.createTempDirectory(Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_TEST_ROOT"))),"passive-journey-")
        val source=Files.createDirectory(root.resolve("source"));val parent=Files.createDirectory(root.resolve("areas"),
            java.nio.file.attribute.PosixFilePermissions.asFileAttribute(java.nio.file.attribute.PosixFilePermissions.fromString("rwx------")))
        fun git(vararg args:String):String {
            val process=ProcessBuilder("/usr/bin/git","-c","core.hooksPath=/dev/null","-C",source.toString(),*args).redirectError(root.resolve("git.stderr").toFile())
            process.environment().clear();process.environment().putAll(mapOf("PATH" to "/usr/bin:/bin","GIT_CONFIG_GLOBAL" to "/dev/null","GIT_CONFIG_NOSYSTEM" to "1"))
            val p=process.start();val bytes=p.inputStream.readNBytes(1048577);assertTrue(bytes.size<=1048576,"fixture Git output exceeds bound");assertTrue(p.waitFor(20,TimeUnit.SECONDS));assertEquals(0,p.exitValue(),Files.readString(root.resolve("git.stderr")))
            return bytes.decodeToString().trim()
        }
        git("init","-b","main");Files.writeString(source.resolve("counter.txt"),"counter=0\n");git("add","counter.txt")
        git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--no-gpg-sign","-m","Synthetic counter baseline")
        val f=ReviewAppFixture();val codec=WorkCodec()
        val snapshot=WSnapshot(id(59500),WorkGitOid("sha1",git("rev-parse","HEAD")),WorkGitOid("sha1",git("rev-parse","HEAD^{tree}")),null,id(59501))
        val original=f.base.work.getValue(project);val base=requireNotNull(original.task(f.task).base).copy(code=listOf(snapshot))
        val records=original.records.values.map { row ->when(val payload=row.payload){
             is WTaskRevisionsPayload ->row.copy(payload=WTaskRevisionsPayload(payload.value.copy(base=base,
                 criteria=if(successorCooperative)payload.value.criteria.map {it.copy(clauses=listOf(WSourceVariant1Value(WSourceVariant1("artifact",snapshot))))}else payload.value.criteria,
                kind=if(frontier||parallel||frontierStart||dependent)"implementation" else payload.value.kind,
                 approvedDesign=if(frontier||parallel||frontierStart||dependent)listOf(revision(90).x()) else payload.value.approvedDesign,
                 stages=if(installedStages)listOf(
                     WTaskStage(id(59530),"First canonical installed boundary",listOf("qualification"),
                         listOf("Keep the source bytes unchanged."),emptyList(),listOf("Confirm the retained Git tree is clean.")),
                     WTaskStage(id(59531),"Second canonical installed boundary",listOf("qualification"),
                         listOf("Continue from the first retained boundary."),emptyList(),listOf("Restore the exact checkpoint.")))
                     else payload.value.stages)))
             is WProfilesPayload ->if(installedStages)row.copy(payload=WProfilesPayload(payload.value.copy(
                 model=WorkModelReference("stage-fixture","no-call",null),effort="native-default",route="fixture",
                 permissions=listOf(WProfilePermissionsItem("read","allow","workspace"))))) else row
              is WInputManifestsPayload ->row.copy(payload=WInputManifestsPayload(payload.value.copy(base=base)))
              is WVerificationPlansPayload ->if(successorCooperative)row.copy(payload=WVerificationPlansPayload(payload.value.copy(
                  criteria=payload.value.criteria.map {it.copy(clauses=listOf(WSourceVariant1Value(WSourceVariant1("artifact",snapshot))))})))else row
            else ->row
        } }
        val secondTask=f.task.copy(taskId=id(59510));val secondPlan=f.plan.copy(id=id(59511));val secondManifest=WorkKey.Id(project,id(59512));val secondResource=WorkKey.Resource(project,id(59513))
        val slowTask=f.task.copy(taskId=id(59520));val slowPlan=f.plan.copy(id=id(59521));val slowManifest=WorkKey.Id(project,id(59522))
        val extras=if(!parallel&&!dependent)emptyList() else {
            val first=(records.single { it.identity.family==WorkFamily.TASK_REVISIONS }.payload as WTaskRevisionsPayload).value
            val verify=(records.single { it.identity.family==WorkFamily.VERIFICATION_PLANS }.payload as WVerificationPlansPayload).value
            val input=(records.single { it.identity.family==WorkFamily.INPUT_MANIFESTS }.payload as WInputManifestsPayload).value
            listOf(WorkRecord(WorkRecordIdentity(WorkFamily.TASK_REVISIONS,secondTask),WTaskRevisionsPayload(first.copy(verificationPlan=secondPlan,
                dependencies=if(dependent)listOf(WDependency(f.task,"implemented",null,emptyList(),"producer result")) else first.dependencies))),
                WorkRecord(WorkRecordIdentity(WorkFamily.VERIFICATION_PLANS,secondPlan),WVerificationPlansPayload(verify.copy(task=secondTask))),
                WorkRecord(WorkRecordIdentity(WorkFamily.INPUT_MANIFESTS,secondManifest),WInputManifestsPayload(input.copy(task=secondTask))))+
                if(dependent)listOf(
                    WorkRecord(WorkRecordIdentity(WorkFamily.TASK_REVISIONS,slowTask),WTaskRevisionsPayload(first.copy(verificationPlan=slowPlan))),
                    WorkRecord(WorkRecordIdentity(WorkFamily.VERIFICATION_PLANS,slowPlan),WVerificationPlansPayload(verify.copy(task=slowTask))),
                    WorkRecord(WorkRecordIdentity(WorkFamily.INPUT_MANIFESTS,slowManifest),WInputManifestsPayload(input.copy(task=slowTask)))) else emptyList()
        }
        val work=WorkState.restore(project,records+extras,emptyList(),modelVersion=if(planned)4 else 2);val manifest=work.reference(WorkFamily.INPUT_MANIFESTS,f.manifestKey)
        val packets=if(parallel)setOf(manifest,work.reference(WorkFamily.INPUT_MANIFESTS,secondManifest)) else setOf(manifest)
        f.runtimeFacts=f.runtimeFacts.copy(retainedSnapshots=f.runtimeFacts.retainedSnapshots+snapshot,verifiedPackets=packets,
            approvedDecisions=if(frontier||parallel||frontierStart||dependent)setOf(revision(90).x()) else f.runtimeFacts.approvedDecisions)
        fun port()=ServerSocket(0,1,InetAddress.getByName("127.0.0.1")).use { it.localPort }
        val origin="http://127.0.0.1:${port()}";val nativeOrigin="http://127.0.0.1:${port()}"
        val proof=ByteArray(32).also { SecureRandom().nextBytes(it) };val nativeProof=ByteArray(32).also { SecureRandom().nextBytes(it) }
        val storeRoot=directory();var actualAssignment:java.util.UUID?=null
         var savedResult:WorkReference?=null;var savedReport:String?=null
         var savedStageCheckpoint:WorkReference?=null
        var diagnosticState:H1BoundState?=null
        HttpConnectedNativeControl(nativeOrigin,nativeProof).use { control ->
            val reservations=java.util.concurrent.atomic.AtomicInteger()
            val original=H1RuntimeFacts { state,command ->
                diagnosticState=state
                val facts=if(frontier && command.operation is CReserveAssignmentOperation && reservations.getAndIncrement()==0)
                    f.runtimeFacts.copy(verifiedPackets=emptySet()) else f.runtimeFacts
                val results=state.work.getValue(project).records.values.mapNotNull { (it.payload as? WResultsPayload)?.value }
                 var observed=if(dependent)facts.copy(retainedSnapshots=facts.retainedSnapshots+results.flatMap { it.artifacts },
                    submittedDiffs=facts.submittedDiffs+results.map { WorkSubmittedDiff(it.task,it.artifacts,it.changes) },
                    verifiedPackets=state.work.getValue(project).records.values.filter { it.payload is WInputManifestsPayload }
                         .map { state.work.getValue(project).reference(WorkFamily.INPUT_MANIFESTS,it.identity.key) }.toSet()) else facts
                 if(successorPreparation) {
                     val op=(command.operation as? CObserveNativeTransitionOperation)?.value
                     if(op!=null) {
                         val current=state.work.getValue(project)
                         val intent=(current.record(WorkFamily.NATIVE_INTENTS,WorkKey.Id(project,op.intentId)).payload as WNativeIntentsPayload).value
                         if(intent.operation=="stop")observed=observed.copy(native=observed.native+(op.intentId to
                             WorkNativeObservation(intent.assignment,op.intentId,intent.correlationId,"stop","confirmed",
                                 op.observations,current.binding(intent.assignment).execution,true,"active")))
                     }
                     // Explicit fixture completion fact, not a physical writer-fence qualification.
                     observed=observed.copy(completedAssignments=observed.completedAssignments+
                         state.work.getValue(project).records.values.mapNotNull {
                             val a=(it.payload as? WAssignmentsPayload)?.value
                             if(a?.state=="stopped")WAssignmentSubject((it.identity.key as WorkKey.Id).id,a.executionGeneration)else null
                         })
                 }
                 H1ObservedFacts(state.basis,observed,if(installedStages)setOf(work.reference(WorkFamily.PROFILES,f.profile)) else f.observations.qualifiedProfiles,
                    NativeExecutionAdmission.expected(state,command)) // explicit synthetic current-operation observer
            }
            // Explicit synthetic qualification; the retained ref and native proof are real fixture effects.
             val initialFacts=NativeInitialFacts(NativePreparationFacts(original,control,"a".repeat(64)),control,"a".repeat(64))
             val retained=NativeResultRetentionFacts(if(installedStages)NativeContextFacts(initialFacts,control,"a".repeat(64)) else initialFacts,
                 control,ResultRetentionQualification { _,_->diff||installedStages })
             val observer=NativeResultDiffFacts(retained,
                 NativeResultDiffTransportProof(control,"a".repeat(64)))
             val connectedAreas=java.util.concurrent.ConcurrentHashMap<WAssignmentSubject,Path>()
             val connectedPreparation=object:ConnectedPreparation {
                 override fun plan(capture:CoordinationCapture,subject:WAssignmentSubject):ConnectedPreparationPlan {
                     val a=capture.work.assignment(subject.assignmentId)
                     workRequire(subject.generation==1L&&a.executionGeneration==1L,WorkProblem.NOT_READY)
                     val checkpoint=requireNotNull(a.checkpoint)
                     Model2Inspector(capture.work).requireCheckpointContext(checkpoint,subject)
                     val cp=(capture.work.resolve(checkpoint).payload as WCheckpointsPayload).value
                     val before=cp.artifacts.single()
                     connectedAreas[subject]=parent.resolve(a.workspaceId.toString())
                     return ConnectedPreparationPlan(subject,subject,checkpoint,before,before,"unchanged-base",null,
                         listOf(WSourceVariant2Value(WSourceVariant2("work",checkpoint))),emptyList())
                 }
                 override fun prepare(plan:ConnectedPreparationPlan)=reconcile(plan)
                 override fun reconcile(plan:ConnectedPreparationPlan):PreparationOutcome {
                     val area=connectedAreas[plan.assignment] ?: return PreparationOutcome.Held("No exact fixture-owned area")
                     fun read(vararg args:String):String {
                         val builder=ProcessBuilder("/usr/bin/git","-c","core.hooksPath=/dev/null","-C",area.toString(),*args)
                             .redirectError(root.resolve("cooperative-git.stderr").toFile())
                         builder.environment().clear();builder.environment().putAll(mapOf("PATH" to "/usr/bin:/bin","GIT_CONFIG_GLOBAL" to "/dev/null","GIT_CONFIG_NOSYSTEM" to "1"))
                         val child=builder.start();val bytes=child.inputStream.readNBytes(1048577)
                         check(bytes.size<=1048576&&child.waitFor(20,TimeUnit.SECONDS)&&child.exitValue()==0)
                         return bytes.decodeToString().trim()
                     }
                     return if(read("status","--porcelain").isEmpty()&&read("rev-parse","HEAD")==plan.before.commit!!.hex&&
                         read("rev-parse","HEAD^{tree}")==plan.before.tree.hex)
                         PreparationOutcome.Matched(plan.before,plan.after,plan.basis)
                     else PreparationOutcome.Held("Actual Git area changed; no repair/reset authorized")
                 }
             }
             val checkCustody=OwnedCheckCustody(root.resolve("cooperative-checks"),mapOf(id(59600) to source))
             val connectedFacts=ConnectedRuntimeFacts(observer,connectedPreparation,control,
                 Model2ControllerExecution(f.controller,id(59601),f.intended.nativeHostId,"ses_worker_preparation_controller"),checkCustody::observed)
              val options=H1Options(if(successorCooperative)connectedFacts else if(dependent)ReservationProofFacts(observer,DeclaredPrebindingInputVerifier(observer)) else observer,nativeSafety=NativeRuntimeSafety { state,s ->(s.generation==0L||successorPreparation&&s.generation==1L) &&
                     state.work.getValue(project).assignment(s.assignmentId).let { it.task.taskId in setOf(f.task.taskId,secondTask.taskId,slowTask.taskId) && it.intendedExecution.controllerId==f.controller } },
                    workModelVersion=if(planned)4 else 2,
                      retentionEffectQualification=RetentionEffectQualification { _,_,_,_,_->(diff||installedStages)&&(!holdRetention||resultRevoke||resultControl) },
                      stageBoundaryOriginal=if(installedStages)SharedH1ControllerFacts(controllerRoot=root).options().stageBoundaryOriginal else {_,_,_->null},                     candidateAssemblyProof=control::candidateAssemblyProof) // synthetic fixture qualification only
            H1Application.initialize(storeRoot,storeId,H1Genesis(f.base.core,f.base.authority.records(),mapOf(project to work)),options).use { app ->
                val endpoint=WrithelmService(app).nativeEndpoint(project,f.controller,f.intended.nativeHostId,proof)
                val adapter=HttpAdapter(WrithelmService(app),HttpProfile(origin),nativeEndpoint=endpoint)
                 val server=embeddedServer(CIO,host="127.0.0.1",port=java.net.URI(origin).port) { adapter.install(this) }.start(wait=false)
                 val ownerActions=mutableListOf<String>()
                 val recoveryControl=if(canonicalRecoveryRace||canonicalInterruption||canonicalProcessDeath||canonicalBindingRace||resultRevoke||
                     (canonicalStartupFault!=null&&System.getenv("WRITHELM_TEST_REAL_HOOKS")=="1"))com.sun.net.httpserver.HttpServer.create(
                     java.net.InetSocketAddress("127.0.0.1",0),4).apply{
                     createContext("/"){exchange->exchange.use { e->
                         if(e.requestMethod!="POST"||e.requestHeaders.getFirst("X-Test-Recovery-Proof")!=
                             Base64.getUrlEncoder().withoutPadding().encodeToString(nativeProof)){
                             e.sendResponseHeaders(403,-1);return@use
                         }
                         try{
                              val action=e.requestURI.path.removePrefix("/")
                              if(action=="canonical-head"){
                                  val process=ProcessBuilder("/usr/bin/git","--git-dir=${storeRoot.resolve("data.git")}","rev-parse","HEAD").start()
                                  val head=process.inputStream.readAllBytes().decodeToString().trim()
                                  assertTrue(process.waitFor(10,TimeUnit.SECONDS));assertEquals(0,process.exitValue())
                                  val reply=StrictJson.encode(obj("basis" to str(head)))
                                  e.sendResponseHeaders(200,reply.size.toLong());e.responseBody.write(reply);return@use
                              }
                              if(action=="unknown-native-intent"){
                                  val captured=app.coordinationCapture(plannerToken,project).work
                                  val current=captured.records.values.mapNotNull{(it.payload as? WAssignmentsPayload)?.value}.single()
                                  val assignmentId=captured.records.values.single{(it.payload as? WAssignmentsPayload)?.value==current}.identity.key as WorkKey.Id
                                  val intentId=id(59620)
                                  val request=WorkCommand(id(59621),project,CRequestNativeTransitionOperation(
                                      CRequestNativeTransition(assignmentId.id,current.generation,intentId,id(59622),"stop",null,emptyList())))
                                  val requested=assertIs<CommandResult.Settled>(app.execute(plannerToken,WorkCodec().encodeCommand(request)))
                                  assertIs<LogicalOutcome.Success>(requested.receipt.outcome)
                                  val after=app.coordinationCapture(plannerToken,project).work.assignment(assignmentId.id)
                                  val observe=WorkCommand(id(59623),project,CObserveNativeTransitionOperation(
                                      CObserveNativeTransition(assignmentId.id,after.generation,intentId,0,"unknown",
                                          listOf(WSourceVariant2Value(WSourceVariant2("work",requireNotNull(after.binding)))),emptyList())))
                                  val observed=assertIs<CommandResult.Settled>(app.execute(plannerToken,WorkCodec().encodeCommand(observe)))
                                  assertFalse(intentId in observer.capture(requireNotNull(diagnosticState),observe).facts.native,
                                      "No matching external native observation is supplied by this production adapter chain")
                                  val rejected=assertIs<LogicalOutcome.Rejected>(observed.receipt.outcome)
                                  assertEquals("INVALID_BINDING",rejected.code)
                                  val receipt=obj("originalIntentId" to str(intentId.toString()),"requestCommitted" to JBoolean(true),
                                      "unknownObservationRejected" to str(rejected.code),"canonicalState" to str("stopping"),
                                      "nativeOutcome" to str("pending"),"physicalEffectObserverInstalled" to JBoolean(false))
                                  Files.write(root.resolve("canonical-unknown-probe.json"),StrictJson.encode(receipt))
                                  val reply=StrictJson.encode(receipt);e.sendResponseHeaders(200,reply.size.toLong());e.responseBody.write(reply);return@use
                              }
                              if(action=="snapshot"){
                                  val capture=app.coordinationCapture(plannerToken,project)
                                 val reply=StrictJson.encode(obj("basis" to str(capture.basis.hex),
                                     "assignments" to JArray(capture.work.records.values.filter {it.payload is WAssignmentsPayload}
                                         .map {StrictJson.decode(WorkCodec().encodeRecord(it,true))})))
                                 e.sendResponseHeaders(200,reply.size.toLong());e.responseBody.write(reply);return@use
                             }
                             if(action=="rebind-unfenced"){
                                 val request=StrictJson.decode(e.requestBody.readNBytes(2049)).fields("assignmentId","expectedGeneration","delegationId")
                                 val assignmentId=uuid(request.getValue("assignmentId"))
                                 val current=app.coordinationCapture(plannerToken,project).work.assignment(assignmentId)
                                 assertEquals(current.delegationId,uuid(request.getValue("delegationId")))
                                 // These syntactically typed references are deliberately unmaterialized:
                                 // the real completion/fencing guard must refuse before any rebind/ref use.
                                 val checkpoint=WorkReference(WorkRecordIdentity(WorkFamily.CHECKPOINTS,WorkKey.Id(project,id(59611))),Digest.of("checkpoint-not-authorized".toByteArray()))
                                 val recovery=WorkReference(WorkRecordIdentity(WorkFamily.RECOVERIES,WorkKey.Id(project,id(59612))),Digest.of("recovery-not-authorized".toByteArray()))
                                 val command=WorkCodec().encodeCommand(WorkCommand(id(59604),project,CRebindAssignmentOperation(
                                     CRebindAssignment(assignmentId,request.getValue("expectedGeneration").long(),current.task,
                                         current.manifest,current.profile,checkpoint,recovery,id(59613),id(59614),emptyList(),
                                         current.intendedExecution.copy(executionId=id(59615),nativeSessionId="ses_unfenced_rebind")))))
                                 val settled=assertIs<CommandResult.Settled>(app.execute(plannerToken,command))
                                 val rejected=assertIs<LogicalOutcome.Rejected>(settled.receipt.outcome)
                                 assertEquals("NATIVE_UNKNOWN",rejected.code)
                                 ownerActions+="rebind-refused"
                                 Files.write(root.resolve("canonical-owner-actions.json"),StrictJson.encode(obj("actions" to JArray(ownerActions.map(::str)))))
                                 val reply=StrictJson.encode(obj("code" to str(rejected.code)))
                                 e.sendResponseHeaders(200,reply.size.toLong());e.responseBody.write(reply);return@use
                             }
                              val command=when(action){
                                  "narrow-work-dispatch"->Auth3CommandCodec().encode(Auth3Command(id(59640),project,
                                      Auth3Payload.ReplaceWorkGrants(planner,0,workGrantDigest(project,planner,WorkPermission.entries.toSet()),
                                          WorkPermission.entries.filter{it!=WorkPermission.TASK_DISPATCH})))
                                  "restore-work-dispatch"->Auth3CommandCodec().encode(Auth3Command(id(59641),project,
                                      Auth3Payload.ReplaceWorkGrants(planner,1,workGrantDigest(project,planner,WorkPermission.entries.filter{it!=WorkPermission.TASK_DISPATCH}.toSet()),
                                          WorkPermission.entries)))
                                 "withdraw"->CommandCodec().encode(CoreCommand(id(59601),project,CommandPayload.Revoke(planner)))
                                  "restore"->AuthCommandCodec().encode(AuthCommand(id(59602),project,
                                     AuthPayload.ReplaceGrants(planner,1,grantDigest(project,planner,null),
                                          setOf(Capability.READ,Capability.PLAN,Capability.PROPOSE))))
                                  "narrow-read-only"->AuthCommandCodec().encode(AuthCommand(id(59630),project,
                                      AuthPayload.ReplaceGrants(planner,0,grantDigest(project,planner,setOf(Capability.READ,Capability.PLAN,Capability.PROPOSE)),
                                          setOf(Capability.READ))))
                                  "restore-narrowed"->AuthCommandCodec().encode(AuthCommand(id(59631),project,
                                      AuthPayload.ReplaceGrants(planner,1,grantDigest(project,planner,setOf(Capability.READ)),
                                          setOf(Capability.READ,Capability.PLAN,Capability.PROPOSE))))
                                 "revoke-credential"->AuthCommandCodec().encode(AuthCommand(id(59603),project,
                                     AuthPayload.RevokeCredential(uuid(StrictJson.decode(e.requestBody.readNBytes(1025))
                                         .fields("credentialId").getValue("credentialId")),0)))
                                 "revoke-binding"->{
                                     val request=StrictJson.decode(e.requestBody.readNBytes(2049)).fields("assignmentId","expectedGeneration","delegationId")
                                     val current=app.coordinationCapture(plannerToken,project).work.assignment(uuid(request.getValue("assignmentId")))
                                     assertEquals(current.generation,request.getValue("expectedGeneration").long())
                                     assertEquals(current.delegationId,uuid(request.getValue("delegationId")))
                                     Auth3CommandCodec().encode(Auth3Command(id(59605),project,
                                         Auth3Payload.RevokeDelegation(uuid(request.getValue("delegationId")),0)))
                                 }
                                 else->error("Unknown test-only owner action")
                             }
                             val settled=assertIs<CommandResult.Settled>(app.execute(ownerToken,command))
                             assertIs<LogicalOutcome.Success>(settled.receipt.outcome)
                             ownerActions+=action
                             Files.write(root.resolve("canonical-owner-actions.json"),StrictJson.encode(
                                 obj("actions" to JArray(ownerActions.map(::str)))))
                             val reply=StrictJson.encode(obj("committed" to JBoolean(true),"action" to str(action),
                                 "bindingRevoked" to JBoolean(action=="revoke-binding")))
                             e.sendResponseHeaders(200,reply.size.toLong());e.responseBody.write(reply)
                         }catch(error:Throwable){
                             Files.writeString(root.resolve("owner-control-error.txt"),error.stackTraceToString())
                             e.sendResponseHeaders(500,-1)
                         }
                     }}
                     start()
                 }else null
                 try{
                    val reserve=f.reserveCommand().copy(operation=CReserveAssignmentOperation((f.reserveCommand().operation as CReserveAssignmentOperation).value.copy(manifest=manifest)))
                    val preparationId=id(59504);val planId=id(59505)
                    val planRef=if(planned) {
                        val entries=listOf(DispatchPlanEntry(f.task,manifest,f.profile,listOf(f.resource),preparationId,id(59506)))+
                             if(parallel||dependent)listOf(DispatchPlanEntry(secondTask,work.reference(WorkFamily.INPUT_MANIFESTS,secondManifest),f.profile,listOf(if(conflict)f.resource else secondResource),id(59514),id(59515),
                                 if(dependent)listOf(DispatchFutureDependency(f.task,"implemented")) else emptyList())) else emptyList()
                         val allEntries=if(dependent)entries+DispatchPlanEntry(slowTask,work.reference(WorkFamily.INPUT_MANIFESTS,slowManifest),f.profile,
                             listOf(WorkKey.Resource(project,id(59523))),id(59524),id(59525)) else entries
                         val checks=if(dependent)listOf(
                             DispatchCandidateCheck("whole-candidate",listOf(requireNotNull(System.getenv("WRITHELM_NODE")),"-e",
                                 "process.stdout.write('fixture test output\\n'); process.exit(Number(process.env.FIXTURE_EXIT))"),true,emptyList()),
                             DispatchCandidateCheck("whole-tree",listOf("/usr/bin/git","ls-tree","--name-only","{candidateCommit}"),false,listOf("whole-candidate"))) else emptyList()
                         val plan=DispatchPlanCandidate(project,planId,f.controller,allEntries,checks)
                        val result=app.execute(plannerToken,DispatchPlanCommandCodec().encode(DispatchPlanCommand(id(59507),plan)))
                        assertIs<dev.writhelm.core.store.LogicalOutcome.Success>(assertIs<dev.writhelm.core.store.CommandResult.Settled>(result).receipt.outcome)
                        identityCodec.encodeReference(app.coordinationCapture(plannerToken,project).work.reference(WorkFamily.DISPATCH_PLANS,WorkKey.Id(project,planId))).decodeToString()
                    } else ""
                      val cfg=obj("successorCooperative" to JBoolean(successorCooperative),"successorStages" to JBoolean(successorStages),"successorHandoff" to JBoolean(successorHandoff),"successorPreparation" to JBoolean(successorPreparation),"workerCompaction" to JBoolean(workerCompaction),"productionRouting" to JBoolean(productionRouting),"installedStages" to JBoolean(installedStages),"cli" to str(System.getenv("WRITHELM_NATIVE_CLI")?:""),
                         "start" to JBoolean(start),"planned" to JBoolean(planned),"frontier" to JBoolean(frontier),"parallel" to JBoolean(parallel),"conflict" to JBoolean(conflict),"diff" to JBoolean(diff),"holdRetention" to JBoolean(holdRetention),"planId" to uuid(planId),"preparationId" to uuid(preparationId),"startId" to uuid(id(59506)),"planRefJSON" to str(planRef),"root" to str(root.toString()),"sourceRoot" to str(source.toString()),"worktreeParent" to str(parent.toString()),"repositoryId" to uuid(snapshot.repositoryId),
                        "origin" to str(origin),"transportOrigin" to str(nativeOrigin),"proof" to str(Base64.getUrlEncoder().withoutPadding().encodeToString(proof)),
                        "transportProof" to str(Base64.getUrlEncoder().withoutPadding().encodeToString(nativeProof)),"storeId" to uuid(storeId),"projectId" to uuid(project),
                        "controllerId" to uuid(f.controller),"hostId" to uuid(f.intended.nativeHostId),"principalId" to uuid(planner),"credentialId" to uuid(plannerKey),"token" to str(plannerToken),
                        "assignmentId" to uuid(f.assignment),"reserveJSON" to str(codec.encodeCommand(reserve).decodeToString()),
                        "workerPrincipalId" to uuid(f.worker),"workerCredentialId" to uuid(f.workerKey),"delegationId" to uuid(f.delegation),"enrollKey" to uuid(id(59502)),"bindKey" to uuid(id(59503)))
                    val script=Path.of(requireNotNull(System.getenv("WRITHELM_NATIVE_JS"))).resolve("tests/worker-preparation-client.js")
                    val cooperativeFailure=java.util.concurrent.atomic.AtomicReference<Throwable?>()
                    val cooperativeThread=if(!successorCooperative)null else Thread {
                        try {
                            val installed=root.resolve("installed");val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(220)
                            while(!Files.exists(installed.resolve("successor-ready-for-cooperative.json"))&&System.nanoTime()<deadline)Thread.sleep(100)
                            check(Files.exists(installed.resolve("successor-ready-for-cooperative.json")))
                            val result=identityCodec.decodeReference(Files.readAllBytes(installed.resolve("successor-result.json")))
                            val current=app.coordinationCapture(plannerToken,project).work
                            val producer=(current.resolve(result).payload as WResultsPayload).value
                            val subject=producer.assignment;check(subject.generation==1L)
                            var seq=59700
                            fun state()=app.coordinationCapture(plannerToken,project).work
                            fun publish(op:dev.writhelm.core.work.WorkOperation):WorkReference? {
                                val settled=assertIs<CommandResult.Settled>(app.execute(plannerToken,codec.encodeCommand(WorkCommand(id(seq++),project,op))))
                                val outcome=assertIs<LogicalOutcome.Success>(settled.receipt.outcome,"${op.name}: ${settled.receipt.outcome}")
                                val r=H1Catalog.result(outcome.operation,outcome.result);val family=H1Catalog.family(r.family)
                                return if(family.mutable)null else state().reference(family,identityCodec.decodeKey(family,StrictJson.encode(r.key)))
                            }
                            val notice=dev.writhelm.core.knowledge.Utf8Content.fromText("Blocker fixture resolved; continue.")
                            val explanation=dev.writhelm.core.knowledge.Utf8Content.fromText("Explicit model-free condition for the exact successor; no new task or result acceptance.")
                                val input=WSourceVariant1Value(WSourceVariant1("artifact",snapshot))
                                val run=checkCustody.compare(id(59600),"counter.txt",dev.writhelm.core.knowledge.Utf8Content.fromText("counter=0\n"),
                                    result,id(59603),listOf(WSignificantInput(input,"Exact declared unchanged counter input")))
                                val evidence=WEvidence(listOf(WSourceVariant2Value(WSourceVariant2("work",result))),
                                    listOf(WSignificantInput(input,"Exact declared unchanged counter input")),"owned-file-byte-comparison-v1","pure",
                                    WorkBodyReference(run.environment.digest,run.environment.sizeBytes),run.runId,run.outcome,
                                    listOf(WorkBodyReference(run.report.digest,run.report.sizeBytes)),listOf(WEvidenceClauseCasesItem(input,"C01","actual counter-byte comparison")),
                                    listOf("Mechanical fixture; native safety/exclusion qualification remains synthetic"),
                                    WorkBodyReference(run.report.digest,run.report.sizeBytes))
                                val evidenceCommand=WorkCommand(id(59606),project,CRecordEvidenceOperation(CRecordEvidence(WorkKey.Id(project,id(59604)),
                                    decodeCRecordEvidenceData(encodeWEvidence(evidence)),
                                    listOf(run.report,run.environment).filter {it.digest !in state().bodies}.map {CRecordEvidenceBodiesItem(it.digest,it.text())})))
                                Files.write(installed.resolve("cooperative-evidence-command.json"),codec.encodeCommand(evidenceCommand))
                                val evidenceDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(30)
                                while(!Files.exists(installed.resolve("cooperative-evidence-result.json"))&&System.nanoTime()<evidenceDeadline)Thread.sleep(100)
                                val evidenceReply=StrictJson.decode(Files.readAllBytes(installed.resolve("cooperative-evidence-result.json"))) as JObject
                                assertEquals(str("success"),(evidenceReply.entries.getValue("outcome") as JObject).entries.getValue("kind"))
                                val evidenceRef=state().reference(WorkFamily.EVIDENCE,WorkKey.Id(project,id(59604)))
                                checkCustody.bind(evidenceRef,evidence)
                            val condition=requireNotNull(publish(CRecordConditionOperation(CRecordCondition(WorkKey.Id(project,id(59602)),
                                CRecordConditionData(f.task,subject,f.task,WorkBodyReference(explanation.digest,explanation.sizeBytes),
                                    WConditionAssessorVariant0Value(WConditionAssessorVariant0("controller",f.controller)),listOf(id(97)),
                                    listOf(WSourceVariant2Value(WSourceVariant2("work",result))),
                                    CRecordConditionDataConsumerNotice(notice.digest,notice.sizeBytes.toLong()),
                                    state().reference(WorkFamily.VERIFICATION_PLANS,f.plan),emptyList(),emptyList()),
                                listOf(explanation,notice).map {CRecordConditionBodiesItem(it.digest,it.text())}))))
                            ConnectedWorkEngine(app,project,{plannerToken},connectedPreparation,control,
                                LinuxConnectedCustody(root.resolve("cooperative-engine"))).use { engine ->
                                engine.tick();engine.awaitIdle()
                                assertEquals("paused",state().assignment(subject.assignmentId).state,engine.holds.toString())
                                val assessment=dev.writhelm.core.knowledge.Utf8Content.fromText("Designated fixture controller confirms only the observed unchanged bytes, not result acceptance.")
                                publish(CConfirmConditionOperation(CConfirmCondition(WorkKey.Id(project,id(59605)),
                                    CConfirmConditionData(condition,result,listOf(evidenceRef),WorkBodyReference(assessment.digest,assessment.sizeBytes),
                                        "resolved",emptyList(),emptyList(),null),listOf(CConfirmConditionBodiesItem(assessment.digest,assessment.text())))))
                                engine.tick();engine.awaitIdle()
                                assertEquals("active",state().assignment(subject.assignmentId).state,engine.holds.toString())
                                val continuations=state().records.values.filter {(it.payload as? WContinuationsPayload)?.value?.assignment==subject}
                                assertEquals(1,continuations.size)
                                val c=(continuations.single().payload as WContinuationsPayload).value
                                assertEquals("resume-confirmed",c.phase)
                                Files.write(installed.resolve("cooperative-complete.json"),StrictJson.encode(obj("canonicalCooperativeResume" to JBoolean(true),
                                    "nativeMessageId" to str(c.nativeMessageId),"executionGeneration" to str("1"),
                                    "binding" to StrictJson.decode(identityCodec.encodeReference(c.binding)))))
                            }
                        }catch(error:Throwable){
                            cooperativeFailure.set(error)
                            Files.writeString(root.resolve("installed/cooperative-failure.txt"),error.stackTraceToString())
                        }
                    }.also {it.isDaemon=true;it.start()}
                    if(canonicalStartupFault!=null){
                        val owned=mutableListOf<Process>()
                        fun spawn(recovery:Int?=null):Process{
                            val p=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),"--max-old-space-size=128",script.toString())
                                .redirectError(root.resolve("startup-process-${recovery?:0}.stderr").toFile()).start()
                            owned+=p
                            p.outputStream.use {it.write(StrictJson.encode(obj(*cfg.entries.map{it.key to it.value}.toTypedArray(),
                                "canonicalStartupFault" to str(canonicalStartupFault),
                                "recoveryControlOrigin" to str("http://127.0.0.1:${recoveryControl?.address?.port?:1}"),
                                "canonicalStartupRecovery" to (recovery?.let{num(it)}?:JNull)),65536))}
                            return p
                        }
                        try{
                            val original=spawn()
                            val barrier=root.resolve("startup-fault-ready.json")
                            val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(60)
                            while(!Files.exists(barrier)&&original.isAlive&&System.nanoTime()<deadline)Thread.sleep(50)
                            assertTrue(Files.exists(barrier),"Startup fault not reached; inspect $root")
                            val saved=(StrictJson.decode(Files.readAllBytes(root.resolve("startup-fault-original.json"))) as JObject).entries
                            assertEquals(canonicalStartupFault,saved.getValue("point").string())
                            assertTrue(original.isAlive);original.destroyForcibly()
                            assertTrue(original.waitFor(10,TimeUnit.SECONDS));assertNotEquals(0,original.exitValue())
                            var permissions=saved.getValue("permissionUpdates").long()
                            var prompts=saved.getValue("wakes").long()
                            var receivers=saved.getValue("receivers").long()
                            var trees=saved.getValue("trees").long()
                            var afterFirst:dev.writhelm.core.store.GitOid?=null
                            for(recovery in 1..2){
                                val child=spawn(recovery)
                                val output=child.inputStream.readNBytes(4097)
                                assertTrue(child.waitFor(60,TimeUnit.SECONDS))
                                assertEquals(0,child.exitValue(),Files.readString(root.resolve("startup-process-$recovery.stderr")))
                                val receipt=(StrictJson.decode(output) as JObject).entries
                                assertEquals(JBoolean(true),receipt.getValue("recovered"))
                                for(key in listOf("assignmentId","sessionID","credentialId"))assertEquals(saved.getValue(key),receipt.getValue(key))
                                assertEquals(str("0"),receipt.getValue("executionGeneration"))
                                permissions+=receipt.getValue("permissionUpdates").long()
                                prompts+=receipt.getValue("wakes").long()
                                receivers+=receipt.getValue("receivers").long()
                                trees+=receipt.getValue("trees").long()
                                val capture=app.coordinationCapture(plannerToken,project)
                                val assignment=capture.work.assignment(uuid(saved.getValue("assignmentId")))
                                assertEquals(if(System.getenv("WRITHELM_TEST_CANONICAL_UNKNOWN_PROBE")=="1")"stopping" else "active",assignment.state)
                                assertEquals(0L,assignment.executionGeneration)
                                if(recovery==1)afterFirst=capture.basis else assertEquals(afterFirst,capture.basis)
                            }
                            // v3 session permission invariant: permissions are set at create and never updated post-start.
                            assertEquals(0L,permissions);assertEquals(1L,prompts)
                            assertEquals(1L,receivers);assertEquals(1L,trees)
                            assertEquals("counter=0\n",Files.readString(source.resolve("counter.txt")))
                            Files.write(root.resolve("startup-fault-parent-witness.json"),StrictJson.encode(obj(
                                "point" to str(canonicalStartupFault),"originalChildExit" to num(original.exitValue()),
                                "originalChildJoined" to JBoolean(true),"freshRecoveryExits" to JArray(listOf(num(0),num(0))),
                                "totalReceiverCreates" to JNumber(receivers),"totalWorktreeCreates" to JNumber(trees),
                                "totalPermissionUpdates" to JNumber(permissions),"totalFixturePrompts" to JNumber(prompts),
                                "secondRecoveryCanonicalHeadUnchanged" to JBoolean(true),"finalCanonicalHead" to str(requireNotNull(afterFirst).hex),
                                "promptContext" to str("fixture-only"))))
                            println("CANONICAL_STARTUP_FAULT_EVIDENCE $root")
                        }finally{
                            owned.filter{it.isAlive}.forEach{it.destroyForcibly()}
                            owned.forEach{assertTrue(it.waitFor(10,TimeUnit.SECONDS))}
                        }
                        return
                    }
                    if(canonicalProcessDeath){
                        fun spawn(recovery:Int?=null):Process{
                            val p=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),"--max-old-space-size=128",script.toString())
                                .redirectError(root.resolve("process-${recovery?:0}.stderr").toFile()).start()
                            p.outputStream.use {it.write(StrictJson.encode(obj(*cfg.entries.map {it.key to it.value}.toTypedArray(),
                                "canonicalProcessDeath" to JBoolean(true),
                                "canonicalNativeDeath" to JBoolean(canonicalNativeDeath),
                                "canonicalProcessRecovery" to (recovery?.let{num(it)}?:JNull),
                                "recoveryControlOrigin" to str("http://127.0.0.1:${recoveryControl!!.address.port}")),65536))}
                            return p
                        }
                        val owned=mutableListOf<Process>()
                        try{
                            val original=spawn();owned+=original
                            val barrier=root.resolve("process-death-ready.json")
                            val deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(60)
                            while(!Files.exists(barrier)&&original.isAlive&&System.nanoTime()<deadline)Thread.sleep(50)
                            assertTrue(Files.exists(barrier),"Restoration death boundary not reached; inspect $root")
                            if(!canonicalNativeDeath)assertTrue(original.isAlive,"The parent must terminate its still-running original child")
                            val ready=(StrictJson.decode(Files.readAllBytes(barrier)) as JObject).entries
                            val saved=(StrictJson.decode(Files.readAllBytes(root.resolve("process-death-original.json"))) as JObject).entries
                            val before=app.coordinationCapture(plannerToken,project)
                            if(canonicalNativeDeath){
                                assertTrue(original.waitFor(60,TimeUnit.SECONDS))
                                assertEquals(0,original.exitValue(),Files.readString(root.resolve("process-0.stderr")))
                                val reply=StrictJson.decode(original.inputStream.readNBytes(4097)) as JObject
                                assertEquals(JBoolean(true),reply.entries.getValue("nativeServerRestarted"))
                                assertTrue(Files.exists(root.resolve("native-reconnect-receipt.json")))
                            }else{
                                original.destroyForcibly()
                                assertTrue(original.waitFor(10,TimeUnit.SECONDS));assertNotEquals(0,original.exitValue())
                            }
                            for(recovery in 1..2){
                                val child=spawn(recovery);owned+=child
                                val output=child.inputStream.readNBytes(4097)
                                assertTrue(child.waitFor(45,TimeUnit.SECONDS))
                                assertEquals(0,child.exitValue(),Files.readString(root.resolve("process-$recovery.stderr")))
                                val receipt=(StrictJson.decode(output) as JObject).entries
                                assertEquals(JBoolean(true),receipt.getValue("recovered"))
                                for(key in listOf("assignmentId","sessionID","intentId","credentialId"))
                                    assertEquals(saved.getValue(key),receipt.getValue(key))
                                assertEquals(str("0"),receipt.getValue("executionGeneration"))
                                assertEquals(0L,receipt.getValue("permissionEffects").long())
                                assertEquals(0L,receipt.getValue("fixtureWakes").long())
                                assertEquals(before.basis,app.coordinationCapture(plannerToken,project).basis)
                            }
                            val work=app.coordinationCapture(plannerToken,project).work
                            val assignment=work.assignment(uuid(ready.getValue("assignmentId")))
                            assertEquals(0L,assignment.executionGeneration);assertEquals("active",assignment.state)
                            assertEquals("counter=0\n",Files.readString(source.resolve("counter.txt")))
                            Files.write(root.resolve("process-death-parent-witness.json"),StrictJson.encode(obj(
                                "boundary" to ready.getValue("boundary"),"originalChildExit" to num(original.exitValue()),
                                "originalChildJoined" to JBoolean(true),"freshRecoveryProcesses" to num(2),
                                "recoveryExitCodes" to JArray(listOf(num(0),num(0))),"canonicalHead" to str(before.basis.hex),
                                "executionGeneration" to str("0"),"newPermissionEffects" to num(0),
                                "nativeServiceSurvived" to JBoolean(!canonicalNativeDeath),"canonicalServiceSurvived" to JBoolean(true),
                                "nativeServerDeathAndRestart" to JBoolean(canonicalNativeDeath),
                                "promptContext" to str("fixture-only"))))
                            println("CANONICAL_PROCESS_DEATH_EVIDENCE $root")
                        }finally{
                            owned.filter{it.isAlive}.forEach{it.destroyForcibly()}
                            owned.forEach{assertTrue(it.waitFor(10,TimeUnit.SECONDS))}
                        }
                        return
                    }
                    val process=ProcessBuilder(requireNotNull(System.getenv("WRITHELM_NODE")),"--max-old-space-size=128",script.toString()).redirectError(root.resolve("client.stderr").toFile()).start()
                    process.outputStream.use { it.write(StrictJson.encode(obj(*cfg.entries.map { it.key to it.value }.toTypedArray(),"frontierStart" to JBoolean(frontierStart),"dependent" to JBoolean(dependent),
                        "canonicalRecoveryRace" to JBoolean(canonicalRecoveryRace),
                        "canonicalInterruption" to JBoolean(canonicalInterruption),
                        "canonicalBindingRace" to JBoolean(canonicalBindingRace),
                        "resultRevoke" to JBoolean(resultRevoke),
                        "resultControl" to JBoolean(resultControl),
                        "recoveryControlOrigin" to str("http://127.0.0.1:${recoveryControl?.address?.port?:1}")),65536)) }
                    val output=process.inputStream.readNBytes(4097);assertTrue(process.waitFor(if(successorCooperative)300 else if(successorStages)240 else 120,TimeUnit.SECONDS))
                    cooperativeThread?.join(5000)
                    cooperativeFailure.get()?.let {throw it}
                    if(dependent && process.exitValue()!=0) {
                        val state=requireNotNull(diagnosticState)
                        state.work.getValue(project).records.values.forEach { row ->
                            val assignment=(row.payload as? WAssignmentsPayload)?.value
                            if(assignment?.task?.taskId==secondTask.taskId)
                                NativeAssignmentPacket.render(state,project,WAssignmentSubject((row.identity.key as WorkKey.Id).id,assignment.executionGeneration))
                        }
                    }
                    assertEquals(0,process.exitValue(),Files.readString(root.resolve("client.stderr")))
                    val result=(StrictJson.decode(output) as JObject).entries
                    assertEquals(JBoolean(true),result.getValue("passiveAndBound"));assertEquals(if(dependent)3L else if(start)1L else 0L,result.getValue("wakes").long())
                    actualAssignment=uuid(result.getValue("assignmentId"))
                    val a=app.coordinationCapture(plannerToken,project).work.assignment(actualAssignment!!)
                    if(canonicalBindingRace){
                        assertEquals(listOf("rebind-refused","revoke-binding"),ownerActions)
                        assertEquals(0L,a.executionGeneration)
                        println("CANONICAL_BINDING_RACE_EVIDENCE $root")
                    }
                    if(canonicalInterruption){
                        val matrix=(StrictJson.decode(Files.readAllBytes(root.resolve("canonical-interruption-matrix.json"))) as JObject).entries
                        assertEquals(0L,a.executionGeneration)
                        assertEquals(7,(matrix.getValue("cases") as JArray).values.size)
                        assertEquals(emptyList(),ownerActions)
                        println("CANONICAL_INTERRUPTION_EVIDENCE $root")
                    }
                    if(canonicalRecoveryRace){
                        assertEquals(if(System.getenv("WRITHELM_TEST_WORK_NARROWING")=="1")
                            listOf("narrow-work-dispatch","restore-work-dispatch")
                            else if(System.getenv("WRITHELM_TEST_NARROWING_RELEASE")=="1")
                            listOf("narrow-read-only","restore-narrowed","revoke-credential")
                            else listOf("withdraw","restore","revoke-credential"),ownerActions)
                        assertEquals(0L,a.executionGeneration)
                        val race=(StrictJson.decode(Files.readAllBytes(root.resolve(
                            if(System.getenv("WRITHELM_TEST_WORK_NARROWING")=="1")"canonical-work-narrowing.json" else "canonical-recovery-race.json"))) as JObject).entries
                        assertNotEquals(uuid(race.getValue("credentialId")),plannerKey)
                        println("CANONICAL_RECOVERY_RACE_EVIDENCE $root")
                    }
                    assertEquals(if(System.getenv("WRITHELM_TEST_WORK_NARROWING")=="1")"stopping" else if(start&&(!successorPreparation||successorHandoff))"active" else "bound",a.state);assertNotNull(a.binding);assertNotNull(a.delegationId)
                      if(successorPreparation){
                          assertEquals(1,a.executionGeneration)
                          assertEquals(JBoolean(true),result.getValue("successorPrepared"))
                          assertEquals(JBoolean(true),result.getValue("predecessorCredentialHeld"))
                          assertEquals(1,result.getValue("successorPreparationWorktreeCount").long())
                          assertEquals(0,result.getValue("successorPrompts").long())
                          if(successorHandoff){
                              assertEquals(JBoolean(true),result.getValue("inheritedContextHeld"))
                              assertEquals(JBoolean(true),result.getValue("currentGenerationContextRestored"))
                              assertEquals(JBoolean(true),result.getValue("completedStagePreserved"))
                              assertEquals(JBoolean(true),result.getValue("hostColdContextRestored"))
                              assertEquals(1,result.getValue("successorNormalPrompts").long())
                              if(successorStages){
                                  assertEquals(1,result.getValue("successorStageEffects").long())
                                  assertEquals(2,result.getValue("providerRequests").long())
                                  assertEquals(JBoolean(true),result.getValue("successorResultOriginalReplayed"))
                                  val ref=identityCodec.decodeReference(StrictJson.encode(result.getValue("successorResult")))
                                  val retained=(app.coordinationCapture(plannerToken,project).work.resolve(ref).payload as WResultsPayload).value
                                  assertEquals(WAssignmentSubject(requireNotNull(actualAssignment),1),retained.assignment)
                                  if(successorCooperative){
                                      assertEquals(JBoolean(true),result.getValue("canonicalCooperativeResume"))
                                      assertEquals(1,result.getValue("continuedNativeOriginalCount").long())
                                  }
                              }
                          }
                      }
                     if(installedStages){
                         assertEquals(JBoolean(true),result.getValue("canonicalStages"))
                         if(productionRouting){
                             assertEquals(JBoolean(true),result.getValue("productionRouting"))
                             assertEquals(0,result.getValue("fixtureRelayCalls").long())
                             if(workerCompaction){
                                 assertEquals(JBoolean(true),result.getValue("compacted"))
                                  assertEquals(JBoolean(true),result.getValue("coldContextRestored"))
                                  assertEquals(JBoolean(true),result.getValue("hostColdContextRestored"))
                                 assertEquals(2,result.getValue("providerRequests").long())
                             }
                         }
                          assertEquals(if(successorStages)2 else 1,a.checkpoint?.let { (app.coordinationCapture(plannerToken,project).work.resolve(it).payload as WCheckpointsPayload).value.stageResults.size })
                         savedStageCheckpoint=a.checkpoint
                     }
                    if(dependent) {
                        val current=app.coordinationCapture(plannerToken,project).work
                        val child=current.records.values.mapNotNull { (it.payload as? WAssignmentsPayload)?.value }.single { it.task.taskId==secondTask.taskId }
                        assertEquals(secondTask.copy(revision=1),child.task);assertEquals("active",child.state)
                        assertNotEquals(a.workspaceId,child.workspaceId)
                        assertEquals(1,current.records.values.count { (it.payload as? WDispatchClosurePayload)?.automatic==true })
                        val slow=current.records.values.mapNotNull { (it.payload as? WAssignmentsPayload)?.value }.single { it.task==slowTask }
                        assertEquals("active",slow.state)
                        assertEquals(setOf(f.task,secondTask.copy(revision=1),slowTask),
                            current.records.values.mapNotNull { (it.payload as? WResultsPayload)?.value?.task }.toSet())
                    }
                     if(planned) {
                        val current=app.coordinationCapture(plannerToken,project).work
                        val attempt=(current.record(WorkFamily.DISPATCH_ATTEMPTS,WorkKey.Id(project,preparationId)).payload as WDispatchAttemptPayload).value
                        if(!conflict)assertEquals(a.task,(attempt.reservation.operation as CReserveAssignmentOperation).value.task)
                        if(!frontier&&!conflict)assertEquals(a.workspaceId,(attempt.reservation.operation as CReserveAssignmentOperation).value.workspaceId)
                        else assertEquals(2,current.records.values.count { it.payload is WDispatchAttemptPayload })
                        if(parallel) {
                            assertEquals(2,current.records.values.count { it.payload is WDispatchAttemptPayload })
                            assertEquals(if(conflict)1 else 2,current.records.values.count { (it.payload as? WAssignmentsPayload)?.value?.state=="bound" })
                            assertEquals(if(conflict)1 else 2,current.records.values.count { (it.payload as? WClaimsPayload)?.value?.state=="held" })
                        }
                    }
                    assertEquals("counter=0\n",Files.readString(source.resolve("counter.txt")))
                    if(diff && holdRetention && !resultControl) {
                        assertTrue(app.coordinationCapture(plannerToken,project).work.records.values.none { it.payload is WResultsPayload })
                    } else if(diff) {
                        val resultId=uuid(result.getValue("resultId"));val work=app.coordinationCapture(plannerToken,project).work
                        val ref=work.reference(WorkFamily.RESULTS,WorkKey.Id(project,resultId));val record=(work.resolve(ref).payload as WResultsPayload).value
                        val read=WrithelmService(app).read(plannerToken,codec.encodeRead(WorkRead.Body(project,record.changes.digest,WorkRead.Exact(project,ref.identity,ref.digest,null))))
                        assertEquals(200,read.status)
                        savedResult=ref; savedReport=((read.value as JObject).entries.getValue("data") as JObject).entries.getValue("body").string()
                        assertTrue(requireNotNull(savedReport).contains("+counter=1"))
                        // Planner-side bearing check against actual retained Git objects, independent
                        // of the worker's success label and the adapter's reported diff digest.
                        val actualDiff=git("diff","--no-ext-diff","--no-textconv","--no-color","--binary","--full-index",
                            requireNotNull(snapshot.commit).hex,requireNotNull(record.artifacts.single().commit).hex,"--")
                        assertEquals(actualDiff,requireNotNull(savedReport).trim())
                        assertEquals(record.changes.digest,Digest.of(requireNotNull(savedReport).toByteArray()))
                        assertEquals(record.changes.byteLength,requireNotNull(savedReport).toByteArray().size)
                        if(dependent) {
                            val inputs=app.candidateAssemblyInputs(plannerToken,project,f.controller,listOf(ref))
                            assertEquals(ref,inputs.single().reference)
                            assertEquals(record.artifacts.single(),inputs.single().result)
                            assertFailsWith<AppAccessFault> { app.candidateAssemblyInputs(token(f.workerKey),project,f.controller,listOf(ref)) }
                            assertFailsWith<WorkFault> { app.candidateAssemblyInputs(plannerToken,project,f.controller,listOf(ref,ref)) }
                        }
                    }
                 }finally{recoveryControl?.stop(0);runBlocking { adapter.mcp.close() };server.stop(0,5000);endpoint.close()}
            }

             if(installedStages){
                 // The installed host/native transport and original app are stopped.
                 H1Application.open(storeRoot,storeId,options).use { cold ->
                     val current=cold.coordinationCapture(plannerToken,project).work
                     val checkpoint=requireNotNull(savedStageCheckpoint)
                     assertEquals(checkpoint,current.assignment(requireNotNull(actualAssignment)).checkpoint)
                     val data=(current.resolve(checkpoint).payload as WCheckpointsPayload).value
                      assertEquals(if(successorStages)listOf(id(59530),id(59531))else listOf(id(59530)),data.stageResults.map { it.stageId })
                     assertEquals("unfinished",data.handoff)
                      assertTrue(data.stageResults.all { snapshot.commit==it.commits.single().commit })
                      assertEquals(if(successorPreparation&&!successorHandoff)"bound" else "active",current.assignment(requireNotNull(actualAssignment)).state)
                      if(successorPreparation)assertEquals(1,current.assignment(requireNotNull(actualAssignment)).executionGeneration)
                 }
             }
             if(planned) {
                H1Application.open(storeRoot,storeId,options).use { app ->
                    val current=app.coordinationCapture(plannerToken,project).work
                    val attempt=(current.record(WorkFamily.DISPATCH_ATTEMPTS,WorkKey.Id(project,id(59504))).payload as WDispatchAttemptPayload).value
                    if(!frontier&&!conflict)assertEquals(actualAssignment,(attempt.reservation.operation as CReserveAssignmentOperation).value.assignmentId)
                     assertEquals(if(start&&(!successorPreparation||successorHandoff))"active" else "bound",current.assignment(actualAssignment!!).state)
                    if(diff && holdRetention && !resultControl) {                        assertTrue(current.records.values.none { it.payload is WResultsPayload })
                    } else if(diff) {
                        val ref=requireNotNull(savedResult)
                        assertEquals(ref,current.reference(WorkFamily.RESULTS,ref.identity.key))
                        val record=(current.resolve(ref).payload as WResultsPayload).value
                        val selector=WorkRead.Exact(project,ref.identity,ref.digest,null)
                        val service=WrithelmService(app)
                        assertEquals(200,service.read(plannerToken,codec.encodeRead(selector)).status)
                        val read=service.read(plannerToken,codec.encodeRead(WorkRead.Body(project,record.changes.digest,selector)))
                        assertEquals(200,read.status)
                        assertEquals(savedReport,((read.value as JObject).entries.getValue("data") as JObject).entries.getValue("body").string())
                    }
                    if(parallel)assertEquals(if(conflict)1 else 2,current.records.values.count { (it.payload as? WAssignmentsPayload)?.value?.state=="bound" })
                }
                if(!conflict)RuntimeOwner.acquire(storeRoot).use { owner ->
                    val git=NativeGit(owner);git.qualify();git.verifyRepository()
                    fun created(path:String)=git.call(listOf("log","--diff-filter=A","--format=%H","--",path)).checked().decodeToString().trim().also { assertTrue(it.matches(Regex("[0-9a-f]{40}"))) }
                    val attemptPath=identityCodec.recordPath(WorkRecordIdentity(WorkFamily.DISPATCH_ATTEMPTS,WorkKey.Id(project,id(59504))))
                    val assignmentPath=identityCodec.recordPath(WorkRecordIdentity(WorkFamily.ASSIGNMENTS,WorkKey.Id(project,actualAssignment!!)))
                    val earlier=created(attemptPath);val later=created(assignmentPath)
                    assertNotEquals(earlier,later)
                    assertEquals(0,git.call(listOf("merge-base","--is-ancestor",earlier,later)).exit)
                }
            }
        }
    }
}
