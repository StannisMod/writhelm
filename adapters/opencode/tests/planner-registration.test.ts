// SPDX-License-Identifier: AGPL-3.0-only
// Server-side planner registration handler (H1-PLANNER-REGISTRATION-001): trusted-bootstrap
// proof channel, bounded input validation, honest refusal mapping and credential secrecy.
// The service side is a fixture HTTP endpoint; no model is called, no real credentials exist.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import * as http from "node:http"
import { randomBytes } from "node:crypto"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { plannerRegistrationInput, registerPlannerSession, plannerProjectInput, projectStatusPlanner, projectInitPlanner,
  redeemPlannerSession, beginSessionRedemption, markSessionRedemptionStarted, settleSessionRedemption,
  awaitSessionRedemption, clearSessionRedemptions } from "../src/planner-registration-server.js"

const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)

interface ServiceCall {url:string;proof:string|undefined;authorization:string|undefined;body:unknown}

const firstHeader=(value:string|string[]|undefined):string|undefined=>Array.isArray(value)?value[0]:value

const startService=(respond:(call:ServiceCall)=>{status:number;body:unknown})=>{
  const seen:ServiceCall[]=[]
  const server=http.createServer((request,response)=>{
    const chunks:Buffer[]=[]
    request.on("data",(chunk:Buffer)=>chunks.push(chunk))
    request.on("end",()=>{
      const text=Buffer.concat(chunks).toString("utf8")
      let parsed:unknown
      try{parsed=JSON.parse(text)}catch{parsed=undefined}
      const call:ServiceCall={url:request.url??"",proof:firstHeader(request.headers["x-writhelm-register-proof"]),
        authorization:firstHeader(request.headers["authorization"]),body:parsed}
      seen.push(call)
      const reply=respond(call)
      response.writeHead(reply.status,{"Content-Type":"application/json"})
      response.end(JSON.stringify(reply.body))
    })
  })
  return new Promise<{server:http.Server;origin:string;seen:ServiceCall[]}>(resolve=>{
    server.listen(0,"127.0.0.1",()=>{
      const address=server.address()
      assert.ok(address&&typeof address==="object")
      resolve({server,origin:`http://127.0.0.1:${address.port}`,seen})
    })
  })
}

const proofOf=()=>randomBytes(32).toString("base64url")

const prepare=async(prefix:string,serviceOrigin:string,record?:(proof:string)=>unknown|null)=>{
  const area=await fs.mkdtemp(path.join(base,prefix+"-"))
  const serveDirectory=path.join(area,"serve")
  await fs.mkdir(serveDirectory,{mode:0o700})
  const root=path.join(area,"primary")
  await fs.mkdir(root,{mode:0o700})
  const proof=proofOf()
  const custody=new LinuxNativeCustody(path.join(root,"bootstrap"),[await fs.realpath(serveDirectory)])
  await custody.initialize()
  const value=record===undefined?{
    formatVersion:1,storeId:"00000000-0000-4000-a000-000000000001",
    serviceOrigin,nativeOrigin:"http://127.0.0.1:18672",
    nativeRegistrationFile:path.join(area,"registration.json"),
    enrollmentProof:proof,clientPolicyFile:path.join(area,"profile/opencode.json"),
    schemas:{"work-command3":"explicit synthetic schema"}}:record(proof)
  if(value!==null)await custody.retain("automatic-bootstrap","current",JSON.stringify(value))
  return {root,serveDirectory:await fs.realpath(serveDirectory),proof}
}

const call=(serveUrl:string,password="pw-123",sessionId="ses_register_unit",directory:string)=>({
  serve:{url:serveUrl,password},session:{id:sessionId,directory}})

const refusal=async(promise:Promise<unknown>,detail:string)=>{
  await assert.rejects(promise,(error:unknown)=>{
    assert.ok(error instanceof Error,"rejection carries an Error")
    assert.match(error.message,/Регистрация не выполнена/)
    assert.match(error.message,new RegExp(detail))
    assert.ok(!error.message.includes("pw-123"),"refusal message must not carry credential material")
    return true
  })
}

