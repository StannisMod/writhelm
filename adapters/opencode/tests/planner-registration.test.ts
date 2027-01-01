// SPDX-License-Identifier: AGPL-3.0-only
// Server-side planner registration handler (H1-PLANNER-REGISTRATION-001): trusted-bootstrap
// proof channel, bounded input validation, honest refusal mapping and credential secrecy.
// The service side is a fixture HTTP endpoint; no model is called, no real credentials exist.
import test,{beforeEach} from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import * as http from "node:http"
import { randomBytes } from "node:crypto"
import { Effect, Exit } from "effect"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { plannerRegistrationInput, registerPlannerSession, plannerProjectInput, projectStatusPlanner, projectInitPlanner,
  redeemPlannerSession, beginSessionRedemption, markSessionRedemptionStarted, settleSessionRedemption,
  awaitSessionRedemption, clearSessionRedemptions, serviceHealthSnapshot, resetServiceHealth,
  probeServiceHealth, registerPlannerRegistrationRpc, controlPlaneOnlyInstallation } from "../src/planner-registration-server.js"
import {nativeTestRoot} from "./native-test-root.js"

const base=nativeTestRoot()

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

// E-g-2: the service health state is module-scoped per service origin; every test starts from
// a clean deployment state so each case measures its own refusal mapping, never a fail-fast
// left by an earlier case. The sequential unhealthy behavior has its own dedicated tests below.
beforeEach(()=>resetServiceHealth())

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
    for(const item of cases){
      resetServiceHealth()
      await refusal(registerPlannerSession(fixture.root,fixture.serveDirectory,
        call(origin,"pw-123","ses_register_unit",fixture.serveDirectory)),item.detail)
    }
    resetServiceHealth()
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
    for(const item of cases){
      resetServiceHealth()
      await refusal(projectStatusPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory}),item.detail)
    }
    // A success status with a drifted reply body stays an honest refusal, never a binding.
    resetServiceHealth()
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

