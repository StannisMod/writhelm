// SPDX-License-Identifier: AGPL-3.0-only
// Test-only finite loopback provider. No semantic model, real credential or production hook.
import {createServer} from "node:http"
import assert from "node:assert/strict"
import {writeFile} from "node:fs/promises"

/** Keep the parent-after-exit stdout receipt bounded even for large retained tool inventories. */
export async function scriptedNativeCompletion(provider:Readonly<{completed:Promise<void>;assertComplete():void;observed:unknown[]}>,file:string|URL){
  await provider.completed
  provider.assertComplete()
  await writeFile(file,JSON.stringify(provider.observed))
  return {passed:true,turnCount:provider.observed.length}
}

export type ScriptedRequest=Readonly<{model:string;stream?:boolean;tools?:Array<{function:{name:string}}>;
  messages:Array<{role:string;content?:unknown;tool_call_id?:string}>}>
export type ScriptedReply=Readonly<{text:string;complete?:boolean}|{tool:string;input:unknown;callId:string}>
export type ScriptedTurn=(request:ScriptedRequest)=>ScriptedReply|Promise<ScriptedReply>

export async function scriptedNativeProvider(turns:readonly ScriptedTurn[],options:Readonly<{allowEarlyCompletion?:boolean;maximumTurns?:64|96|128|192}>={}){
  const maximum=options.maximumTurns??64
  assert.ok([64,96,128,192].includes(maximum)&&turns.length>0&&turns.length<=maximum)
  let consumed=0
  let responding=false
  let terminal=false
  let finished!:()=>void
  const completed=new Promise<void>(resolve=>{finished=resolve})
  const failures:string[]=[],observed:Array<{turn:number;toolNames:string[]}>=[]
  const server=createServer(async(req,res)=>{
    let ownsTurn=false
    try{
      assert.equal(req.method,"POST");assert.equal(req.url,"/v1/chat/completions")
      assert.equal(responding,false,"Concurrent requests cannot consume one scripted turn twice")
      responding=true;ownsTurn=true
      assert.ok(!terminal&&consumed<turns.length,"No request outside the finite script is authorized")
      let bytes=0;const chunks:Buffer[]=[]
      for await(const part of req){const chunk=Buffer.from(part);bytes+=chunk.length;assert.ok(bytes<=4*1024*1024);chunks.push(chunk)}
      const request=JSON.parse(Buffer.concat(chunks).toString("utf8")) as ScriptedRequest
      assert.equal(request.model,"offline");assert.ok(Array.isArray(request.messages))
      const turn=consumed
      observed.push({turn,toolNames:request.tools?.map(tool=>tool.function.name)??[]})
      const reply=await turns[turn]!(request)
      if("text" in reply&&reply.complete){
        assert.equal(options.allowEarlyCompletion,true,"Early completion requires an explicit finite-scenario contract")
        terminal=true
      }
      if("tool" in reply)assert.ok(request.tools?.some(tool=>tool.function.name===reply.tool),"The native model request must actually expose the selected tool")
      consumed++
      const tool="tool" in reply
      const toolCall=tool?{id:reply.callId,type:"function",function:{name:reply.tool,arguments:JSON.stringify(reply.input)}}:undefined
      const message={role:"assistant",content:tool?null:reply.text,...(tool?{tool_calls:[toolCall]}:{})}
      const envelope={id:"scripted-"+turn,object:"chat.completion",created:1,model:"offline",
        choices:[{index:0,message,finish_reason:tool?"tool_calls":"stop"}],
        usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}
      if(request.stream){
        const delta=tool?{role:"assistant",tool_calls:[{index:0,...toolCall}]}:{role:"assistant",content:reply.text}
        res.writeHead(200,{"content-type":"text/event-stream"})
        res.end("data: "+JSON.stringify({...envelope,object:"chat.completion.chunk",
          choices:[{index:0,delta,finish_reason:tool?"tool_calls":"stop"}]})+"\n\ndata: [DONE]\n\n")
      }else{res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify(envelope))}
      if(terminal||consumed===turns.length)finished()
    }catch(error){
      failures.push(error instanceof Error?error.message:"Unexpected scripted-provider request")
      if(!res.headersSent)res.writeHead(400,{"content-type":"application/json"})
      res.end(JSON.stringify({error:{message:"Finite scripted-provider contract refused"}}))
      finished()
    }finally{
      if(ownsTurn)responding=false
    }
  })
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve))
  const address=server.address();assert.ok(address&&typeof address!=="string")
  return {url:`http://127.0.0.1:${address.port}/v1`,observed,failures,completed,
    assertComplete:()=>{assert.ok(terminal||consumed===turns.length);assert.deepEqual(failures,[])},
    close:()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))}
}
