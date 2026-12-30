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
import { PlannerRegistration, type RefusalCode } from "./planner-registration.js"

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

/** E-g-2 service health (owner directive 2026-12-17: one clear status while the service is
 * down, no per-call retries, automatic recovery). One health-state per service origin: while
 * unhealthy, every registration-family RPC fails fast with the single unified status — no
 * 15s hang per call — and one shared probe cycle re-checks the origin with a bounded backoff
 * (5s doubling to 30s); any completed exchange or successful probe heals automatically. The
 * cause class (connection-refused / timeout / http-500 / bad-status) is logged on transition
 * only, with a failure counter — never a stack per event. The state is exposed to the
 * interface surfaces through the health RPC row for the E-g-6 lifecycle section. The cycle's
 * timings accept explicit positive overrides so gates can measure it in bounded time. */
export type ServiceHealthCause="connection-refused"|"timeout"|"http-500"|"bad-status"
export interface ServiceHealthSnapshot{
  readonly kind:"service-health";readonly state:"healthy"|"unhealthy"|"unknown";readonly causeClass?:string}
const positiveIntOr=(value:string|undefined,fallback:number)=>{
  const parsed=Number.parseInt(value??"",10)
  return Number.isFinite(parsed)&&parsed>0?parsed:fallback
}
interface ServiceHealthTimings{readonly startMillis:number;readonly maxMillis:number;readonly timeoutMillis:number}
let cachedTimings:ServiceHealthTimings|undefined
const healthTimings=():ServiceHealthTimings=>cachedTimings??={
  startMillis:positiveIntOr(process.env.WRITHELM_SERVICE_PROBE_START_MS,5000),
  maxMillis:positiveIntOr(process.env.WRITHELM_SERVICE_PROBE_MAX_MS,30000),
  timeoutMillis:positiveIntOr(process.env.WRITHELM_SERVICE_PROBE_TIMEOUT_MS,2000)}
interface ServiceHealthState{unhealthy:boolean;causeClass?:ServiceHealthCause;since:number;failures:number;
  probeDelay:number;probeTimer:NodeJS.Timeout|undefined}
const serviceHealthStates=new Map<string,ServiceHealthState>()
const serviceHealthOf=(origin:string):ServiceHealthState=>{
  let state=serviceHealthStates.get(origin)
  if(state===undefined){
    state={unhealthy:false,since:0,failures:0,probeDelay:healthTimings().startMillis,probeTimer:undefined}
    serviceHealthStates.set(origin,state)
  }
  return state
}
const ensureProbeCycle=(channel:{serviceOrigin:string;enrollmentProof:string})=>{
  const state=serviceHealthOf(channel.serviceOrigin)
  if(state.probeTimer!==undefined)return
  state.probeTimer=setTimeout(()=>{void stepServiceProbe(channel)},state.probeDelay)
  state.probeTimer.unref?.()
  state.probeDelay=Math.min(state.probeDelay*2,healthTimings().maxMillis)
}
const stepServiceProbe=async(channel:{serviceOrigin:string;enrollmentProof:string})=>{
  const state=serviceHealthOf(channel.serviceOrigin)
  state.probeTimer=undefined
  const cause=await probeServiceHealth(channel)
  if(cause===undefined){markServiceRecovery(channel);return}
  markServiceFailure(channel,cause)
}
const markServiceFailure=(channel:{serviceOrigin:string;enrollmentProof:string},causeClass:ServiceHealthCause)=>{
  const state=serviceHealthOf(channel.serviceOrigin)
  const changed=!state.unhealthy||state.causeClass!==causeClass
  state.unhealthy=true;state.failures++
  if(changed){
    state.causeClass=causeClass;state.since=Date.now()
    // The serve log: class and counter on transition only, never a stack per event, and no
    // credential material — the origin is the loopback the bootstrap already names.
    console.warn("[writhelm] service health: unavailable ("+causeClass+", failures="+
      state.failures+", origin="+channel.serviceOrigin+")")
  }
  ensureProbeCycle(channel)
}
const markServiceRecovery=(channel:{serviceOrigin:string;enrollmentProof:string})=>{
  const state=serviceHealthStates.get(channel.serviceOrigin)
  if(state===undefined||!state.unhealthy)return
  state.unhealthy=false;state.causeClass=undefined;state.since=0;state.failures=0
  state.probeDelay=healthTimings().startMillis
  if(state.probeTimer!==undefined){clearTimeout(state.probeTimer);state.probeTimer=undefined}
  console.log("[writhelm] service health: recovered (origin="+channel.serviceOrigin+")")
}
/** While unhealthy, every registration-family call fails fast with the unified status — the
 * probe cycle, not a per-call retry, is what re-checks the origin. */
