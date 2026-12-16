// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import type { Scope } from "effect"
import type { Plugin } from "@opencode/plugin/effect"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { closedObject } from "./native-runtime-client.js"
import { exactJSON } from "./strict-json.js"
import { registeredSessionBinding } from "./registered-sessions.js"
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
 * Task E adds the draft-first project surfaces on the same proof channel: projectStatus
 * (read-only canonical resolution for the registration offer) and projectInit (project-only
 * retention without any session — the silent empty-project initialization and the explicit
 * offer consent; a redemption of a later session can never register a new directory), plus
 * the Task E3 redeem hop the app's main boundary drives for every primary session it watches
 * being created in an interface-registered project.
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
export interface PlannerProjectStatusResult {
  readonly kind:"project-status";readonly registered:boolean;readonly directory:string;readonly projectId:string|null
}
export interface PlannerProjectInitResult {
  readonly kind:"project-registered";readonly projectId:string;readonly directory:string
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

/** Bounded shape validation of the draft-first project RPC input: a single absolute
 * directory, nothing else. The service independently re-validates and canonically resolves
 * it before anything is retained. */
export function plannerProjectInput(input:unknown):{directory:string} {
  const invalid=()=>refused("некорректный запрос")
  if(typeof input!=="object"||input===null)throw invalid()
  const source=input as {directory?:unknown}
  if(typeof source.directory!=="string"||!path.isAbsolute(source.directory)||
    source.directory.length>4096||source.directory.includes("\0"))throw invalid()
  return {directory:source.directory}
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

/** The project-surface counterpart of serviceMessage: the directory, not a session, is the
 * refused subject. */
const projectServiceMessage=(status:number,body:string):Error=>{
  let code=""
  try{
    const parsed:unknown=JSON.parse(body)
    if(typeof parsed==="object"&&parsed!==null&&typeof (parsed as {code?:unknown}).code==="string")
      code=(parsed as {code:string}).code
  }catch{/* transport-level bodies carry no registration code */}
  if(code==="INVALID_INPUT")return refused("каталог не подходит для регистрации проекта")
  if(code==="UNAVAILABLE")return refused("сервис Writhelm недоступен")
  if(status===403||code==="FORBIDDEN")return refused("канал регистрации отвергнут сервисом")
  return refused("сервис Writhelm недоступен")
}

/** The trusted service channel of this deployment: the bootstrap custody under the primary
 * root, readable only from this serve's own directory context. The proof never leaves this
 * process except as the register-channel header. */
const serviceChannel=async(root:string,serveDirectory:string)=>{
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
  return {serviceOrigin:cfg.serviceOrigin as string,enrollmentProof:cfg.enrollmentProof as string}
}

/** One proof-channel POST with the shared transport discipline: a whole-call timeout, and a
 * bounded backoff retry of the identical request while the service's serial admission lane
 * answers 429 (every registration-family call is idempotent). */
const servicePost=async(channel:{serviceOrigin:string;enrollmentProof:string},route:string,body:unknown)=>{
  const controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),registerCallTimeoutMillis)
  try{
    const retryDeadline=Date.now()+12000
    const post=()=>fetch(`${channel.serviceOrigin}${route}`,{
      method:"POST",
      headers:{"Content-Type":"application/json","X-Writhelm-Register-Proof":channel.enrollmentProof},
      body:JSON.stringify(body),
      signal:controller.signal})
    let response=await post(),text=await response.text()
    for(let attempt=0;response.status===429&&Date.now()<retryDeadline;attempt++){
      await new Promise(resolve=>setTimeout(resolve,Math.min(250*2**attempt,2000)))
      response=await post();text=await response.text()
    }
    if(text.length>65536)throw refused("сервис Writhelm недоступен")
    return {status:response.status,text}
  }catch(error){
    if(error instanceof PlannerRegistrationRefusal)throw error
    throw refused("сервис Writhelm недоступен")
  }finally{clearTimeout(timer)}
}

/** One registration call: read the trusted bootstrap channel of this deployment, then POST
 * the caller's own serve credentials and session to the service's register endpoint. The
 * proof never leaves this process except as the register-channel header; the password goes
 * only to the service, never into errors or replies. */
