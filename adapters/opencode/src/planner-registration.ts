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
export const PlannerRegistration=Rpc.define({id:"writhelm-planner-registration",methods:{
  register:{input,output},
},events:{}})
