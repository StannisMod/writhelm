// SPDX-License-Identifier: AGPL-3.0-only
import { Rpc } from "@opencode/plugin/rpc"

/** Human-interface planner registration on the user's own serve (H1-PLANNER-REGISTRATION-001,
 * design approved by the owner 2026-12-14). Called only from interface paths (the palette/slash
 * command, the new-chat offer, the TUI launch): no writhelm_* tool can invoke it, so no session,
 * worker or subagent can register itself or another chat as the planner. The caller names the
 * serve it lives on (the app main process supplies its own serve's endpoint and password) and
 * the primary session it wants registered; the service control plane independently re-reads
 * that serve with the supplied credentials — the session must exist, its agent must be primary
 * and its directory must match — before any binding is written. A registration binds the chat
 * to the project's planner (per-project identity); several chats may share one planner. */
/** E-g-7a structural refusal contract (measured live 2026-12-19): a handler that throws a
 * refusal crosses the host's RPC boundary as an opaque system error — the desktop's own
 * 2.4.2 serve answered every thrown refusal as {type:"rpc.internal",message:"RPC call
 * failed"} with the text lost to the serve log only, so every text-matching retry or
 * classification on the caller side was dead code. The host's declared-error channel is
 * the sanctioned fix (verified end-to-end on the stand's own 2.4.2 CLI): the handler fails
 * its effect with context.error("REFUSED", message, {code,message}) and the caller's
 * rejection carries {type:"REFUSED",message,data:{code,message}} — machine-readable, no
 * text matching anywhere. The refusal codes are the service's own closed code vocabulary
 * plus the two transport-level classes this side can produce. */
export const refusalCodes=["SESSION_UNCONFIRMED","PROJECT_UNREGISTERED","FORBIDDEN","UNSUPPORTED","INVALID_INPUT","SERVICE_UNAVAILABLE","BAD_REPLY"] as const
export type RefusalCode=(typeof refusalCodes)[number]
const refusalError={type:"object",additionalProperties:false,required:["code","message"],properties:{
  code:{type:"string",enum:[...refusalCodes]},
  message:{type:"string",maxLength:256}}} as const
/** The structural read of a host RPC rejection, measured on the desktop 2.4.2 host: declared
 * refusals reject {type:"REFUSED",message,data:{code,message}}; system errors reject
 * {type:"rpc.unavailable"|"rpc.method_not_found"|"rpc.invalid_input"|"rpc.invalid_output"|
 * "rpc.internal",message}; anything else (a transport-level network failure) keeps its own
 * shape. Callers branch on the code and the system type — never on message text. */
export type RpcFailure=
  |{kind:"refused";code:RefusalCode;message:string}
  |{kind:"system";type:string;message:string}
  |{kind:"unknown";message:string}
export const rpcFailure=(error:unknown):RpcFailure=>{
  const shape:{type?:unknown;message?:unknown;data?:unknown}|null=
    typeof error==="object"&&error!==null?error as {type?:unknown;message?:unknown;data?:unknown}:null
  const message=(shape!==null&&typeof shape.message==="string"?shape.message:String(error??"")).slice(0,200)
  if(shape!==null&&typeof shape.type==="string"){
    if(shape.type==="REFUSED"){
      const data=typeof shape.data==="object"&&shape.data!==null?shape.data as {code?:unknown;message?:unknown}:undefined
      const code=refusalCodes.find(candidate=>data?.code===candidate)
      const dataMessage=typeof data?.message==="string"?data.message.slice(0,200):undefined
      return {kind:"refused",code:code??"BAD_REPLY",message:dataMessage??message}
    }
    return {kind:"system",type:shape.type,message}
  }
  return {kind:"unknown",message}
}
/** The host's own transport signal for "this RPC is not callable right now" — a serve that is
 * still registering the location's plugin, or a serve that went away. Structural, so a host
 * message wording change can never silently disable the bounded first-request retry. */
export const isRpcUnavailable=(error:unknown):boolean=>{
  const failure=rpcFailure(error)
  return failure.kind==="system"&&failure.type==="rpc.unavailable"
}
const input={type:"object",additionalProperties:false,required:["serve","session"],properties:{
  serve:{type:"object",additionalProperties:false,required:["url","password"],properties:{
    url:{type:"string",maxLength:256},password:{type:"string",maxLength:256}}},
  session:{type:"object",additionalProperties:false,required:["id","directory"],properties:{
    id:{type:"string",maxLength:132},directory:{type:"string",maxLength:4096}}}}} as const
const output={type:"object",additionalProperties:false,required:["kind","sessionID","projectId","directory"],properties:{
  kind:{type:"string",enum:["planner-registered"]},sessionID:{type:"string"},
  projectId:{type:"string"},directory:{type:"string"}}} as const
/** Draft-first project surfaces (Task E): the window's main boundary names only a directory —
 * never a serve URL, credential or session. projectStatus is the read-only canonical
 * resolution the registration offer needs; projectInit retains the project without any
 * session (the silent empty-project initialization and the explicit offer consent). redeem is
 * the Task E3 redemption hop: the main boundary, told a primary session started in an
 * interface-registered project, supplies this serve's credentials so the serve can bind that
 * session through the service's redeem endpoint — which never widens registration to an
 * unretained directory. The redemption is one per session; the caller is always the app's
 * main process reacting to a session it watched being created, never a session or worker. */
const projectInput={type:"object",additionalProperties:false,required:["directory"],properties:{
  directory:{type:"string",maxLength:4096}}} as const
const projectStatusOutput={type:"object",additionalProperties:false,required:["kind","registered","directory","projectId"],properties:{
  kind:{type:"string",enum:["project-status"]},registered:{type:"boolean"},
  directory:{type:"string"},projectId:{type:["string","null"]}}} as const
const projectInitOutput={type:"object",additionalProperties:false,required:["kind","projectId","directory"],properties:{
  kind:{type:"string",enum:["project-registered"]},projectId:{type:"string"},directory:{type:"string"}}} as const
/** E-g-2 service health (owner directive 2026-12-17): the serve-side health-state of this
 * deployment's service origin, read by the interface surfaces (the E-g-6 lifecycle section).
 * Read-only and side-effect-free apart from at most one probe when nothing is known yet —
 * the recovery cycle probes on its own. No credential, serve or session material crosses;
 * only the state and its cause class do. */
const healthInput={type:"object",additionalProperties:false,properties:{}} as const
const healthOutput={type:"object",additionalProperties:false,required:["kind","state"],properties:{
  kind:{type:"string",enum:["service-health"]},state:{type:"string",enum:["healthy","unhealthy","unknown"]},
  causeClass:{type:"string",enum:["connection-refused","timeout","http-500","bad-status","channel-unavailable"]}}} as const
export const PlannerRegistration=Rpc.define({id:"writhelm-planner-registration",methods:{
  register:{input,output,errors:{REFUSED:refusalError}},
  projectStatus:{input:projectInput,output:projectStatusOutput,errors:{REFUSED:refusalError}},
  projectInit:{input:projectInput,output:projectInitOutput,errors:{REFUSED:refusalError}},
  redeem:{input,output,errors:{REFUSED:refusalError}},
  health:{input:healthInput,output:healthOutput},
},events:{}})