export async function registerPlannerSession(root:string,serveDirectory:string,input:unknown):Promise<PlannerRegistrationResult>{
  const call=plannerRegistrationInput(input)
  const channel=await serviceChannel(root,serveDirectory)
  const response=await servicePost(channel,"/internal/register/v1",
    {formatVersion:1,serve:call.serve,session:call.session})
  if(response.status!==200)throw serviceMessage(response.status,response.text)
  let reply:Record<string,any>
  // The service replies in its closed JSON convention: formatVersion plus the registration
  // fields. Accepting exactly that shape (and nothing else) keeps the parse honest against
  // both malformed bodies and reply-shape drift.
  try{reply=closedObject(JSON.parse(response.text),["formatVersion","kind","sessionID","projectId","directory"])}
  catch{throw refused("некорректный ответ сервиса")}
  if(reply.formatVersion!==1||reply.kind!=="planner-registered"||
    reply.sessionID!==call.session.id||
    typeof reply.projectId!=="string"||typeof reply.directory!=="string"||reply.directory!==call.session.directory)
    throw refused("некорректный ответ сервиса")
  return {kind:"planner-registered",sessionID:reply.sessionID,projectId:reply.projectId,directory:reply.directory}
}

/** Read-only draft-first project status: the canonical directory exactly as registration
 * would resolve it (an empty subdirectory of a repository resolves to the repository root)
 * and whether that project is already retained. The interface surfaces use this to keep the
 * registration offer honest; nothing is retained and no session is involved. */
export async function projectStatusPlanner(root:string,serveDirectory:string,input:unknown):Promise<PlannerProjectStatusResult>{
  const call=plannerProjectInput(input)
  const channel=await serviceChannel(root,serveDirectory)
  const response=await servicePost(channel,"/internal/project-status/v1",{formatVersion:1,directory:call.directory})
  if(response.status!==200)throw projectServiceMessage(response.status,response.text)
  let value:Record<string,any>
  try{value=closedObject(JSON.parse(response.text),["formatVersion","kind","registered","directory","projectId"])}
  catch{throw refused("некорректный ответ сервиса")}
  if(value.formatVersion!==1||value.kind!=="project-status"||typeof value.registered!=="boolean"||
    typeof value.directory!=="string"||!path.isAbsolute(value.directory)||
    (value.registered?typeof value.projectId!=="string":value.projectId!==null))
    throw refused("некорректный ответ сервиса")
  return {kind:"project-status",registered:value.registered,directory:value.directory,projectId:value.projectId}
}

/** The redemption counterpart of serviceMessage: PROJECT_UNREGISTERED is the service's honest
 * "this directory was never retained by an interface act" answer, not a transport failure. */
const redeemServiceMessage=(status:number,body:string):Error=>{
  let code=""
  try{
    const parsed:unknown=JSON.parse(body)
    if(typeof parsed==="object"&&parsed!==null&&typeof (parsed as {code?:unknown}).code==="string")
      code=(parsed as {code:string}).code
  }catch{/* transport-level bodies carry no registration code */}
  if(code==="PROJECT_UNREGISTERED")return refused("проект не зарегистрирован")
  return serviceMessage(status,body)
}

/** Task E3 redemption: bind a primary session the interface already registered the project
 * for. The same proof channel, caller-supplied serve credentials and closed reply convention
 * as registerPlannerSession; the service refuses an unretained directory with
 * PROJECT_UNREGISTERED before any serve observation, so a redemption can never widen
 * registration to a new directory. */
export async function redeemPlannerSession(root:string,serveDirectory:string,input:unknown):Promise<PlannerRegistrationResult>{
  const call=plannerRegistrationInput(input)
  const channel=await serviceChannel(root,serveDirectory)
  const response=await servicePost(channel,"/internal/redeem/v1",
    {formatVersion:1,serve:call.serve,session:call.session})
  if(response.status!==200)throw redeemServiceMessage(response.status,response.text)
  let reply:Record<string,any>
  try{reply=closedObject(JSON.parse(response.text),["formatVersion","kind","sessionID","projectId","directory"])}
  catch{throw refused("некорректный ответ сервиса")}
  if(reply.formatVersion!==1||reply.kind!=="planner-registered"||
    reply.sessionID!==call.session.id||
    typeof reply.projectId!=="string"||typeof reply.directory!=="string"||reply.directory!==call.session.directory)
    throw refused("некорректный ответ сервиса")
  return {kind:"planner-registered",sessionID:reply.sessionID,projectId:reply.projectId,directory:reply.directory}
}

