// SPDX-License-Identifier: AGPL-3.0-only
// REAL service/Git/custody/bidirectional HTTP; prompt/context/qualification are explicit fixtures.
// Optional canonical race/interruption modes use real pinned native permission/instruction storage.
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import {createServer} from "node:http"
import type { Plugin } from "@opencode/plugin"
import type { OpenCodeClient } from "@opencode/client"
import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"
import { Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { NativeRuntimeClient } from "../src/native-runtime-client.js"
import { NativeCredentialRegistry } from "../src/native-credentials.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { LinuxWorkRequestCustody, registerConnectedWorkTools } from "../src/connected-tools.js"
import { NativePassiveWorkers } from "../src/native-passive-worker.js"
import { LinuxGitWitness } from "../src/linux-git-witness.js"
import { ProtectedNativeBridge } from "../src/native-bridge.js"
import { ConnectedNativeAdapter } from "../src/connected-native.js"
import { listenNativeTransport } from "../src/native-transport.js"
import { contextJSON } from "../src/native-context-codec.js"
import { exactJSON } from "../src/strict-json.js"
import { NativeWorkerPreparation, NativeDispatchFrontier } from "../src/native-worker-preparation.js"
import { NativeInitialAdapter } from "../src/native-initial.js"
import { NativeInitialStart } from "../src/native-initial-start.js"
import { sendContext } from "../src/native-context-protocol.js"
import { NativeResultRetention, NativeCandidateAssembly, NativeCandidateTests, runCandidateChecks, advanceCandidateDelivery } from "../src/native-result-retention.js"
import { resultSubmissionPreflight, loadCandidateDeliveryBootstrap, startCandidateDeliveryLoop } from "../src/native-runtime.js"
import { provisionExecutionDeployment } from "../src/primary-bootstrap.js"

/** Actual installed host + canonical HTTP service. Only model output and the
 * fixture's environment qualification are synthetic; no canonical frame is. */
async function installedCanonicalStages(c:any){
  const {Service}=await import("@opencode/client/service")
  const {OpenCode}=await import("@opencode/client")
  const {promisify}=await import("node:util")
  const {execFile}=await import("node:child_process")
  const {createServer}=await import("node:net")
  const {primaryPolicyStatements,primaryPermissionRules}=await import("../src/primary-policy.js")
  const root=path.join(c.root,"installed"),plugin=path.join(root,"plugin")
  await fs.mkdir(plugin,{recursive:true,mode:0o700})
  await fs.symlink(path.resolve(new URL("../../node_modules",import.meta.url).pathname),path.join(root,"node_modules"))
  const module=(name:string)=>JSON.stringify(new URL("../src/"+name+".js",import.meta.url).href)
  const imports=[
    ["NativeCredentialRegistry","native-credentials"],["NativeRuntimeClient","native-runtime-client"],
    ["LinuxNativeCustody","native-runtime-custody"],["LinuxWorkRequestCustody","connected-tools"],
    ["NativePassiveWorkers","native-passive-worker"],["LinuxGitWitness","linux-git-witness"],
    ["NativeWorkerPreparation","native-worker-preparation"],["NativeInitialAdapter","native-initial"],
    ["NativeInitialStart","native-initial-start"],["ProtectedNativeBridge","native-bridge"],
    ["ConnectedNativeAdapter","connected-native"],["listenNativeTransport","native-transport"],
    ["NativeContextSources","native-context-source"],["NativeWorkerCheckpoints","native-worker-checkpoint"],
    ["NativeResultRetention","native-result-retention"],["provisionExecutionDeployment","primary-bootstrap"],
    ["contextJSON","native-context-codec"],["sendContext","native-context-protocol"],
    ["automaticWorkerLocationResolver,retainAutomaticWorkerRuntime","primary-server"],
    ["createNativeCredentialRegistry","native-host-identity"],["registerAutomaticPrimaryGovernor","native-primary"],
    ["NativeOwnerOrder","native-owner-order"],["automaticWorkerContextReference","primary-server"],
    ["NativeWorkerRestoration","native-worker-restoration"],["nativePrimaryPlugin","primary-server"],
    ["registerAutomaticWorkerContext","context-server"]
  ].map(([symbol,file])=>"import {"+symbol+"} from "+module(file!)+";").join("\n")
  await fs.writeFile(path.join(plugin,"package.json"),JSON.stringify({name:"writhelm-installed-canonical-stages",type:"module",exports:{".":"./probe.js"}}),{mode:0o600})
  await fs.writeFile(path.join(plugin,"probe.js"),`
${imports}
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {Effect,Schema} from 'effect';
import {SessionMessage} from '@opencode/schema/session-message';
import {OpenCode} from '@opencode/client';
import {Model,Provider} from '@opencode/plugin';
const cfg=${JSON.stringify(c)},root=${JSON.stringify(root)},controllerRoot=cfg.root+'/controller-'+cfg.controllerId;
// Track each NativeInitialAdapter by its plugin location (same process, multiple locations).
// A worker session's prompt/context hooks run in its worktree location on that location's
// adapter, so NativeInitialStart must drive deliver/release on that exact instance rather than
// on a separate controller-location adapter whose local gate.held/gate.wait nobody resolves.
const __initialMapKey=Symbol.for('writhelm.nct.stages.initial-by-location');
const __sessionInitialMapKey=Symbol.for('writhelm.nct.stages.initial-by-session');
const __resolverMapKey=Symbol.for('writhelm.nct.stages.resolver-by-location');
globalThis[__sessionInitialMapKey]??=new Map();
const __initialsByLocation=globalThis[__initialMapKey]??(globalThis[__initialMapKey]=new Map());
const __resolversByLocation=globalThis[__resolverMapKey]??(globalThis[__resolverMapKey]=new Map());
if(!NativeInitialAdapter.prototype.register.__nctLocationTracked){
 const __baseRegister=NativeInitialAdapter.prototype.register;
 const __trackedRegister=async function(...args){
  const result=await __baseRegister.apply(this,args);
  const map=globalThis[__initialMapKey],dir=this.ctx.location.directory;
  let set=map.get(dir);if(!set){set=new Set();map.set(dir,set)}
  set.add(this);
  return result;
 };
 __trackedRegister.__nctLocationTracked=true;
 NativeInitialAdapter.prototype.register=__trackedRegister;
}
if(cfg.successorStages)for(const [type,method]of [[NativePassiveWorkers,'resultDiffProof'],[NativePassiveWorkers,'resultRetentionWorktree'],[NativeResultRetention,'retain']]){
 const original=type.prototype[method];
 type.prototype[method]=async function(...args){try{
  const value=await original.apply(this,args);
  if(value===null||value===false)await fs.appendFile(root+'/successor-retention-diagnostics.jsonl',
   JSON.stringify({method,outcome:value})+'\\n',{mode:0o600});
  return value;
 }catch(error){await fs.appendFile(root+'/successor-retention-diagnostics.jsonl',
  JSON.stringify({method,error:String(error.stack??error).slice(0,8192)})+'\\n',{mode:0o600});throw error}};
}
async function installProvider(ctx,baseURL){
 const providerID=Provider.ID.make('stage-fixture');
 await ctx.provider.transform(editor=>editor.add({info:{...Provider.Info.empty(providerID),activation:'enabled',
  package:'@opencode/ai/providers/openai-compatible',settings:{baseURL}},
  models:[{...Model.Info.default(providerID,Model.ID.make('no-call')),limit:{context:8192,output:512}}]}));
}
async function productionWorker(ctx){
 const local=JSON.parse(await fs.readFile(root+'/worker-runtime.json','utf8')),go=JSON.parse(await fs.readFile(root+'/go.json','utf8'));
 const native=OpenCode.make({baseUrl:go.origin,headers:go.headers}),forbidden=[cfg.sourceRoot,cfg.worktreeParent];
 const bootstrap=new LinuxNativeCustody(cfg.root+'/bootstrap',forbidden);await bootstrap.initialize();
 const custody=new LinuxNativeCustody(controllerRoot+'/native',forbidden);await custody.initialize();
 const registry=await createNativeCredentialRegistry(ctx,native,go.origin,custody,
  new NativeRuntimeClient(cfg.origin,cfg.proof,cfg.storeId,cfg.projectId,cfg.controllerId,cfg.hostId),cfg.origin,
  new LinuxWorkRequestCustody(controllerRoot+'/requests',forbidden));
 const tools=new Map();
 const scoped=new Proxy(ctx,{get(target,key){
  if(key==='session')return new Proxy(target.session,{get(session,key){
   if(key!=='hook')return Reflect.get(session,key);
    return (name,callback)=>session.hook(name,async event=>{try{return await callback(event)}catch(error){
    if(cfg.successorHandoff&&event.sessionID==='ses_installed_canonical_successor'&&name==='context'&&
       String(error.stack??error).includes('stageContext')){
      try{await fs.access(root+'/successor-handoff-in-progress');
       await fs.appendFile(root+'/expected-successor-context-holds','1',{mode:0o600});throw error;
     }catch(held){if(held.code!=='ENOENT')throw held}
     }
     if(cfg.successorCooperative&&event.sessionID==='ses_installed_canonical_successor'&&name==='context'&&
       String(error.stack??error).includes('native runtime unavailable or forbidden')){
      try{await fs.access(root+'/cooperative-in-progress');
       await fs.appendFile(root+'/expected-cooperative-context-holds','1',{mode:0o600});throw error;
      }catch(held){if(held.code!=='ENOENT')throw held}
     }
    if(['prompt','context','model.request','compaction'].includes(name))
     await fs.writeFile(root+'/failure.json',JSON.stringify({hook:name,error:String(error.stack??error).slice(0,8192)}),{mode:0o600});
    throw error;
   }});
  }});
  if(key!=='tool')return Reflect.get(target,key);
  return new Proxy(target.tool,{get(tool,key){
   if(key!=='transform')return Reflect.get(tool,key);
   return callback=>tool.transform(editor=>callback(new Proxy(editor,{get(target,key){
    if(key==='add')return definition=>{tools.set(definition.name,definition);return target.add(definition)};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
   }})));
  }});
 }});
 const make=()=>automaticWorkerLocationResolver(scoped,native,cfg.root,bootstrap,cfg.storeId,go.origin,cfg.origin);
 let hostCold;
 try{hostCold=JSON.parse(await fs.readFile(root+'/host-cold-reopen.json','utf8'))}
 catch(error){if(error.code!=='ENOENT')throw error}
 let resolver=make(),lastContext,workerID=hostCold?.sessionID,coldDone=false,coldBusy=false;
 globalThis[__resolverMapKey].set(ctx.location.directory,sid=>resolver.resolve(sid));
 // These are genuine automatic-governor hooks. Any attempt to treat this worker
 // as a controller is a hard failure, not an enrollment fixture response.
 const governor=await registerAutomaticPrimaryGovernor(scoped,bootstrap,
  {openSession:async()=>{await fs.appendFile(root+'/controller-enrollment-attempts','1',{mode:0o600});throw Error('Worker attempted controller enrollment')}},
  async()=>{await fs.appendFile(root+'/controller-enrollment-attempts','1',{mode:0o600});throw Error('Worker attempted controller activation')},id=>resolver.resolve(id));
 await installProvider(ctx,local.baseURL);
 await ctx.session.hook('title',async e=>{e.result='Production routed staged worker'});
 await ctx.session.hook('prompt',async event=>{workerID=event.sessionID;await fs.appendFile(root+'/prompt-count','1',{mode:0o600})});
 await ctx.session.hook('context',async e=>{lastContext=e});
 await ctx.session.hook('model.request',async e=>{
  if(hostCold){await fs.appendFile(root+'/host-cold-model-attempts','1',{mode:0o600});throw Error('Cold recovery must not dispatch a model')}
  if(e.kind!=='primary')return;
  if(!await registry.restore(e.sessionID))throw Error('Current worker credential missing');
  const stage=JSON.parse((await registry.stageContext(e.sessionID)).stageJSON);
  if(stage.completedStageIds.length===0)return;
  if(cfg.successorStages&&e.sessionID==='ses_installed_canonical_successor'){
   if(stage.completedStageIds.length===1){await fs.access(root+'/successor-stage-two-permitted');return}
   if(stage.completedStageIds.length===2){
    try{await fs.writeFile(root+'/worker-successor-stage-result.json',JSON.stringify({stage}),{mode:0o600,flag:'wx'})}
    catch(error){if(error.code!=='EEXIST')throw error}
    throw Error('Deterministic cut after successor remaining stage');
   }
  }
  if(stage.completedStageIds.length!==1||!JSON.stringify(lastContext.system).includes('Second canonical installed boundary'))
   throw Error('Production next request lost canonical stage');
  try{await fs.writeFile(root+'/worker-result.json',JSON.stringify({stage}),{mode:0o600,flag:'wx'})}
  catch(error){if(error.code!=='EEXIST')throw error}
  throw Error('Deterministic cut before second provider dispatch');
 });
 await ctx.tool.transform(editor=>editor.add({name:'writhelm_canonical_stage_checkpoint',
  description:'Mechanical canonical stage fixture, executed through the production worker command surface',
  input:{type:'object',properties:{},additionalProperties:false},options:{codemode:false,permission:'read'},
  execute:async(_input,actual)=>{try{
   await fs.appendFile(root+'/stage-count','1',{mode:0o600});
   if(!await registry.restore(actual.sessionID))throw Error('Current worker credential missing');
   const binding=await registry.inspect(actual.sessionID);
   if(binding?.scope!=='assignment')throw Error('Unbound native worker');
   const signal=actual.signal,channel=await registry.contextChannel(actual.sessionID,signal);
   const reservation=JSON.parse(cfg.reserveJSON).payload,assignment={assignmentId:binding.assignmentId,generation:BigInt(binding.executionGeneration)};
   const publish=async(operation,payload)=>{
    const reply=await sendContext(channel,'commands',contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),operation,payload}),signal);
    if(reply.outcome?.kind!=='success')throw Error(operation+': '+contextJSON(reply));
   };
   const key=()=>({projectId:cfg.projectId,id:randomUUID(),revision:0});
   if(binding.executionGeneration==='0'){
   await publish('update_plan',{key:key(),task:reservation.task,expectedGeneration:null,steps:[],reason:'Canonical stage fixture',
    previousCheckpoint:null,bodies:[],assignment});
   await publish('record_loaded_view',{key:key(),data:{task:reservation.task,manifest:reservation.manifest,assignment,previous:null,
    additions:[],discoveredGaps:[]},bodies:[]});
   }
   const frame=await registry.workerContext(actual.sessionID,signal),observations=await ctx.session.context({sessionID:actual.sessionID});
   const sources=new NativeContextSources(registry,custody),effectCtx={session:{
    context:i=>Effect.tryPromise(async()=>(await ctx.session.context(i)).map(m=>Schema.decodeUnknownSync(SessionMessage.Info)(m))),
    instructions:{entry:{list:i=>Effect.tryPromise(()=>ctx.session.instructions.entry.list(i))}}}};
   const source=await Effect.runPromise(sources.capture(effectCtx,{sessionID:actual.sessionID,model:{providerID:'stage-fixture',id:'no-call'},
    messages:observations.map(m=>({id:m.id}))},frame.profileJSON,'Mechanical fixture observation, not semantic extraction qualification','canonical stage',frame.packet));
   const publisher=new NativeWorkerCheckpoints(registry,sources,custody);
   const inherited=source.artifact.nativeMessages.find(m=>m.messageId==='msg_explicit_successor_handoff_fixture');
   const retainedHandoff=binding.executionGeneration==='1'&&inherited?[{status:'observed',
    text:JSON.parse(inherited.rawJSON).text,sourceMessageIds:[inherited.messageId],obligationIds:frame.obligationIds,
    uncertainty:'Exact controller-selected historical input, not new verification or a norm',exactFragments:[]}]:[];
   const attempt=await publisher.prepare(actual.sessionID,{source:source.artifact,sourceDigest:source.digest,proof:source.proof,gaps:[],pending:[],
    entries:[...retainedHandoff,{status:'observed',text:'Source bytes remain unchanged in this native stage fixture',sourceMessageIds:source.artifact.nativeMessages.map(m=>m.messageId),
     obligationIds:frame.obligationIds,uncertainty:'Producer observation, not independent acceptance',exactFragments:[]}]});
   await publisher.publish(actual.sessionID,attempt,signal);
   const current=await registry.workerContext(actual.sessionID,signal),previous=JSON.parse(current.checkpointJSON);
   const task=JSON.parse(current.packet).flatMap(e=>{try{return [JSON.parse(e.value)]}catch{return []}}).find(r=>r.family==='task-revisions');
   const snapshot={...task.payload.base.code[0],retainedLocatorId:randomUUID()};
   const stage=JSON.parse((await registry.stageContext(actual.sessionID,signal)).stageJSON).currentStage;
   const reportText=binding.executionGeneration==='0'?null:'Both canonical installed stages completed. Result publication, review and acceptance remain outstanding; producer self-check only.';
   const report=reportText===null?previous.payload.report:{digest:createHash('sha256').update(reportText).digest('hex'),byteLength:Buffer.byteLength(reportText)};
   const command=contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),operation:'record_checkpoint',
    payload:{key:{projectId:cfg.projectId,id:randomUUID()},expectedAssignmentGeneration:BigInt(current.recordGeneration),
     bodies:reportText===null?[]:[{digest:report.digest,body:reportText}],
     data:{...previous.payload,report,artifacts:[snapshot],stageResults:[...(previous.payload.stageResults??[]),{stageId:stage.id,result:'Unchanged clean Git stage boundary',
      selfCheck:[{criterion:0,outcome:'passed',report:'Production preflight observes and retains clean Git boundary',evidence:[]}],
      remainingProblems:[],commits:[snapshot]}]}}});
   const tool=tools.get('writhelm_work_command');if(!tool)throw Error('Production worker command is missing');
   const reply=JSON.parse((await tool.execute({json:command},actual)).content);
   if(reply.outcome?.kind!=='success')throw Error('Production checkpoint: '+contextJSON(reply));
   if(cfg.successorStages&&binding.executionGeneration==='1'){
    const final=await registry.workerContext(actual.sessionID,signal);
    const finalCheckpoint=JSON.parse(final.checkpointReferenceJSON),retroKey={projectId:cfg.projectId,id:randomUUID()};
    const retro=await sendContext(channel,'commands',contextJSON({formatVersion:3,projectId:cfg.projectId,
     requestKey:randomUUID(),operation:'record_retrospective',payload:{key:retroKey,data:{task:reservation.task,assignment,
      result:null,outcome:'findings',observations:[{observed:{kind:'work',reference:finalCheckpoint},expectation:null,newExpectation:null,
       consequence:'Exact completed stage boundary retained for result consumers',causeHypothesis:'No causal defect is asserted by this mechanical fixture',
       uncertainty:'Producer observation, not independent acceptance',measure:'retain-case',proposal:null,status:'open',
       normativeDecision:null,effectEvidence:[]}]},bodies:[]}}),signal);
    if(retro.outcome?.kind!=='success')throw Error('Successor retrospective: '+contextJSON(retro));
    const witness=new LinuxGitWitness({path:'/usr/bin/git',sha256:createHash('sha256').update(await fs.readFile('/usr/bin/git')).digest('hex')});
    const info=await native.session.get({sessionID:actual.sessionID});
    const diff=await witness.observeDiff(info.location.directory,cfg.sourceRoot,task.payload.base.code[0],snapshot,signal);
    const text=new TextDecoder('utf-8',{fatal:true}).decode(diff.bytes);
    const submit=contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),operation:'submit_result',
     payload:{key:{projectId:cfg.projectId,id:randomUUID()},data:{task:reservation.task,assignment,manifest:reservation.manifest,
      artifacts:[snapshot],changes:{digest:diff.sha256,byteLength:diff.byteLength},claimedCriteria:[],evidence:[],
      retrospective:{family:'retrospectives',key:retro.outcome.result.key,digest:retro.outcome.result.digest},pending:[]},
      bodies:[{digest:diff.sha256,body:text}]}});
    const result=JSON.parse((await tool.execute({json:submit},actual)).content);
    if(result.outcome?.kind!=='success')throw Error('Successor result: '+contextJSON(result));
    const repeated=JSON.parse((await tool.execute({json:submit},actual)).content);
    if(repeated.outcome?.kind!=='success'||repeated.commandReplayed!==true||
     contextJSON(repeated.outcome.result)!==contextJSON(result.outcome.result))throw Error('Successor result retry lost its original receipt');
    await fs.writeFile(root+'/successor-result.json',JSON.stringify({family:'results',key:result.outcome.result.key,
     digest:result.outcome.result.digest}),{mode:0o600,flag:'wx'});
   }
   const runtime=await resolver.resolve(actual.sessionID);
   let held=false;try{await runtime.admitTool(actual.sessionID,'read')}catch{held=true}
   if(!held)throw Error('Production worker kept stale stage admission');
   await resolver.close();resolver=make();
   const restored=await resolver.resolve(actual.sessionID);await restored.current();
   return {content:'Canonical stage retained via production preflight; continue from the second stage.'};
  }catch(e){await fs.writeFile(root+'/failure.json',JSON.stringify({error:String(e.stack??e)}),{mode:0o600});throw e}}
 }));
  const coldTimer=(cfg.workerCompaction||hostCold&&cfg.successorHandoff)?setInterval(async()=>{
  if(coldBusy||coldDone||!workerID)return;coldBusy=true;
  try{
   const messages=await ctx.session.context({sessionID:workerID});
   const compact=cfg.successorHandoff&&hostCold?
    {metadata:{writhelm:{checkpoint:hostCold.checkpoint}}}:
    messages.find(m=>m.type==='compaction'&&m.metadata?.writhelm?.checkpoint);
   if(!compact)return;
   await native.session.wait({sessionID:workerID});
   await resolver.close();resolver=make();
    const current=await resolver.resolve(workerID);await current.current();
    if(cfg.successorCooperative)await current.admitTool(workerID,'read');
    const reference=automaticWorkerContextReference(controllerRoot,cfg.hostId,ctx.location.directory,workerID);
   if(!reference)throw Error('Restored worker context runtime missing');
   const restored=await new NativeWorkerRestoration(reference.registry,reference.sources).recover(workerID,AbortSignal.timeout(30000));
    if(!restored.safeContextAccess||contextJSON(restored.checkpoint)!==contextJSON(compact.metadata.writhelm.checkpoint)||
      (cfg.successorHandoff?!restored.residual.includes('explicit-controller-selected-fixture-handoff'):
       !restored.residual.includes('First canonical stage completed')||!restored.residual.includes('Second canonical stage remains')))
    throw Error('Cold compaction recovery lost its exact residual/checkpoint');
   await fs.writeFile(root+(hostCold?'/worker-compaction-host-cold.json':'/worker-compaction-cold.json'),JSON.stringify({checkpoint:restored.checkpoint,
    safeContextAccess:restored.safeContextAccess,completedAndRemainingPreserved:true}),{mode:0o600,flag:'wx'});
   coldDone=true;
  }catch(error){coldDone=true;await fs.writeFile(root+'/failure.json',JSON.stringify({error:String(error.stack??error)}),{mode:0o600})}
  finally{coldBusy=false}
 },100):undefined;
 coldTimer?.unref();
 if(cfg.workerCompaction)await ctx.session.hook('compaction',async event=>{
  await fs.writeFile(root+'/compaction-model.json',JSON.stringify({model:event.model,
   messages:event.messages.map(m=>({id:m.id,role:m.role}))}),{mode:0o600});
 });
 return async()=>{if(coldTimer)clearInterval(coldTimer);await governor.close();await resolver.close()};
}
const primary={id:'writhelm-installed-canonical-stages',async setup(ctx){
 if(ctx.location.directory!==cfg.sourceRoot&&cfg.productionRouting)return productionWorker(ctx);
 if(cfg.workerCompaction||cfg.successorHandoff){
  try{await fs.access(root+'/host-cold-reopen.json');return}
  catch(error){if(error.code!=='ENOENT')throw error}
 }
 if(ctx.location.directory!==cfg.sourceRoot){
  const local=JSON.parse(await fs.readFile(root+'/worker-runtime.json','utf8'));
  const go=JSON.parse(await fs.readFile(root+'/go.json','utf8'));
  const native=OpenCode.make({baseUrl:go.origin,headers:go.headers});
  const custody=new LinuxNativeCustody(cfg.root+'/controller-'+cfg.controllerId+'/native',[cfg.sourceRoot,cfg.worktreeParent]);
  await custody.initialize();
  const registry=await createNativeCredentialRegistry(ctx,native,go.origin,custody,
   new NativeRuntimeClient(cfg.origin,cfg.proof,cfg.storeId,cfg.projectId,cfg.controllerId,cfg.hostId),cfg.origin,
   new LinuxWorkRequestCustody(controllerRoot+'/requests',[cfg.sourceRoot,cfg.worktreeParent]));
  await registry.restoreAll();
  const deployment=new LinuxNativeCustody(controllerRoot+'/bootstrap',[cfg.sourceRoot,cfg.worktreeParent]);await deployment.initialize();
  let initial=new NativeInitialAdapter(ctx,native,registry,custody,deployment,'ses_worker_preparation_controller'),lastContext;
  await initial.register();
  const call=async(route,body,signal)=>{
   const response=await fetch(local.baseURL.replace(/\\/v1$/,'')+route,{method:'POST',
    headers:{'Content-Type':'application/json','X-Fixture-Proof':cfg.transportProof},body:JSON.stringify(body),signal});
   const text=await response.text();if(!response.ok)throw Error(text);return JSON.parse(text);
  };
  await installProvider(ctx,local.baseURL);
  await ctx.tool.transform(editor=>editor.add({name:'writhelm_canonical_stage_checkpoint',
   description:'Publish exact canonical stage checkpoint; not independent acceptance',
   input:{type:'object',properties:{},additionalProperties:false},options:{codemode:false,permission:'read'},
   execute:async(_input,actual)=>{try{
    const result=await call('/stage',{sessionID:actual.sessionID,messageID:actual.messageID,id:actual.id},actual.signal);
    let stale=false;try{await initial.admitTool(actual.sessionID,'read')}catch{stale=true}
    if(!stale)throw Error('Worker cached stage admission survived checkpoint');
    await initial.close();initial=new NativeInitialAdapter(ctx,native,registry,custody,deployment,'ses_worker_preparation_controller');
    await initial.register();
    if((await initial.restore())[0]?.phase!=='active-admission-restored')throw Error('Cold worker adapter did not restore');
    return result;
   }catch(e){await fs.writeFile(root+'/failure.json',JSON.stringify({error:String(e.stack??e)}),{mode:0o600});throw e}}
  }));
  await ctx.session.hook('title',async e=>{e.result='Canonical staged worker'});
  await ctx.session.hook('prompt',async e=>{
   if(!initial.managed(e.sessionID)){await registry.restoreAll();await initial.restore()}
   await initial.admitPrompt(e);
   await fs.appendFile(root+'/prompt-count','1',{mode:0o600});
  });
  await ctx.session.hook('context',async e=>{lastContext=e});
  await ctx.session.hook('model.request',async e=>{
   await initial.admitModel(e);
   const stage=JSON.parse((await registry.stageContext(e.sessionID)).stageJSON);
   if(stage.completedStageIds.length===0)return;
   if(stage.completedStageIds.length!==1||!JSON.stringify(lastContext.system).includes('Second canonical installed boundary'))
    throw Error('Next worker request lost exact canonical stage');
   await call('/next',{sessionID:e.sessionID,stage},AbortSignal.timeout(10000));
   throw Error('Deterministic cut before second provider dispatch');
  });
  return async()=>{await initial.close()};
 }
 let busy=false,done=false,initial,transport,providerRequests=0,prompts=0,stageCalls=0,prepared;
 let registry,workers,custody,retention,lastContext,resolveCut,stageHandler,fixtureRelayCalls=0;
 const cut=new Promise(resolve=>{resolveCut=resolve});
 const trap=createServer(async(request,response)=>{
  if(request.url==='/stage'||request.url==='/next'){
   fixtureRelayCalls++;
   if(cfg.productionRouting){response.writeHead(403);response.end('No fixture relay in production routing journey');return}
   try{
    if(request.headers['x-fixture-proof']!==cfg.transportProof)throw Error('Wrong fixture peer');
    let raw='';for await(const b of request){raw+=b;if(raw.length>65536)throw Error('Oversized fixture frame')}
    const value=JSON.parse(raw);if(value.sessionID!==prepared.nativeSessionId)throw Error('Wrong native receiver');
    if(request.url==='/next'){
     const stage=JSON.parse((await registry.stageContext(value.sessionID)).stageJSON);
     if(contextJSON(stage)!==contextJSON(value.stage))throw Error('Stale canonical next stage');
     resolveCut(stage);response.writeHead(200);response.end('{}');return;
    }
    prompts=(await fs.readFile(root+'/prompt-count','utf8')).length;
    const result=await stageHandler({}, {...value,signal:AbortSignal.timeout(45000)});
    response.writeHead(200);response.end(JSON.stringify(result));return;
   }catch(e){response.writeHead(503);response.end(String(e.stack??e));return}
  }
  providerRequests++;
  try{
   let raw='';for await(const b of request)raw+=b;
   const input=JSON.parse(raw),tool=input.tools?.find(t=>t.function?.name==='writhelm_canonical_stage_checkpoint');
   if(cfg.workerCompaction&&providerRequests===2){
    const last=input.messages.filter(m=>m.role==='user').at(-1);
    const text=typeof last?.content==='string'?last.content:last?.content?.filter(p=>p.type==='text').map(p=>p.text).join('');
    const source=JSON.parse(text),basis=JSON.parse(source.basis);
    const result=JSON.stringify({formatVersion:1,entries:[{status:'observed',
     text:'First canonical stage completed. Second canonical stage remains. No additional physical effect has been dispatched.',
     sourceMessageIds:source.nativeMessages.map(m=>m.messageId),obligationIds:basis.remainingObligationIds,
     uncertainty:'Mechanical local response fixture, not independent acceptance',exactFragments:[]}],gaps:[],pending:[]});
    response.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const [delta,finish] of [[{role:'assistant',content:result},null],[{},'stop']])
     response.write('data: '+JSON.stringify({id:'chatcmpl_compaction_fixture',object:'chat.completion.chunk',created:0,model:'no-call',
      choices:[{index:0,delta,finish_reason:finish}]})+'\\n\\n');
    response.end('data: [DONE]\\n\\n');return;
   }
   if((providerRequests!==1&&!(cfg.successorStages&&providerRequests===2))||!tool)throw Error('Unexpected model request or missing captured executor');
   const call={id:'call_canonical_stage_'+providerRequests,type:'function',function:{name:tool.function.name,arguments:'{}'}};
   response.writeHead(200,{'Content-Type':'text/event-stream'});
   for(const [delta,finish] of [[{role:'assistant',tool_calls:[{index:0,...call}]},null],[{},'tool_calls']])
    response.write('data: '+JSON.stringify({id:'chatcmpl_canonical_stage',object:'chat.completion.chunk',created:0,model:'no-call',
      choices:[{index:0,delta,finish_reason:finish}]})+'\\n\\n');
   response.end('data: [DONE]\\n\\n');
  }catch(e){response.writeHead(503);response.end(String(e))}
 });
 await new Promise(resolve=>trap.listen(0,'127.0.0.1',resolve));trap.unref();
 const baseURL='http://127.0.0.1:'+trap.address().port+'/v1';
 await fs.writeFile(root+'/worker-runtime.json',JSON.stringify({baseURL}),{mode:0o600,flag:'wx'});
 await installProvider(ctx,baseURL);
 await ctx.session.hook('title',async event=>{event.result='Canonical installed stages fixture'});
 const stageTool={name:'writhelm_canonical_stage_checkpoint',description:'Publish the exact canonical fixture stage checkpoint, not independent acceptance.',
  input:{type:'object',properties:{},additionalProperties:false},options:{codemode:false,permission:'read'},
  execute:async(_input,actual)=>{try{
   if(actual.sessionID!==prepared.nativeSessionId||++stageCalls!==1)throw Error('Wrong original stage tool');
   const signal=actual.signal,channel=await registry.contextChannel(actual.sessionID,signal);
   const reservation=JSON.parse(cfg.reserveJSON).payload,assignment={assignmentId:prepared.assignmentId,generation:0};
   const publish=async(operation,payload)=>{
    const reply=await sendContext(channel,'commands',contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),operation,payload}),signal);
    if(reply.outcome?.kind!=='success')throw Error(operation+': '+contextJSON(reply));
    return reply;
   };
   const key=()=>({projectId:cfg.projectId,id:randomUUID(),revision:0});
   await publish('update_plan',{key:key(),task:reservation.task,expectedGeneration:null,steps:[],reason:'Continue canonical stages',
    previousCheckpoint:null,bodies:[],assignment});
   await publish('record_loaded_view',{key:key(),data:{task:reservation.task,manifest:reservation.manifest,assignment,previous:null,
    additions:[],discoveredGaps:[]},bodies:[]});
   const frame=await registry.workerContext(actual.sessionID,signal);
   const observations=await ctx.session.context({sessionID:actual.sessionID});
   const effectCtx={session:{context:i=>Effect.tryPromise(async()=>(await ctx.session.context(i)).map(
      message=>Schema.decodeUnknownSync(SessionMessage.Info)(message))),
    instructions:{entry:{list:i=>Effect.tryPromise(()=>ctx.session.instructions.entry.list(i))}}}};
   const source=await Effect.runPromise(sources.capture(effectCtx,{sessionID:actual.sessionID,model:{providerID:'stage-fixture',id:'no-call'},
    messages:observations.map(m=>({id:m.id}))},frame.profileJSON,'Deterministic mechanical fixture observation; no semantic extraction claim',
    contextJSON({canonicalFrame:frame.basis,operation:'stage-boundary'}),frame.packet));
   const publisher=new NativeWorkerCheckpoints(registry,sources,custody);
   const extraction={source:source.artifact,sourceDigest:source.digest,proof:source.proof,gaps:[],pending:[],
    entries:[{status:'observed',text:'The installed stage tool reached its original canonical assignment; source bytes will remain unchanged.',
      sourceMessageIds:source.artifact.nativeMessages.map(m=>m.messageId),obligationIds:frame.obligationIds,
      uncertainty:'Producer observation, not independent acceptance',exactFragments:[]}]};
   const attempt=await publisher.prepare(actual.sessionID,extraction);
   await publisher.publish(actual.sessionID,attempt,signal);
   const current=await registry.workerContext(actual.sessionID,signal),previous=JSON.parse(current.checkpointJSON);
   const rows=JSON.parse(current.packet).flatMap(e=>{try{return [JSON.parse(e.value)]}catch{return []}});
   const task=rows.find(r=>r.family==='task-revisions');
   if(!task||task.payload.stages.length!==2)throw Error('Actual canonical staged task missing');
   const snapshot={...task.payload.base.code[0],retainedLocatorId:randomUUID()};
   const active=await registry.initialContext('ses_worker_preparation_controller',
    {assignmentId:prepared.assignmentId,executionGeneration:'0',bindingJSON:contextJSON(prepared.binding)},startIntent,signal);
   const executionId=JSON.parse(active.assignmentJSON).payload.intendedExecution.executionId;
   await retention.retain({assignmentId:prepared.assignmentId,generation:'0',executionId,snapshot},signal);
   const stage=JSON.parse((await registry.stageContext(actual.sessionID,signal)).stageJSON).currentStage;
   const checkpoint={...previous.payload,artifacts:[snapshot],stageResults:[{stageId:stage.id,result:'Source bytes unchanged at the first installed canonical boundary',
    selfCheck:[{criterion:0,outcome:'passed',report:'Native Git retention/boundary observation confirms a clean tree',evidence:[]}],
    remainingProblems:[],commits:[snapshot]}]};
   await publish('record_checkpoint',{key:{projectId:cfg.projectId,id:randomUUID()},data:checkpoint,
    expectedAssignmentGeneration:BigInt(current.recordGeneration),bodies:[]});
   return {content:'First stage canonically retained; continue from the exact second stage. This is not independent acceptance.'};
  }catch(e){await fs.writeFile(root+'/failure.json',JSON.stringify({error:String(e.stack??e),providerRequests,prompts,stageCalls}),{mode:0o600});throw e}}};
 stageHandler=stageTool.execute;
 await ctx.tool.transform(editor=>editor.add(stageTool));
 const signal=AbortSignal.timeout(cfg.successorCooperative?270000:cfg.successorStages?180000:100000);
 let native,sources,deployment,startIntent;
 const timer=setInterval(async()=>{
  if(busy||done)return;busy=true;
  try{
   const go=JSON.parse(await fs.readFile(root+'/go.json','utf8'));
   native=OpenCode.make({baseUrl:go.origin,headers:go.headers});
   custody=new LinuxNativeCustody(cfg.root+'/controller-'+cfg.controllerId+'/native',[cfg.sourceRoot,cfg.worktreeParent]);await custody.initialize();
   const service=new NativeRuntimeClient(cfg.origin,cfg.proof,cfg.storeId,cfg.projectId,cfg.controllerId,cfg.hostId);
   registry=await createNativeCredentialRegistry(ctx,native,go.origin,custody,service,cfg.origin,new LinuxWorkRequestCustody(controllerRoot+'/requests',
    [cfg.sourceRoot,cfg.worktreeParent]));
   await registry.adopt(cfg.principalId,cfg.credentialId,cfg.token);
   await registry.bind('ses_worker_preparation_controller',cfg.credentialId,cfg.sourceRoot);
   const projects=await native.project.list(),project=projects.find(p=>p.canonical===cfg.sourceRoot);
   if(!project)throw Error('Actual native project missing');
   const git=new LinuxGitWitness({path:'/usr/bin/git',sha256:createHash('sha256').update(await fs.readFile('/usr/bin/git')).digest('hex')});
   workers=new NativePassiveWorkers(native,registry,custody,'ses_worker_preparation_controller',
    {sourceRoot:cfg.sourceRoot,worktreeParent:cfg.worktreeParent,nativeProjectId:project.id,repositoryId:cfg.repositoryId,
     controllerId:cfg.controllerId,hostId:cfg.hostId,agents:{'executor-v1':'build','reviewer-v1':'plan'}},git);
   const bridge=new ProtectedNativeBridge(registry,custody,'ses_worker_preparation_controller',cfg.hostId);
   const connected=new ConnectedNativeAdapter(ctx,native.session,bridge,cfg.hostId);
   deployment=new LinuxNativeCustody(controllerRoot+'/bootstrap',[cfg.sourceRoot,cfg.worktreeParent]);await deployment.initialize();
   const globalBootstrap=new LinuxNativeCustody(cfg.root+'/bootstrap',[cfg.sourceRoot,cfg.worktreeParent]);await globalBootstrap.initialize();
   await retainAutomaticWorkerRuntime(globalBootstrap,{storeId:cfg.storeId,projectId:cfg.projectId,controllerId:cfg.controllerId,
    hostId:cfg.hostId,root:controllerRoot,controllerSessionID:'ses_worker_preparation_controller',sourceRoot:cfg.sourceRoot,
    nativeOrigin:go.origin,serviceOrigin:cfg.origin,serviceProof:cfg.proof,ownerOrderRoot:cfg.root});
   await deployment.retain('passive-profile','current',contextJSON({formatVersion:1,repositoryId:cfg.repositoryId,
    worktreeParent:cfg.worktreeParent,git:{path:'/usr/bin/git',sha256:createHash('sha256').update(await fs.readFile('/usr/bin/git')).digest('hex')},
    agents:{'executor-v1':'build','reviewer-v1':'plan'}}));
    initial=new NativeInitialAdapter(ctx,native,registry,custody,deployment,'ses_worker_preparation_controller',
     sid=>connected.owns(sid),undefined,undefined,
     (sid,binding)=>connected.sameBindingCooperativelyPaused(sid,binding),
     (sid,binding)=>connected.continuedPacketMatches(sid,binding));await initial.register();
   sources=new NativeContextSources(registry,custody);
   retention=new NativeResultRetention(cfg.sourceRoot,custody,git,
    (request,abort)=>registry.retentionPermit(prepared.nativeSessionId,request,abort),
    (request,abort)=>workers.resultRetentionWorktree(request.assignmentId,request.generation,request.executionId,contextJSON(request.snapshot),abort));
   transport=await listenNativeTransport(cfg.transportOrigin,Buffer.from(cfg.transportProof,'base64url'),bridge,connected,sources,workers,initial,undefined,retention);
   const payload=JSON.parse(cfg.reserveJSON).payload,driver=new NativeWorkerPreparation(registry,workers,custody,
    'ses_worker_preparation_controller',{projectId:cfg.projectId,controllerId:cfg.controllerId,hostId:cfg.hostId,worktreeParent:cfg.worktreeParent});
   const selection=contextJSON({task:payload.task,manifest:payload.manifest,profile:payload.profile,resources:payload.resources,reviewSubjects:[]});
   if(cfg.productionRouting){
    const orderStore=new LinuxNativeCustody(cfg.root+'/owner-orders',[cfg.sourceRoot,cfg.worktreeParent]);await orderStore.initialize();
    const order=new NativeOwnerOrder(orderStore,{storeId:cfg.storeId,projectId:cfg.projectId,controllerId:cfg.controllerId,sessionID:'ses_worker_preparation_controller'});
    const frame=await registry.dispatchContext('ses_worker_preparation_controller',cfg.planId,signal);
    const task=JSON.parse(frame.entries[0].taskJSON);
    const proposed=await order.propose({proposalId:randomUUID(),planRefJSON:cfg.planRefJSON,tasks:[{
     taskJSON:contextJSON({family:'task-revisions',key:task.key,digest:createHash('sha256').update(contextJSON(task)).digest('hex')}),after:[]}]});
    // Explicit owner-channel FIXTURE selection; never executed by a model tool.
    await order.select(proposed.proposalId,proposed.proposalDigest,null);
   }
   prepared=cfg.planned?await driver.runPlannedController(selection,cfg.preparationId,{planRefJSON:cfg.planRefJSON},signal):
    await driver.runController(selection,cfg.preparationId,signal);
   if(prepared.phase!=='binding-confirmed')throw Error('Preparation failed: '+contextJSON(prepared));
   const before=await native.session.context({sessionID:prepared.nativeSessionId});
   if(before.length||prompts||providerRequests)throw Error('Passive preparation woke the native session');
   const frame=await registry.controllerContext('ses_worker_preparation_controller',contextJSON(payload.profile),signal);
   const p=JSON.parse(frame.profileRecordJSON).payload;
   await provisionExecutionDeployment({root:controllerRoot,projectId:cfg.projectId,forbiddenAreas:[cfg.sourceRoot,cfg.worktreeParent],
    profileRecordJSON:frame.profileRecordJSON,executionJSON:contextJSON({formatVersion:1,profileKeyJSON:contextJSON(payload.profile),
     model:{providerID:'stage-fixture',id:'no-call'},baseURL,routeID:'fixture',effortOptionKey:null,nativeOptions:{maxTokens:512}}),
    contextPolicyJSON:contextJSON({formatVersion:1,profileKeyJSON:contextJSON(payload.profile),policyId:p.compactionPolicyId,
     nativeProfileId:p.nativeProfileId,auto:true,background:false,keepTokens:2048,bufferTokens:1024})});
   await ctx.session.hook('prompt',async e=>{if(e.sessionID===prepared.nativeSessionId)prompts++});
   await ctx.session.hook('context',async e=>{if(e.sessionID===prepared.nativeSessionId)lastContext=e});
   const sourceModel=async e=>{
    if(e.sessionID!==prepared.nativeSessionId)return;
    if(providerRequests===0)return;
    const stage=JSON.parse((await registry.stageContext(e.sessionID,signal)).stageJSON);
    if(stage.completedStageIds.length!==1||!JSON.stringify(lastContext.system).includes('Second canonical installed boundary'))
      throw Error('Next native request lost canonical stage after recovery');
    resolveCut(stage);throw Error('Deterministic cut before second provider dispatch');
   };
   await ctx.session.hook('model.request',sourceModel);
   const __adapterForSession=async sid=>{
    const sessionCache=globalThis[__sessionInitialMapKey];
    const cached=sessionCache.get(sid);
    if(cached&&!cached.closed)return cached;
    const dir=(await native.session.get({sessionID:sid})).location.directory;
    const map=globalThis[__initialMapKey],resolvers=globalThis[__resolverMapKey];
    const deadline=Date.now()+30000;
    let w;
    while(!w&&Date.now()<deadline){
     const live=()=>[...(map.get(dir)??[])].filter(a=>!a.closed);
     w=live().find(a=>a.managed(sid))??live().find(a=>a.gates.size===0);
     if(!w){
      // Location plugins load on demand under their own directory header; productionRouting
      // creates its per-session initial adapter inside resolver.resolve(sessionID).
      try{await OpenCode.make({baseUrl:go.origin,headers:{...go.headers,'x-opencode-directory':dir}}).agent.list()}catch{}
      const resolveHere=resolvers.get(dir);
      if(resolveHere){
       const before=new Set(map.get(dir)??[]);
       try{await resolveHere(sid)}catch{}
       const after=live();
       w=after.find(a=>a.managed(sid))??after.find(a=>!before.has(a)&&a.gates.size===0)??(after.length===1?after[0]:undefined);
      }else{
       const after=live();
       w=after.find(a=>a.managed(sid))??(after.length===1?after[0]:undefined);
      }
     }
     if(!w)await new Promise(resolve=>setTimeout(resolve,200));
    }
    if(!w||w.closed)throw Error('Worktree initial adapter unavailable for '+dir+' session '+sid);
    if(!w.__nctGateCursorGuard){
     // Serialize restore() and release() on this location adapter so a concurrent hook's
     // restore() (retried by automaticWorkerLocationResolver.current() while the gate is closed)
     // cannot re-close gate.closed after release() already resolved gate.wait. Once released, a
     // session's restore() is a no-op. Inside restore, this.release calls baseRelease directly
     // (no re-entrant queue deadlock); outer callers always enter the single queue.
     w.__nctGateCursorGuard=true;
     const baseRelease=w.release.bind(w),baseRestore=w.restore.bind(w);
     const proxyForRestore=new Proxy(w,{get(t,k){if(k==='release')return baseRelease;const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(t):v}});
     let tail=Promise.resolve();
     const enqueue=fn=>{const p=tail.then(fn,fn);tail=p.then(()=>{},()=>{});return p};
     w.release=s=>enqueue(()=>baseRelease(s));
     w.restore=(...args)=>enqueue(()=>{if(args[0]!==undefined&&w.released(args[0]))return [];return baseRestore.apply(proxyForRestore,args)});
    }
    sessionCache.set(sid,w);
    return w;
   };
   const __adapterForSubject=async(subject,intentId)=>{
    const frame=await registry.initialContext('ses_worker_preparation_controller',subject,intentId);
    return __adapterForSession(JSON.parse(frame.envelopeJSON).nativeSessionId);
   };
   const locationInitial={
    prepare:(subject,intentId)=>__adapterForSubject(subject,intentId).then(w=>w.prepare(subject,intentId)),
    prepareLaunch:(subject,intentId)=>__adapterForSubject(subject,intentId).then(w=>w.prepareLaunch(subject,intentId)),
    deliver:(subject,intentId)=>__adapterForSubject(subject,intentId).then(w=>w.deliver(subject,intentId)),
    witness:intentId=>initial.witness(intentId),
    awaitBoundary:(sid,abort)=>__adapterForSession(sid).then(w=>w.awaitBoundary(sid,abort)),
    release:sid=>__adapterForSession(sid).then(w=>w.release(sid)),
   };
   const starter=new NativeInitialStart(registry,locationInitial,custody,deployment,'ses_worker_preparation_controller',cfg.projectId);
   const started=await starter.runController(contextJSON({assignment:prepared.assignmentSelector,binding:prepared.binding}),cfg.startId,signal);
   if(started.phase!=='active-admission-confirmed')throw Error('Canonical start failed: '+contextJSON(started));
   startIntent=started.intentId;
   const observedCut=cfg.productionRouting?(async()=>{
    const until=Date.now()+65000;while(Date.now()<until){
     try{const observation=JSON.parse(await fs.readFile(root+'/worker-result.json','utf8'));
      const current=JSON.parse((await registry.stageContext(prepared.nativeSessionId,signal)).stageJSON);
      if(contextJSON(current)!==contextJSON(observation.stage))throw Error('Worker observation is stale');
      return current
     }catch(e){if(e.code!=='ENOENT')throw e}
     await new Promise(resolve=>setTimeout(resolve,100))
    }throw Error('Production worker next-stage timeout');
   })():cut;
   const stage=await Promise.race([observedCut,new Promise((_,reject)=>setTimeout(()=>reject(Error('Canonical next stage timeout')),65000))]);
   let compaction;
   if(cfg.workerCompaction){
    await native.session.wait({sessionID:prepared.nativeSessionId});
    const before=await registry.workerContext(prepared.nativeSessionId,signal);
    await native.session.compact({sessionID:prepared.nativeSessionId,delivery:'queue'});
    const until=Date.now()+120000;
    while(Date.now()<until){
     try{compaction=JSON.parse(await fs.readFile(root+'/worker-compaction-cold.json','utf8'));break}
     catch(error){if(error.code!=='ENOENT')throw error}
     await new Promise(resolve=>setTimeout(resolve,100));
    }
    if(!compaction)throw Error('Worker compaction/cold recovery did not complete');
    const after=await registry.workerContext(prepared.nativeSessionId,signal);
    if(after.checkpointReferenceJSON===before.checkpointReferenceJSON||
      contextJSON(JSON.parse(after.checkpointReferenceJSON))!==contextJSON(compaction.checkpoint)||
      JSON.parse(after.checkpointJSON).payload.stageResults.length!==1)
     throw Error('Compaction did not retain a new exact stage-preserving canonical checkpoint');
   }
   if(cfg.productionRouting){
    prompts=(await fs.readFile(root+'/prompt-count','utf8')).length;
    stageCalls=(await fs.readFile(root+'/stage-count','utf8')).length;
    try{await fs.access(root+'/controller-enrollment-attempts');throw Error('Worker attempted planner enrollment')}
    catch(error){if(error.code!=='ENOENT')throw error}
   }
   await native.session.wait({sessionID:prepared.nativeSessionId});
   const restored=await starter.restoreController(cfg.startId,signal);
    if(restored.phase!=='active-admission-restored'||prompts!==1||providerRequests!==(cfg.workerCompaction?2:1)||stageCalls!==1)
     throw Error('Canonical cold/replay duplicated launch or stage effect');
    let successor;
    if(cfg.successorPreparation){
     const controller='ses_worker_preparation_controller',channel=await registry.contextChannel(controller,signal);
     const currentAssignment=async()=>{
      const rows=await sendContext(channel,'reads',contextJSON({formatVersion:2,projectId:cfg.projectId,operation:'list_work_records',
       subject:{family:'assignments',taskId:payload.task.taskId,pageSize:32,cursor:null}}),signal);
      const row=rows.data.items.find(r=>r.key.id===prepared.assignmentId);if(!row)throw Error('Original assignment missing');
      const exact=await sendContext(channel,'reads',contextJSON({formatVersion:2,projectId:cfg.projectId,operation:'read_assignments',
       subject:{key:row.key,generation:row.generation}}),signal);
      return exact.data.payload;
     };
     const command=async(operation,payload)=>{
      const result=await sendContext(channel,'commands',contextJSON({formatVersion:3,projectId:cfg.projectId,
       requestKey:randomUUID(),operation,payload}),signal);
      if(result.kind!=='settled'||result.outcome?.kind!=='success')throw Error(operation+': '+contextJSON(result));
      return result;
     };
     const before=await registry.workerContext(prepared.nativeSessionId,signal),checkpoint=JSON.parse(before.checkpointReferenceJSON);
     const originalContext=await native.session.context({sessionID:prepared.nativeSessionId});
     await native.session.interrupt({sessionID:prepared.nativeSessionId,resume:false});await native.session.wait({sessionID:prepared.nativeSessionId});
     let a=await currentAssignment();const stop=randomUUID(),correlation=randomUUID();
     await command('request_native_transition',{assignmentId:prepared.assignmentId,expectedGeneration:a.generation,
      intentId:stop,correlationId:correlation,transition:'stop',checkpoint,bodies:[]});
     a=await currentAssignment();
     await command('observe_native_transition',{assignmentId:prepared.assignmentId,expectedGeneration:a.generation,
      intentId:stop,expectedIntentGeneration:0,outcome:'confirmed',observations:[{kind:'work',reference:a.binding}],bodies:[]});
     a=await currentAssignment();const recovery={projectId:cfg.projectId,id:randomUUID()};
     await command('record_recovery',{key:recovery,expectedGeneration:a.generation,
      data:{assignment:{assignmentId:prepared.assignmentId,generation:0},decision:'bind-existing',
       basis:[{kind:'work',reference:checkpoint}],isolatedResources:[],retainedClaims:a.requiredResources,remainingUncertainty:[]},bodies:[]});
     a=await currentAssignment();
     const recoveryReference=a.recovery;
     if(recoveryReference?.family!=='recoveries'||recoveryReference.key.id!==recovery.id)throw Error('Exact recovery reference was not retained');
     const intended={...a.intendedExecution,executionId:randomUUID(),nativeSessionId:'ses_installed_canonical_successor'};
     const prepareIntent=randomUUID();
     await command('rebind_assignment',{assignmentId:prepared.assignmentId,expectedGeneration:a.generation,task:a.task,
      manifest:a.manifest,profile:a.profile,checkpoint,recovery:recoveryReference,intentId:prepareIntent,correlationId:randomUUID(),
      bodies:[],intendedExecution:intended});
     let predecessorCredentialHeld=false;
     try{await registry.sourceIdentity(prepared.nativeSessionId,signal)}catch{predecessorCredentialHeld=true}
     if(!predecessorCredentialHeld)throw Error('Predecessor credential survived canonical rebind');
     const worktreesBefore=await native.worktree.list({projectID:project.id});
     const passive=await workers.prepare(prepared.assignmentId,'1',signal),proof=await workers.proof(prepared.assignmentId,'1');
     if(passive.directory!==path.join(cfg.worktreeParent,prepared.workspaceId))throw Error('Successor changed original workspace');
     const credential=await registry.prepare(randomUUID(),randomUUID()),delegationId=randomUUID();
     a=await currentAssignment();
     const enrollment=contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),operation:'register_delegation',payload:{
      delegationId,binding:{controllerId:cfg.controllerId,projectId:cfg.projectId,principalId:credential.principalId,
       initialCredentialId:credential.credentialId,taskId:a.task.taskId,assignmentId:prepared.assignmentId,executionId:intended.executionId,
       executionGeneration:1,template:intended.template,subjectResults:[]},expectedAssignmentGeneration:a.generation,
      verifierVersion:1,verifierDigest:credential.verifierDigest,knowledgeCapabilities:['READ']}});
     const enrolled=await sendContext(await registry.preparationEnrollmentChannel(controller),'commands',enrollment,signal);
     if(enrolled.outcome?.kind!=='success')throw Error('Successor enrollment: '+contextJSON(enrolled));
     a=await currentAssignment();
     await command('bind_assignment',{assignmentId:prepared.assignmentId,expectedGeneration:a.generation,intentId:prepareIntent,
      expectedIntentGeneration:0,nativeHostId:cfg.hostId,nativeSessionId:passive.sessionID,workspaceId:a.workspaceId,
      observations:[{kind:'artifact',artifact:JSON.parse(proof.snapshotJSON)}],bodies:[]});
     a=await currentAssignment();
     await registry.bind(passive.sessionID,credential.credentialId,passive.directory,
      {assignmentId:prepared.assignmentId,executionGeneration:'1',bindingJSON:contextJSON(a.binding)});
     const repeated=await workers.proof(prepared.assignmentId,'1');
     if(contextJSON(repeated)!==contextJSON(proof))throw Error('Retained successor passive proof changed');
     const context=await native.session.context({sessionID:passive.sessionID});
     const inbox=await native.session.inbox.list({sessionID:passive.sessionID});
     const worktrees=await native.worktree.list({projectID:project.id});
     if(context.length||inbox.length||contextJSON(worktrees)!==contextJSON(worktreesBefore)||
       worktrees.filter(w=>w.directory===passive.directory).length!==1||
       contextJSON(await native.session.context({sessionID:prepared.nativeSessionId}))!==contextJSON(originalContext))
      throw Error('Successor preparation repeated input or changed the predecessor history');
     successor={successorPrepared:true,predecessorCredentialHeld,successorPreparationWorktreeCount:worktrees.filter(w=>w.directory===passive.directory).length,
      successorPrompts:context.length,successorSessionId:passive.sessionID,executionGeneration:'1'};
     if(cfg.successorHandoff){
      let inheritedContextHeld=false;
      try{await registry.workerContext(passive.sessionID,signal)}catch{inheritedContextHeld=true}
      if(!inheritedContextHeld)throw Error('Inherited checkpoint was silently disclosed as successor context');
      await fs.writeFile(root+'/successor-handoff-in-progress','Explicit fixture bootstrap; ordinary context remains held',{mode:0o600,flag:'wx'});
      const started=await starter.runController(contextJSON({assignment:{family:'assignments',
       key:{projectId:cfg.projectId,id:prepared.assignmentId},generation:a.generation},binding:a.binding}),randomUUID(),signal);
      if(started.phase!=='active-admission-confirmed')throw Error('Successor initial preparation: '+contextJSON(started));
      await native.session.wait({sessionID:passive.sessionID});
      // Explicit controller-selected native input in this fixture, not automatic
      // recursive disclosure or a model's assertion that old memory is applicable.
      const handoffText=contextJSON({kind:'explicit-controller-selected-fixture-handoff',predecessor:checkpoint,
       checkpoint:JSON.parse(before.checkpointJSON),plan:JSON.parse(before.planJSON),
       memory:before.checkpointMemoryJSON===null?null:JSON.parse(before.checkpointMemoryJSON),
       limits:'Mechanical fixture transfer only. Keep attributed statuses, completed stage and remaining work; no semantic extraction or acceptance claim.'});
      const handoffID='msg_explicit_successor_handoff_fixture';
      await ctx.session.synthetic({sessionID:passive.sessionID,id:handoffID,text:handoffText,
       metadata:{kind:'controller-selected-handoff-fixture',executionGeneration:'1'},delivery:'steer',resume:true});
      await native.session.wait({sessionID:passive.sessionID});
      const entries=(await ctx.session.instructions.entry.list({sessionID:passive.sessionID}))
       .filter(e=>e.key.startsWith('writhelm-')).map(e=>({key:e.key,value:e.value}))
       .sort((x,y)=>x.key<y.key?-1:x.key>y.key?1:0);
      const packet=contextJSON(entries),observed=await ctx.session.context({sessionID:passive.sessionID});
      if(observed.filter(m=>m.id===handoffID).length!==1)throw Error('Explicit native handoff original missing');
      const effectCtx={session:{context:i=>Effect.tryPromise(async()=>(await ctx.session.context(i))
       .map(m=>Schema.decodeUnknownSync(SessionMessage.Info)(m))),
       instructions:{entry:{list:i=>Effect.tryPromise(()=>ctx.session.instructions.entry.list(i))}}}};
      const source=await Effect.runPromise(sources.capture(effectCtx,{sessionID:passive.sessionID,
       model:{providerID:'stage-fixture',id:'no-call'},messages:observed.map(m=>({id:m.id}))},
       contextJSON(payload.profile),'Explicit mechanical handoff fixture, not semantic extraction qualification',
       'Exact controller-selected handoff from '+contextJSON(checkpoint),packet));
      const worker=await registry.contextChannel(passive.sessionID,signal);
      const publish=async(operation,payload)=>{
       const result=await sendContext(worker,'commands',contextJSON({formatVersion:3,projectId:cfg.projectId,
        requestKey:randomUUID(),operation,payload}),signal);
       if(result.outcome?.kind!=='success')throw Error('Successor '+operation+': '+contextJSON(result));
       return result.outcome.result;
      };
      const key=()=>({projectId:cfg.projectId,id:randomUUID(),revision:0}),assignment={assignmentId:prepared.assignmentId,generation:1};
      const plan=key(),view=key(),memory=key(),cut={projectId:cfg.projectId,id:randomUUID()};
      const previous=JSON.parse(before.checkpointJSON).payload;
      await publish('update_plan',{key:plan,task:payload.task,expectedGeneration:null,steps:previous.planSteps,
       reason:'Explicit controller-selected native handoff fixture; no new completion',previousCheckpoint:null,bodies:[],assignment});
      await publish('record_loaded_view',{key:view,data:{task:payload.task,manifest:payload.manifest,assignment,
       previous:null,additions:[],discoveredGaps:[]},bodies:[]});
      const cutResult=await publish('record_source_cut',{key:cut,data:{task:payload.task,assignment,nativeHostId:cfg.hostId,
       nativeSessionId:passive.sessionID,profile:payload.profile,sourceFormatVersion:1,
       renderedRequestDigest:source.proof.renderedRequestDigest,packetDigest:source.proof.packetDigest,
       retainedLocatorId:source.artifact.locatorId,nativeMessages:source.proof.nativeMessages,retainedFragments:[],pending:[]},bodies:[]});
      const cutReference={family:'source-cuts',key:cut,digest:cutResult.digest};
      const body=text=>({digest:createHash('sha256').update(text).digest('hex'),byteLength:Buffer.byteLength(text)});
      const content=body(handoffText);
      await publish('record_memory',{key:memory,data:{task:payload.task,assignment,previous:null,sourceCutId:cut.id,
       entries:[{id:randomUUID(),status:'observed',content,sources:[{kind:'work',reference:cutReference}],
        remainingObligationIds:before.obligationIds,uncertainty:'Explicit mechanical controller input; not semantic extraction or independent acceptance',
        exactRequiredFragments:[]}],gaps:[],pending:[]},bodies:[{digest:content.digest,body:handoffText}]});
      const reportText='Current generation handoff retained from exact native controller input; predecessor stage remains completed and next stage remains unfinished.';
      const report=body(reportText);
      a=await currentAssignment();
      await publish('record_checkpoint',{key:{projectId:cfg.projectId,id:randomUUID()},expectedAssignmentGeneration:a.generation,
       data:{...previous,assignment,loadedView:view,sourceCutId:cut.id,plan,planGeneration:0,memory,
        report,handoff:'unfinished',retrospective:null,result:null,notification:null},
       bodies:[{digest:report.digest,body:reportText}]});
      const after=await registry.workerContext(passive.sessionID,signal),currentCheckpoint=JSON.parse(after.checkpointJSON);
      if(after.executionGeneration!=='1'||currentCheckpoint.payload.assignment.generation!==1||
       contextJSON(currentCheckpoint.payload.stageResults)!==contextJSON(previous.stageResults)||
       currentCheckpoint.payload.handoff!=='unfinished'||after.checkpointReferenceJSON===before.checkpointReferenceJSON)
       throw Error('Current-generation handoff changed progress or reused the predecessor checkpoint');
      await fs.unlink(root+'/successor-handoff-in-progress');
      const restored=await starter.restoreController(started.startId,signal);
      if(restored.phase!=='active-admission-restored')throw Error('Current-generation initial original did not restore');
      const remaining=JSON.parse((await registry.stageContext(passive.sessionID,signal)).stageJSON);
      if(remaining.completedStageIds.length!==1)throw Error('Successor lost completed stage');
      const normalPrompts=observed.filter(m=>m.type==='user'&&m.metadata?.executionGeneration==='1').length;
      if(normalPrompts!==1||providerRequests!==1)throw Error('Successor handoff repeated input or dispatched before readiness');
      Object.assign(successor,{inheritedContextHeld,currentGenerationContextRestored:true,completedStagePreserved:true,
       explicitHandoffInputs:1,successorNormalPrompts:normalPrompts,currentCheckpoint:JSON.parse(after.checkpointReferenceJSON)});
      if(cfg.successorStages){
       await fs.writeFile(root+'/successor-stage-two-permitted','Explicit remaining-stage fixture',{mode:0o600,flag:'wx'});
       await ctx.session.synthetic({sessionID:passive.sessionID,id:'msg_successor_remaining_stage_fixture',
        text:'Continue only the remaining canonical stage. Prior completion is retained; review and acceptance remain outstanding.',
        metadata:{kind:'explicit-remaining-stage-fixture',executionGeneration:'1'},delivery:'steer',resume:true});
       const until=Date.now()+45000;let completed;
       while(Date.now()<until){
        try{completed=JSON.parse(await fs.readFile(root+'/worker-successor-stage-result.json','utf8'));break}
        catch(error){if(error.code!=='ENOENT')throw error}
        await new Promise(resolve=>setTimeout(resolve,100));
       }
       if(!completed)throw Error('Successor remaining stage did not reach canonical boundary');
       await native.session.wait({sessionID:passive.sessionID});
       const final=await registry.workerContext(passive.sessionID,signal);
       if(JSON.parse(final.checkpointJSON).payload.stageResults.length!==2||providerRequests!==2||
        (await fs.readFile(root+'/stage-count','utf8')).length!==2)throw Error('Successor repeated or lost a stage effect');
       const result=JSON.parse(await fs.readFile(root+'/successor-result.json','utf8'));
       Object.assign(successor,{successorStageEffects:1,currentCheckpoint:JSON.parse(final.checkpointReferenceJSON),successorResult:result,
        successorResultOriginalReplayed:true});
       if(cfg.successorCooperative){
        await fs.writeFile(root+'/cooperative-in-progress','Exact fixture canonical pause/resume in progress',{mode:0o600,flag:'wx'});
        await fs.writeFile(root+'/successor-ready-for-cooperative.json','{}',{mode:0o600,flag:'wx'});
        const until=Date.now()+100000;let continuation,evidencePublished=false;
        while(Date.now()<until){
         try{throw Error(await fs.readFile(root+'/cooperative-failure.txt','utf8'))}
         catch(error){if(error.code!=='ENOENT')throw error}
         if(!evidencePublished){
          try{
           const raw=await fs.readFile(root+'/cooperative-evidence-command.json','utf8');
           const evidenceChannel=await registry.contextChannel(passive.sessionID,signal);
           const evidence=await sendContext(evidenceChannel,'commands',raw,signal);
           await fs.writeFile(root+'/cooperative-evidence-result.json',contextJSON(evidence),{mode:0o600,flag:'wx'});
           evidencePublished=true;
          }catch(error){if(error.code!=='ENOENT')throw error}
         }
         try{continuation=JSON.parse(await fs.readFile(root+'/cooperative-complete.json','utf8'));break}
         catch(error){if(error.code!=='ENOENT')throw error}
         await new Promise(resolve=>setTimeout(resolve,100));
        }
        if(!continuation)throw Error('Canonical successor cooperative engine did not finish');
        await native.session.wait({sessionID:passive.sessionID});
        const context=await native.session.context({sessionID:passive.sessionID});
        const originals=context.filter(m=>m.id===continuation.nativeMessageId&&m.type==='synthetic'&&m.metadata?.executionGeneration==='1');
        if(originals.length!==1||providerRequests!==2||(await fs.readFile(root+'/stage-count','utf8')).length!==2)
         throw Error('Canonical cooperative continuation repeated an input, model request or stage effect');
        await fs.unlink(root+'/cooperative-in-progress');
        Object.assign(successor,{canonicalCooperativeResume:true,continuedNativeOriginalCount:originals.length,
         continuationNativeMessageId:continuation.nativeMessageId});
       }
      }
     }
    }
    await fs.writeFile(root+'/result.json',JSON.stringify({passiveAndBound:true,canonicalStages:true,assignmentId:prepared.assignmentId,
    nativeSessionId:prepared.nativeSessionId,
    wakes:prompts,providerRequests,stageCalls,completedStageIds:stage.completedStageIds,realNative:true,realCanonical:true,
    productionRouting:Boolean(cfg.productionRouting),fixtureRelayCalls,
    controllerEnrollmentAttempts:0,compacted:Boolean(compaction),coldContextRestored:Boolean(compaction),
     compactionCheckpoint:compaction?.checkpoint,...successor}),{mode:0o600,flag:'wx'});
   done=true;
  }catch(e){if(e.code!=='ENOENT'){
   await fs.writeFile(root+'/failure.json',JSON.stringify({error:String(e.stack??e)}),{mode:0o600});done=true;
  }}finally{busy=false}
 },100);
 return async()=>{clearInterval(timer);await initial?.close();await transport?.close();trap.close()};
 }};
export default cfg.workerCompaction?nativePrimaryPlugin(primary,ctx=>
 registerAutomaticWorkerContext(ctx,cfg.root,cfg.storeId,cfg.origin).pipe(Effect.orDie)):primary;
`,{mode:0o600})
  const env={PATH:"/usr/bin:/bin",HOME:root+"/home",XDG_CONFIG_HOME:root+"/config",XDG_DATA_HOME:root+"/data",
    XDG_STATE_HOME:root+"/state",XDG_CACHE_HOME:root+"/cache",XDG_RUNTIME_DIR:root+"/runtime",OPENCODE_DB:root+"/data/native.db",OPENCODE_DESKTOP_TEST_ROOT:root}
  for(const folder of ["home","config/opencode","data","state","cache","runtime"])await fs.mkdir(path.join(root,folder),{recursive:true,mode:0o700})
  await fs.writeFile(root+"/config/opencode/opencode.json",JSON.stringify({plugins:[plugin],policies:primaryPolicyStatements,
    compaction:{auto:true,background:false,keep:{tokens:2048},buffer:1024},experimental:{background_compaction:false}}),{mode:0o600})
  const socket=createServer();await new Promise<void>(resolve=>socket.listen(0,"127.0.0.1",resolve))
  const port=(socket.address() as {port:number}).port;await new Promise<void>(resolve=>socket.close(()=>resolve()))
  execFileSync(c.cli,["service","set","port",String(port)],{env,stdio:"pipe"})
  const endpoint=await Service.ensure({file:root+"/state/opencode/service.json",version:"2.2.5",command:[c.cli,"serve","--service"],env})
  try{
    const native=OpenCode.make({baseUrl:endpoint.url,headers:{...Service.headers(endpoint),"x-opencode-directory":c.sourceRoot}})
    await native.agent.list()
    // The controller session must carry the governed pre-start permission set (the
    // installFreshPrimaryPolicy canonical shape): controllerAdmission verifies the
    // permissions tail equals primaryPermissionRules and never repairs it after start.
    await native.session.create({id:"ses_worker_preparation_controller" as never,location:{directory:c.sourceRoot},
      permissions:primaryPermissionRules.map(rule=>({...rule}))})
    await fs.writeFile(root+"/go.json",JSON.stringify({origin:endpoint.url,headers:Service.headers(endpoint)}),{mode:0o600,flag:"wx"})
    const until=Date.now()+(c.successorCooperative?270000:c.successorStages?180000:c.workerCompaction||c.successorHandoff?210000:95000)
    while(Date.now()<until){
      try{throw Error(await fs.readFile(root+"/failure.json","utf8"))}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e}
      try{
        const raw=await fs.readFile(root+"/result.json","utf8")
        if(c.workerCompaction||c.successorHandoff){
          const result=JSON.parse(raw),session=await native.session.get({sessionID:c.successorHandoff?result.successorSessionId:result.nativeSessionId})
          const expectedCheckpoint=c.successorHandoff?result.currentCheckpoint:result.compactionCheckpoint
          const promptCount=await fs.readFile(root+"/prompt-count","utf8"),stageCount=await fs.readFile(root+"/stage-count","utf8")
          await fs.writeFile(root+"/host-cold-reopen.json",JSON.stringify({sessionID:session.id,checkpoint:expectedCheckpoint}),{mode:0o600,flag:"wx"})
          await promisify(execFile)(c.cli,["service","stop"],{env})
          const reopened=await Service.ensure({file:root+"/state/opencode/service.json",version:"2.2.5",command:[c.cli,"serve","--service"],env})
          if(reopened.url!==endpoint.url)throw Error("Cold native host changed the bound origin")
          const worker=OpenCode.make({baseUrl:reopened.url,headers:{...Service.headers(reopened),"x-opencode-directory":session.location.directory}})
          await worker.agent.list()
          const coldUntil=Date.now()+45000
          let restored
          while(Date.now()<coldUntil){
            try{throw Error(await fs.readFile(root+"/failure.json","utf8"))}
            catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error}
            try{restored=JSON.parse(await fs.readFile(root+"/worker-compaction-host-cold.json","utf8"));break}
            catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error}
            await new Promise(resolve=>setTimeout(resolve,100))
          }
          if(!restored?.safeContextAccess||JSON.stringify(restored.checkpoint)!==JSON.stringify(expectedCheckpoint)||
            await fs.readFile(root+"/prompt-count","utf8")!==promptCount||await fs.readFile(root+"/stage-count","utf8")!==stageCount)
            throw Error("Full host cold recovery lost context or repeated the prompt/effect")
          try{await fs.access(root+"/host-cold-model-attempts");throw Error("Full host cold recovery attempted a model request")}
          catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error}
          result.hostColdContextRestored=true
          await fs.writeFile(root+"/host-cold-result.json",JSON.stringify(result),{mode:0o600,flag:"wx"})
          process.stdout.write(JSON.stringify(result));return
        }
        process.stdout.write(raw);return
      }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e}
      await new Promise(resolve=>setTimeout(resolve,100))
    }
    throw Error("Installed canonical stage journey timed out; inspect "+root)
  }finally{await promisify(execFile)(c.cli,["service","stop"],{env})}
}