test("planner registration forwards serve credentials over the bootstrap proof channel and returns the binding",async()=>{
  // The fixture replies in the real endpoint's closed convention: formatVersion plus the
  // registration fields, with the directory echoing the canonical directory the endpoint
  // requires the session to live at (measured: an invented shape here initially hid the
  // endpoint's formatVersion key from this suite).
  let replyDirectory=""
  const {server,origin,seen}=await startService(()=>({status:200,body:{
    formatVersion:1,kind:"planner-registered",sessionID:"ses_register_unit",
    projectId:"00000000-0000-4000-a000-000000000002",directory:replyDirectory}}))
  try{
    const fixture=await prepare("register-channel",origin)
    replyDirectory=fixture.serveDirectory
    const result=await registerPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_register_unit",fixture.serveDirectory))
    assert.equal(result.kind,"planner-registered")
    assert.equal(result.sessionID,"ses_register_unit")
    assert.equal(result.projectId,"00000000-0000-4000-a000-000000000002")
    assert.equal(result.directory,fixture.serveDirectory)
    assert.equal(seen.length,1)
    assert.equal(seen[0].url,"/internal/register/v1")
    assert.equal(seen[0].proof,fixture.proof)
    assert.equal(seen[0].authorization,undefined)
    assert.deepEqual(seen[0].body,{formatVersion:1,
      serve:{url:origin,password:"pw-123"},
      session:{id:"ses_register_unit",directory:fixture.serveDirectory}})
  }finally{server.close()}
})

test("planner registration refuses malformed inputs before any service call",async()=>{
  const {server,origin,seen}=await startService(()=>({status:200,body:{kind:"planner-registered"}}))
  try{
    const fixture=await prepare("register-invalid",origin)
    const attempts:unknown[]=[
      null,"text",{},
      {serve:{url:origin,password:"pw-123"},session:{id:"not_a_session",directory:fixture.serveDirectory}},
      {serve:{url:"http://10.0.0.5:1",password:"pw-123"},session:{id:"ses_register_unit",directory:fixture.serveDirectory}},
      {serve:{url:origin,password:"pw\n123"},session:{id:"ses_register_unit",directory:fixture.serveDirectory}},
      {serve:{url:origin,password:""},session:{id:"ses_register_unit",directory:fixture.serveDirectory}},
      {serve:{url:origin},session:{id:"ses_register_unit",directory:fixture.serveDirectory}},
      {serve:{url:origin,password:"pw-123"},session:{id:"ses_register_unit",directory:"relative/path"}},
      {serve:{url:origin,password:"pw-123"},session:{id:"ses_register_unit",directory:fixture.serveDirectory+"\0"}}]
    for(const attempt of attempts)
      await refusal(registerPlannerSession(fixture.root,fixture.serveDirectory,attempt),"некорректный запрос")
    assert.deepEqual(plannerRegistrationInput(call(origin,"pw-456","ses_other",fixture.serveDirectory)),
      {serve:{url:origin,password:"pw-456"},session:{id:"ses_other",directory:fixture.serveDirectory}})
    assert.equal(seen.length,0)
  }finally{server.close()}
})

