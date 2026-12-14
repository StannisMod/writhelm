// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import type { Scope } from "effect"
import type { Plugin } from "@opencode/plugin/effect"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { closedObject } from "./native-runtime-client.js"
import { exactJSON } from "./strict-json.js"
import { PlannerRegistration } from "./planner-registration.js"

/** Server-side handler of the human-interface planner registration RPC
 * (H1-PLANNER-REGISTRATION-001, owner-approved design 2026-12-14). It loads on every
 * non-worker serve carrying this plugin — the desktop app's satellite, the paired native
 * serve, a TUI serve — because the interface surfaces (palette/slash command, new-chat
 * offer, TUI launch) call this RPC on their OWN serve. No writhelm_* tool invokes it, so no
 * session, worker or subagent can register itself or another chat as the planner. The
 * handler forwards the caller's own serve endpoint and password together with the primary
 * session to the service's /internal/register/v1 proof channel read from the trusted
 * bootstrap; the service independently re-reads that serve before writing any binding.
 * Credential material never appears in errors or replies. Every load-time failure degrades
 * to an absent RPC, never to a failed plugin load: breaking this serve's plugin load would
 * break the app's GUI bundle delivery through it. */

const registerCallTimeoutMillis=15000
const bootstrapKeys=["formatVersion","storeId","serviceOrigin","nativeOrigin","nativeRegistrationFile",
  "enrollmentProof","clientPolicyFile","schemas"]

/** Honest user-facing refusal; the message never carries credential material. */
class PlannerRegistrationRefusal extends Error {}

export interface PlannerRegistrationCall {
  readonly serve:{readonly url:string;readonly password:string}
  readonly session:{readonly id:string;readonly directory:string}
}
export interface PlannerRegistrationResult {
  readonly kind:"planner-registered";readonly sessionID:string;readonly projectId:string;readonly directory:string
}

const refused=(detail:string)=>new PlannerRegistrationRefusal(`Регистрация не выполнена: ${detail}`)

/** Bounded shape validation of the RPC input. The service re-validates everything
 * independently (loopback, session existence, primary mode, directory match) before any
 * binding is written; this is only the first honest refusal layer. */
export function plannerRegistrationInput(input:unknown):PlannerRegistrationCall {
  const invalid=()=>refused("некорректный запрос")
  if(typeof input!=="object"||input===null)throw invalid()
  const source=input as {serve?:unknown;session?:unknown}
  if(typeof source.serve!=="object"||source.serve===null||typeof source.session!=="object"||source.session===null)throw invalid()
  const serve=source.serve as {url?:unknown;password?:unknown}
  const session=source.session as {id?:unknown;directory?:unknown}
  if(typeof serve.url!=="string"||serve.url.length>256||!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(serve.url))throw invalid()
  if(typeof serve.password!=="string"||serve.password.length===0||serve.password.length>256||/[\r\n]/.test(serve.password))throw invalid()
  if(typeof session.id!=="string"||!/^ses_[A-Za-z0-9_-]{1,126}$/.test(session.id))throw invalid()
  if(typeof session.directory!=="string"||!path.isAbsolute(session.directory)||session.directory.length>4096||session.directory.includes("\0"))throw invalid()
  return {serve:{url:serve.url,password:serve.password},session:{id:session.id,directory:session.directory}}
}

/** Maps the service's closed error body ({formatVersion,kind:"error",code}) to an honest
 * refusal; unmapped shapes stay on the generic unavailable message. */
const serviceMessage=(status:number,body:string):Error=>{
  let code=""
  try{
    const parsed:unknown=JSON.parse(body)
    if(typeof parsed==="object"&&parsed!==null&&typeof (parsed as {code?:unknown}).code==="string")
      code=(parsed as {code:string}).code
  }catch{/* transport-level bodies carry no registration code */}
  if(code==="SESSION_UNCONFIRMED")return refused("сессия не подтверждена на вашем serve")
  if(code==="UNSUPPORTED")return refused("версия вашего serve не поддерживается")
  if(code==="INVALID_INPUT")return refused("сессия не подходит для регистрации планировщика")
  if(status===403||code==="FORBIDDEN")return refused("канал регистрации отвергнут сервисом")
  return refused("сервис Writhelm недоступен")
}

/** One registration call: read the trusted bootstrap channel of this deployment, then POST
 * the caller's own serve credentials and session to the service's register endpoint. The
 * proof never leaves this process except as the register-channel header; the password goes
 * only to the service, never into errors or replies. */