const requireServiceHealthy=(channel:{serviceOrigin:string;enrollmentProof:string})=>{
  const state=serviceHealthStates.get(channel.serviceOrigin)
  if(state!==undefined&&state.unhealthy){
    ensureProbeCycle(channel)
    throw refused("SERVICE_UNAVAILABLE","сервис Writhelm недоступен")
  }
}
/** One readiness probe on the service's own enrollment route — the same proof-gated check
 * the runtime itself uses (GET /internal/enrollment/v1). 200 answers alive; a 5xx is a sick
 * process; any other status is state drift; transport failures classify refused vs hung. */
export const probeServiceHealth=async(channel:{serviceOrigin:string;enrollmentProof:string},
  timeoutMillis:number=healthTimings().timeoutMillis):Promise<ServiceHealthCause|undefined>=>{
  const controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),timeoutMillis)
  try{
    const response=await fetch(`${channel.serviceOrigin}/internal/enrollment/v1`,{
      method:"GET",headers:{"X-Writhelm-Enrollment-Proof":channel.enrollmentProof},signal:controller.signal})
    if(response.status>=500)return "http-500"
    if(response.status!==200)return "bad-status"
    return undefined
  }catch(error){
    return (error as {name?:string})?.name==="AbortError"?"timeout":"connection-refused"
  }finally{clearTimeout(timer)}
}
/** The health RPC row's read: the deployment's settled state, honestly "unknown" when even
 * the trusted channel cannot be resolved; at most one immediate probe when nothing is known
 * yet, so the lifecycle section never shows a stale "unknown" a single probe could settle. */
export const serviceHealthSnapshot=async(root:string,serveDirectory:string):Promise<ServiceHealthSnapshot>=>{
  let channel:{serviceOrigin:string;enrollmentProof:string}
  try{channel=await serviceChannel(root,serveDirectory)}
  catch{return {kind:"service-health",state:"unknown",causeClass:"channel-unavailable"}}
  const state=serviceHealthStates.get(channel.serviceOrigin)
  if(state!==undefined&&state.unhealthy)
    return {kind:"service-health",state:"unhealthy",causeClass:state.causeClass}
  if(state!==undefined)return {kind:"service-health",state:"healthy"}
  const cause=await probeServiceHealth(channel)
  if(cause===undefined)return {kind:"service-health",state:"healthy"}
  markServiceFailure(channel,cause)
  return {kind:"service-health",state:"unhealthy",causeClass:cause}
}
/** Test isolation: drop every state and stop every cycle. */
export function resetServiceHealth():void{
  for(const state of serviceHealthStates.values())
    if(state.probeTimer!==undefined)clearTimeout(state.probeTimer)
  serviceHealthStates.clear()
  cachedTimings=undefined
}

/** Honest user-facing refusal; the message never carries credential material. The code is
 * the machine truth that crosses the host RPC boundary structurally (the declared REFUSED
 * error carries it in data); the message stays for humans and logs. */
class PlannerRegistrationRefusal extends Error {
  constructor(readonly code:RefusalCode,message:string){super(message)}
}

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

const refused=(code:RefusalCode,detail:string)=>new PlannerRegistrationRefusal(code,`Регистрация не выполнена: ${detail}`)

/** Bounded shape validation of the RPC input. The service re-validates everything
 * independently (loopback, session existence, primary mode, directory match) before any
 * binding is written; this is only the first honest refusal layer. */