test("planner registration maps service rejections to honest refusals without credential leaks",async()=>{
  const cases:Array<{reply:{status:number;body:unknown};detail:string}>= [
    {reply:{status:400,body:{formatVersion:1,kind:"error",code:"SESSION_UNCONFIRMED"}},detail:"сессия не подтверждена"},
    {reply:{status:400,body:{formatVersion:1,kind:"error",code:"UNSUPPORTED"}},detail:"версия вашего serve не поддерживается"},
    {reply:{status:400,body:{formatVersion:1,kind:"error",code:"INVALID_INPUT"}},detail:"сессия не подходит"},
    {reply:{status:403,body:{formatVersion:1,kind:"error",code:"FORBIDDEN"}},detail:"канал регистрации отвергнут"},
    {reply:{status:503,body:{formatVersion:1,kind:"error",code:"UNAVAILABLE"}},detail:"сервис Writhelm недоступен"},
    {reply:{status:503,body:"gateway noise"},detail:"сервис Writhelm недоступен"}]
  let index=0
  const {server,origin}=await startService(()=>index<cases.length?cases[index++].reply:{status:200,body:{kind:"other"}})
  try{
    const fixture=await prepare("register-refusals",origin)
    for(const item of cases)
      await refusal(registerPlannerSession(fixture.root,fixture.serveDirectory,
        call(origin,"pw-123","ses_register_unit",fixture.serveDirectory)),item.detail)
    await refusal(registerPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_register_unit",fixture.serveDirectory)),"некорректный ответ сервиса")
  }finally{server.close()}
})

test("planner registration refuses without a trusted bootstrap channel",async()=>{
  const {server,origin}=await startService(()=>({status:200,body:{kind:"planner-registered"}}))
  try{
    const empty=await prepare("register-nobootstrap",origin,()=>null)
    await refusal(registerPlannerSession(empty.root,empty.serveDirectory,
      call(origin,"pw-123","ses_register_unit",empty.serveDirectory)),"сервисный bootstrap недоступен")
    const malformed=await prepare("register-badbootstrap",origin,proof=>({
      formatVersion:1,serviceOrigin:origin,enrollmentProof:proof}))
    await refusal(registerPlannerSession(malformed.root,malformed.serveDirectory,
      call(origin,"pw-123","ses_register_unit",malformed.serveDirectory)),"канал сервиса недоступен")
    const unproven=await prepare("register-badproof",origin,proof=>({
      formatVersion:1,storeId:"00000000-0000-4000-a000-000000000001",serviceOrigin:origin,
      nativeOrigin:"http://127.0.0.1:18672",nativeRegistrationFile:"/x/registration.json",
      enrollmentProof:proof.slice(0,10),clientPolicyFile:"/x/opencode.json",schemas:{}}))
    await refusal(registerPlannerSession(unproven.root,unproven.serveDirectory,
      call(origin,"pw-123","ses_register_unit",unproven.serveDirectory)),"канал сервиса недоступен")
  }finally{server.close()}
})
test("planner registration accepts only the service's exact closed reply convention",async()=>{
  let index=0,goodDirectory=""
  const {server,origin}=await startService(()=>{
    const good={formatVersion:1,kind:"planner-registered",sessionID:"ses_register_unit",
      projectId:"00000000-0000-4000-a000-000000000002",directory:goodDirectory}
    const drift:Array<{status:number;body:unknown}>=[
      {status:200,body:{...good,formatVersion:2}},
      {status:200,body:{...good,extra:"field"}},
      {status:200,body:{kind:good.kind,sessionID:good.sessionID,projectId:good.projectId,directory:good.directory}},
      {status:200,body:{formatVersion:1,kind:"other",sessionID:good.sessionID,projectId:good.projectId,directory:good.directory}},
      {status:200,body:{formatVersion:1,kind:"planner-registered",sessionID:"ses_other",
        projectId:good.projectId,directory:good.directory}}]
    return index<drift.length?drift[index++]:{status:200,body:good}
  })
  try{
    const fixture=await prepare("register-reply-shape",origin)
    goodDirectory=fixture.serveDirectory
    for(let attempt=0;attempt<5;attempt++)
      await refusal(registerPlannerSession(fixture.root,fixture.serveDirectory,
        call(origin,"pw-123","ses_register_unit",fixture.serveDirectory)),"некорректный ответ сервиса")
    const result=await registerPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_register_unit",fixture.serveDirectory))
    assert.deepEqual(result,{kind:"planner-registered",sessionID:"ses_register_unit",
      projectId:"00000000-0000-4000-a000-000000000002",directory:fixture.serveDirectory})
  }finally{server.close()}
})
test("planner registration retries a rate-limited admission lane idempotently before succeeding",async()=>{
  // The service's stateful admission lane is serial; enrollment traffic can momentrily hold it.
  // The handler must retry the identical call (same proof, same body) and succeed, never mint
  // a second registration effect.
  let calls=0,successDirectory=""
  const {server,origin,seen}=await startService(()=>(++calls<3)
    ?{status:429,body:{formatVersion:1,kind:"error",code:"RATE_LIMIT"}}
    :{status:200,body:{formatVersion:1,kind:"planner-registered",sessionID:"ses_register_unit",
      projectId:"00000000-0000-4000-a000-000000000002",directory:successDirectory}})
  try{
    const fixture=await prepare("register-rate-retry",origin)
    successDirectory=fixture.serveDirectory
    const started=Date.now()
    const result=await registerPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_register_unit",fixture.serveDirectory))
    assert.equal(result.kind,"planner-registered")
    assert.equal(result.directory,fixture.serveDirectory)
    assert.equal(seen.length,3)
    for(const observed of seen){
      assert.equal(observed.url,"/internal/register/v1")
      assert.equal(observed.proof,fixture.proof)
      assert.deepEqual(observed.body,{formatVersion:1,
        serve:{url:origin,password:"pw-123"},
        session:{id:"ses_register_unit",directory:fixture.serveDirectory}})
    }
    assert.ok(Date.now()-started<10000,"bounded backoff stays fast")
  }finally{server.close()}
})

test("planner project status forwards the directory over the proof channel and returns the resolution",async()=>{
  // The fixture replies in the real endpoint's closed convention; the canonical directory can
  // differ from the opened one (an empty subdirectory of a repository resolves to its root),
  // so the handler must pass the service's canonical answer through untouched.
  const {server,origin,seen}=await startService(()=>({status:200,body:{
    formatVersion:1,kind:"project-status",registered:false,
    directory:"/canonical/project",projectId:null}}))
  try{
    const fixture=await prepare("project-status-channel",origin)
    const result=await projectStatusPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory})
    assert.deepEqual(result,{kind:"project-status",registered:false,directory:"/canonical/project",projectId:null})
    assert.equal(seen.length,1)
    assert.equal(seen[0].url,"/internal/project-status/v1")
    assert.equal(seen[0].proof,fixture.proof)
    assert.equal(seen[0].authorization,undefined)
    assert.deepEqual(seen[0].body,{formatVersion:1,directory:fixture.serveDirectory})
  }finally{server.close()}
})

