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
  register:{input,output},
  projectStatus:{input:projectInput,output:projectStatusOutput},
  projectInit:{input:projectInput,output:projectInitOutput},
  redeem:{input,output},
  health:{input:healthInput,output:healthOutput},
},events:{}})