export function plannerRegistrationInput(input:unknown):PlannerRegistrationCall {
  const invalid=()=>refused("INVALID_INPUT","некорректный запрос")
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
  const invalid=()=>refused("INVALID_INPUT","некорректный запрос")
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
  if(code==="SESSION_UNCONFIRMED")return refused("SESSION_UNCONFIRMED","сессия не подтверждена на вашем serve")
  if(code==="UNSUPPORTED")return refused("UNSUPPORTED","версия вашего serve не поддерживается")
  if(code==="INVALID_INPUT")return refused("INVALID_INPUT","сессия не подходит для регистрации планировщика")
  if(status===403||code==="FORBIDDEN")return refused("FORBIDDEN","канал регистрации отвергнут сервисом")
  return refused("SERVICE_UNAVAILABLE","сервис Writhelm недоступен")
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
  if(code==="INVALID_INPUT")return refused("INVALID_INPUT","каталог не подходит для регистрации проекта")
  if(code==="UNAVAILABLE")return refused("SERVICE_UNAVAILABLE","сервис Writhelm недоступен")
  if(status===403||code==="FORBIDDEN")return refused("FORBIDDEN","канал регистрации отвергнут сервисом")
  return refused("SERVICE_UNAVAILABLE","сервис Writhelm недоступен")
}

/** The trusted service channel of this deployment: the bootstrap custody under the primary
 * root, readable only from this serve's own directory context. The proof never leaves this
 * process except as the register-channel header. */
const serviceChannel=async(root:string,serveDirectory:string)=>{
  let workRoot:string
  try{workRoot=await fs.realpath(serveDirectory)}catch{throw refused("SERVICE_UNAVAILABLE","каталог serve недоступен")}
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[workRoot])
  let raw:string|undefined
  try{await bootstrap.initialize();raw=await bootstrap.read("automatic-bootstrap","current")}
  catch{throw refused("SERVICE_UNAVAILABLE","сервисный bootstrap недоступен")}
  if(raw===undefined)throw refused("SERVICE_UNAVAILABLE","сервисный bootstrap недоступен")
  let cfg:Record<string,any>
  try{
    cfg=closedObject(exactJSON(raw,()=>{throw refused("SERVICE_UNAVAILABLE","канал сервиса недоступен")}),bootstrapKeys)
    if(typeof cfg.serviceOrigin!=="string"||!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(cfg.serviceOrigin)||
      typeof cfg.enrollmentProof!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(cfg.enrollmentProof))
      throw refused("SERVICE_UNAVAILABLE","канал сервиса недоступен")
  }catch(error){if(error instanceof PlannerRegistrationRefusal)throw error;throw refused("SERVICE_UNAVAILABLE","канал сервиса недоступен")}
  return {serviceOrigin:cfg.serviceOrigin as string,enrollmentProof:cfg.enrollmentProof as string}
}

/** P1 (H1-PLANNER-REGISTRATION-001, owner approval 2026-12-20): a control-plane-only
 * installation (A5, owner design decision 7) states itself through the bootstrap's
 * never-existing native registration file — the same marker automaticSatelliteServe reads
 * on every serve. No serve of such an installation can ever host the governed admission
 * RPC, so a surface that requires it must settle honestly instead of retrying an RPC that
 * cannot appear. Conservative by construction: only a valid bootstrap whose named
 * registration file is exactly ENOENT answers true; a missing or unreadable bootstrap, a
 * malformed channel or any other read error answers false, and the caller keeps its
 * today's bounded-retry behavior. */
