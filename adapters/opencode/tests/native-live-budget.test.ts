// SPDX-License-Identifier: AGPL-3.0-only
// Explicit native qualification against a loopback fake provider. No real model or credential.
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
import {nativeTestRoot} from "./native-test-root.js"

test("pinned native HTTP hook refuses exhausted budget before loopback provider dispatch",
  {skip:!process.env.WRITHELM_NATIVE_CLI,timeout:120000},async()=>{
    const base=nativeTestRoot()
    const root=await fs.mkdtemp(path.join(base,"native-budget-")),work=path.join(root,"project"),plugin=path.join(root,"plugin")
    for(const directory of [work,plugin,...["home","config/opencode","data","state/opencode","cache","runtime"].map(p=>path.join(root,p))])
      await fs.mkdir(directory,{recursive:true,mode:0o700})
    let effects=0,started=false
    const fake=createServer(async(req,res)=>{
      let body=""
      for await(const chunk of req)body+=chunk
      if(req.method!=="POST"){res.writeHead(200,{"content-type":"application/json"});res.end("{}");return}
      effects++
      const request=JSON.parse(body),message={id:"offline",object:"chat.completion",created:1,model:"offline",
        choices:[{index:0,message:{role:"assistant",content:"offline qualification"},finish_reason:"stop"}],
        usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}
      if(request.stream){
        res.writeHead(200,{"content-type":"text/event-stream"})
        res.end("data: "+JSON.stringify({...message,object:"chat.completion.chunk",
          choices:[{index:0,delta:{role:"assistant",content:"offline qualification"},finish_reason:"stop"}]})+"\n\ndata: [DONE]\n\n")
      }else{res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify(message))}
    })
    await new Promise<void>(resolve=>fake.listen(0,"127.0.0.1",resolve))
    const address=fake.address();assert.ok(address&&typeof address!=="string")
    const provider=`http://127.0.0.1:${address.port}/v1`
    const probe=createServer();await new Promise<void>(resolve=>probe.listen(0,"127.0.0.1",resolve))
    const nativeAddress=probe.address();assert.ok(nativeAddress&&typeof nativeAddress!=="string")
    await new Promise<void>(resolve=>probe.close(()=>resolve()))
    const modules=fileURLToPath(new URL("../../node_modules",import.meta.url))
    await fs.symlink(modules,path.join(plugin,"node_modules"))
    const helper=fileURLToPath(new URL("./live-request-budget.js",import.meta.url))
    const custody=fileURLToPath(new URL("../src/native-runtime-custody.js",import.meta.url))
    await fs.writeFile(path.join(plugin,"package.json"),JSON.stringify({name:"offline-budget-probe",type:"module",exports:"./index.mjs"}))
    await fs.writeFile(path.join(plugin,"index.mjs"),`
      import {Plugin,Provider,Model} from '@opencode/plugin';
      import {LiveRequestBudget,registerLiveRequestBudget} from ${JSON.stringify(helper)};
      import {LinuxNativeCustody} from ${JSON.stringify(custody)};
      export default Plugin.define({id:'offline-budget-probe',async setup(ctx){
        const store=new LinuxNativeCustody(${JSON.stringify(path.join(root,"budget"))},[${JSON.stringify(work)}]);
        await store.initialize();
        await registerLiveRequestBudget(ctx,new LiveRequestBudget(store,{
          allowanceId:'native-offline-qualification',limit:1,providerID:'offline-budget',modelID:'offline'
        }),async id=>{const s=await ctx.session.get({sessionID:id});if(s.location.directory!==${JSON.stringify(work)})throw Error('scope');});
        await ctx.provider.transform(editor=>editor.add({
          info:{...Provider.Info.empty(Provider.ID.make('offline-budget')),name:'Offline budget qualification',
            activation:'enabled',package:'@opencode/ai/providers/openai-compatible',settings:{baseURL:${JSON.stringify(provider)},apiKey:'offline-only'}},
          models:[Model.Info.default(Provider.ID.make('offline-budget'),Model.ID.make('offline'))]
        }));
      }});
    `,{mode:0o600})
    await fs.writeFile(path.join(work,"opencode.json"),JSON.stringify({plugins:[{package:plugin}]}),{mode:0o600})
    const env={HOME:path.join(root,"home"),PATH:"/usr/bin:/bin",LANG:"C.UTF-8",
      XDG_CONFIG_HOME:path.join(root,"config"),XDG_DATA_HOME:path.join(root,"data"),
      XDG_STATE_HOME:path.join(root,"state"),XDG_CACHE_HOME:path.join(root,"cache"),
      XDG_RUNTIME_DIR:path.join(root,"runtime"),OPENCODE_DB:path.join(root,"data/native.db")}
    const run=promisify(execFile),cli=process.env.WRITHELM_NATIVE_CLI!
    const command=(args:string[])=>run(cli,args,{cwd:work,env,timeout:40000,maxBuffer:1024*1024})
    try{
      await command(["service","set","port",String(nativeAddress.port)])
      started=true;await command(["service","start"])
      const endpoint=await Service.discover({file:path.join(root,"state/opencode/service.json"),version:"2.2.5"})
      assert.ok(endpoint)
      const client=OpenCode.make({baseUrl:endpoint.url,headers:Service.headers(endpoint)})
      const session=await client.session.create({location:{directory:work},model:{providerID:"offline-budget",id:"offline"}})
      const first=await client.session.generate({sessionID:session.id,prompt:"Offline qualification; reply briefly."})
      assert.match(first.text,/offline qualification/)
      assert.equal(effects,1)
      await assert.rejects(()=>client.session.generate({sessionID:session.id,prompt:"This request must be refused before HTTP dispatch."}))
      assert.equal(effects,1,"exhausted native boundary must not reach the fake provider")
    }finally{
      try{if(started)await command(["service","stop"])}
      finally{await new Promise<void>(resolve=>fake.close(()=>resolve()))}
    }
  })