/** Task E3 redemption coordination (measured on a scratch 2.4.2 serve: the serve learns a
 * session through the session.created event 25-72ms before that session's first context
 * assembly). The registered-session runtime begins a pending redemption when it watches a
 * primary session start in a directory the service already retains as a project; the app's
 * main boundary — the only credentialed caller on that side — completes it through the redeem
 * RPC. The planner gate's context hook then waits bounded for exactly this entry, so the first
 * message assembles against the binding the redemption is writing. One entry per session,
 * removed when the redemption settles or the entry expires; a main boundary that never calls
 * leaves only the bounded wait, never a broken chat. Nothing here carries or exposes a
 * credential. */
interface PendingRedemption { readonly settled:Promise<void>; readonly settle:()=>void; readonly expiresAt:number; started:boolean }
const pendingRedemptions=new Map<string,PendingRedemption>()
const pendingRedemptionCapMillis=10000
/** The no-caller grace: a healthy main boundary's redeem RPC arrives within tens of
 * milliseconds of session.created (measured ordering probe; the whole client round trip is
 * ~15-40ms). An entry that no redeem RPC has marked started within this grace dissolves
 * early, so a serve without its app's main boundary — a journey harness, a dead main —
 * holds a first message for the grace, never the whole wait cap. */
const pendingRedemptionNoCallerGraceMillis=750
/** Begin the one-per-session pending redemption. Idempotent: a session already pending or
 * already settled keeps its first outcome. */
export function beginSessionRedemption(sessionID:string,capMillis:number=pendingRedemptionCapMillis,
  noCallerGraceMillis:number=pendingRedemptionNoCallerGraceMillis):void{
  if(pendingRedemptions.has(sessionID))return
  let settle:()=>void=()=>{}
  const settled=new Promise<void>(resolve=>{settle=resolve})
  const entry:PendingRedemption={settled,settle,expiresAt:Date.now()+capMillis,started:false}
  pendingRedemptions.set(sessionID,entry)
  const dissolve=()=>{if(pendingRedemptions.get(sessionID)===entry){pendingRedemptions.delete(sessionID);entry.settle()}}
  setTimeout(dissolve,capMillis).unref?.()
  // No redeem RPC marked this entry started within the grace: this serve has no live main
  // boundary driving the redemption, so the bounded wait ends at the grace, not the cap.
  setTimeout(()=>{if(!entry.started)dissolve()},noCallerGraceMillis).unref?.()
}
/** The redeem RPC's alive signal: the entry survives its no-caller grace and now waits only
 * for the redemption itself (bounded by the entry's own budget). An entry is created started
 * when the caller arrived before the session watch did. */
export function markSessionRedemptionStarted(sessionID:string):void{
  const entry=pendingRedemptions.get(sessionID)
  if(entry!==undefined){entry.started=true;return}
  let settle:()=>void=()=>{}
  const settled=new Promise<void>(resolve=>{settle=resolve})
  pendingRedemptions.set(sessionID,{settled,settle,expiresAt:Date.now()+pendingRedemptionCapMillis,started:true})
}
/** Settle the pending redemption (the redeem RPC finished, whatever its outcome) and remove
 * the entry: later messages of the session never wait again. */
export function settleSessionRedemption(sessionID:string):void{
  const entry=pendingRedemptions.get(sessionID)
  if(entry===undefined)return
  pendingRedemptions.delete(sessionID)
  entry.settle()
}
/** The planner gate's bounded wait. Returns whether a pending redemption existed for the
 * session (the caller then re-reads the binding); the wait itself never exceeds the entry's
 * own remaining budget or the caller's cap. */