test("planner project init retains the project without any session or serve credential",async()=>{
  const {server,origin,seen}=await startService(()=>({status:200,body:{
    formatVersion:1,kind:"project-registered",
    projectId:"00000000-0000-4000-a000-000000000003",directory:"/canonical/project"}}))
  try{
    const fixture=await prepare("project-init-channel",origin)
    const result=await projectInitPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory})
    assert.deepEqual(result,{kind:"project-registered",
      projectId:"00000000-0000-4000-a000-000000000003",directory:"/canonical/project"})
    assert.equal(seen.length,1)
    assert.equal(seen[0].url,"/internal/project-init/v1")
    assert.equal(seen[0].proof,fixture.proof)
    assert.equal(seen[0].authorization,undefined)
    assert.deepEqual(seen[0].body,{formatVersion:1,directory:fixture.serveDirectory})
  }finally{server.close()}
})

test("planner project calls refuse malformed inputs before any service call",async()=>{
  const {server,origin,seen}=await startService(()=>({status:200,body:{kind:"project-status"}}))
  try{
    const fixture=await prepare("project-invalid",origin)
    const attempts:unknown[]=[null,"text",{},true,{directory:"relative/path"},
      {directory:fixture.serveDirectory+"\0"},{directory:""}]
    for(const attempt of attempts){
      await refusal(projectStatusPlanner(fixture.root,fixture.serveDirectory,attempt),"некорректный запрос")
      await refusal(projectInitPlanner(fixture.root,fixture.serveDirectory,attempt),"некорректный запрос")
    }
    assert.deepEqual(plannerProjectInput({directory:fixture.serveDirectory}),{directory:fixture.serveDirectory})
    assert.equal(seen.length,0)
  }finally{server.close()}
})

test("planner project calls map service rejections to honest refusals",async()=>{
  const cases:Array<{reply:{status:number;body:unknown};detail:string}>= [
    {reply:{status:400,body:{formatVersion:1,kind:"error",code:"INVALID_INPUT"}},detail:"каталог не подходит для регистрации проекта"},
    {reply:{status:503,body:{formatVersion:1,kind:"error",code:"UNAVAILABLE"}},detail:"сервис Writhelm недоступен"},
    {reply:{status:403,body:{formatVersion:1,kind:"error",code:"FORBIDDEN"}},detail:"канал регистрации отвергнут"},
    {reply:{status:500,body:"gateway noise"},detail:"сервис Writhelm недоступен"}]
  let index=0
  const {server,origin}=await startService(()=>index<cases.length?cases[index++].reply:{status:200,body:{kind:"other"}})
  try{
    const fixture=await prepare("project-refusals",origin)
    for(const item of cases)
      await refusal(projectStatusPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory}),item.detail)
    // A success status with a drifted reply body stays an honest refusal, never a binding.
    await refusal(projectInitPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory}),"некорректный ответ сервиса")
  }finally{server.close()}
})