export async function registerPlannerSession(root:string,serveDirectory:string,input:unknown):Promise<PlannerRegistrationResult>{
  const call=plannerRegistrationInput(input)
  let workRoot:string
  try{workRoot=await fs.realpath(serveDirectory)}catch{throw refused("каталог serve недоступен")}
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[workRoot])
  let raw:string|undefined
  try{await bootstrap.initialize();raw=await bootstrap.read("automatic-bootstrap","current")}
  catch{throw refused("сервисный bootstrap недоступен")}
  if(raw===undefined)throw refused("сервисный bootstrap недоступен")
  let cfg:Record<string,any>
  try{
    cfg=closedObject(exactJSON(raw,()=>{throw refused("канал сервиса недоступен")}),bootstrapKeys)
    if(typeof cfg.serviceOrigin!=="string"||!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(cfg.serviceOrigin)||
      typeof cfg.enrollmentProof!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(cfg.enrollmentProof))
      throw refused("канал сервиса недоступен")
  }catch(error){if(error instanceof PlannerRegistrationRefusal)throw error;throw refused("канал сервиса недоступен")}
  const controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),registerCallTimeoutMillis)
  try{
    // The service's stateful admission lane is serial: a registration arriving while enrollment
    // traffic holds the lane is refused 429 without the endpoint ever running. Registration is
    // idempotent for the exact session, so a bounded backoff retry is the honest path; the call
    // timer above bounds the whole loop, and a refusal that survives the budget stays a refusal.
    const retryDeadline=Date.now()+12000
    const post=()=>fetch(`${cfg.serviceOrigin}/internal/register/v1`,{
      method:"POST",
      headers:{"Content-Type":"application/json","X-Writhelm-Register-Proof":cfg.enrollmentProof},
      body:JSON.stringify({formatVersion:1,serve:call.serve,session:call.session}),
      signal:controller.signal})
    let response=await post(),body=await response.text()
    for(let attempt=0;response.status===429&&Date.now()<retryDeadline;attempt++){
      await new Promise(resolve=>setTimeout(resolve,Math.min(250*2**attempt,2000)))
      response=await post();body=await response.text()
    }
    if(body.length>65536)throw refused("сервис Writhelm недоступен")
    if(response.status!==200)throw serviceMessage(response.status,body)
    let reply:Record<string,any>
    // The service replies in its closed JSON convention: formatVersion plus the registration
    // fields. Accepting exactly that shape (and nothing else) keeps the parse honest against
    // both malformed bodies and reply-shape drift.
    try{reply=closedObject(JSON.parse(body),["formatVersion","kind","sessionID","projectId","directory"])}
    catch{throw refused("некорректный ответ сервиса")}
    if(reply.formatVersion!==1||reply.kind!=="planner-registered"||reply.sessionID!==call.session.id||
      typeof reply.projectId!=="string"||typeof reply.directory!=="string"||reply.directory!==call.session.directory)
      throw refused("некорректный ответ сервиса")
    return {kind:"planner-registered",sessionID:reply.sessionID,projectId:reply.projectId,directory:reply.directory}
  }catch(error){
    if(error instanceof PlannerRegistrationRefusal)throw error
    throw refused("сервис Writhelm недоступен")
  }finally{clearTimeout(timer)}
}

/** Effect-context registration of the planner-registration RPC for one serve. Worker hosts
 * (WRITHELM_WORKER_ROOT) never expose it; a missing or relative WRITHELM_PRIMARY_ROOT also
 * leaves it absent — the interface surfaces then honestly report an unavailable RPC. A
 * registration failure degrades to an absent RPC, never to a failed plugin load. */
export function registerPlannerRegistrationRpc(ctx:Plugin.Context):Effect.Effect<unknown,never,Scope.Scope>{
  const root=process.env.WRITHELM_PRIMARY_ROOT
  if(root===undefined||!path.isAbsolute(root)||process.env.WRITHELM_WORKER_ROOT!==undefined)return Effect.void
  return ctx.rpc.register(PlannerRegistration,{
    register:(input:unknown)=>Effect.tryPromise({
      try:()=>registerPlannerSession(root,ctx.location.directory,input),
      catch:(error:unknown)=>error instanceof PlannerRegistrationRefusal?error:refused("сервис Writhelm недоступен")
    }).pipe(Effect.orDie)
  }).pipe(Effect.catch(()=>Effect.void))
}
