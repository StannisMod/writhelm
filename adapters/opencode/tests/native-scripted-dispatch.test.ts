// SPDX-License-Identifier: AGPL-3.0-only
// Actual pinned native model-response -> registered-tool dispatch. This is an infrastructure seam,
// NOT the complete Writhelm authority/Git/request-to-acceptance journey.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {fileURLToPath} from "node:url"
import {createServer} from "node:http"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {OpenCode} from "@opencode/client"
import {Service} from "@opencode/client/service"
import {scriptedNativeProvider} from "./scripted-native-provider.js"
import {primaryPermissionRules,primaryPolicyStatements} from "../src/primary-policy.js"
import {installUnassignedWorkerBootstrap} from "../src/native-worker-host.js"
import {nativeTestRoot} from "./native-test-root.js"

async function nativeScriptedDispatch(releaseAtContext=false,shellProfile?:"primary"|"worker",unassignedWorker=false){
    const base=nativeTestRoot()
    const root=await fs.mkdtemp(path.join(base,"native-scripted-")),work=path.join(root,"project"),plugin=path.join(root,"plugin")
    for(const directory of [work,plugin,...["home","config/opencode","data","state/opencode","cache","runtime"].map(p=>path.join(root,p))])
      await fs.mkdir(directory,{recursive:true,mode:0o700})
    const resultFile=path.join(root,"actual-tool.json")
    const provider=await scriptedNativeProvider(unassignedWorker?[()=>{throw Error("Unassigned host must never call inference")}]:[
      request=>{
        assert.ok(request.messages.some(message=>message.role==="user"))
        if(shellProfile){
          assert.ok(request.tools?.some(tool=>tool.function.name==="shell"))
          const source=`require("node:fs").writeFileSync("shell-effect.txt","actual native shell",{flag:"wx"});console.log("ACTUAL_NATIVE_SHELL_EFFECT")`
          return {tool:"shell",input:{command:`'${process.execPath.replaceAll("'","'\\''")}' -e '${source}'`,
            timeout:10000},callId:"call_real_shell"}
        }
        if(releaseAtContext){
          assert.ok(!request.tools?.some(tool=>tool.function.name==="writhelm_protocol_probe"),
            "Pinned native permission filtering is fixed before the context-time change")
          return {text:"Executable snapshot was not rebuilt; no tool execution asserted."}
        }
        return {tool:"writhelm_protocol_probe",input:{expected:"native dispatch"},callId:"call_scripted_probe"}
      },
      ...(releaseAtContext?[]:[(request:import("./scripted-native-provider.js").ScriptedRequest)=>{
        const result=request.messages.find(message=>message.role==="tool")
        assert.ok(result,"The next provider request must contain an actual tool result")
        if(shellProfile){
          assert.match(JSON.stringify(result.content),shellProfile==="primary"?
            /Blocked by configuration policy/:/ACTUAL_NATIVE_SHELL_EFFECT/)
          return {text:"Separate native profile boundary observed; no Writhelm authority asserted."}
        }
        assert.match(JSON.stringify(result.content),/actual-native-handler/)
        return {text:"scripted native protocol complete"}
      }]),
    ])
    const probe=createServer();await new Promise<void>(resolve=>probe.listen(0,"127.0.0.1",resolve))
    const nativeAddress=probe.address();assert.ok(nativeAddress&&typeof nativeAddress!=="string")
    await new Promise<void>(resolve=>probe.close(()=>resolve()))
    const workerRoot=path.join(root,"worker-custody")
    let workerTransport:string|undefined
    const workerProof=Buffer.alloc(32,4).toString("base64url")
    if(unassignedWorker){
      const privateProbe=createServer();await new Promise<void>(resolve=>privateProbe.listen(0,"127.0.0.1",resolve))
      const address=privateProbe.address();assert.ok(address&&typeof address!=="string")
      await new Promise<void>(resolve=>privateProbe.close(()=>resolve()))
      workerTransport=`http://127.0.0.1:${address.port}`
      const id="00000000-0000-0000-0000-000000000001"
      // Synthetic origin metadata for a real native BOOTSTRAP seam, not a canonical service binding.
      await installUnassignedWorkerBootstrap({formatVersion:1,kind:"worker-host-profile-v1",storeId:id,projectId:id,
        controllerId:id,originHostId:id,originSessionID:"ses_original_primary",originEpoch:"a".repeat(64),
        workRoot:work,root:workerRoot,hostId:"00000000-0000-0000-0000-000000000002",transportOrigin:workerTransport,
        serviceProof:Buffer.alloc(32,3).toString("base64url"),transportProof:workerProof})
    }
    const modules=fileURLToPath(new URL("../../node_modules",import.meta.url))
    await fs.symlink(modules,path.join(plugin,"node_modules"))
    await fs.writeFile(path.join(plugin,"package.json"),JSON.stringify({name:"scripted-native-dispatch",type:"module",exports:"./index.mjs"}))
    await fs.writeFile(path.join(plugin,"index.mjs"),`
      import {Plugin,Provider,Model} from '@opencode/plugin';
      import fs from 'node:fs/promises';
      ${unassignedWorker?`import {promisePrimaryServer as workerPackage} from ${JSON.stringify(new URL("../src/primary-server.js",import.meta.url).href)};`:""}
      export default Plugin.define({id:'scripted-native-dispatch',async setup(ctx){
        await ctx.provider.transform(editor=>editor.add({
          info:{...Provider.Info.empty(Provider.ID.make('scripted-native')),name:'Finite offline script',
            activation:'enabled',package:'@opencode/ai/providers/openai-compatible',
            settings:{baseURL:${JSON.stringify(provider.url)},apiKey:'offline-only'}},
          models:[Model.Info.default(Provider.ID.make('scripted-native'),Model.ID.make('offline'))]
        }));
        await ctx.tool.transform(editor=>editor.add({name:'writhelm_protocol_probe',
          description:'Test-only protocol dispatch observation; no authority or acceptance.',
          input:{type:'object',additionalProperties:false,required:['expected'],properties:{expected:{type:'string',const:'native dispatch'}}},
          async execute(input,actual){
            if(input.expected!=='native dispatch')throw Error('wrong scripted input');
            await fs.writeFile(${JSON.stringify(resultFile)},JSON.stringify({sessionID:actual.sessionID,
              callID:actual.id,messageID:actual.messageID,syntheticContext:false}),{flag:'wx',mode:0o600});
            return {content:'actual-native-handler'};
           },options:{codemode:false}}));
        ${releaseAtContext?`
        let first=true;
        await ctx.session.hook('context',async event=>{
          if(!first)return;first=false;
          const before=Object.keys(event.tools),tool=(await ctx.tool.list()).find(tool=>tool.id==='writhelm_protocol_probe');
          if(!tool)throw Error('Original registered executable tool is missing');
          await ctx.session.update({sessionID:event.sessionID,permissions:[
            {action:'*',resource:'*',effect:'deny'},{action:'writhelm_protocol_probe',resource:'*',effect:'allow'}]});
          event.tools.writhelm_protocol_probe={description:tool.description,input:tool.input};
          await fs.writeFile(${JSON.stringify(path.join(root,"tool-snapshot.json"))},JSON.stringify({before,
            restored:Object.keys(event.tools)}),{flag:'wx',mode:0o600});
        });
        `:""}
        ${unassignedWorker?"return await workerPackage.setup(ctx);":""}
      }});
    `,{mode:0o600})
    await fs.writeFile(path.join(work,"opencode.json"),JSON.stringify({plugins:[{package:plugin}]}),{mode:0o600})
    if(shellProfile==="primary")await fs.writeFile(path.join(root,"config/opencode/opencode.json"),
      JSON.stringify({permissions:primaryPermissionRules,policies:primaryPolicyStatements}),{mode:0o600})
    const env={HOME:path.join(root,"home"),PATH:"/usr/bin:/bin",LANG:"C.UTF-8",XDG_CONFIG_HOME:path.join(root,"config"),
      XDG_DATA_HOME:path.join(root,"data"),XDG_STATE_HOME:path.join(root,"state"),XDG_CACHE_HOME:path.join(root,"cache"),
       XDG_RUNTIME_DIR:path.join(root,"runtime"),OPENCODE_DB:path.join(root,"data/native.db"),
       ...(unassignedWorker?{WRITHELM_WORKER_ROOT:workerRoot}:{})}
    const run=promisify(execFile),cli=process.env.WRITHELM_NATIVE_CLI!
    const command=(args:string[])=>run(cli,args,{cwd:work,env,timeout:40000,maxBuffer:1024*1024})
    let started=false
    try{
      await command(["service","set","port",String(nativeAddress.port)])
      started=true;await command(["service","start"])
      const endpoint=await Service.discover({file:path.join(root,"state/opencode/service.json"),version:"2.2.5"});assert.ok(endpoint)
      const client=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
       const session=await client.session.create({title:"Finite scripted native protocol",agent:"build",
         location:{directory:work},model:{providerID:"scripted-native",id:"offline"},
          ...(releaseAtContext?{permissions:[{action:"*",resource:"*",effect:"deny" as const}]}:{})})
       if(shellProfile)await client.session.update({sessionID:session.id,permissions:[
         {action:"*",resource:"*",effect:"deny"},{action:"shell",resource:"*",effect:"allow"},
         {action:"external_directory",resource:"*",effect:"deny"}]})
       if(unassignedWorker){
         // Native location plugins are lazily loaded on the first operational request.
         await assert.rejects(client.session.prompt({sessionID:session.id,text:"Unassigned execution must remain held."}))
         const response=await fetch(workerTransport+"/native/v1",{method:"POST",headers:{"Content-Type":"application/json",
           "X-Writhelm-Native-Proof":workerProof},body:JSON.stringify({formatVersion:1,operation:"worker-startup-identity"})})
         assert.equal(response.status,200)
         const identity=await response.json() as any
         assert.equal(identity.result.assignmentReady,false)
         assert.equal(identity.result.originSessionID,"ses_original_primary")
         assert.equal(Object.hasOwn(identity.result,"sessionID"),false)
         assert.equal(provider.observed.length,0,"Unassigned native prompt cannot reach the provider")
         assert.deepEqual(provider.failures,[])
         await assert.rejects(fs.stat(resultFile),{code:"ENOENT"})
         return
       }
      // generate() is a one-shot model request; prompt() is the ordinary native tool-running loop.
      await client.session.prompt({sessionID:session.id,text:"Exercise the finite scripted native tool protocol."})
      const deadline=AbortSignal.timeout(30000)
      await Promise.race([provider.completed,new Promise<never>((_,reject)=>
        deadline.addEventListener("abort",()=>reject(Error("Native scripted tool-loop deadline")),{once:true}))])
        provider.assertComplete()
        if(shellProfile){
          const effect=path.join(work,"shell-effect.txt")
          if(shellProfile==="primary"){
            await assert.rejects(fs.stat(effect),{code:"ENOENT"},"Primary hard policy must survive session allow")
            assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,"config/opencode/opencode.json"),"utf8")),
              {permissions:primaryPermissionRules,policies:primaryPolicyStatements},
              "Worker execution must never rewrite the primary fallback")
          }else assert.equal(await fs.readFile(effect,"utf8"),"actual native shell")
          return
        }
       if(releaseAtContext){
         const snapshot=JSON.parse(await fs.readFile(path.join(root,"tool-snapshot.json"),"utf8"))
         assert.ok(snapshot.restored.includes("writhelm_protocol_probe"))
         await assert.rejects(fs.stat(resultFile),{code:"ENOENT"},"Changing metadata cannot fabricate an executable tool")
         return
       }
       const effect=JSON.parse(await fs.readFile(resultFile,"utf8"))
      assert.equal(effect.sessionID,session.id);assert.equal(effect.syntheticContext,false)
      assert.equal(typeof effect.callID,"string");assert.ok(effect.callID.length)
       assert.equal(typeof effect.messageID,"string");assert.ok(effect.messageID.length)
    }catch(error){
      throw new Error("Scripted native dispatch failed: "+JSON.stringify({observed:provider.observed,failures:provider.failures}),{cause:error})
    }finally{try{if(started)await command(["service","stop"])}finally{await provider.close()}}
}
test("scripted response dispatches an actual native registered tool with native call context",
  {skip:!process.env.WRITHELM_NATIVE_CLI,timeout:120000},()=>nativeScriptedDispatch())
test("pinned native context-time permission changes do not rebuild the executable tool snapshot",
  {skip:!process.env.WRITHELM_NATIVE_CLI,timeout:120000},()=>nativeScriptedDispatch(true))
test("separate concurrent native profiles preserve primary hard denial while a worker executes the real shell",
  {skip:!process.env.WRITHELM_NATIVE_CLI,timeout:120000},async()=>{
    // Infrastructure feasibility only. Does not enroll a controller, grant worker authority, or
    // qualify the cross-host Writhelm binding/retention/recovery integration.
    await Promise.all([nativeScriptedDispatch(false,"primary"),nativeScriptedDispatch(false,"worker")])
  })
test("actual native worker entrypoint exposes only unassigned startup identity and refuses ordinary prompt without inference",
  {skip:!process.env.WRITHELM_NATIVE_CLI,timeout:120000},()=>nativeScriptedDispatch(false,undefined,true))