test("planner project status accepts only the service's exact closed reply convention",async()=>{
  const good={formatVersion:1,kind:"project-status",registered:true,
    directory:"/canonical/project",projectId:"00000000-0000-4000-a000-000000000003"}
  const drift:Array<{status:number;body:unknown}>=[
    {status:200,body:{formatVersion:1,kind:"project-status",registered:false,directory:"/canonical/project"}},
    {status:200,body:{formatVersion:1,kind:"project-status",registered:"no",directory:"/canonical/project",projectId:null}},
    {status:200,body:{formatVersion:1,kind:"project-status",registered:false,directory:"relative",projectId:null}},
    {status:200,body:{formatVersion:1,kind:"project-status",registered:false,directory:"/canonical/project",projectId:7}},
    {status:200,body:{formatVersion:2,kind:"project-status",registered:false,directory:"/canonical/project",projectId:null}},
    {status:200,body:{...good,extra:"field"}},
    {status:200,body:{formatVersion:1,kind:"other",registered:true,directory:"/canonical/project",projectId:good.projectId}},
    {status:200,body:{formatVersion:1,kind:"project-status",registered:true,directory:"/canonical/project",projectId:null}}]
  let index=0
  const {server,origin}=await startService(()=>index<drift.length?drift[index++]:{status:200,body:good})
  try{
    const fixture=await prepare("project-status-shape",origin)
    for(let attempt=0;attempt<drift.length;attempt++)
      await refusal(projectStatusPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory}),"некорректный ответ сервиса")
    const result=await projectStatusPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory})
    assert.deepEqual(result,{kind:"project-status",registered:true,
      directory:"/canonical/project",projectId:"00000000-0000-4000-a000-000000000003"})
  }finally{server.close()}
})

test("planner project init accepts only the service's exact closed reply convention",async()=>{
  const good={formatVersion:1,kind:"project-registered",
    projectId:"00000000-0000-4000-a000-000000000003",directory:"/canonical/project"}
  const drift:Array<{status:number;body:unknown}>=[
    {status:200,body:{formatVersion:1,kind:"project-registered",projectId:good.projectId}},
    {status:200,body:{formatVersion:1,kind:"project-registered",projectId:7,directory:good.directory}},
    {status:200,body:{formatVersion:1,kind:"project-registered",projectId:good.projectId,directory:"relative"}},
    {status:200,body:{formatVersion:2,kind:"project-registered",projectId:good.projectId,directory:good.directory}},
    {status:200,body:{...good,extra:"field"}},
    {status:200,body:{formatVersion:1,kind:"project-status",projectId:good.projectId,directory:good.directory}}]
  let index=0
  const {server,origin}=await startService(()=>index<drift.length?drift[index++]:{status:200,body:good})
  try{
    const fixture=await prepare("project-init-shape",origin)
    for(let attempt=0;attempt<drift.length;attempt++)
      await refusal(projectInitPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory}),"некорректный ответ сервиса")
    const result=await projectInitPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory})
    assert.deepEqual(result,{kind:"project-registered",
      projectId:"00000000-0000-4000-a000-000000000003",directory:"/canonical/project"})
  }finally{server.close()}
})

test("planner project calls refuse without a trusted bootstrap channel",async()=>{
  const {server,origin}=await startService(()=>({status:200,body:{kind:"project-status"}}))
  try{
    const empty=await prepare("project-nobootstrap",origin,()=>null)
    await refusal(projectStatusPlanner(empty.root,empty.serveDirectory,{directory:empty.serveDirectory}),"сервисный bootstrap недоступен")
    await refusal(projectInitPlanner(empty.root,empty.serveDirectory,{directory:empty.serveDirectory}),"сервисный bootstrap недоступен")
  }finally{server.close()}
})