export async function awaitSessionRedemption(sessionID:string,capMillis:number):Promise<boolean>{
  const entry=pendingRedemptions.get(sessionID)
  if(entry===undefined)return false
  const remaining=Math.max(0,Math.min(capMillis,entry.expiresAt-Date.now()))
  await Promise.race([entry.settled,new Promise<void>(resolve=>setTimeout(resolve,remaining))])
  return true
}
/** Test isolation: drop every pending entry. */
export function clearSessionRedemptions():void{
  for(const [sessionID,entry] of pendingRedemptions){pendingRedemptions.delete(sessionID);entry.settle()}
}

/** Draft-first project-only registration: retains the project's enrollment custody without
 * any session. The canonical directory comes from the service, so the caller never names
 * where the project actually lands; re-initialization is idempotent service-side. */
export async function projectInitPlanner(root:string,serveDirectory:string,input:unknown):Promise<PlannerProjectInitResult>{
  const call=plannerProjectInput(input)
  const channel=await serviceChannel(root,serveDirectory)
  const response=await servicePost(channel,"/internal/project-init/v1",{formatVersion:1,directory:call.directory})
  if(response.status!==200)throw projectServiceMessage(response.status,response.text)
  let value:Record<string,any>
  try{value=closedObject(JSON.parse(response.text),["formatVersion","kind","projectId","directory"])}
  catch{throw refused("некорректный ответ сервиса")}
  if(value.formatVersion!==1||value.kind!=="project-registered"||typeof value.projectId!=="string"||
    typeof value.directory!=="string"||!path.isAbsolute(value.directory))
    throw refused("некорректный ответ сервиса")
  return {kind:"project-registered",projectId:value.projectId,directory:value.directory}
}

/** Effect-context registration of the planner-registration RPC for one serve. Worker hosts
 * (WRITHELM_WORKER_ROOT) never expose it; a missing or relative WRITHELM_PRIMARY_ROOT also
 * leaves it absent — the interface surfaces then honestly report an unavailable RPC. A
 * registration failure degrades to an absent RPC, never to a failed plugin load. */
export function registerPlannerRegistrationRpc(ctx:Plugin.Context):Effect.Effect<unknown,never,Scope.Scope>{
  const root=process.env.WRITHELM_PRIMARY_ROOT
  if(root===undefined||!path.isAbsolute(root)||process.env.WRITHELM_WORKER_ROOT!==undefined)return Effect.void
  const attempt=<T>(work:()=>Promise<T>)=>Effect.tryPromise({
    try:work,
    catch:(error:unknown)=>error instanceof PlannerRegistrationRefusal?error:refused("сервис Writhelm недоступен")
  }).pipe(Effect.orDie)
  return ctx.rpc.register(PlannerRegistration,{
    register:(input:unknown)=>attempt(()=>registerPlannerSession(root,ctx.location.directory,input)),
    projectStatus:(input:unknown)=>attempt(()=>projectStatusPlanner(root,ctx.location.directory,input)),
    projectInit:(input:unknown)=>attempt(()=>projectInitPlanner(root,ctx.location.directory,input)),
    // Task E3 redemption hop. A session that already carries a binding answers from that
    // binding without any service round trip: the redeem endpoint is idempotent, so a
    // redelivered session.created (a durable stream a restarted main boundary re-reads)
    // must not turn into a reload of redemptions. The pending entry settles whatever the
    // outcome, exactly once per session.
    redeem:(input:unknown)=>attempt(async()=>{
      const call=plannerRegistrationInput(input)
      try{
        markSessionRedemptionStarted(call.session.id)
        try{
          const existing=await registeredSessionBinding(root,call.session.id)
          if(existing!==undefined)
            return {kind:"planner-registered" as const,sessionID:existing.sessionId,
              projectId:existing.projectId,directory:existing.directory}
        }catch{/* an unreadable binding custody falls through to the authoritative service call */}
        return await redeemPlannerSession(root,ctx.location.directory,input)
      }finally{settleSessionRedemption(call.session.id)}
    }),
  }).pipe(Effect.catch(()=>Effect.void))
}