export async function controlPlaneOnlyInstallation(root:string,serveDirectory:string):Promise<boolean>{
  let workRoot:string
  try{workRoot=await fs.realpath(serveDirectory)}catch{return false}
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[workRoot])
  let raw:string|undefined
  try{await bootstrap.initialize();raw=await bootstrap.read("automatic-bootstrap","current")}
  catch{return false}
  if(raw===undefined)return false
  let cfg:Record<string,any>
  try{cfg=closedObject(exactJSON(raw,()=>{throw new Error("bootstrap integrity")}),bootstrapKeys)}
  catch{return false}
  const registration=cfg.nativeRegistrationFile
  if(typeof registration!=="string"||!path.isAbsolute(registration)||typeof cfg.nativeOrigin!=="string")return false
  try{await fs.readFile(registration,"utf8");return false}
  catch(error){return (error as NodeJS.ErrnoException)?.code==="ENOENT"}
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
    if(text.length>65536)throw refused("SERVICE_UNAVAILABLE","сервис Writhelm недоступен")
    // E-g-2: a completed exchange — even a business refusal — proves the process answers, so
    // the state heals; only a 5xx marks the service itself sick for the fail-fast gate.
    if(response.status>=500)markServiceFailure(channel,"http-500")
    else markServiceRecovery(channel)
    return {status:response.status,text}
  }catch(error){
    if(error instanceof PlannerRegistrationRefusal)throw error
    markServiceFailure(channel,(error as {name?:string})?.name==="AbortError"?"timeout":"connection-refused")
    throw refused("SERVICE_UNAVAILABLE","сервис Writhelm недоступен")
  }finally{clearTimeout(timer)}
}

/** One registration call: read the trusted bootstrap channel of this deployment, then POST
 * the caller's own serve credentials and session to the service's register endpoint. The
 * proof never leaves this process except as the register-channel header; the password goes
 * only to the service, never into errors or replies. */
export async function registerPlannerSession(root:string,serveDirectory:string,input:unknown):Promise<PlannerRegistrationResult>{
  const call=plannerRegistrationInput(input)
  const channel=await serviceChannel(root,serveDirectory)
  requireServiceHealthy(channel)
  const response=await servicePost(channel,"/internal/register/v1",
    {formatVersion:1,serve:call.serve,session:call.session})
  if(response.status!==200)throw serviceMessage(response.status,response.text)
  let reply:Record<string,any>
  // The service replies in its closed JSON convention: formatVersion plus the registration
  // fields. Accepting exactly that shape (and nothing else) keeps the parse honest against
  // both malformed bodies and reply-shape drift.
  try{reply=closedObject(JSON.parse(response.text),["formatVersion","kind","sessionID","projectId","directory"])}
  catch{throw refused("BAD_REPLY","некорректный ответ сервиса")}
  if(reply.formatVersion!==1||reply.kind!=="planner-registered"||
    reply.sessionID!==call.session.id||
    typeof reply.projectId!=="string"||typeof reply.directory!=="string"||reply.directory!==call.session.directory)
    throw refused("BAD_REPLY","некорректный ответ сервиса")
  return {kind:"planner-registered",sessionID:reply.sessionID,projectId:reply.projectId,directory:reply.directory}
}

/** Read-only draft-first project status: the canonical directory exactly as registration
 * would resolve it (an empty subdirectory of a repository resolves to the repository root)
 * and whether that project is already retained. The interface surfaces use this to keep the
 * registration offer honest; nothing is retained and no session is involved. */