let input="";for await(const chunk of process.stdin){input+=chunk;assert.ok(Buffer.byteLength(input)<65536)}
const cfg=JSON.parse(input),sessionID="ses_worker_preparation_controller",sessions=new Map<string,any>(),inventory:Array<{directory:string;strategy:string}>=[]
if(cfg.installedStages){await installedCanonicalStages(cfg);process.exit(0)}
let trees=0,receivers=0,lost=!cfg.canonicalStartupFault,wakes=0
let nativeReadAction:undefined|(()=>Promise<unknown>)
let startupFaultHits=0
let releaseCreates!:()=>void
const bothCreating=new Promise<void>(resolve=>{releaseCreates=resolve})
const hooks=new Map<string,Array<(e:any)=>Promise<void>>>(),messages=new Map<string,any[]>(),instructions=new Map<string,Array<{key:string;value:string}>>()
const registeredTools=new Map<string,any>()
let realPermissions:OpenCodeClient|undefined,nativeProjectId="MOCK-native-project",permissionUpdates=0
if(cfg.canonicalRecoveryRace||cfg.canonicalInterruption||cfg.canonicalProcessDeath||cfg.canonicalBindingRace||cfg.canonicalStartupFault){
  const file=process.env.WRITHELM_NATIVE_PERMISSION_REGISTRATION;assert.ok(file)
  const endpoint=await Service.discover({file,version:"2.2.5"});assert.ok(endpoint)
  realPermissions=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
  nativeProjectId=(cfg.canonicalProcessRecovery||cfg.canonicalStartupRecovery
    ?await realPermissions.session.get({sessionID})
    :await realPermissions.session.create({id:sessionID,location:{directory:cfg.sourceRoot}})).projectID
  if(cfg.canonicalStartupRecovery){
    const saved=JSON.parse(await fs.readFile(path.join(cfg.root,"startup-fault-original.json"),"utf8"))
    inventory.push(...saved.inventory)
  }
}
let boundary:Promise<void>|undefined,contextEvent:any
const hook=(domain:string)=>(name:string,callback:(e:any)=>Promise<void>)=>{
  const key=domain+":"+name;hooks.set(key,[...(hooks.get(key)??[]),callback]);return Promise.resolve({dispose:async()=>{}})
}
const invoke=async(name:string,e:any)=>{for(const callback of hooks.get(name)??[])await callback(e)}
const native={project:{list:async()=>[{id:nativeProjectId,canonical:cfg.sourceRoot,vcs:"git"}]},worktree:{list:async()=>inventory,
  create:async(i:any)=>{trees++;const directory=path.join(i.directory,i.name)
    execFileSync("/usr/bin/git",["-c","core.hooksPath=/dev/null","-C",cfg.sourceRoot,"worktree","add","--detach",directory,i.branch],
      {env:{PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"},stdio:"pipe"})
    inventory.push({directory,strategy:"git"});return {directory}}},session:{
    get:async({sessionID:id}:{sessionID:string})=>{if(id===sessionID)return {id,location:{directory:cfg.sourceRoot}}
      if(realPermissions){
        const info=await realPermissions.session.get({sessionID:id})
        if(nativeReadAction){const action=nativeReadAction;nativeReadAction=undefined;await action()}
        if(cfg.canonicalStartupFault)await fs.writeFile(path.join(cfg.root,"startup-native-observation.json"),JSON.stringify({nativeProjectId,info},null,2))
        return info
      }
      const s=sessions.get(id);if(!s)throw {_tag:"SessionNotFoundError",sessionID:id,message:"MOCK missing receiver"};return s},
    create:async(i:any)=>{receivers++;const s={...i,projectID:"MOCK-native-project",cost:0,tokens:{input:0,output:0,reasoning:0,cache:{read:0,write:0}}}
      sessions.set(i.id,s)
      if(realPermissions)await realPermissions.session.create(i)
      if(cfg.canonicalStartupFault==="creation-ack"&&!cfg.canonicalStartupRecovery)
        await pauseStartup("creation-ack",i)
      if(cfg.parallel&&!cfg.conflict){if(receivers===2)releaseCreates();await bothCreating}
      if(lost){lost=false;throw Error("MOCK lost original session-create reply")};return s},
    context:async({sessionID:id}:{sessionID:string})=>process.env.WRITHELM_TEST_REAL_HOOKS==="1"&&realPermissions
      ?realPermissions.session.context({sessionID:id}):messages.get(id)??[],
    inbox:{list:async()=>[]},active:async()=>({}),prompt:async()=>{throw Error("no provider call in this fixture")}}} as unknown as OpenCodeClient
const ctx={app:{version:"2.2.5"},location:{directory:cfg.sourceRoot},session:{...native.session,hook:hook("session"),
  instructions:{entry:{list:async({sessionID:id}:any)=>realPermissions?realPermissions.session.instructions.entry.list({sessionID:id}):instructions.get(id)??[],put:async({sessionID:id,key,value}:any)=>{
    if(realPermissions)await realPermissions.session.instructions.entry.put({sessionID:id,key,value})
    instructions.set(id,[...(instructions.get(id)??[]).filter(p=>p.key!==key),{key,value}])}}},
  update:async({sessionID:id,permissions}:any)=>{
    if(realPermissions)await realPermissions.session.update({sessionID:id,permissions})
    permissionUpdates++
    const cached=sessions.get(id)
    if(cached)cached.permissions=permissions
    else assert.ok(realPermissions,"Only the real native transport can recover an uncached receiver")
    // v3 session permission invariant: startup never calls session.update; permissionUpdates must stay 0.
  },
   prompt:async(i:any)=>{
     if(!cfg.start)throw Error("no initial wake allowed in passive-only case")
     if(process.env.WRITHELM_TEST_REAL_HOOKS==="1"){
       assert.ok(realPermissions)
       const raw=contextJSON(i)
       assert.equal(await custody.retain("startup-normal-dispatch",i.id,raw),true)
       await custody.retain("startup-normal-unknown",i.id,contextJSON({state:"UNKNOWN",requestJSON:raw,
         reason:"normal-prompt-response-deliberately-discarded"}))
       wakes++
       const pending=realPermissions.session.prompt(i)
       void pending.catch(()=>{}) // original in-flight response is deliberately abandoned at caller death
       const deadline=Date.now()+25000
       while(Date.now()<deadline){
         const originals=await custody.scan("initial-original")
         if(originals.length===1&&await custody.read("initial-held",JSON.parse(JSON.parse(originals[0]!.raw).raw).intentId))
           throw Error("Actual native context reached; original normal-prompt reply deliberately abandoned")
         await new Promise(resolve=>setTimeout(resolve,20))
       }
       throw Error("Actual native context outcome unknown; do not resend")
     }
     if(process.env.WRITHELM_TEST_REAL_NORMAL_DISPATCH==="1"){
       assert.ok(realPermissions)
       const raw=contextJSON(i)
       assert.equal(await custody.retain("startup-normal-dispatch",i.id,raw),true)
       await custody.retain("startup-normal-unknown",i.id,contextJSON({
         state:"UNKNOWN",requestJSON:raw,reason:"normal-prompt-response-deliberately-discarded"}))
       await realPermissions.session.prompt(i)
       // Deliberately discard the real normal-prompt reply, never retransmit on recovery.
     }
     if(process.env.WRITHELM_TEST_REAL_QUEUED_DISPATCH==="1"){
       assert.ok(realPermissions)
       const input={sessionID:i.sessionID,id:i.id,text:i.text,metadata:i.metadata,delivery:"queue" as const,resume:false}
       const raw=contextJSON(input)
       assert.equal(await custody.retain("startup-native-dispatch",i.id,raw),true)
       await custody.retain("startup-native-dispatch-unknown",i.id,contextJSON({
         state:"UNKNOWN",requestJSON:raw,reason:"caller-reply-discarded-after-native-admission"}))
       await realPermissions.session.synthetic(input)
       // Native acknowledged admission; deliberately discard its response. No inference is requested.
     }
    await invoke("session:prompt",{sessionID:i.sessionID,messageID:i.id,prompt:{text:i.text},metadata:i.metadata,delivery:i.delivery})
    wakes++;messages.set(i.sessionID,[{id:i.id,type:"user",text:i.text,metadata:i.metadata,time:{created:1}}])
    const current=sessions.get(i.sessionID)??await realPermissions?.session.get({sessionID:i.sessionID})
    assert.ok(current)
    contextEvent={sessionID:i.sessionID,model:current.model,system:[],tools:{},options:{}}
    boundary=invoke("session:context",contextEvent);void boundary.catch(()=>{})
    if(cfg.canonicalStartupFault==="dispatch-ack"&&!cfg.canonicalStartupRecovery){
      const deadline=Date.now()+10000
      while(Date.now()<deadline){
        const originals=await custody.scan("initial-original")
        if(originals.length===1&&await custody.read("initial-held",JSON.parse(JSON.parse(originals[0]!.raw).raw).intentId))break
        await new Promise(resolve=>setTimeout(resolve,10))
      }
      await pauseStartup("dispatch-ack",i)
    }
    // Deliberately lose the original normal-prompt reply AFTER its native wake was admitted.
    throw Error("MOCK lost normal prompt acknowledgement")
   }},tool:{hook:hook("tool"),transform:async(fn:(editor:any)=>void)=>{fn({add:(tool:any)=>registeredTools.set(tool.name,tool)});return {dispose:async()=>{}}},reload:async()=>{}}} as unknown as Plugin.Context
// Both actual native API surfaces address the same instruction store; keep this explicit MOCK
// equivalent now that fixed-context delivery no longer waits for the initial-start hook.
Object.assign(native.session,{instructions:ctx.session.instructions})
const custody=new LinuxNativeCustody(path.join(cfg.root,"native"),[cfg.sourceRoot,cfg.worktreeParent]);await custody.initialize()
const diagnosticFetch:typeof fetch=async(input,options)=>{
  const response=await fetch(input,options)
  if(!response.ok){
    const operation=typeof options?.body==="string"?JSON.parse(options.body).operation:undefined
    process.stderr.write(JSON.stringify({fixture:"native-http-refusal",operation,status:response.status})+"\n")
  }
  return response
}
const registry=new NativeCredentialRegistry(ctx,custody,new NativeRuntimeClient(cfg.origin,cfg.proof,cfg.storeId,cfg.projectId,cfg.controllerId,cfg.hostId,diagnosticFetch),cfg.origin,
  new LinuxWorkRequestCustody(path.join(cfg.root,"requests"),[cfg.sourceRoot,cfg.worktreeParent]),"a".repeat(64))
await registry.adopt(cfg.principalId,cfg.credentialId,cfg.token);await registry.bind(sessionID,cfg.credentialId,cfg.sourceRoot)
const gitWitness=new LinuxGitWitness({path:"/usr/bin/git",sha256:createHash("sha256").update(await fs.readFile("/usr/bin/git")).digest("hex")})
const workers=new NativePassiveWorkers(native,registry,custody,sessionID,{sourceRoot:cfg.sourceRoot,worktreeParent:cfg.worktreeParent,
  nativeProjectId,repositoryId:cfg.repositoryId,controllerId:cfg.controllerId,hostId:cfg.hostId,
  agents:{"executor-v1":"build","reviewer-v1":"plan"}},gitWitness)
const bridge=new ProtectedNativeBridge(registry,custody,sessionID,cfg.hostId)
const adapter=new ConnectedNativeAdapter(ctx,native.session,bridge,cfg.hostId)
const deployment=new LinuxNativeCustody(path.join(cfg.root,"bootstrap"),[cfg.sourceRoot,cfg.worktreeParent]);await deployment.initialize()
const makeInitial=()=>new NativeInitialAdapter(ctx,native,registry,custody,deployment,sessionID,
  ()=>false,undefined,undefined,undefined,undefined,undefined,undefined,cfg.canonicalInterruption===true||cfg.canonicalProcessDeath===true||cfg.canonicalBindingRace===true||Boolean(cfg.canonicalStartupFault))
const initial=makeInitial();await initial.register()
let workerSession:string|undefined
let retentionWrites=0
const retentionGit={qualifySource:gitWitness.qualifySource.bind(gitWitness),verifyRetainedRef:gitWitness.verifyRetainedRef.bind(gitWitness),verifyCandidateRef:gitWitness.verifyCandidateRef.bind(gitWitness),
  pinRetainedRefOnce:async(...args:Parameters<LinuxGitWitness["pinRetainedRefOnce"]>)=>{retentionWrites++;await gitWitness.pinRetainedRefOnce(...args)}}
const authorizeRetention=async(request:Parameters<NativeResultRetention["retain"]>[0],abort:AbortSignal)=>
  workerSession!==undefined && registry.retentionPermit(workerSession,request,abort)
const observeRetention=async(request:Parameters<NativeResultRetention["retain"]>[0],abort:AbortSignal)=>
  workers.resultRetentionWorktree(request.assignmentId,request.generation,request.executionId,contextJSON(request.snapshot),abort)
const retention=new NativeResultRetention(cfg.sourceRoot,custody,retentionGit,authorizeRetention,observeRetention)
const transport=await listenNativeTransport(cfg.transportOrigin,Buffer.from(cfg.transportProof,"base64url"),bridge,adapter,undefined,workers,initial,undefined,retention)
let resultPublicationEdge:undefined|((raw:string)=>Promise<void>)
const resultPreflight=resultSubmissionPreflight(registry,custody,cfg.sourceRoot,()=>workers,()=>gitWitness)
const workTools=await registerConnectedWorkTools(ctx,registry,async(raw,fresh,actual)=>{
  await resultPreflight(raw,fresh,actual)
  if(resultPublicationEdge){const edge=resultPublicationEdge;resultPublicationEdge=undefined;await edge(raw)}
})
let recoveredInitial:NativeInitialAdapter|undefined
const signal=new AbortController().signal,parse=(s:string)=>exactJSON(s,()=>{throw Error("invalid service JSON")})
const provisionFixtureExecution=async(profileKey:unknown)=>{
  // Read the actual canonical profile through the scoped service, then use the production installer.
  // Model/native SDK remain explicit fixtures; this does not manufacture execution admission facts.
  const frame=await registry.controllerContext(sessionID,contextJSON(profileKey),signal)
  const p=parse(frame.profileRecordJSON).payload
  await provisionExecutionDeployment({root:cfg.root,projectId:cfg.projectId,forbiddenAreas:[cfg.sourceRoot,cfg.worktreeParent],
    profileRecordJSON:frame.profileRecordJSON,
    executionJSON:contextJSON({formatVersion:1,profileKeyJSON:contextJSON(profileKey),model:{providerID:"synthetic",id:"no-call"},
      baseURL:null,routeID:"no-call",effortOptionKey:"effort",nativeOptions:{maxTokens:64,effort:"bounded"}}),
    contextPolicyJSON:contextJSON({formatVersion:1,profileKeyJSON:contextJSON(profileKey),policyId:p.compactionPolicyId,
      nativeProfileId:p.nativeProfileId,auto:true,background:false,keepTokens:2048,bufferTokens:1024})})
}
async function pauseStartup(point:string,effect:unknown):Promise<never>{
  startupFaultHits++;assert.equal(startupFaultHits,1)
  const jobs=await custody.scan("preparation-driver");assert.equal(jobs.length,1)
  const prep=JSON.parse(jobs[0]!.raw),reservation=JSON.parse(prep.reserveJSON)
  const starts=await custody.scan("initial-driver")
  const unknownKey=randomUUID(),unknownRaw=contextJSON({state:"UNKNOWN",point,effect,reason:"parent-terminates-caller-after-effect-before-reply"})
  await custody.retain("startup-uncertainty",unknownKey,unknownRaw)
    assert.equal(permissionUpdates,0)
  const faultSessionID=reservation.payload.intendedExecution.nativeSessionId
  const sessionPermissions=realPermissions?(await realPermissions.session.get({sessionID:faultSessionID})).permissions:null
  const saved={point,preparationId:prep.id,preparationRaw:jobs[0]!.raw,selectionJSON:prep.selectionJSON,
    assignmentId:reservation.payload.assignmentId,sessionID:faultSessionID,sessionPermissions,
    credentialId:prep.credentialId,credentialDigest:createHash("sha256").update((await custody.read("credential",prep.credentialId))!).digest("hex"),
    startRaw:starts[0]?.raw??null,startId:starts.length?JSON.parse(starts[0]!.raw).id:null,
    userBytesDigest:createHash("sha256").update(await fs.readFile(path.join(cfg.sourceRoot,"counter.txt"))).digest("hex"),
    unknownKey,unknownRaw,inventory:[...inventory],trees,receivers,permissionUpdates,wakes}
  if(process.env.WRITHELM_TEST_REAL_QUEUED_DISPATCH==="1"){
    const dispatched=await custody.scan("startup-native-dispatch")
    assert.equal(dispatched.length,1)
    Object.assign(saved,{nativeDispatchRaw:dispatched[0]!.raw})
  }
  if(process.env.WRITHELM_TEST_REAL_NORMAL_DISPATCH==="1"||process.env.WRITHELM_TEST_REAL_HOOKS==="1"){
    const dispatched=await custody.scan("startup-normal-dispatch")
    assert.equal(dispatched.length,1)
    Object.assign(saved,{nativeNormalRaw:dispatched[0]!.raw})
  }
  if(process.env.WRITHELM_TEST_STARTED_EFFECT==="1"){
    const effectRaw=await fs.readFile(path.join(process.env.WRITHELM_HOOK_CONTROL_DIR!,"started-tool-effects.jsonl"),"utf8")
    assert.equal(effectRaw.trim().split("\n").length,1)
    const uncertainty=await custody.scan("started-tool-unknown");assert.equal(uncertainty.length,1)
    Object.assign(saved,{startedEffectRaw:effectRaw,startedUnknownRaw:uncertainty[0]!.raw})
  }
  if(point==="dispatch-ack"){
    const original=await custody.scan("initial-original")
    assert.equal(original.length,1)
    assert.ok(await custody.read("initial-held",JSON.parse(JSON.parse(original[0]!.raw).raw).intentId))
  }
  await fs.writeFile(path.join(cfg.root,"startup-fault-original.json"),JSON.stringify(saved,null,2))
  await fs.writeFile(path.join(cfg.root,"startup-fault-ready.json"),JSON.stringify({point,assignmentId:saved.assignmentId,sessionID:saved.sessionID}))
  return await new Promise<never>(()=>{}) // exact owning JVM kills this caller, without graceful cleanup
}
const realHookEvents:unknown[]=[]
const hookProof=randomUUID()
const hookServer=process.env.WRITHELM_TEST_REAL_HOOKS==="1"?createServer(async(req,res)=>{
  try{
    assert.equal(req.headers["x-test-hook-proof"],hookProof)
    let body="";for await(const chunk of req){body+=chunk;assert.ok(body.length<4*1024*1024)}
    const {name,event}=JSON.parse(body)
    assert.ok(["session:prompt","session:context","tool:execute.before","test:effect-started"].includes(name))
    realHookEvents.push({name,sessionID:event.sessionID,tool:event.tool??null})
    if(name==="tool:execute.before"&&process.env.WRITHELM_TEST_STARTED_EFFECT==="1"){
      await invoke(name,event)
      res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(event));return
    }
    if(name==="tool:execute.before"||name==="test:effect-started"){
      if(name==="test:effect-started"){
        assert.equal(process.env.WRITHELM_TEST_STARTED_EFFECT,"1")
        const raw=await fs.readFile(path.join(process.env.WRITHELM_HOOK_CONTROL_DIR!,"started-tool-effects.jsonl"),"utf8")
        assert.equal(raw.trim().split("\n").length,1)
        assert.equal(JSON.parse(raw).callId,event.callId)
        await custody.retain("started-tool-unknown",event.callId,contextJSON({
          state:"UNKNOWN",sessionID:event.sessionID,callId:event.callId,effectRaw:raw,
          reason:"fsynced-tool-effect-started-result-not-returned-before-caller-death"}))
      }
      const receiver=await registry.inspect(event.sessionID);assert.ok(receiver)
      const snapshot=await fetch(cfg.recoveryControlOrigin+"/snapshot",{method:"POST",
        headers:{"X-Test-Recovery-Proof":cfg.transportProof},signal:AbortSignal.timeout(10000)})
      assert.equal(snapshot.status,200)
      const assignments=(await snapshot.json() as any).assignments
      assert.equal(assignments.length,1)
      const assignment=assignments[0]
      const unknownProbe=process.env.WRITHELM_TEST_CANONICAL_UNKNOWN_PROBE==="1"
      const response=await fetch(cfg.recoveryControlOrigin+(unknownProbe?"/unknown-native-intent":"/revoke-binding"),{method:"POST",
        headers:{"X-Test-Recovery-Proof":cfg.transportProof,"Content-Type":"application/json"},
        body:JSON.stringify({assignmentId:assignment.key.id,expectedGeneration:assignment.payload.generation,
          delegationId:assignment.payload.delegationId}),signal:AbortSignal.timeout(10000)})
      assert.equal(response.status,200)
      const receipt=await response.json() as any
      if(unknownProbe){assert.equal(receipt.unknownObservationRejected,"INVALID_BINDING");assert.equal(receipt.nativeOutcome,"pending")}
      else assert.equal(receipt.bindingRevoked,true)
      await assert.rejects(initial.admitTool(event.sessionID,event.tool))
      await fs.writeFile(path.join(cfg.root,"real-native-hook-events.json"),JSON.stringify(realHookEvents,null,2))
      if(name==="tool:execute.before"){res.writeHead(403);res.end(JSON.stringify({held:true}))}
      const originals=await custody.scan("startup-normal-dispatch");assert.equal(originals.length,1)
      await pauseStartup("dispatch-ack",JSON.parse(originals[0]!.raw))
      return
    }
    if(name==="session:context"){
      contextEvent=event
      boundary=invoke(name,event)
      void boundary.catch(()=>{})
      await boundary
    }else await invoke(name,event)
    res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(event))
  }catch(error){
    await fs.appendFile(path.join(cfg.root,"real-native-hook-error.txt"),(error instanceof Error?error.stack??String(error):String(error))+"\n")
    res.writeHead(500);res.end()
  }
}):undefined
if(hookServer){
  await new Promise<void>(resolve=>hookServer.listen(0,"127.0.0.1",resolve))
  const address=hookServer.address();assert.ok(address&&typeof address!=="string")
  await fs.writeFile(path.join(process.env.WRITHELM_HOOK_CONTROL_DIR!,"hook-control.json"),
    JSON.stringify({origin:`http://127.0.0.1:${address.port}`,proof:hookProof}))
}
try{
  if(cfg.canonicalStartupRecovery){
    assert.ok(realPermissions)
    const saved=JSON.parse(await fs.readFile(path.join(cfg.root,"startup-fault-original.json"),"utf8"))
    const driver=new NativeWorkerPreparation(registry,workers,custody,sessionID,{projectId:cfg.projectId,controllerId:cfg.controllerId,
      hostId:cfg.hostId,worktreeParent:cfg.worktreeParent})
    const actual={sessionID:Schema.decodeUnknownSync(Session.ID)(sessionID),messageID:Schema.decodeUnknownSync(SessionMessage.ID)("msg_worker_selection"),
      id:Schema.decodeUnknownSync(Tool.CallID)("call_worker_prepare"),signal}
    if(process.env.WRITHELM_TEST_REAL_HOOKS==="1"){
      const phases=await initial.restore()
      assert.deepEqual(phases,[{sessionID:saved.sessionID,intentId:JSON.parse(JSON.parse((await custody.scan("initial-original"))[0]!.raw).raw).intentId,phase:"initial-held"}])
      await assert.rejects(initial.admitTool(saved.sessionID,"writhelm_work_contract"))
    }else{
    const prepared=await driver.run(saved.selectionJSON,actual,saved.preparationId)
    assert.equal(prepared.phase,"binding-confirmed")
    assert.equal(prepared.assignmentId,saved.assignmentId);assert.equal(prepared.nativeSessionId,saved.sessionID)
    const payload=JSON.parse(cfg.reserveJSON).payload
    await provisionFixtureExecution(payload.profile)
    const starter=new NativeInitialStart(registry,initial,custody,deployment,sessionID,cfg.projectId)
    const jobs=await custody.scan("initial-driver")
    const selected=contextJSON({assignment:prepared.assignmentSelector,binding:prepared.binding})
    const result=jobs.length?await starter.restoreController(JSON.parse(jobs[0]!.raw).id,signal):
      await starter.run(selected,{...actual,id:Schema.decodeUnknownSync(Tool.CallID)("call_initial_start")})
    assert.ok(["active-admission-confirmed","active-admission-restored"].includes(result.phase))
    await boundary
    await initial.admitTool(saved.sessionID)
    }
    assert.equal(await custody.read("preparation-driver",saved.preparationId),saved.preparationRaw)
    if(saved.startId)assert.equal(await custody.read("initial-driver",saved.startId),saved.startRaw)
    assert.equal(await custody.read("startup-uncertainty",saved.unknownKey),saved.unknownRaw)
    if(saved.nativeDispatchRaw){
      const input=JSON.parse(saved.nativeDispatchRaw)
      assert.equal(await custody.read("startup-native-dispatch",input.id),saved.nativeDispatchRaw)
      const unknown=await custody.read("startup-native-dispatch-unknown",input.id)
      assert.ok(unknown)
      assert.equal(JSON.parse(unknown).state,"UNKNOWN")
      assert.equal(JSON.parse(unknown).requestJSON,saved.nativeDispatchRaw)
      const rows=(await realPermissions.session.inbox.list({sessionID:saved.sessionID})).filter(row=>row.id===input.id)
      assert.equal(rows.length,1)
      const row=rows[0]!
      assert.equal(row.sessionID,input.sessionID);assert.equal(row.type,"synthetic");assert.equal(row.delivery,input.delivery)
      assert.equal((row as any).payload.text,input.text);assert.deepEqual((row as any).payload.metadata,input.metadata)
    }
    if(saved.nativeNormalRaw){
      const input=JSON.parse(saved.nativeNormalRaw)
      assert.equal(await custody.read("startup-normal-dispatch",input.id),saved.nativeNormalRaw)
      const unknown=await custody.read("startup-normal-unknown",input.id);assert.ok(unknown)
      assert.equal(JSON.parse(unknown).state,"UNKNOWN")
      assert.equal(JSON.parse(unknown).requestJSON,saved.nativeNormalRaw)
      // Normal prompt consumption moves the original out of inbox into durable native context.
      const context=await realPermissions.session.context({sessionID:saved.sessionID})
      const rows=(context as any[]).filter(row=>row.id===input.id)
      assert.equal(rows.length,1);assert.equal(rows[0]!.type,"user")
      assert.equal(rows[0]!.text,input.text)
    }
    if(saved.startedEffectRaw){
      assert.equal(await fs.readFile(path.join(process.env.WRITHELM_HOOK_CONTROL_DIR!,"started-tool-effects.jsonl"),"utf8"),saved.startedEffectRaw)
      const records=await custody.scan("started-tool-unknown");assert.equal(records.length,1)
      assert.equal(records[0]!.raw,saved.startedUnknownRaw)
    }
    assert.equal(createHash("sha256").update((await custody.read("credential",saved.credentialId))!).digest("hex"),saved.credentialDigest)
    assert.equal(createHash("sha256").update(await fs.readFile(path.join(cfg.sourceRoot,"counter.txt"))).digest("hex"),saved.userBytesDigest)
    assert.equal(permissionUpdates,0)
    assert.deepEqual((await realPermissions.session.get({sessionID:saved.sessionID})).permissions,saved.sessionPermissions)
    assert.equal(trees,0);assert.equal(receivers,0)
    const report={recovered:true,point:saved.point,assignmentId:saved.assignmentId,sessionID:saved.sessionID,
      credentialId:saved.credentialId,executionGeneration:"0",trees,receivers,permissionUpdates,wakes,
      originalRequestsPreserved:true,unknownHistoryPreserved:true,promptContext:"fixture-only"}
    await fs.writeFile(path.join(cfg.root,"startup-recovery-"+cfg.canonicalStartupRecovery+".json"),JSON.stringify(report,null,2))
    process.stdout.write(JSON.stringify(report))
  }else if(cfg.canonicalProcessRecovery){
    assert.ok(realPermissions)
    const saved=JSON.parse(await fs.readFile(path.join(cfg.root,"process-death-original.json"),"utf8"))
    const phases=await initial.restore()
    assert.deepEqual(phases,[{sessionID:saved.sessionID,intentId:saved.intentId,phase:"active-admission-restored"}])
    await initial.admitTool(saved.sessionID)
    assert.equal(contextJSON(await initial.witness(saved.intentId)),saved.witness)
    assert.equal(createHash("sha256").update((await custody.read("credential",saved.credentialId))!).digest("hex"),saved.credentialDigest)
    assert.equal(createHash("sha256").update(await fs.readFile(path.join(cfg.sourceRoot,"counter.txt"))).digest("hex"),saved.userBytesDigest)
    assert.equal(await custody.read("process-death-unknown",saved.unknownKey),saved.unknownRaw)
    const queued=(await realPermissions.session.inbox.list({sessionID:saved.sessionID})).filter(x=>x.id===saved.unknownInput.id)
    assert.equal(queued.length,1);const row=queued[0]!
    assert.ok(row.type==="synthetic");assert.equal(row.sessionID,saved.sessionID);assert.equal(row.delivery,"queue")
    assert.equal(row.payload.text,saved.unknownInput.text);assert.deepEqual(row.payload.metadata,saved.unknownInput.metadata)
    assert.deepEqual((await realPermissions.session.get({sessionID:saved.sessionID})).permissions,saved.permissions)
    assert.equal(permissionUpdates,0);assert.equal(wakes,0);assert.equal(trees,0);assert.equal(receivers,0)
    const result={recovered:true,sessionID:saved.sessionID,intentId:saved.intentId,assignmentId:saved.assignmentId,
      credentialId:saved.credentialId,executionGeneration:"0",permissionEffects:permissionUpdates,
      fixtureWakes:wakes,newReceivers:receivers,newWorktrees:trees,unknownOriginalCount:queued.length}
    await fs.writeFile(path.join(cfg.root,"process-recovery-"+cfg.canonicalProcessRecovery+".json"),JSON.stringify(result,null,2))
    process.stdout.write(JSON.stringify(result))
  }else{
  const driver=new NativeWorkerPreparation(registry,workers,custody,sessionID,{projectId:cfg.projectId,controllerId:cfg.controllerId,
    hostId:cfg.hostId,worktreeParent:cfg.worktreeParent})
  if(cfg.frontierStart){
    const payload=parse(cfg.reserveJSON).payload
    const starter=new NativeInitialStart(registry,initial,custody,deployment,sessionID,cfg.projectId)
    let complete!:(value:any)=>void
    const active=new Promise<any>(resolve=>{complete=resolve})
    const checked={runController:async(...args:Parameters<NativeInitialStart["runController"]>)=>{
      await provisionFixtureExecution(payload.profile)
      const result=await starter.runController(...args);assert.equal(result.phase,"active-admission-confirmed");complete(result);return result
    },restoreController:starter.restoreController.bind(starter)}
    const frontier=new NativeDispatchFrontier(registry,driver,checked as never,custody,sessionID,cfg.planId,1,250)
    frontier.start()
    try {
      await Promise.race([active,new Promise<never>((_,reject)=>{const timer=setTimeout(()=>reject(Error("real frontier start timeout")),45000);timer.unref()})])
      await boundary
      assert.equal(wakes,1);assert.equal(contextEvent.options.maxTokens,64)
      const frame=await registry.dispatchContext(sessionID,cfg.planId,signal)
      assert.equal(frame.activeAssignments.length,1)
      const assignment=parse(frame.activeAssignments[0]);assert.equal(assignment.payload.state,"active")
      process.stdout.write(JSON.stringify({passiveAndBound:true,assignmentId:assignment.key.id,trees,receivers,wakes,native:"MOCK",gitAndService:"REAL"}))
    } finally {await frontier.close()}
  } else if(cfg.conflict){
    let complete!:()=>void
    const bound=new Promise<void>(r=>{complete=r})
    const starter={runController:async()=>{complete()},restoreController:async()=>{complete()}}
    const make=()=>new NativeDispatchFrontier(registry,driver,starter as never,custody,sessionID,cfg.planId,2,250)
    let frontier=make();frontier.start()
    const timeout=new Promise<never>((_,reject)=>{const timer=setTimeout(()=>reject(Error("conflict frontier timeout")),45000);timer.unref()})
    await Promise.race([bound,timeout])
    await Promise.race([frontier.reconcileTurn(),timeout]);await frontier.close()
    const before=await registry.dispatchContext(sessionID,cfg.planId,signal)
    const attempts=before.attemptsJSON.map((raw:string)=>parse(raw))
    assert.equal(attempts.length,2);assert.equal(before.activeAssignments.length,1)
    const active=parse(before.activeAssignments[0])
    const loser=attempts.find((row:any)=>row.payload.reservation.payload.assignmentId!==active.key.id);assert.ok(loser)
    assert.equal(await registry.reservationRetryEligibility(sessionID,contextJSON(loser.payload.reservation),signal),"definitive-refusal")
    assert.deepEqual({trees,receivers,wakes},{trees:1,receivers:1,wakes:0})
    frontier=make();frontier.start();await Promise.race([frontier.reconcileTurn(),timeout]);await frontier.close()
    const after=await registry.dispatchContext(sessionID,cfg.planId,signal)
    assert.equal(after.attemptsJSON.length,attempts.length);assert.equal(after.activeAssignments.length,1)
    assert.deepEqual({trees,receivers,wakes},{trees:1,receivers:1,wakes:0})
    process.stdout.write(JSON.stringify({passiveAndBound:true,assignmentId:active.key.id,trees,receivers,wakes,native:"MOCK",gitAndService:"REAL"}))
  } else if(cfg.parallel){
    const startedAssignments=new Set<string>()
    let complete!:()=>void
    const bound=new Promise<void>(r=>{complete=r})
    const starter={runController:async(raw:string)=>{
      startedAssignments.add(parse(raw).assignment.key.id)
      if(startedAssignments.size===2)complete()
    },restoreController:async()=>{throw Error("unexpected initial restore in passive parallel fixture")}}
    const make=()=>new NativeDispatchFrontier(registry,driver,starter as never,custody,sessionID,cfg.planId,2,250)
    let frontier=make();frontier.start()
    const timeout=new Promise<never>((_,reject)=>{const timer=setTimeout(()=>reject(Error("parallel frontier timeout")),45000);timer.unref()})
    try {await Promise.race([bound,timeout])} finally {await frontier.close()}
    assert.deepEqual({trees,receivers,wakes},{trees:2,receivers:2,wakes:0})
    assert.equal(new Set(inventory.map(x=>x.directory)).size,2)
    const frame=await registry.dispatchContext(sessionID,cfg.planId,signal)
    const attempts=frame.attemptsJSON.map((raw:string)=>parse(raw))
    assert.equal(attempts.length,2)
    const first=attempts.find((row:any)=>row.payload.preparationId===cfg.preparationId);assert.ok(first)
    frontier=make();frontier.start()
    await Promise.race([frontier.reconcileTurn(),timeout]);await frontier.close()
    assert.deepEqual({trees,receivers,wakes},{trees:2,receivers:2,wakes:0})
    process.stdout.write(JSON.stringify({passiveAndBound:true,assignmentId:first.payload.reservation.payload.assignmentId,trees,receivers,wakes,native:"MOCK",gitAndService:"REAL"}))
  } else if(cfg.frontier){
    const timeout=(message:string)=>new Promise<never>((_,reject)=>{const timer=setTimeout(()=>reject(Error(message)),30000);timer.unref()})
    let losses=0,unknown!:()=>void,completed!:()=>void
    const lostReply=new Promise<void>(r=>{unknown=r}),bound=new Promise<void>(r=>{completed=r})
    const originalChannel=registry.dispatchAttemptChannel.bind(registry)
    registry.dispatchAttemptChannel=async(id:string)=>{
      const channel=await originalChannel(id)
      return {...channel,send:async(route,raw,abort)=>{
        const reply=await channel.send(route,raw,abort),command=JSON.parse(raw)
        if(command.payload.formatVersion===2&&losses<3){if(++losses===3)unknown();throw Error("MOCK lost successor publication reply")}
        return reply
      }}
    }
    const starter={runController:async()=>{completed()},restoreController:async()=>{completed()}}
    const make=()=>new NativeDispatchFrontier(registry,driver,starter as never,custody,sessionID,cfg.planId,1,250)
    let frontier=make();frontier.start()
    await Promise.race([lostReply,timeout("successor publication timeout")])
    await frontier.close()
    const saved=await custody.read("dispatch-successor",cfg.preparationId);assert.ok(saved)
    const successor=JSON.parse(saved)
    frontier=make();frontier.start()
    try {
      await Promise.race([bound,timeout("successor recovery timeout")])
    } finally {await frontier.close()}
    const frame=await registry.dispatchContext(sessionID,cfg.planId,signal)
    const attempts=frame.attemptsJSON.map((raw:string)=>parse(raw))
    assert.equal(attempts.length,2);assert.equal(attempts.filter((row:any)=>row.key.id===successor.preparationId).length,1)
    assert.deepEqual({trees,receivers,wakes},{trees:1,receivers:1,wakes:0})
    const job=parse((await custody.read("preparation-driver",successor.preparationId))!)
    process.stdout.write(JSON.stringify({passiveAndBound:true,assignmentId:parse(job.reserveJSON).payload.assignmentId,trees,receivers,wakes,native:"MOCK",gitAndService:"REAL"}))
  } else {
  const payload=parse(cfg.reserveJSON).payload
  const selection=contextJSON({task:payload.task,manifest:payload.manifest,profile:payload.profile,resources:payload.resources,reviewSubjects:[]})
  const actual={sessionID:Schema.decodeUnknownSync(Session.ID)(sessionID),messageID:Schema.decodeUnknownSync(SessionMessage.ID)("msg_worker_selection"),
    id:Schema.decodeUnknownSync(Tool.CallID)("call_worker_prepare"),signal}
  const planned={planRefJSON:cfg.planRefJSON as string}
   if(!cfg.canonicalStartupFault){
     if(cfg.planned)await assert.rejects(driver.runPlannedController(selection,cfg.preparationId,planned,signal))
     else await assert.rejects(driver.run(selection,actual))
   }
  const prepared=cfg.planned?await driver.restorePlannedController(cfg.preparationId,planned,signal):await driver.run(selection,actual)
  assert.equal(prepared.phase,"binding-confirmed",JSON.stringify(prepared))
  assert.deepEqual({trees,receivers,wakes},{trees:1,receivers:1,wakes:0})
  const replay=cfg.planned?await driver.restorePlannedController(cfg.preparationId,planned,signal):await driver.run(selection,actual,prepared.preparationId)
  assert.equal(replay.phase,"binding-confirmed");assert.equal(contextJSON(replay.binding),contextJSON(prepared.binding))
  assert.deepEqual({trees,receivers,wakes},{trees:1,receivers:1,wakes:0})
  assert.equal((await registry.inspect(prepared.nativeSessionId))?.scope,"assignment")
  workerSession=prepared.nativeSessionId
  assert.equal(wakes,0)
  let resultId:string|undefined
  if(cfg.start){
    await provisionFixtureExecution(payload.profile)
    if(cfg.canonicalStartupFault==="arming-ack"&&!cfg.canonicalStartupRecovery){
      // v3 session permission invariant: arm() retains initial-arming in custody and never calls session.update.
      // Cut the original caller immediately after that durable arming record, before arming confirmation.
      const retainOriginal=custody.retain.bind(custody)
      custody.retain=async(kind,key,value)=>{
        const retained=await retainOriginal(kind,key,value)
        if(kind==="initial-arming"&&retained){
          custody.retain=retainOriginal
          await pauseStartup("arming-ack",JSON.parse(value))
        }
        return retained
      }
    }
    const starter=new NativeInitialStart(registry,initial,custody,deployment,sessionID,cfg.projectId)
    const selected=contextJSON({assignment:prepared.assignmentSelector,binding:prepared.binding})
    const call={...actual,id:Schema.decodeUnknownSync(Tool.CallID)("call_initial_start")}
    const started=cfg.planned?await starter.runController(selected,cfg.startId,signal):await starter.run(selected,call)
     assert.equal(started.phase,"active-admission-confirmed","initial start outcome: "+JSON.stringify((started as {outcome?:unknown}).outcome));assert.equal(started.completionAsserted,false)
     if(process.env.WRITHELM_TEST_REAL_HOOKS==="1")await new Promise<never>(()=>{})
    await boundary;assert.equal(contextEvent.options.maxTokens,64);assert.equal(contextEvent.options.effort,"bounded")
    const restored=cfg.planned?await starter.restoreController(cfg.startId,signal):await starter.run(selected,call,started.startId)
    assert.equal(restored.phase,"active-admission-restored");assert.equal(wakes,1)
    await initial.close()
    hooks.clear() // Explicit MOCK host unload of the old plugin lifetime, not installed lifecycle evidence.
    recoveredInitial=makeInitial();await recoveredInitial.register()
    const recovered=await recoveredInitial.restore()
    assert.equal(recovered.length,1);assert.equal(recovered[0]!.phase,"active-admission-restored")
    await recoveredInitial.admitTool(prepared.nativeSessionId)
    await invoke("tool:execute.before",{sessionID:prepared.nativeSessionId})
    assert.equal(wakes,1)
    if(cfg.canonicalProcessDeath){
      assert.ok(realPermissions)
      const originals=await custody.scan("initial-original");assert.equal(originals.length,1)
      const intentId=JSON.parse(JSON.parse(originals[0]!.raw).raw).intentId
      const receiver=await registry.inspect(prepared.nativeSessionId);assert.ok(receiver?.credentialId)
      const unknownKey=randomUUID(),unknownInput={sessionID:prepared.nativeSessionId,
        id:"msg_process_death_"+randomUUID().replaceAll("-",""),text:"Original finite unknown admission; no inference.",
        metadata:{test:"process-death"},delivery:"queue" as const,resume:false}
      const unknownRaw=contextJSON({state:"UNKNOWN",input:unknownInput,reason:"caller-deliberately-discards-native-ack"})
      await custody.retain("process-death-unknown",unknownKey,unknownRaw)
      await realPermissions.session.synthetic(unknownInput)
      const saved={assignmentId:prepared.assignmentId,sessionID:prepared.nativeSessionId,intentId,
        credentialId:receiver.credentialId,credentialDigest:createHash("sha256").update((await custody.read("credential",receiver.credentialId))!).digest("hex"),
        userBytesDigest:createHash("sha256").update(await fs.readFile(path.join(cfg.sourceRoot,"counter.txt"))).digest("hex"),
        witness:contextJSON(await recoveredInitial.witness(intentId)),permissions:(await realPermissions.session.get({sessionID:prepared.nativeSessionId})).permissions,
        unknownKey,unknownInput,unknownRaw,originalPermissionUpdates:permissionUpdates,originalFixtureWakes:wakes}
      await fs.writeFile(path.join(cfg.root,"process-death-original.json"),JSON.stringify(saved,null,2))
      await recoveredInitial.close();hooks.clear()
      recoveredInitial=makeInitial();await recoveredInitial.register()
      const retain=custody.retain.bind(custody)
      custody.retain=async(kind,key,value)=>{
        const result=await retain(kind,key,value)
        if(kind==="initial-armed-gate-open"){
          await fs.writeFile(path.join(cfg.root,"process-death-ready.json"),JSON.stringify({
            boundary:"after-durable-armed-gate-record-before-return",assignmentId:prepared.assignmentId,
            sessionID:prepared.nativeSessionId,intentId,permissionUpdates,wakes}))
          await new Promise<never>(()=>{}) // parent kills its original child handle at this exact boundary
        }
        return result
      }
      if(cfg.canonicalNativeDeath){
        custody.retain=async(kind,key,value)=>{
          const result=await retain(kind,key,value)
          if(kind==="initial-armed-gate-open"){
            await fs.writeFile(path.join(cfg.root,"process-death-ready.json"),JSON.stringify({
              boundary:"after-durable-armed-gate-record-before-return",assignmentId:prepared.assignmentId,
              sessionID:prepared.nativeSessionId,intentId,permissionUpdates,wakes}))
            const origin=process.env.WRITHELM_TEST_NATIVE_DEATH_ORIGIN,proof=process.env.WRITHELM_TEST_NATIVE_DEATH_PROOF
            assert.ok(origin&&proof)
            const response=await fetch(origin+"/kill-restart",{method:"POST",headers:{"X-Test-Native-Death":proof},signal:AbortSignal.timeout(35000)})
            assert.equal(response.status,200)
            const receipt=await response.json() as any
            assert.equal(receipt.originalServerExit,-9);assert.equal(receipt.originalServerJoined,true)
            const endpoint=await Service.discover({file:process.env.WRITHELM_NATIVE_PERMISSION_REGISTRATION,version:"2.2.5"})
            assert.ok(endpoint)
            realPermissions=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
            assert.equal((await realPermissions.session.get({sessionID})).projectID,nativeProjectId)
            await fs.writeFile(path.join(cfg.root,"native-reconnect-receipt.json"),JSON.stringify(receipt,null,2))
          }
          return result
        }
        const phases=await recoveredInitial.restore()
        assert.equal(phases[0]!.phase,"active-admission-restored")
        assert.equal(permissionUpdates,saved.originalPermissionUpdates);assert.equal(wakes,saved.originalFixtureWakes)
        assert.equal(contextJSON(await recoveredInitial.witness(intentId)),saved.witness)
        process.stdout.write(JSON.stringify({nativeServerRestarted:true,assignmentId:prepared.assignmentId,sessionID:prepared.nativeSessionId}))
      }else{
        await recoveredInitial.restore()
        throw Error("The process-death boundary was not terminated by its owning parent")
      }
    }
    if(cfg.canonicalInterruption){
      assert.ok(realPermissions)
      const snapshot=async()=>{
        const response=await fetch(cfg.recoveryControlOrigin+"/snapshot",{method:"POST",
          headers:{"X-Test-Recovery-Proof":cfg.transportProof},signal:AbortSignal.timeout(10000)})
        assert.equal(response.status,200);return response.json()
      }
      const canonicalBefore=await snapshot()
      const originals=await custody.scan("initial-original");assert.equal(originals.length,1)
      const intentId=JSON.parse(JSON.parse(originals[0]!.raw).raw).intentId
      const before=await realPermissions.session.get({sessionID:prepared.nativeSessionId})
      const credential=await registry.inspect(prepared.nativeSessionId),witness=await recoveredInitial.witness(intentId)
      assert.ok(credential?.credentialId)
      const originalCredential=await custody.read("credential",credential.credentialId)
      assert.ok(originalCredential)
      const userBytes=await fs.readFile(path.join(cfg.sourceRoot,"counter.txt"))
      const originalWitness=contextJSON(witness),writes=permissionUpdates
      // The caller deliberately loses this real queued input's reply. Preserve UNKNOWN history
      // separately from the later positive native inbox resolution; never resume a model.
      const unknownKey=randomUUID(),unknownInput={sessionID:prepared.nativeSessionId,
        id:"msg_interruption_"+randomUUID().replaceAll("-",""),text:"Finite retained UNKNOWN history; no inference.",
        metadata:{test:"canonical-restoration-interruptions"},delivery:"queue" as const,resume:false}
      const unknown=contextJSON({state:"UNKNOWN",input:unknownInput,reason:"deliberately-lost-native-ack"})
      await custody.retain("interruption-unknown",unknownKey,unknown)
      await realPermissions.session.synthetic(unknownInput)
      const queuedOriginal=async()=>{
        const history=await realPermissions!.session.inbox.list({sessionID:prepared.nativeSessionId})
        const rows=history.filter(x=>x.id===unknownInput.id);assert.equal(rows.length,1)
        const row=rows[0]!;assert.ok(row.type==="synthetic");assert.equal(row.sessionID,unknownInput.sessionID)
        assert.equal(row.delivery,unknownInput.delivery)
        assert.equal(row.payload.text,unknownInput.text);assert.deepEqual(row.payload.metadata,unknownInput.metadata)
      }
      await queuedOriginal()
      await custody.retain("interruption-resolution",unknownKey,contextJSON({
        originalDigest:createHash("sha256").update(unknown).digest("hex"),outcome:"admitted",
        sessionID:unknownInput.sessionID,inputId:unknownInput.id,source:"exact-native-inbox-not-resend"}))
      const cases:any[]=[]
      const scan=custody.scan.bind(custody),read=custody.read.bind(custody),retain=custody.retain.bind(custody),
        inspect=registry.inspect.bind(registry),frame=registry.initialContext.bind(registry),get=native.session.get.bind(native.session)
      for(const point of ["scan-originals","read-original-witness","receiver-lookup","active-response",
        "native-read","before-gate-record","after-gate-record"]){
        await recoveredInitial.close();hooks.clear()
        const interrupted=makeInitial();recoveredInitial=interrupted;await interrupted.register()
        let hit=false
        const fault=async()=>{
          hit=true
          await interrupted.close()
          throw Error("Finite interruption at "+point)
        }
        custody.scan=async kind=>{const result=await scan(kind);if(point==="scan-originals"&&kind==="initial-original"&&!hit)await fault();return result}
        custody.read=async(kind,key)=>{const result=await read(kind,key);if(point==="read-original-witness"&&kind==="initial-original"&&!hit)await fault();return result}
        registry.inspect=async(...args)=>{const result=await inspect(...args);if(point==="receiver-lookup"&&!hit)await fault();return result}
        registry.initialContext=async(...args)=>{const result=await frame(...args);if(point==="active-response"&&!hit)await fault();return result}
        native.session.get=async(...args)=>{const result=await get(...args);if(point==="native-read"&&!hit)await fault();return result}
        custody.retain=async(kind,key,value)=>{
          if(point==="before-gate-record"&&kind==="initial-armed-gate-open"&&!hit)await fault()
          const result=await retain(kind,key,value)
          if(point==="after-gate-record"&&kind==="initial-armed-gate-open"&&!hit)await fault()
          return result
        }
        try{
          const outcome=await Promise.allSettled([interrupted.restore()])
          assert.equal(hit,true,"The named boundary must actually be reached: "+point)
          if(outcome[0]!.status==="fulfilled")assert.equal(outcome[0]!.value[0]!.phase,"initial-held")
          await assert.rejects(interrupted.admitTool(prepared.nativeSessionId))
        }finally{
          custody.scan=scan;custody.read=read;custody.retain=retain;registry.inspect=inspect
          registry.initialContext=frame;native.session.get=get
          await interrupted.close()
        }
        for(let reopen=0;reopen<2;reopen++){
          hooks.clear()
          const current=makeInitial();recoveredInitial=current;await current.register()
          const phases:ReadonlyArray<{sessionID:string;intentId:string;phase:string}>=await current.restore()
          assert.deepEqual(phases,[{sessionID:prepared.nativeSessionId,intentId,phase:"active-admission-restored"}])
          await current.admitTool(prepared.nativeSessionId)
          assert.equal(contextJSON(await current.witness(intentId)),originalWitness)
          assert.deepEqual(await registry.inspect(prepared.nativeSessionId),credential)
          assert.equal(await custody.read("interruption-unknown",unknownKey),unknown)
          assert.equal(await custody.read("credential",credential.credentialId),originalCredential)
          assert.deepEqual(await fs.readFile(path.join(cfg.sourceRoot,"counter.txt")),userBytes)
          await queuedOriginal()
          assert.deepEqual((await realPermissions.session.get({sessionID:prepared.nativeSessionId})).permissions,before.permissions)
          assert.equal(permissionUpdates,writes);assert.equal(wakes,1)
          assert.deepEqual(await snapshot(),canonicalBefore,"Recovery must not publish duplicate canonical effects")
          await current.close()
        }
        cases.push({point,interruptionObserved:hit,recoveries:2,originalWitnessUnchanged:true,
          originalCredentialUnchanged:true,queuedOriginalCount:1,unknownHistoryUnchanged:true,extraPermissionEffects:0})
      }
      hooks.clear();recoveredInitial=makeInitial();await recoveredInitial.register();await recoveredInitial.restore()
      await fs.writeFile(path.join(cfg.root,"canonical-interruption-matrix.json"),JSON.stringify({
        assignmentId:prepared.assignmentId,sessionID:prepared.nativeSessionId,intentId,
        credentialId:credential?.credentialId,executionGeneration:"0",cases,permissionUpdates:writes,
        originalCredentialDigest:createHash("sha256").update(originalCredential).digest("hex"),
        originalUserBytesDigest:createHash("sha256").update(userBytes).digest("hex"),
        extraPermissionUpdates:permissionUpdates-writes,originalFixtureWakeCount:wakes,
        unknownInputId:unknownInput.id,unknownKey,unknownScope:"retained-native-admission-history-not-canonical-UNKNOWN",
        nativePermissionsAndInbox:"real",canonicalAuthority:"real",promptAndContext:"fixture",
        canonicalBefore,canonicalAfter:await snapshot(),
        interruptionKind:"adapter-close-and-injected-post-boundary-error-not-OS-process-death"},null,2))
    }
    if(cfg.canonicalBindingRace){
      assert.ok(realPermissions)
      const originals=await custody.scan("initial-original");assert.equal(originals.length,1)
      const intentId=JSON.parse(JSON.parse(originals[0]!.raw).raw).intentId
      const before=await realPermissions.session.get({sessionID:prepared.nativeSessionId}),updates=permissionUpdates
      const credential=await registry.inspect(prepared.nativeSessionId);assert.ok(credential?.credentialId)
      const originalWitness=contextJSON(await recoveredInitial.witness(intentId))
      const read=registry.initialContext.bind(registry)
      let action:"rebind-unfenced"|"revoke-binding"|undefined,committed:unknown,controlFailure:unknown
      registry.initialContext=async(...args)=>{
        const frame=await read(...args)
        if(action){
          const operation=action;action=undefined
          const assignment=JSON.parse(frame.assignmentJSON)
          try{
            const response=await fetch(cfg.recoveryControlOrigin+"/"+operation,{method:"POST",
              headers:{"X-Test-Recovery-Proof":cfg.transportProof,"Content-Type":"application/json"},
              body:JSON.stringify({assignmentId:prepared.assignmentId,expectedGeneration:assignment.payload.generation,
                delegationId:assignment.payload.delegationId}),signal:AbortSignal.timeout(10000)})
            assert.equal(response.status,200);committed=await response.json()
          }catch(error){controlFailure=error;throw error}
        }
        return frame
      }
      action="rebind-unfenced"
      for(let i=0;i<2;i++){
        const phases:ReadonlyArray<{sessionID:string;intentId:string;phase:string}>=await recoveredInitial.restore()
        if(controlFailure)throw controlFailure
        assert.deepEqual(phases,[{sessionID:prepared.nativeSessionId,intentId,phase:"active-admission-restored"}])
        await recoveredInitial.admitTool(prepared.nativeSessionId)
        assert.equal(contextJSON(await recoveredInitial.witness(intentId)),originalWitness)
      }
      assert.equal((committed as any).code,"NATIVE_UNKNOWN")
      action="revoke-binding"
      assert.equal((await recoveredInitial.restore())[0]!.phase,"initial-held")
      if(controlFailure)throw controlFailure
      assert.equal((committed as any).bindingRevoked,true)
      await assert.rejects(recoveredInitial.admitTool(prepared.nativeSessionId))
      await assert.rejects(registry.workerContext(prepared.nativeSessionId))
      assert.equal(permissionUpdates,updates);assert.equal(wakes,1)
      assert.deepEqual((await realPermissions.session.get({sessionID:prepared.nativeSessionId})).permissions,before.permissions)
      await fs.writeFile(path.join(cfg.root,"canonical-binding-race.json"),JSON.stringify({
        assignmentId:prepared.assignmentId,sessionID:prepared.nativeSessionId,intentId,credentialId:credential.credentialId,
        executionGeneration:"0",unfencedRebindRejected:"NATIVE_UNKNOWN",originalActiveResumedTwiceBeforeRevoke:true,
        bindingDelegationRevoked:true,staleAdmissionHeld:true,extraPermissionUpdates:permissionUpdates-updates,
        originalFixtureWakeCount:wakes,nativePermissionStorage:"real",canonicalAuthority:"real",
        structuralAssignmentBindingReplaced:false,promptContext:"fixture-only"},null,2))
    }
    if(cfg.canonicalRecoveryRace){
      assert.ok(realPermissions)
      const owner=async(operation:string,credentialId?:string)=>{
        const res=await fetch(cfg.recoveryControlOrigin+"/"+operation,{method:"POST",
          headers:{"X-Test-Recovery-Proof":cfg.transportProof,"Content-Type":"application/json"},
          body:JSON.stringify(credentialId?{credentialId}:{}),signal:AbortSignal.timeout(10000)})
        assert.equal(res.status,200);return res.json()
      }
      const get=()=>realPermissions!.session.get({sessionID:prepared.nativeSessionId})
      if(process.env.WRITHELM_TEST_WORK_NARROWING==="1"){
        const snapshot=async(headOnly=false)=>{
          const response=await fetch(cfg.recoveryControlOrigin+(headOnly?"/canonical-head":"/snapshot"),{method:"POST",
            headers:{"X-Test-Recovery-Proof":cfg.transportProof},signal:AbortSignal.timeout(10000)})
          assert.equal(response.status,200);return await response.json() as any
        }
        const original=await snapshot(),assignment=original.assignments.find((row:any)=>row.key.id===prepared.assignmentId)
        assert.ok(assignment)
        const request=contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),
          operation:"request_native_transition",payload:{assignmentId:prepared.assignmentId,
            expectedGeneration:assignment.payload.generation,intentId:randomUUID(),correlationId:randomUUID(),
            transition:"stop",checkpoint:null,bodies:[]}})
        const beforePermissions=(await get()).permissions,writes=permissionUpdates
        const receiver=await registry.inspect(prepared.nativeSessionId);assert.ok(receiver?.credentialId)
        const credentialRaw=await custody.read("credential",receiver.credentialId)
        nativeReadAction=()=>owner("narrow-work-dispatch")
        await recoveredInitial.restore()
        assert.equal(nativeReadAction,undefined,"Narrowing must positively hit the native read/release boundary")
        const narrowed=await snapshot(true)
        const channel=await registry.contextChannel(sessionID,signal)
        const denied=await sendContext(channel,"commands",request,signal)
        assert.equal(denied.kind,"error")
        assert.equal((await snapshot(true)).basis,narrowed.basis,"Authority refusal must not publish an effect or receipt")
        await owner("restore-work-dispatch")
        const accepted=await sendContext(channel,"commands",request,signal)
        assert.equal(accepted.kind,"settled");assert.equal(accepted.outcome?.kind,"success")
        const after=await snapshot()
        const replay=await sendContext(channel,"commands",request,signal)
        assert.equal(replay.kind,"settled");assert.equal(replay.outcome?.kind,"success")
        assert.equal((await snapshot()).basis,after.basis)
        for(let i=0;i<2;i++){
          assert.equal((await recoveredInitial.restore())[0]!.phase,"initial-held")
          await assert.rejects(recoveredInitial.admitTool(prepared.nativeSessionId))
          assert.equal((await snapshot()).basis,after.basis)
        }
        assert.equal(await custody.read("credential",receiver.credentialId),credentialRaw)
        assert.deepEqual((await get()).permissions,beforePermissions)
        assert.equal(permissionUpdates,writes);assert.equal(wakes,1)
        await fs.writeFile(path.join(cfg.root,"canonical-work-narrowing.json"),JSON.stringify({
          requestJSON:request,denied,accepted,replay,assignmentId:prepared.assignmentId,
          credentialId:receiver.credentialId,executionGeneration:"0",narrowedHead:narrowed.basis,
          acceptedHead:after.basis,twoRecoveriesHeld:true,extraPermissionWrites:0,nativeStopCalls:0,
          scope:"canonical stop request only; no native stop dispatched; fixture prompt/context"},null,2))
      }else{
      const originals=await custody.scan("initial-original");assert.equal(originals.length,1)
      const intentId=JSON.parse(JSON.parse(originals[0]!.raw).raw).intentId
      const before=await get(),witness=await recoveredInitial.witness(intentId),writes=permissionUpdates
      const read=registry.initialContext.bind(registry)
      let edge:string|undefined,targetCredential:string|undefined,ownerFailure:unknown
      registry.initialContext=async(...args)=>{
        const frame=await read(...args)
        if(edge){const action=edge;edge=undefined
          try{await owner(action,targetCredential)}catch(error){ownerFailure=error;throw error}}
        return frame
      }
      const narrowing=process.env.WRITHELM_TEST_NARROWING_RELEASE==="1"
      if(narrowing)nativeReadAction=()=>owner("narrow-read-only")
      else edge="withdraw"
      const narrowedPhase=(await recoveredInitial.restore())[0]!.phase
      assert.equal(narrowedPhase,narrowing?"active-admission-restored":"initial-held")
      if(ownerFailure)throw ownerFailure
      if(narrowing){
        const channel=await registry.contextChannel(sessionID,signal)
        const jobs=await custody.scan("initial-driver");assert.equal(jobs.length,1)
        const deniedRequest=JSON.parse(JSON.parse(jobs[0]!.raw).requestJSON)
        deniedRequest.requestKey=randomUUID()
        const refused=await sendContext(channel,"commands",contextJSON(deniedRequest),signal)
        assert.equal(refused.kind,"settled")
        assert.equal(refused.outcome?.kind,"rejected")
        await fs.writeFile(path.join(cfg.root,"narrowed-command-refusal.json"),JSON.stringify(refused,null,2))
        await recoveredInitial.admitTool(prepared.nativeSessionId)
      }else await assert.rejects(recoveredInitial.admitTool(prepared.nativeSessionId))
      assert.equal(permissionUpdates,writes);assert.deepEqual((await get()).permissions,before.permissions)
      await owner(narrowing?"restore-narrowed":"restore")
      for(let i=0;i<2;i++){
        const phases:ReadonlyArray<{sessionID:string;intentId:string;phase:string}>=await recoveredInitial.restore()
        assert.equal(phases[0]!.phase,"active-admission-restored")
        assert.equal(phases[0]!.sessionID,prepared.nativeSessionId);assert.equal(phases[0]!.intentId,intentId)
        await recoveredInitial.admitTool(prepared.nativeSessionId)
        assert.deepEqual(await recoveredInitial.witness(intentId),witness)
      }
      const credentialBefore=await registry.inspect(prepared.nativeSessionId)
      targetCredential=credentialBefore?.credentialId;assert.ok(targetCredential)
      if(narrowing)nativeReadAction=()=>owner("revoke-credential",targetCredential)
      else edge="revoke-credential"
      assert.equal((await recoveredInitial.restore())[0]!.phase,"initial-held")
      if(ownerFailure)throw ownerFailure
      await assert.rejects(recoveredInitial.admitTool(prepared.nativeSessionId))
      await assert.rejects(registry.workerContext(prepared.nativeSessionId))
      assert.equal(permissionUpdates,writes);assert.equal(wakes,1)
      assert.deepEqual((await get()).permissions,before.permissions)
      await fs.writeFile(path.join(cfg.root,"canonical-recovery-race.json"),JSON.stringify({
        assignmentId:prepared.assignmentId,sessionID:prepared.nativeSessionId,executionGeneration:"0",intentId,
        credentialId:credentialBefore?.credentialId,permissionUpdates:writes,extraPermissionUpdates:permissionUpdates-writes,
        originalWakeCount:wakes,grantWithdrawalHeld:!narrowing,originalActiveResumedTwice:true,
        coreGrantNarrowingDoesNotRevokeAssignment:narrowing,
        revokedCredentialHeld:true,nativePermissions:"real",canonicalAuthority:"real",
        narrowingAtNativeRead:narrowing,credentialRevokeAtNativeRead:narrowing,
        promptAndContext:"explicit-fixture"},null,2))
      }
    }
    if(cfg.diff){
      const directory=path.join(cfg.worktreeParent,prepared.workspaceId)
      const resultText="counter=1\n"+("escaped=\\\"value\\\\path\n".repeat(1000))
      await fs.writeFile(path.join(directory,"counter.txt"),resultText)
      const git=(...args:string[])=>execFileSync("/usr/bin/git",["-c","core.hooksPath=/dev/null","-C",directory,...args],
        {env:{PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"}).trim()
      git("add","counter.txt");git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--no-gpg-sign","-m","synthetic result")
      const dispatch=await registry.dispatchContext(sessionID,cfg.planId,signal)
      const task=parse(dispatch.entries.find((e:any)=>e.preparationId===cfg.preparationId).taskJSON)
      const active=dispatch.activeAssignments.map((raw:string)=>parse(raw)).find((a:any)=>a.key?.id===prepared.assignmentId)
      assert.equal(active?.payload?.state,"active")
      const base=task.payload.base.code[0]
      const result={...base,commit:{algorithm:"sha1",hex:git("rev-parse","HEAD")},tree:{algorithm:"sha1",hex:git("rev-parse","HEAD^{tree}")},retainedLocatorId:randomUUID()}
      const observed=await gitWitness.observeDiff(directory,cfg.sourceRoot,base,result,signal)
      const text=new TextDecoder("utf-8",{fatal:true}).decode(observed.bytes)
      const channel=await registry.contextChannel(prepared.nativeSessionId,signal),subject={assignmentId:prepared.assignmentId,generation:0}
      const retroKey={projectId:cfg.projectId,id:randomUUID()}
      const retrospective=await sendContext(channel,"commands",contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),
        operation:"record_retrospective",payload:{key:retroKey,data:{task:payload.task,assignment:subject,result:null,outcome:"no-significant-new-findings",observations:[]},bodies:[]}}),signal)
      assert.equal(retrospective.outcome?.kind,"success",JSON.stringify(retrospective))
      const retro={family:"retrospectives",key:retrospective.outcome.result.key,digest:retrospective.outcome.result.digest}
      resultId=randomUUID()
      const submitJSON=(artifact=result)=>contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),operation:"submit_result",
        payload:{key:{projectId:cfg.projectId,id:resultId},data:{task:payload.task,assignment:subject,manifest:payload.manifest,artifacts:[artifact],
          changes:{digest:observed.sha256,byteLength:observed.byteLength},claimedCriteria:[],evidence:[],retrospective:retro,pending:[]},
          bodies:[{digest:observed.sha256,body:text}]}})
      const submit=()=>sendContext(channel,"commands",submitJSON(),signal)
       if(cfg.holdRetention){
        if(cfg.resultRevoke||cfg.resultControl){
          const raw=submitJSON(),receiver=await registry.inspect(prepared.nativeSessionId)
          assert.ok(receiver?.credentialId)
          const credentialRaw=await custody.read("credential",receiver.credentialId)
          const userBytes=await fs.readFile(path.join(cfg.sourceRoot,"counter.txt"))
          const initialOriginals=await custody.scan("initial-original")
          let headAfterRevoke:string|undefined,hit=false
          const head=async()=>{
            const response=await fetch(cfg.recoveryControlOrigin+"/canonical-head",{method:"POST",
              headers:{"X-Test-Recovery-Proof":cfg.transportProof},signal:AbortSignal.timeout(10000)})
            assert.equal(response.status,200);return (await response.json() as any).basis as string
          }
          if(cfg.resultRevoke)resultPublicationEdge=async(retained)=>{
            assert.equal(retained,raw)
            const response=await fetch(cfg.recoveryControlOrigin+"/revoke-credential",{method:"POST",
              headers:{"X-Test-Recovery-Proof":cfg.transportProof,"Content-Type":"application/json"},
              body:JSON.stringify({credentialId:receiver.credentialId}),signal:AbortSignal.timeout(10000)})
            assert.equal(response.status,200)
            headAfterRevoke=await head();hit=true
          }
          const workerCall={sessionID:Schema.decodeUnknownSync(Session.ID)(prepared.nativeSessionId),
            messageID:Schema.decodeUnknownSync(SessionMessage.ID)("msg_result_revoke"),
            id:Schema.decodeUnknownSync(Tool.CallID)("call_result_revoke"),signal}
          const tool=registeredTools.get("writhelm_work_command")!
          const refused=JSON.parse((await tool.execute({json:raw},workerCall)).content)
          if(cfg.resultControl){
            assert.equal(refused.kind,"settled");assert.equal(refused.outcome?.kind,"success")
            assert.equal(git("rev-parse",`refs/writhelm/results/${result.retainedLocatorId}`),result.commit.hex)
            await fs.writeFile(path.join(cfg.root,"result-publication-control.json"),JSON.stringify({
              requestJSON:raw,response:refused,resultId,validCurrentResultPublished:true},null,2))
          }else{
          assert.equal(hit,true,"Actual successful preflight must precede revoke")
          assert.equal(refused.kind,"error")
          assert.ok(["UNAUTHENTICATED","FORBIDDEN"].includes(refused.code),JSON.stringify(refused))
          assert.equal(await head(),headAfterRevoke)
          const again=JSON.parse((await tool.execute({json:raw},workerCall)).content)
          assert.equal(again.kind,"error")
          assert.equal(await head(),headAfterRevoke)
          assert.equal(await custody.read("credential",receiver.credentialId),credentialRaw)
          assert.deepEqual(await custody.scan("initial-original"),initialOriginals)
          assert.deepEqual(await fs.readFile(path.join(cfg.sourceRoot,"counter.txt")),userBytes)
          assert.equal(retentionWrites,0,"Production preflight uses its own retention object, not the test counter")
          assert.equal(git("rev-parse",`refs/writhelm/results/${result.retainedLocatorId}`),result.commit.hex)
          await fs.writeFile(path.join(cfg.root,"result-publication-revoke.json"),JSON.stringify({
            requestJSON:raw,refused,again,afterRevokeHead:headAfterRevoke,preflightPositivelyCompleted:hit,
            credentialId:receiver.credentialId,assignmentId:prepared.assignmentId,resultId,
            executionGeneration:"0",fixtureRetentionWrites:retentionWrites,retainedRefPresent:true,canonicalResultPublished:false,
            scope:"real canonical/Git result publication; fixture prompt/context/machine qualification"},null,2))
          }
        }else{
        const heldResult={...result,retainedLocatorId:randomUUID()},heldJSON=submitJSON(heldResult)
        const workerCall={sessionID:Schema.decodeUnknownSync(Session.ID)(prepared.nativeSessionId),messageID:Schema.decodeUnknownSync(SessionMessage.ID)("msg_hold_fixture"),
          id:Schema.decodeUnknownSync(Tool.CallID)("call_hold_fixture"),signal}
        const tool=registeredTools.get("writhelm_work_command")!
        assert.equal(await registry.originalResultReceipt(prepared.nativeSessionId,heldJSON,signal),"missing")
        assert.equal(JSON.parse((await tool.execute({json:heldJSON},workerCall)).content).kind,"error")
        assert.equal(JSON.parse((await tool.execute({json:heldJSON},workerCall)).content).kind,"error")
        assert.equal(await registry.originalResultReceipt(prepared.nativeSessionId,heldJSON,signal),"missing")
        assert.throws(()=>git("rev-parse","--verify",`refs/writhelm/results/${heldResult.retainedLocatorId}`))
         assert.equal(retentionWrites,0)
        }
       }else{
      const missing=await submit();assert.equal(missing.outcome?.kind,"rejected",JSON.stringify(missing))
      await assert.rejects(registry.retentionPermit(prepared.nativeSessionId,{assignmentId:prepared.assignmentId,generation:"0",executionId:randomUUID(),snapshot:result},signal))
      await assert.rejects(registry.retentionPermit(prepared.nativeSessionId,{assignmentId:prepared.assignmentId,generation:"0",executionId:active.payload.intendedExecution.executionId,
        snapshot:{...result,repositoryId:randomUUID()}},signal))
      await assert.rejects(registry.retentionPermit(sessionID,{assignmentId:prepared.assignmentId,generation:"0",executionId:active.payload.intendedExecution.executionId,snapshot:result},signal))
      const original={assignmentId:prepared.assignmentId,generation:"0",executionId:active.payload.intendedExecution.executionId,snapshot:result}
      await fs.writeFile(path.join(directory,"counter.txt"),"tampered before pin\n")
      await assert.rejects(retention.retain(original,signal))
      assert.equal(retentionWrites,0)
      await fs.writeFile(path.join(directory,"counter.txt"),resultText)
      await assert.rejects((async()=>{await retention.retain(original,signal);throw Error("MOCK lost completed reply")})())
      const reopenedCustody=new LinuxNativeCustody(path.join(cfg.root,"native"),[cfg.sourceRoot,cfg.worktreeParent]);await reopenedCustody.initialize()
      const reopenedRetention=new NativeResultRetention(cfg.sourceRoot,reopenedCustody,retentionGit,authorizeRetention,observeRetention)
      await reopenedRetention.retain(original,signal)
      assert.equal(retentionWrites,1) // exact original receipt recovered; no second Git effect
      await assert.rejects(reopenedRetention.retain({...original,executionId:randomUUID()},signal))
      await fs.writeFile(path.join(directory,"counter.txt"),"tampered\n")
      const rejected=await submit()
      assert.equal(rejected.outcome?.kind,"rejected",JSON.stringify(rejected))
      assert.equal(rejected.outcome?.code,"INVALID_SUBJECT")
      await fs.writeFile(path.join(directory,"counter.txt"),resultText)
      const toolResult={...result,retainedLocatorId:randomUUID()}
      const finalJSON=submitJSON(toolResult)
      assert.ok(Buffer.byteLength(finalJSON)>8192)
      assert.ok(Buffer.byteLength(JSON.stringify(finalJSON))>Buffer.byteLength(finalJSON)) // escaped nested command
      assert.equal(await registry.originalResultReceipt(prepared.nativeSessionId,finalJSON,signal),"missing")
      const workerCall={sessionID:Schema.decodeUnknownSync(Session.ID)(prepared.nativeSessionId),messageID:Schema.decodeUnknownSync(SessionMessage.ID)("msg_result_fixture"),
        id:Schema.decodeUnknownSync(Tool.CallID)("call_result_fixture"),signal}
      const tool=registeredTools.get("writhelm_work_command")!
      // Fresh never-retained locator: dirty preflight must pin nothing, so the non-fresh retry of the same
      // requestKey hits the read-only proof guard (proof===null -> error) instead of repeating retention.
      const heldJSON=submitJSON({...result,retainedLocatorId:randomUUID()})
      await fs.writeFile(path.join(directory,"counter.txt"),"dirty preflight\n")
      assert.equal(JSON.parse((await tool.execute({json:heldJSON},workerCall)).content).kind,"error")
      await fs.writeFile(path.join(directory,"counter.txt"),resultText)
      assert.equal(JSON.parse((await tool.execute({json:heldJSON},workerCall)).content).kind,"error")
      assert.equal(await registry.originalResultReceipt(prepared.nativeSessionId,heldJSON,signal),"missing")
      const submitted=JSON.parse((await tool.execute({json:finalJSON},workerCall)).content)
      assert.equal(submitted.outcome?.kind,"success",JSON.stringify(submitted))
      assert.equal(git("rev-parse",`refs/writhelm/results/${toolResult.retainedLocatorId}`),toolResult.commit.hex)
      const replay=JSON.parse((await tool.execute({json:finalJSON},workerCall)).content)
      assert.equal(replay.outcome?.kind,"success");assert.equal(replay.commandReplayed,true)
      assert.equal(await registry.originalResultReceipt(prepared.nativeSessionId,finalJSON,signal),"match")
      const changed=JSON.parse(finalJSON);changed.payload.data.claimedCriteria=[randomUUID()]
      assert.equal(await registry.originalResultReceipt(prepared.nativeSessionId,JSON.stringify(changed),signal),"hold")
      assert.equal(JSON.parse((await tool.execute({json:JSON.stringify(changed)},workerCall)).content).kind,"error")
       await assert.rejects(registry.originalResultReceipt(sessionID,finalJSON,signal))
       if(cfg.dependent){
         const candidateId=randomUUID(),operationId=randomUUID()
         const gitInput=(input:string,...args:string[])=>execFileSync("/usr/bin/git",["-c","core.hooksPath=/dev/null","-C",directory,...args],
           {input,env:{PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"}).trim()
         const unrelatedBlob=gitInput("preserve unrelated candidate work\n","hash-object","-w","--stdin")
         const candidateTree=gitInput(git("ls-tree",base.commit.hex)+`\n100644 blob ${unrelatedBlob}\tunrelated.txt\n`,"mktree")
         const candidateHead=git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit-tree",candidateTree,"-p",base.commit.hex,"-m","unrelated candidate work")
         const head={...base,commit:{algorithm:"sha1" as const,hex:candidateHead},tree:{algorithm:"sha1" as const,hex:candidateTree}}
         git("update-ref",`refs/heads/writhelm-candidate-${candidateId}`,candidateHead)
         await fs.writeFile(path.join(cfg.sourceRoot,"untracked-owner.txt"),"preserve local work\n")
         const selectedJSON=contextJSON([{family:"results",key:submitted.outcome.result.key,digest:submitted.outcome.result.digest}])
         const request={operationId,candidateId,head,inputs:[{base,result:toolResult}],time:"1794390000 +0000",selectedJSON}
         let candidateWrites=0
         const effects={buildCandidate:gitWitness.buildCandidate.bind(gitWitness),qualifySource:gitWitness.qualifySource.bind(gitWitness),
           publishCandidateOnce:async(...args:Parameters<LinuxGitWitness["publishCandidateOnce"]>)=>{candidateWrites++;await gitWitness.publishCandidateOnce(...args)}}
         const assembly=new NativeCandidateAssembly(cfg.sourceRoot,custody,effects,
           (input,abort)=>registry.candidateAssemblyPermit(sessionID,JSON.stringify(input),abort))
         const candidate=await assembly.assemble(request,signal)
         assert.equal(git("rev-parse",`refs/heads/writhelm-candidate-${candidateId}`),candidate.commit.hex)
         assert.equal(git("show",`${candidate.commit.hex}:counter.txt`),resultText.trim())
         assert.equal(git("show",`${candidate.commit.hex}:unrelated.txt`),"preserve unrelated candidate work")
         assert.equal(await fs.readFile(path.join(cfg.sourceRoot,"untracked-owner.txt"),"utf8"),"preserve local work\n")
         assert.equal(execFileSync("/usr/bin/git",["-C",cfg.sourceRoot,"rev-parse","HEAD"],{encoding:"utf8"}).trim(),base.commit.hex)
         assert.deepEqual(await assembly.assemble(request,signal),candidate);assert.equal(candidateWrites,1)
         let checkExecutions=0
         const checkCommand=[process.execPath,"-e","process.stdout.write('fixture test output\\n'); process.exit(Number(process.env.FIXTURE_EXIT))"]
         const checks=[{checkId:"candidate-content",command:checkCommand,safeRepeat:true,dependencies:[]},
           {checkId:"preserved-unrelated-content",command:["/usr/bin/git","show",`${candidate.commit.hex}:unrelated.txt`],safeRepeat:false,dependencies:["candidate-content"]}]
         const jobs=new NativeCandidateTests(custody,async(job,abort)=>{
           assert.deepEqual(job.candidate,candidate)
           const planned=checks.find(check=>check.checkId===job.checkId);assert.ok(planned)
           assert.deepEqual(job.command,planned.command);assert.equal(job.safeRepeat,planned.safeRepeat)
           return registry.candidateAssemblyPermit(sessionID,JSON.stringify(request),abort)
         },async(job)=>{
           await gitWitness.qualifySource(cfg.sourceRoot,{...head,...job.candidate},signal)
           assert.equal(git("show",`${job.candidate.commit.hex}:counter.txt`),resultText.trim())
           const exit=checkExecutions++===0?"1":"0"
           try {
             const output=execFileSync(job.command[0]!,job.command.slice(1),{cwd:cfg.sourceRoot,
               env:{PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",FIXTURE_EXIT:exit},encoding:"utf8"})
             return {outcome:"passed",output:`FIXTURE_EXIT=${exit}\n${output}`}
           }catch(error:any){return {outcome:"failed",output:`FIXTURE_EXIT=${exit}\n${String(error.stdout??"")}`}}
         })
         assert.equal(await jobs.readyForReview(candidate,randomUUID()),false)
         const testPlanId=randomUUID(),tested=await runCandidateChecks(custody,jobs,testPlanId,candidate,checks,2,signal)
         assert.equal(tested.ready,true);assert.equal(checkExecutions,3)
         const savedPlan=JSON.parse((await custody.read("candidate-test-plan",testPlanId))!)
         const firstRun=savedPlan.runs.find((run:any)=>run.checkId==="candidate-content")
         assert.equal(JSON.parse((await custody.read("candidate-test-result",firstRun.runId))!).result.outcome,"failed")
         assert.equal(JSON.parse((await custody.read("candidate-test-result",firstRun.retryId))!).result.outcome,"passed")
         assert.equal((await runCandidateChecks(custody,jobs,testPlanId,candidate,checks,2,signal)).ready,true)
         assert.equal(checkExecutions,3)
         await assert.rejects(assembly.assemble({...request,operationId:randomUUID(),inputs:[{base,result:{...toolResult,retainedLocatorId:randomUUID()}}]},signal))
         assert.equal(candidateWrites,1)
         const conflictBlob=gitInput("counter=conflict\n","hash-object","-w","--stdin")
         const conflictTree=gitInput(`100644 blob ${conflictBlob}\tcounter.txt\n`,"mktree")
         const conflictCommit=git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit-tree",conflictTree,"-p",base.commit.hex,"-m","conflicting candidate")
         const conflictId=randomUUID(),conflicting={...request,operationId:randomUUID(),candidateId:conflictId,
           head:{...base,commit:{algorithm:"sha1" as const,hex:conflictCommit},tree:{algorithm:"sha1" as const,hex:conflictTree}}}
         git("update-ref",`refs/heads/writhelm-candidate-${conflictId}`,conflictCommit)
         await assert.rejects(assembly.assemble(conflicting,signal))
         assert.equal(git("rev-parse",`refs/heads/writhelm-candidate-${conflictId}`),conflictCommit);assert.equal(candidateWrites,1)
         const unknown={...request,operationId:randomUUID(),candidateId:randomUUID()}
         git("update-ref",`refs/heads/writhelm-candidate-${unknown.candidateId}`,head.commit.hex)
         const lost=new NativeCandidateAssembly(cfg.sourceRoot,custody,{...effects,publishCandidateOnce:async(...args:Parameters<LinuxGitWitness["publishCandidateOnce"]>)=>{
           await effects.publishCandidateOnce(...args);throw Error("MOCK lost ref-update acknowledgement")
         }},(input,abort)=>registry.candidateAssemblyPermit(sessionID,JSON.stringify(input),abort))
         await assert.rejects(lost.assemble(unknown,signal));assert.equal(candidateWrites,2)
         await assert.rejects(assembly.assemble(unknown,signal));assert.equal(candidateWrites,2)
         let lastStart:unknown
         const newlyActive=new Set<string>()
         const starter=new NativeInitialStart(registry,recoveredInitial??initial,custody,deployment,sessionID,cfg.projectId)
         let complete!:()=>void
         const done=new Promise<void>(resolve=>{complete=resolve})
         const checked={runController:async(...args:Parameters<NativeInitialStart["runController"]>)=>{
           const result=await starter.runController(...args).catch(error=>{process.stderr.write(String(error?.stack??error)+"\n");throw error})
           lastStart=result
           assert.equal(result.phase,"active-admission-confirmed");newlyActive.add(result.assignmentId)
           if(newlyActive.size===2)complete();return result
         },restoreController:async(...args:Parameters<NativeInitialStart["restoreController"]>)=>{
           const result=await starter.restoreController(...args);if(args[0]!==cfg.startId)lastStart=result
           if(args[0]!==cfg.startId&&result.phase==="active-admission-restored"){
             newlyActive.add(result.assignmentId);if(newlyActive.size===2)complete()
           }
           return result
         }}
         const frontier=new NativeDispatchFrontier(registry,driver,checked as never,custody,sessionID,cfg.planId,3,1000)
         frontier.start()
         try {
           await Promise.race([done,new Promise<never>((_,reject)=>{const timer=setTimeout(()=>reject(Error("dependent successor timeout: "+String(frontier.lastFailure)+" start="+JSON.stringify(lastStart))),45000);timer.unref()})])
           await boundary
           const current=await registry.dispatchContext(sessionID,cfg.planId,signal)
           const closed=current.entries.find((entry:any)=>entry.closedJSON!==null);assert.ok(closed)
           const selection=parse(parse(closed.closedJSON).selectionJSON)
           const child=current.activeAssignments.map((raw:string)=>parse(raw)).find((row:any)=>row.payload.task.taskId===selection.task.taskId)
           assert.ok(child);assert.equal(child.payload.state,"active")
           assert.equal(child.payload.task.revision.value,"1");assert.equal(wakes,3)
           const slow=current.activeAssignments.map((raw:string)=>parse(raw)).find((row:any)=>row.key.id!==child.key.id&&row.key.id!==prepared.assignmentId)
           assert.ok(slow);assert.equal(slow.payload.state,"active")
            assert.equal(trees,3);assert.equal(new Set(inventory.map(x=>x.directory)).size,3)
            await frontier.close() // all scheduled starts are confirmed; do not keep a 250ms fixture poll racing submissions
            assert.equal(await registry.candidateDelivery(sessionID,cfg.planRefJSON,signal),null)
            const selectedResults=[{family:"results",key:submitted.outcome.result.key,digest:submitted.outcome.result.digest}]
            const mergeInputs=[{base,result:toolResult}]
            for(const [index,assignment] of [child,slow].entries()){
              const worktree=path.join(cfg.worktreeParent,assignment.payload.workspaceId)
              const localGit=(...args:string[])=>execFileSync("/usr/bin/git",["-c","core.hooksPath=/dev/null","-C",worktree,...args],
                {env:{PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"}).trim()
              const filename=index===0?"dependent.txt":"independent.txt"
              await fs.writeFile(path.join(worktree,filename),`completed ${filename}\n`)
              localGit("add",filename);localGit("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--no-gpg-sign","-m",`complete ${filename}`)
              const artifact={...base,commit:{algorithm:"sha1" as const,hex:localGit("rev-parse","HEAD")},
                tree:{algorithm:"sha1" as const,hex:localGit("rev-parse","HEAD^{tree}")},retainedLocatorId:randomUUID()}
              const diff=await gitWitness.observeDiff(worktree,cfg.sourceRoot,base,artifact,signal)
              workerSession=assignment.payload.intendedExecution.nativeSessionId
              const workerChannel=await registry.contextChannel(workerSession!,signal)
              const subject={assignmentId:assignment.key.id,generation:0}
              const retrospective=await sendContext(workerChannel,"commands",contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),
                operation:"record_retrospective",payload:{key:{projectId:cfg.projectId,id:randomUUID()},
                  data:{task:assignment.payload.task,assignment:subject,result:null,outcome:"no-significant-new-findings",observations:[]},bodies:[]}}),signal)
              assert.equal(retrospective.outcome?.kind,"success")
              const command=contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),operation:"submit_result",
                payload:{key:{projectId:cfg.projectId,id:randomUUID()},data:{task:assignment.payload.task,assignment:subject,manifest:assignment.payload.manifest,
                  artifacts:[artifact],changes:{digest:diff.sha256,byteLength:diff.byteLength},claimedCriteria:[],evidence:[],
                  retrospective:{family:"retrospectives",key:retrospective.outcome.result.key,digest:retrospective.outcome.result.digest},pending:[]},
                  bodies:[{digest:diff.sha256,body:diff.bytes.toString("utf8")}]}})
              const call={sessionID:Schema.decodeUnknownSync(Session.ID)(workerSession!),messageID:Schema.decodeUnknownSync(SessionMessage.ID)(`msg_final_${index}`),
                id:Schema.decodeUnknownSync(Tool.CallID)(`call_final_${index}`),signal}
              const reply=JSON.parse((await tool.execute({json:command},call)).content)
              assert.equal(reply.outcome?.kind,"success",JSON.stringify(reply))
              selectedResults.push({family:"results",key:reply.outcome.result.key,digest:reply.outcome.result.digest})
              mergeInputs.push({base,result:artifact})
            }
            const finalRequest={...request,operationId:randomUUID(),candidateId:randomUUID(),inputs:mergeInputs,selectedJSON:contextJSON(selectedResults)}
            git("update-ref",`refs/heads/writhelm-candidate-${finalRequest.candidateId}`,head.commit.hex)
            const finalCandidate=await assembly.assemble(finalRequest,signal)
            for(const filename of ["dependent.txt","independent.txt","unrelated.txt"])
              assert.ok(git("show",`${finalCandidate.commit.hex}:${filename}`).length)
            assert.equal(git("show",`${finalCandidate.commit.hex}:counter.txt`),resultText.trim())
            assert.equal(await jobs.readyForReview(finalCandidate,testPlanId),false)
            let finalExecutions=0
            const finalChecks=(await registry.candidateTestPlan(sessionID,cfg.planRefJSON,signal)).map(check=>({...check,
              command:check.command.map(argument=>argument.replaceAll("{candidateCommit}",finalCandidate.commit.hex).replaceAll("{candidateTree}",finalCandidate.tree.hex))}))
            await assert.rejects(registry.candidateTestPermit(sessionID,JSON.stringify(finalRequest),cfg.planRefJSON,
              JSON.stringify({runId:randomUUID(),candidate:{commit:head.commit,tree:head.tree},checkId:finalChecks[0]!.checkId,
                command:finalChecks[0]!.command,safeRepeat:finalChecks[0]!.safeRepeat,previousRunId:null}),signal))
            const finalJobs=new NativeCandidateTests(custody,async(job,abort)=>{
              assert.deepEqual(job.candidate,finalCandidate)
              const planned=finalChecks.find(check=>check.checkId===job.checkId);assert.ok(planned);assert.deepEqual(job.command,planned.command)
              return registry.candidateTestPermit(sessionID,JSON.stringify(finalRequest),cfg.planRefJSON,JSON.stringify(job),abort)
            },async(job)=>{
              await gitWitness.qualifySource(cfg.sourceRoot,{...head,...job.candidate},signal)
              const exit=finalExecutions++===0?"1":"0"
              try {return {outcome:"passed",output:execFileSync(job.command[0]!,job.command.slice(1),{cwd:cfg.sourceRoot,
                env:{PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",FIXTURE_EXIT:exit},encoding:"utf8"})}}
              catch(error:any){return {outcome:"failed",output:`FIXTURE_EXIT=${exit}\n${String(error.stdout??"")}`}}
            })
            const finalPlanId=randomUUID(),finalTests=await runCandidateChecks(custody,finalJobs,finalPlanId,finalCandidate,finalChecks,2,signal)
            assert.equal(finalTests.ready,true);assert.equal(finalExecutions,3)
            const finalPlan=JSON.parse((await custody.read("candidate-test-plan",finalPlanId))!)
            const finalFirst=finalPlan.runs.find((run:any)=>run.checkId==="whole-candidate")
            assert.equal(JSON.parse((await custody.read("candidate-test-result",finalFirst.runId))!).result.outcome,"failed")
            assert.equal(JSON.parse((await custody.read("candidate-test-result",finalFirst.retryId))!).result.outcome,"passed")
            assert.equal((await runCandidateChecks(custody,finalJobs,finalPlanId,finalCandidate,finalChecks,2,signal)).ready,true)
            assert.equal(finalExecutions,3)
            const ordinaryProfile={planRefJSON:cfg.planRefJSON as string,operationId:randomUUID(),candidateId:randomUUID(),head,
              time:"1794390000 +0000",testPlanId:randomUUID(),capacity:2}
            git("update-ref",`refs/heads/writhelm-candidate-${ordinaryProfile.candidateId}`,head.commit.hex)
            let ordinaryExecutions=0
            const executeOrdinary=async(job:Parameters<ConstructorParameters<typeof NativeCandidateTests>[2]>[0])=>{
              const exit=ordinaryExecutions++===0?"1":"0"
              try {return {outcome:"passed" as const,output:execFileSync(job.command[0]!,job.command.slice(1),{cwd:cfg.sourceRoot,
                env:{PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",FIXTURE_EXIT:exit},encoding:"utf8"})}}
              catch(error:any){return {outcome:"failed" as const,output:String(error.stdout??"")}}
            }
            const ordinary=await advanceCandidateDelivery(cfg.sourceRoot,custody,gitWitness,registry,sessionID,ordinaryProfile,executeOrdinary,signal)
            assert.equal(ordinary.phase,"ready-for-review");assert.equal(ordinaryExecutions,3)
            assert.equal((await advanceCandidateDelivery(cfg.sourceRoot,custody,gitWitness,registry,sessionID,ordinaryProfile,executeOrdinary,signal)).phase,"ready-for-review")
            assert.equal(ordinaryExecutions,3)
            let reviewProcesses=0
            const reviewerPrincipalId=randomUUID()
            const makeReviewer=(blocking:boolean)=>({reviewId:randomUUID(),contextId:randomUUID(),reviewerPrincipalId,
              execute:async(task:import("../src/native-result-retention.js").CandidateReviewTask)=>{
                assert.equal(task.access,"immutable-snapshot-read-only");assert.notEqual(task.reviewerPrincipalId,cfg.principalId)
                assert.ok(Object.isFrozen(task));assert.ok(Object.isFrozen(task.candidate))
                const files=Object.fromEntries(["counter.txt","dependent.txt","independent.txt","unrelated.txt"].map(name=>[name,git("show",`${task.candidate.commit.hex}:${name}`)]))
                const script=`const fs=require('node:fs');const x=JSON.parse(fs.readFileSync(0,'utf8'));
                  if(Object.keys(x.files).length!==4)throw Error('incomplete read-only snapshot');
                  process.stdout.write(JSON.stringify({reviewId:x.task.reviewId,contextId:x.task.contextId,
                    reviewerPrincipalId:x.task.reviewerPrincipalId,candidate:x.task.candidate,
                    summary:'MOCK semantic reviewer; separate process '+process.pid+'; actual immutable snapshot blobs received',
                    findings:x.blocking?[{severity:'blocking',requirement:'H1-09',scenario:'explicit model-free injected review finding',
                      expected:'candidate conforms',actual:'MOCK blocking finding',evidence:'bound candidate '+x.task.candidate.commit.hex}]:[]}));`
                reviewProcesses++
                return JSON.parse(execFileSync(process.execPath,["-e",script],{input:JSON.stringify({task,files,blocking}),env:{},encoding:"utf8"}))
              }})
            const author=makeReviewer(false)
            const reviewSelection=await registry.candidateDelivery(sessionID,cfg.planRefJSON,signal);assert.ok(reviewSelection)
            for(const excluded of reviewSelection.excludedReviewers)
              await assert.rejects(advanceCandidateDelivery(cfg.sourceRoot,custody,gitWitness,registry,sessionID,ordinaryProfile,executeOrdinary,signal,
                {...author,reviewerPrincipalId:excluded}))
            assert.equal(reviewProcesses,0)
            const reviewer=makeReviewer(false)
            const reviewed=await advanceCandidateDelivery(cfg.sourceRoot,custody,gitWitness,registry,sessionID,ordinaryProfile,executeOrdinary,signal,reviewer)
            assert.equal(reviewed.phase,"review-complete");assert.equal(reviewed.integrationAllowed,false);assert.equal(reviewProcesses,1)
            assert.equal(git("rev-parse",`refs/heads/writhelm-candidate-${ordinaryProfile.candidateId}`),reviewed.candidate!.commit.hex)
            assert.equal(execFileSync("/usr/bin/git",["-C",cfg.sourceRoot,"rev-parse","HEAD"],{encoding:"utf8"}).trim(),base.commit.hex)
            assert.equal((await advanceCandidateDelivery(cfg.sourceRoot,custody,gitWitness,registry,sessionID,ordinaryProfile,executeOrdinary,signal,reviewer)).phase,"review-complete")
            assert.equal(reviewProcesses,1);assert.equal(ordinaryExecutions,3)
            const largeRequest={...finalRequest,inputs:Array.from({length:32},()=>mergeInputs[0]),
              selectedJSON:contextJSON(Array.from({length:32},()=>selectedResults[0]))}
            const largeBody=JSON.stringify({formatVersion:1,operation:"candidate-assembly-permit",projectId:cfg.projectId,requestJSON:JSON.stringify(largeRequest)})
            assert.ok(Buffer.byteLength(largeBody)>16384)
            const ingressDeadline=AbortSignal.timeout(10000)
            const readLarge=()=>fetch(cfg.origin+"/internal/native/candidate/v1",{method:"POST",headers:{"Content-Type":"application/json",
              Authorization:"Bearer "+cfg.token,"X-Writhelm-Native-Proof":cfg.proof},body:largeBody,signal:ingressDeadline})
            let bounded=await readLarge()
            for(let retry=0;bounded.status===429&&retry<8;retry++){
              await bounded.body?.cancel();await new Promise(resolve=>setTimeout(resolve,500+Math.floor(Math.random()*250)));bounded=await readLarge()
            }
            assert.equal(bounded.status,403) // decoded at the larger bound, then refused for duplicate subjects
            await bounded.body?.cancel()
            const bootstrapPlanId=randomUUID()
            const bootstrapEntries=current.entries.map((entry:any)=>{
              const selected=parse(entry.closedJSON===null?entry.selectionJSON:parse(entry.closedJSON).selectionJSON)
              return {task:selected.task,manifest:selected.manifest,profile:selected.profile,resources:selected.resources.map((resource:any)=>resource.resource),
                preparationId:randomUUID(),startId:randomUUID(),futureDependencies:[]}
            })
            const bootstrapChecks=[{checkId:"counter-bytes",command:["immutable-git-file-sha256-v1","counter.txt",createHash("sha256").update(resultText).digest("hex")],safeRepeat:true,dependencies:[]},
              {checkId:"independent-bytes",command:["immutable-git-file-sha256-v1","independent.txt",createHash("sha256").update("completed independent.txt\n").digest("hex")],safeRepeat:true,dependencies:["counter-bytes"]}]
            const bootstrapPlan=await fetch(cfg.origin+"/api/v1/commands",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+cfg.token},
              body:contextJSON({formatVersion:3,projectId:cfg.projectId,requestKey:randomUUID(),operation:"record_dispatch_plan",
                payload:{formatVersion:3,projectId:cfg.projectId,planId:bootstrapPlanId,controllerId:cfg.controllerId,entries:bootstrapEntries,candidateChecks:bootstrapChecks}})})
            const publishedPlan=await bootstrapPlan.json() as any
            assert.equal(publishedPlan.outcome?.kind,"success",JSON.stringify(publishedPlan))
            const bootstrapPlanRef=contextJSON({family:"dispatch-plans",key:publishedPlan.outcome.result.key,digest:publishedPlan.outcome.result.digest})
            const bootstrapProfile={...ordinaryProfile,planRefJSON:bootstrapPlanRef,operationId:randomUUID(),candidateId:randomUUID(),testPlanId:randomUUID()}
            git("update-ref",`refs/heads/writhelm-candidate-${bootstrapProfile.candidateId}`,head.commit.hex)
            const bootstrapStore=new LinuxNativeCustody(path.join(cfg.root,"delivery-bootstrap"),[cfg.sourceRoot]);await bootstrapStore.initialize()
            assert.equal(await loadCandidateDeliveryBootstrap(bootstrapStore,cfg.sourceRoot),undefined)
            await bootstrapStore.retain("candidate-delivery-bootstrap","current",contextJSON({formatVersion:1,profile:bootstrapProfile,pollMillis:1000,
              executor:{kind:"linux-immutable-git-v1",git:{path:"/usr/bin/git",sha256:createHash("sha256").update(await fs.readFile("/usr/bin/git")).digest("hex")}}}))
            const loaded=await loadCandidateDeliveryBootstrap(bootstrapStore,cfg.sourceRoot);assert.ok(loaded)
            const blocker=makeReviewer(true)
            const bootstrapLoop=startCandidateDeliveryLoop(cfg.sourceRoot,custody,gitWitness,registry,sessionID,{...loaded,review:blocker})
            try {
              const blocked=await bootstrapLoop.initial
              assert.equal(blocked.phase,"review-blocked");assert.equal(blocked.integrationAllowed,false)
              const savedReview=JSON.parse((await custody.read("candidate-review-report",blocker.reviewId))!)
              assert.equal(savedReview.report.findings[0].severity,"blocking")
              await assert.rejects(advanceCandidateDelivery(cfg.sourceRoot,custody,gitWitness,registry,sessionID,bootstrapProfile,loaded.execute,signal,
                {...blocker,reviewId:randomUUID(),contextId:randomUUID()})) // a renamed review cannot erase this candidate's blocker
              await assert.rejects(advanceCandidateDelivery(cfg.sourceRoot,custody,gitWitness,registry,sessionID,
                {...bootstrapProfile,planRefJSON:JSON.stringify(JSON.parse(bootstrapProfile.planRefJSON),null,2)},loaded.execute,signal,
                {...blocker,reviewId:randomUUID(),contextId:randomUUID()}))
              assert.equal((await advanceCandidateDelivery(cfg.sourceRoot,custody,gitWitness,registry,sessionID,bootstrapProfile,loaded.execute,signal,blocker)).phase,"review-blocked")
            }
            finally {await bootstrapLoop.close()}
          } finally {await frontier.close()}
       }
       }
    }
  }
  if(!cfg.canonicalNativeDeath)process.stdout.write(JSON.stringify({passiveAndBound:true,assignmentId:prepared.assignmentId,resultId,trees,receivers,wakes,native:"MOCK",gitAndService:"REAL"}))
  }
  }
}finally{await workTools.dispose();await recoveredInitial?.close();await initial.close();await transport.close()
  if(hookServer)await new Promise<void>((resolve,reject)=>hookServer.close(error=>error?reject(error):resolve()))
}