test("planner project init retries a rate-limited admission lane idempotently before succeeding",async()=>{
  let calls=0
  const {server,origin,seen}=await startService(()=>(++calls<3)
    ?{status:429,body:{formatVersion:1,kind:"error",code:"RATE_LIMIT"}}
    :{status:200,body:{formatVersion:1,kind:"project-registered",
      projectId:"00000000-0000-4000-a000-000000000003",directory:"/canonical/project"}})
  try{
    const fixture=await prepare("project-rate-retry",origin)
    const result=await projectInitPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory})
    assert.equal(result.kind,"project-registered")
    assert.equal(seen.length,3)
    for(const observed of seen){
      assert.equal(observed.url,"/internal/project-init/v1")
      assert.equal(observed.proof,fixture.proof)
      assert.deepEqual(observed.body,{formatVersion:1,directory:fixture.serveDirectory})
    }
  }finally{server.close()}
})

test("planner redemption forwards serve credentials over the redeem proof channel and returns the binding",async()=>{
  let replyDirectory=""
  const {server,origin,seen}=await startService(()=>({status:200,body:{
    formatVersion:1,kind:"planner-registered",sessionID:"ses_redeem_unit",
    projectId:"00000000-0000-4000-a000-000000000004",directory:replyDirectory}}))
  try{
    const fixture=await prepare("redeem-channel",origin)
    replyDirectory=fixture.serveDirectory
    const result=await redeemPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_redeem_unit",fixture.serveDirectory))
    assert.equal(result.kind,"planner-registered")
    assert.equal(result.sessionID,"ses_redeem_unit")
    assert.equal(result.projectId,"00000000-0000-4000-a000-000000000004")
    assert.equal(result.directory,fixture.serveDirectory)
    assert.equal(seen.length,1)
    assert.equal(seen[0].url,"/internal/redeem/v1")
    assert.equal(seen[0].proof,fixture.proof)
    assert.equal(seen[0].authorization,undefined)
    assert.deepEqual(seen[0].body,{formatVersion:1,
      serve:{url:origin,password:"pw-123"},
      session:{id:"ses_redeem_unit",directory:fixture.serveDirectory}})
  }finally{server.close()}
})