export async function projectStatusPlanner(root:string,serveDirectory:string,input:unknown):Promise<PlannerProjectStatusResult>{
  const call=plannerProjectInput(input)
  const channel=await serviceChannel(root,serveDirectory)
  requireServiceHealthy(channel)
  const response=await servicePost(channel,"/internal/project-status/v1",{formatVersion:1,directory:call.directory})
  if(response.status!==200)throw projectServiceMessage(response.status,response.text)
  let value:Record<string,any>
  try{value=closedObject(JSON.parse(response.text),["formatVersion","kind","registered","directory","projectId"])}
  catch{throw refused("BAD_REPLY","некорректный ответ сервиса")}
  if(value.formatVersion!==1||value.kind!=="project-status"||typeof value.registered!=="boolean"||
    typeof value.directory!=="string"||!path.isAbsolute(value.directory)||
    (value.registered?typeof value.projectId!=="string":value.projectId!==null))
    throw refused("BAD_REPLY","некорректный ответ сервиса")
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
  if(code==="PROJECT_UNREGISTERED")return refused("PROJECT_UNREGISTERED","проект не зарегистрирован")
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
  requireServiceHealthy(channel)
  const response=await servicePost(channel,"/internal/redeem/v1",
    {formatVersion:1,serve:call.serve,session:call.session})
  if(response.status!==200)throw redeemServiceMessage(response.status,response.text)
  let reply:Record<string,any>
  try{reply=closedObject(JSON.parse(response.text),["formatVersion","kind","sessionID","projectId","directory"])}
  catch{throw refused("BAD_REPLY","некорректный ответ сервиса")}
  if(reply.formatVersion!==1||reply.kind!=="planner-registered"||
    reply.sessionID!==call.session.id||
    typeof reply.projectId!=="string"||typeof reply.directory!=="string"||reply.directory!==call.session.directory)
    throw refused("BAD_REPLY","некорректный ответ сервиса")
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
/** Settle the pending redemption — the redeem question ended in a binding or a permanent
 * refusal — and remove the entry: later messages of the session never wait again. A
 * race-coded refusal (SESSION_UNCONFIRMED) does NOT settle it: the main boundary's own race
 * window is still retrying exactly that code, so the entry lives to its own cap (aligned
 * with that window) or to the attempt that finally resolves the question. */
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
  const callerDeadline=Date.now()+capMillis
  for(;;){
    const remaining=Math.max(0,Math.min(entry.expiresAt,callerDeadline)-Date.now())
    // Self-correcting wait (H1-TIMING-FLAKE-ROOT-CAUSE-001, measured 2026-12-30): the budget is
    // wall-clock ms while Node timer buckets use loop time with ceil and same-duration list
    // reuse, so a scheduled sleep can be delivered EARLY (a plain +1ms pad closed the rounding
    // case in isolation but still flipped once at trial 369 of 500 in the full canonical gate;
    // evidence in .private/flake-root-cause-2026-12-30). Instead of trusting the sleep, the
    // loop only returns once the entry actually settled, was reaped, or the caller's own cap
    // arrived; an early-delivered sleep simply re-waits the true remaining budget. The +1ms
    // pad keeps the common case a single iteration.
    const winner=await Promise.race([entry.settled.then(()=>0),new Promise<number>(resolve=>setTimeout(()=>resolve(1),remaining+1))])
    if(winner===0||pendingRedemptions.get(sessionID)!==entry)return true
    if(Date.now()>=callerDeadline)return true
  }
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
  requireServiceHealthy(channel)
  const response=await servicePost(channel,"/internal/project-init/v1",{formatVersion:1,directory:call.directory})
  if(response.status!==200)throw projectServiceMessage(response.status,response.text)
  let value:Record<string,any>
  try{value=closedObject(JSON.parse(response.text),["formatVersion","kind","projectId","directory"])}
  catch{throw refused("BAD_REPLY","некорректный ответ сервиса")}
  if(value.formatVersion!==1||value.kind!=="project-registered"||typeof value.projectId!=="string"||
    typeof value.directory!=="string"||!path.isAbsolute(value.directory))
    throw refused("BAD_REPLY","некорректный ответ сервиса")
  return {kind:"project-registered",projectId:value.projectId,directory:value.directory}
}

/** Effect-context registration of the planner-registration RPC for one serve. Worker hosts
 * (WRITHELM_WORKER_ROOT) never expose it; a missing or relative WRITHELM_PRIMARY_ROOT also
 * leaves it absent — the interface surfaces then honestly report an unavailable RPC. A
 * registration failure degrades to an absent RPC, never to a failed plugin load. */