test("the bounded redemption wait never ends before the entry's own expiry timer",async()=>{
  // Regression pin (H1-TIMING-FLAKE-ROOT-CAUSE-001, measured 2026-12-30): expiresAt and the
  // wait budget are wall-clock ms while timer buckets use loop time with ceil; a wall-ms tick
  // between them could round the sleep one ms early, so the SECOND call still saw the live
  // entry (~1.1-1.5% of executions — the rotating full-suite flake; evidence in
  // .private/flake-root-cause-2026-12-30). The +1ms guard in awaitSessionRedemption keeps the
  // sleep's bucket equal-or-later than the entry's cap timer. This hammer repeats the exact
  // failing pattern; a batch this size flipped ~5-6 times before the guard.
  clearSessionRedemptions()
  try{
    for(let trial=0;trial<500;trial++){
      const sessionID=`ses_redeem_race_${trial}`
      beginSessionRedemption(sessionID,5)
      assert.equal(await awaitSessionRedemption(sessionID,60000),true)
      assert.equal(await awaitSessionRedemption(sessionID,60000),false,
        `trial ${trial}: the wait exposed a live entry after the entry's own budget elapsed`)
    }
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

test("planner service health fails every later registration-family call fast with one status",async()=>{
  // E-g-2 (owner directive 2026-12-17): after one sick exchange every later call of the
  // registration family refuses fast with the single unified status — never a fresh 15s
  // transport attempt per call. The shared probe cycle, not a per-call retry, re-checks.
  const {server,origin,seen}=await startService(()=>({status:503,body:{formatVersion:1,kind:"error",code:"UNAVAILABLE"}}))
  try{
    const fixture=await prepare("health-failfast",origin)
    await refusal(registerPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_failfast",fixture.serveDirectory)),"сервис Writhelm недоступен")
    assert.equal(seen.length,1,"the sick exchange happened exactly once")
    const started=Date.now()
    await refusal(registerPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_failfast",fixture.serveDirectory)),"сервис Writhelm недоступен")
    await refusal(projectStatusPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory}),
      "сервис Writhelm недоступен")
    await refusal(projectInitPlanner(fixture.root,fixture.serveDirectory,{directory:fixture.serveDirectory}),
      "сервис Writhelm недоступен")
    assert.ok(Date.now()-started<1000,"the whole fail-fast family refusal is immediate")
    assert.equal(seen.length,1,"no later call crossed to the service while unhealthy")
  }finally{server.close()}
})

test("planner service health recovers automatically through the shared probe cycle",async()=>{
  // E-g-2: recovery is the probe cycle's job. With the cycle's timings collapsed through the
  // explicit overrides, one probe on the service's own enrollment route heals the state and
  // the next call succeeds — with exactly one exchange per call, never a per-call retry.
  const probes:ServiceCall[]=[]
  let registerSick=true,goodDirectory=""
  const {server,origin,seen}=await startService(call=>{
    if(call.url==="/internal/enrollment/v1"){probes.push(call);return {status:200,body:{}}}
    return registerSick?(registerSick=false,{status:503,body:{formatVersion:1,kind:"error",code:"UNAVAILABLE"}}):
      {status:200,body:{formatVersion:1,kind:"planner-registered",sessionID:"ses_probe_recover",
        projectId:"00000000-0000-4000-a000-000000000005",directory:goodDirectory}}
  })
  const savedStart=process.env.WRITHELM_SERVICE_PROBE_START_MS,savedMax=process.env.WRITHELM_SERVICE_PROBE_MAX_MS,
    savedTimeout=process.env.WRITHELM_SERVICE_PROBE_TIMEOUT_MS
  process.env.WRITHELM_SERVICE_PROBE_START_MS="1"
  process.env.WRITHELM_SERVICE_PROBE_MAX_MS="1"
  process.env.WRITHELM_SERVICE_PROBE_TIMEOUT_MS="1000"
  resetServiceHealth()
  try{
    const fixture=await prepare("health-recover",origin)
    goodDirectory=fixture.serveDirectory
    await refusal(registerPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_probe_recover",fixture.serveDirectory)),"сервис Writhelm недоступен")
    // The probe cycle fires within a millisecond; wait bounded for the recovery to settle.
    const recoveredAt=Date.now()
    while(Date.now()-recoveredAt<2000){
      if(probes.length>0)break
      await new Promise(resolve=>setTimeout(resolve,5))
    }
    assert.ok(probes.length>0,"the shared probe cycle re-checked the service origin")
    const result=await registerPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_probe_recover",fixture.serveDirectory))
    assert.equal(result.kind,"planner-registered")
    assert.equal(result.sessionID,"ses_probe_recover")
    assert.deepEqual(seen.map(call=>call.url),["/internal/register/v1","/internal/enrollment/v1","/internal/register/v1"],
      "exactly one exchange per registration call plus one shared probe, never a per-call retry")
    assert.equal(probes[0]!.proof,undefined,"the probe carries no register-proof header")
  }finally{
    if(savedStart===undefined)delete process.env.WRITHELM_SERVICE_PROBE_START_MS;else process.env.WRITHELM_SERVICE_PROBE_START_MS=savedStart
    if(savedMax===undefined)delete process.env.WRITHELM_SERVICE_PROBE_MAX_MS;else process.env.WRITHELM_SERVICE_PROBE_MAX_MS=savedMax
    if(savedTimeout===undefined)delete process.env.WRITHELM_SERVICE_PROBE_TIMEOUT_MS;else process.env.WRITHELM_SERVICE_PROBE_TIMEOUT_MS=savedTimeout
    resetServiceHealth()
    server.close()
  }
})

test("planner service health probe classifies the cause of unavailability",async()=>{
  // E-g-2: the unified status carries a cause class in the log. The probe classifies the
  // service's own failure modes: a refused transport, a hung exchange, a sick process (5xx)
  // and state drift (any other status).
  const proof=proofOf()
  const silent=http.createServer(()=>{/* never answers */})
  const broken=await new Promise<http.Server>(resolve=>{silent.listen(0,"127.0.0.1",()=>resolve(silent))})
  try{
    const silentAddress=broken.address()
    assert.ok(silentAddress&&typeof silentAddress==="object")
    assert.equal(await probeServiceHealth({serviceOrigin:`http://127.0.0.1:${silentAddress.port}`,enrollmentProof:proof},150),"timeout")
  }finally{broken.closeAllConnections?.();broken.close()}
  const refusedPort=await new Promise<number>(resolve=>{
    const probe=http.createServer(()=>{})
    probe.listen(0,"127.0.0.1",()=>{
      const address=probe.address()
      assert.ok(address&&typeof address==="object")
      const port=address.port
      probe.close(()=>resolve(port))
    })
  })
  assert.equal(await probeServiceHealth({serviceOrigin:`http://127.0.0.1:${refusedPort}`,enrollmentProof:proof},1000),"connection-refused")
  const statuses:Array<{status:number;cause:string}>=[{status:500,cause:"http-500"},{status:503,cause:"http-500"},
    {status:404,cause:"bad-status"},{status:403,cause:"bad-status"}]
  for(const item of statuses){
    const {server,origin}=await startService(()=>({status:item.status,body:{}}))
    try{
      assert.equal(await probeServiceHealth({serviceOrigin:origin,enrollmentProof:proof},1000),item.cause)
    }finally{server.close()}
  }
  const healthy=await startService(()=>({status:200,body:{}}))
  try{
    assert.equal(await probeServiceHealth({serviceOrigin:healthy.origin,enrollmentProof:proof},1000),undefined,
      "a live enrollment route answers healthy with no cause class")
  }finally{healthy.server.close()}
})

test("planner service health snapshot answers the deployment's settled state honestly",async()=>{
  // E-g-2: the health RPC row the interface surfaces read. A known state is answered from
  // the settled bookkeeping without a fresh probe; an unresolvable channel stays an honest
  // "unknown" instead of a guessed "healthy".
  const {server,origin,seen}=await startService(call=>call.url==="/internal/enrollment/v1"
    ?{status:200,body:{}}
    :{status:503,body:{formatVersion:1,kind:"error",code:"UNAVAILABLE"}})
  try{
    const fixture=await prepare("health-snapshot",origin)
    assert.deepEqual(await serviceHealthSnapshot(fixture.root,fixture.serveDirectory),
      {kind:"service-health",state:"healthy"})
    await refusal(registerPlannerSession(fixture.root,fixture.serveDirectory,
      call(origin,"pw-123","ses_snapshot",fixture.serveDirectory)),"сервис Writhelm недоступен")
    assert.deepEqual(await serviceHealthSnapshot(fixture.root,fixture.serveDirectory),
      {kind:"service-health",state:"unhealthy",causeClass:"http-500"},
      "a known unhealthy state is answered from the settled bookkeeping, not a fresh probe")
    const empty=await prepare("health-snapshot-none",origin,()=>null)
    assert.deepEqual(await serviceHealthSnapshot(empty.root,empty.serveDirectory),
      {kind:"service-health",state:"unknown",causeClass:"channel-unavailable"})
    assert.equal(seen.length,2,"the settled snapshot itself never re-probed the service")
  }finally{server.close()}
})

test("the registration RPC handlers fail with the declared structural REFUSED error, never a thrown text",async()=>{
  // E-g-7a (live 2026-12-19): the 2.4.2 host answers a thrown handler failure as an opaque
  // {type:"rpc.internal",message:"RPC call failed"} — every text-matching caller branch was
  // dead. The handlers must fail their effect with the host error factory's REFUSED object
  // carrying the machine code; this test drives the real handler wiring with the same
  // factory shape the host supplies.
  let fixture0:Awaited<ReturnType<typeof prepare>>|undefined
  let answerRefused=true
  const {server,origin}=await startService(()=>answerRefused?{status:400,body:{
    formatVersion:1,kind:"error",code:"SESSION_UNCONFIRMED"}}:{status:200,body:{
    formatVersion:1,kind:"planner-registered",sessionID:"ses_handler_unit",
    projectId:"00000000-0000-4000-a000-000000000004",directory:fixture0!.serveDirectory}})
  fixture0=await prepare("handler-structural",origin)
  const fixture=fixture0
  try{
    const previousPrimary=process.env.WRITHELM_PRIMARY_ROOT
    const previousWorker=process.env.WRITHELM_WORKER_ROOT
    process.env.WRITHELM_PRIMARY_ROOT=fixture.root
    delete process.env.WRITHELM_WORKER_ROOT
    let captured:Record<string,(input:unknown,context:unknown)=>Effect.Effect<unknown,unknown>>|undefined
    const stubContext={
      location:{directory:fixture.serveDirectory},
      rpc:{register:(_definition:unknown,handlers:Record<string,(input:unknown,context:unknown)=>Effect.Effect<unknown,unknown>>)=>{
        captured=handlers
        return Effect.void
      }},
    } as unknown as Parameters<typeof registerPlannerRegistrationRpc>[0]
    const registration=registerPlannerRegistrationRpc(stubContext)
    await Effect.runPromise(Effect.scoped(registration))
    assert.ok(captured,"the RPC handlers were registered")
    const hostError=(type:string,message:string,data:unknown)=>({type,message,data})
    const context={error:hostError}
    // The refusal arrives as the declared structural failure value, not a thrown Error:
    // flip turns the effect's failure into this test's value.
    const refusal=await Effect.runPromise(Effect.flip(Effect.scoped(captured.redeem(
      call(origin,"pw-123","ses_handler_unit",fixture.serveDirectory),context)))) as {type?:unknown;message?:unknown;data?:{code?:unknown;message?:unknown}}
    assert.equal(refusal.type,"REFUSED")
    assert.match(String(refusal.message),/Регистрация не выполнена/)
    assert.match(String(refusal.message),/сессия не подтверждена/)
    assert.equal(refusal.data?.code,"SESSION_UNCONFIRMED",
      "the machine code crosses the RPC boundary structurally")
    assert.ok(!String(refusal.message).includes("pw-123"),"the structural refusal never carries credentials")
    // The success path stays a settled value, never an error: the same service now answers
    // the closed success body, and the handler effect settles with the binding.
    answerRefused=false
    resetServiceHealth()
    const okRegistration=registerPlannerRegistrationRpc(stubContext)
    await Effect.runPromise(Effect.scoped(okRegistration))
    const settled=await Effect.runPromiseExit(Effect.scoped(captured.redeem(
      call(origin,"pw-123","ses_handler_unit",fixture.serveDirectory),context)))
    assert.ok(Exit.isSuccess(settled),"a settled redemption succeeds the handler effect")
    process.env.WRITHELM_PRIMARY_ROOT=previousPrimary
    if(previousWorker===undefined)delete process.env.WRITHELM_WORKER_ROOT
    else process.env.WRITHELM_WORKER_ROOT=previousWorker
  }finally{server.close()}
})

test("a race-coded redeem refusal keeps the planner gate waiting; success or a permanent refusal settles it",async()=>{
  // E-g-7b (owner directive 2026-12-20, measured live on the 15b47bb4 stand): the first
  // message of a planner chat assembled ordinary ~150ms after the FIRST redeem refusal —
  // the handler settled the pending entry on every RPC completion, including the
  // race-coded SESSION_UNCONFIRMED that the main boundary's own race window was still
  // retrying. The entry must outlive exactly that code and settle only on the binding,
  // a permanent refusal, or its own cap.
  let fixture0:Awaited<ReturnType<typeof prepare>>|undefined
  let mode:"race"|"ok"|"unregistered"="race"
  const {server,origin}=await startService(()=>mode==="race"?{status:400,body:{
    formatVersion:1,kind:"error",code:"SESSION_UNCONFIRMED"}}:mode==="unregistered"?{status:400,body:{
    formatVersion:1,kind:"error",code:"PROJECT_UNREGISTERED"}}:{status:200,body:{
    formatVersion:1,kind:"planner-registered",sessionID:"ses_gate_unit",
    projectId:"00000000-0000-4000-a000-000000000004",directory:fixture0!.serveDirectory}})
  try{
    fixture0=await prepare("gate-settle",origin)
    const fixture=fixture0
    const previousPrimary=process.env.WRITHELM_PRIMARY_ROOT
    const previousWorker=process.env.WRITHELM_WORKER_ROOT
    process.env.WRITHELM_PRIMARY_ROOT=fixture.root
    delete process.env.WRITHELM_WORKER_ROOT
    let captured:Record<string,(input:unknown,context:unknown)=>Effect.Effect<unknown,unknown>>|undefined
    const stubContext={
      location:{directory:fixture.serveDirectory},
      rpc:{register:(_definition:unknown,handlers:Record<string,(input:unknown,context:unknown)=>Effect.Effect<unknown,unknown>>)=>{
        captured=handlers
        return Effect.void
      }},
    } as unknown as Parameters<typeof registerPlannerRegistrationRpc>[0]
    await Effect.runPromise(Effect.scoped(registerPlannerRegistrationRpc(stubContext)))
    assert.ok(captured,"the RPC handlers were registered")
    const context={error:(type:string,message:string,data:unknown)=>({type,message,data})}
    beginSessionRedemption("ses_gate_unit",60000)
    const refusal=await Effect.runPromise(Effect.flip(Effect.scoped(captured.redeem(
      call(origin,"pw-123","ses_gate_unit",fixture.serveDirectory),context))))
    assert.equal((refusal as {data?:{code?:unknown}}).data?.code,"SESSION_UNCONFIRMED")
    assert.equal(await awaitSessionRedemption("ses_gate_unit",25),true,
      "a race-coded refusal leaves the planner gate's pending entry waiting")
    mode="ok";resetServiceHealth()
    const settled=await Effect.runPromiseExit(Effect.scoped(captured.redeem(
      call(origin,"pw-123","ses_gate_unit",fixture.serveDirectory),context)))
    assert.ok(Exit.isSuccess(settled),"the retried redemption succeeds")
    assert.equal(await awaitSessionRedemption("ses_gate_unit",25),false,
      "the binding settles the entry: later messages never wait again")
    beginSessionRedemption("ses_gate_permanent",60000)
    mode="unregistered";resetServiceHealth()
    const permanent=await Effect.runPromise(Effect.flip(Effect.scoped(captured.redeem(
      call(origin,"pw-123","ses_gate_permanent",fixture.serveDirectory),context))))
    assert.equal((permanent as {data?:{code?:unknown}}).data?.code,"PROJECT_UNREGISTERED")
    assert.equal(await awaitSessionRedemption("ses_gate_permanent",25),false,
      "a permanent refusal settles the entry immediately: an unregistered project's chat is ordinary at once")
    process.env.WRITHELM_PRIMARY_ROOT=previousPrimary
    if(previousWorker===undefined)delete process.env.WRITHELM_WORKER_ROOT
    else process.env.WRITHELM_WORKER_ROOT=previousWorker
  }finally{clearSessionRedemptions();server.close()}
})

/** P1 (H1-PLANNER-REGISTRATION-001, owner approval 2026-12-20): the control-plane-only marker.
 * The same never-created native registration file automaticSatelliteServe reads is the
 * installation's own statement that no governed serve exists; the main boundary's import
 * owner surface uses it to settle honestly instead of hammering an admission RPC that can
 * never appear. Conservative by construction: only a valid bootstrap whose named file is
 * exactly ENOENT answers true — measured here per class. */
test("control-plane-only detection answers true exactly for the never-created native registration file",async()=>{
  const {server,origin}=await startService(()=>({status:200,body:{}}))
  try{
    const fixture=await prepare("control-plane-marker",origin)
    assert.equal(await controlPlaneOnlyInstallation(fixture.root,fixture.serveDirectory),true,
      "the bootstrap's never-created registration file is the control-plane-only statement")
  }finally{server.close()}
})
test("a present registration file, an unreadable path and a malformed bootstrap never answer control-plane-only",async()=>{
  const {server,origin}=await startService(()=>({status:200,body:{}}))
  try{
    const full=await prepare("control-plane-full",origin)
    await fs.writeFile(path.join(path.dirname(full.root),"registration.json"),
      JSON.stringify({id:"native",version:1,url:"http://127.0.0.1:18672",pid:12345,password:"x"}))
    assert.equal(await controlPlaneOnlyInstallation(full.root,full.serveDirectory),false,
      "a full installation keeps its bounded-retry admission behavior")
    const unreadable=await prepare("control-plane-unreadable",origin)
    await fs.mkdir(path.join(path.dirname(unreadable.root),"registration.json"))
    assert.equal(await controlPlaneOnlyInstallation(unreadable.root,unreadable.serveDirectory),false,
      "a present-but-unreadable registration is not an absent serve: only ENOENT is the marker")
    const empty=await prepare("control-plane-nobootstrap",origin,()=>null)
    assert.equal(await controlPlaneOnlyInstallation(empty.root,empty.serveDirectory),false,
      "a deployment without a bootstrap keeps today's behavior")
    const relative=await prepare("control-plane-relative",origin,proof=>({
      formatVersion:1,storeId:"00000000-0000-4000-a000-000000000001",serviceOrigin:origin,
      nativeOrigin:"http://127.0.0.1:18672",nativeRegistrationFile:"relative.json",
      enrollmentProof:proof,clientPolicyFile:"/x",schemas:{}}))
    assert.equal(await controlPlaneOnlyInstallation(relative.root,relative.serveDirectory),false,
      "a non-absolute registration path is not a control-plane-only statement")
  }finally{server.close()}
})