test("planner redemption maps PROJECT_UNREGISTERED to its own honest refusal before any retry",async()=>{
  const {server,origin,seen}=await startService(()=>({status:400,body:{
    formatVersion:1,kind:"error",code:"PROJECT_UNREGISTERED"}}))
  try{
    const fixture=await prepare("redeem-unregistered",origin)
    await refusal(redeemPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_redeem_unit",fixture.serveDirectory)),"проект не зарегистрирован")
    assert.equal(seen.length,1)
    assert.equal(seen[0].url,"/internal/redeem/v1")
  }finally{server.close()}
})

test("planner redemption accepts only the service's exact closed reply convention",async()=>{
  const good={formatVersion:1,kind:"planner-registered",sessionID:"ses_redeem_unit",
    projectId:"00000000-0000-4000-a000-000000000004",directory:""}
  let replyDirectory=""
  const drift:Array<{status:number;body:unknown}>=[
    {status:200,body:{formatVersion:1,kind:"planner-registered",sessionID:"ses_redeem_unit",
      projectId:good.projectId}},
    {status:200,body:{formatVersion:1,kind:"planner-registered",sessionID:"ses_other",
      projectId:good.projectId,directory:"/canonical"}},
    {status:200,body:{formatVersion:1,kind:"planner-registered",sessionID:"ses_redeem_unit",
      projectId:7,directory:"/canonical"}},
    {status:200,body:{formatVersion:2,kind:"planner-registered",sessionID:"ses_redeem_unit",
      projectId:good.projectId,directory:"/canonical"}},
    {status:200,body:{formatVersion:1,kind:"project-registered",sessionID:"ses_redeem_unit",
      projectId:good.projectId,directory:"/canonical"}}]
  let index=0
  const {server,origin}=await startService(()=>index<drift.length?drift[index++]
    :{status:200,body:{...good,directory:replyDirectory}})
  try{
    const fixture=await prepare("redeem-shape",origin)
    replyDirectory=fixture.serveDirectory
    for(let attempt=0;attempt<drift.length;attempt++)
      await refusal(redeemPlannerSession(fixture.root,fixture.serveDirectory,
        call(origin,"pw-123","ses_redeem_unit",fixture.serveDirectory)),"некорректный ответ сервиса")
    const result=await redeemPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_redeem_unit",fixture.serveDirectory))
    assert.deepEqual(result,{kind:"planner-registered",sessionID:"ses_redeem_unit",
      projectId:"00000000-0000-4000-a000-000000000004",directory:fixture.serveDirectory})
  }finally{server.close()}
})

test("planner redemption refuses malformed inputs before any service call",async()=>{
  const {server,origin,seen}=await startService(()=>({status:200,body:{kind:"planner-registered"}}))
  try{
    const fixture=await prepare("redeem-invalid",origin)
    const attempts:unknown[]=[
      null,"text",{},
      {serve:{url:origin,password:"pw-123"},session:{id:"not_a_session",directory:fixture.serveDirectory}},
      {serve:{url:"http://10.0.0.5:1",password:"pw-123"},session:{id:"ses_redeem_unit",directory:fixture.serveDirectory}},
      {serve:{url:origin,password:"pw-123"},session:{id:"ses_redeem_unit",directory:"relative/path"}}]
    for(const attempt of attempts)
      await refusal(redeemPlannerSession(fixture.root,fixture.serveDirectory,attempt),"некорректный запрос")
    assert.equal(seen.length,0)
  }finally{server.close()}
})

test("planner pending redemption settles exactly once per session and expires on its own budget",async()=>{
  clearSessionRedemptions()
  try{
    // A waiter with a long cap still returns promptly when the redemption settles.
    beginSessionRedemption("ses_redeem_unit",60000)
    const waited=awaitSessionRedemption("ses_redeem_unit",60000)
    settleSessionRedemption("ses_redeem_unit")
    assert.equal(await waited,true)
    // Settled: the entry is gone, so a later message never waits again.
    assert.equal(await awaitSessionRedemption("ses_redeem_unit",60000),false)
    // A second settle is a no-op, never an error.
    settleSessionRedemption("ses_redeem_unit")
    // A fresh entry expires on its own budget: the bounded wait never hangs.
    beginSessionRedemption("ses_redeem_other",40)
    const expiryStarted=Date.now()
    assert.equal(await awaitSessionRedemption("ses_redeem_other",60000),true)
    assert.ok(Date.now()-expiryStarted<450,"the entry's own expiry bounds the wait")
    assert.equal(await awaitSessionRedemption("ses_redeem_other",60000),false)
    // Begin is one per session: the first entry's budget and outcome stand.
    beginSessionRedemption("ses_redeem_once",60000)
    beginSessionRedemption("ses_redeem_once",5)
    settleSessionRedemption("ses_redeem_once")
    assert.equal(await awaitSessionRedemption("ses_redeem_once",5),false)
    // No pending redemption: the gate's wait is an immediate no-op.
    assert.equal(await awaitSessionRedemption("ses_redeem_absent",5),false)
  }finally{clearSessionRedemptions()}
})

test("planner pending redemption dissolves at the no-caller grace and survives it once the redeem RPC arrives",async()=>{
  clearSessionRedemptions()
  try{
    // No redeem RPC marks the entry started: a serve without its app's main boundary holds
    // a first message for the grace, never the whole wait cap.
    beginSessionRedemption("ses_redeem_nocaller",60000,40)
    const graceStarted=Date.now()
    assert.equal(await awaitSessionRedemption("ses_redeem_nocaller",60000),true)
    assert.ok(Date.now()-graceStarted<450,"the no-caller grace bounds the wait")
    assert.equal(await awaitSessionRedemption("ses_redeem_nocaller",5),false)
    // The redeem RPC's alive signal: the entry survives its grace and settles only on the
    // redemption's own outcome.
    beginSessionRedemption("ses_redeem_caller",60000,40)
    markSessionRedemptionStarted("ses_redeem_caller")
    await new Promise(resolve=>setTimeout(resolve,120))
    assert.equal(await awaitSessionRedemption("ses_redeem_caller",5),true)
    settleSessionRedemption("ses_redeem_caller")
    assert.equal(await awaitSessionRedemption("ses_redeem_caller",5),false)
    // A caller that arrived before the session watch still gets its one entry, started.
    markSessionRedemptionStarted("ses_redeem_early")
    assert.equal(await awaitSessionRedemption("ses_redeem_early",5),true)
    settleSessionRedemption("ses_redeem_early")
    assert.equal(await awaitSessionRedemption("ses_redeem_early",5),false)
  }finally{clearSessionRedemptions()}
})