export function registerPlannerRegistrationRpc(ctx:Plugin.Context):Effect.Effect<unknown,never,Scope.Scope>{
  const root=process.env.WRITHELM_PRIMARY_ROOT
  if(root===undefined||!path.isAbsolute(root)||process.env.WRITHELM_WORKER_ROOT!==undefined)return Effect.void
  // E-g-7a structural refusals (measured live 2026-12-19): a thrown refusal never crosses
  // the host's RPC boundary intact — the 2.4.2 host answers it as an opaque
  // {type:"rpc.internal",message:"RPC call failed"}, so the caller-side race window and the
  // status classification were matching text that could never arrive. The declared REFUSED
  // error is the sanctioned channel (verified end-to-end on the stand's own 2.4.2 serve):
  // the handler fails its effect with context.error("REFUSED", message, {code,message}) and
  // every caller branches on the machine code, never on the message.
  type RefusalErrorFactory=(type:"REFUSED",message:string,data:{code:RefusalCode;message:string})=>unknown
  const attempt=<T>(work:()=>Promise<T>,error:RefusalErrorFactory)=>Effect.tryPromise({
    try:work,
    catch:(failure:unknown)=>failure instanceof PlannerRegistrationRefusal?failure:refused("SERVICE_UNAVAILABLE","сервис Writhelm недоступен")
  }).pipe(Effect.mapError(refusal=>error("REFUSED",refusal.message,{code:refusal.code,message:refusal.message}) as never))
  // Health declares no errors: its business states (healthy/unhealthy/unknown) are data, and
  // an unexpected crash stays the host's honest internal-error path.
  const attemptOpaque=<T>(work:()=>Promise<T>)=>Effect.tryPromise({
    try:work,
    catch:(error:unknown)=>error instanceof PlannerRegistrationRefusal?error:refused("SERVICE_UNAVAILABLE","сервис Writhelm недоступен")
  }).pipe(Effect.orDie)
  return ctx.rpc.register(PlannerRegistration,{
    register:(input:unknown,context:{error:RefusalErrorFactory})=>attempt(()=>registerPlannerSession(root,ctx.location.directory,input),context.error),
    projectStatus:(input:unknown,context:{error:RefusalErrorFactory})=>attempt(()=>projectStatusPlanner(root,ctx.location.directory,input),context.error),
    projectInit:(input:unknown,context:{error:RefusalErrorFactory})=>attempt(()=>projectInitPlanner(root,ctx.location.directory,input),context.error),
    // Task E3 redemption hop. A session that already carries a binding answers from that
    // binding without any service round trip: the redeem endpoint is idempotent, so a
    // redelivered session.created (a durable stream a restarted main boundary re-reads)
    // must not turn into a reload of redemptions. E-g-7b (owner directive 2026-12-20,
    // measured live: the first message of a planner chat assembled ordinary ~150ms after
    // the FIRST redeem refusal): the pending entry settles only on the binding, on a
    // permanent refusal, or at its own cap. A race-coded refusal is one the main
    // boundary's window is still retrying — settling on every RPC completion released the
    // first message before the retry that would have bound it.
    redeem:(input:unknown,context:{error:RefusalErrorFactory})=>attempt(async()=>{
      const call=plannerRegistrationInput(input)
      markSessionRedemptionStarted(call.session.id)
      try{
        const existing=await registeredSessionBinding(root,call.session.id)
        if(existing!==undefined){
          settleSessionRedemption(call.session.id)
          return {kind:"planner-registered" as const,sessionID:existing.sessionId,
            projectId:existing.projectId,directory:existing.directory}
        }
      }catch{/* an unreadable binding custody falls through to the authoritative service call */}
      try{
        const result=await redeemPlannerSession(root,ctx.location.directory,input)
        settleSessionRedemption(call.session.id)
        return result
      }catch(error){
        if(!(error instanceof PlannerRegistrationRefusal&&error.code==="SESSION_UNCONFIRMED"))
          settleSessionRedemption(call.session.id)
        throw error
      }
    },context.error),
    // E-g-2: the health row the interface surfaces (the E-g-6 lifecycle section) read. One
    // read resolves this deployment's channel and answers its settled state; at most one
    // probe runs when nothing is known yet. No credential, serve or session crosses.
    health:()=>attemptOpaque(()=>serviceHealthSnapshot(root,ctx.location.directory)),
  }).pipe(Effect.catch(()=>Effect.void))
}
