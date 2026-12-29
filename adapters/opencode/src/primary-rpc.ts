// SPDX-License-Identifier: AGPL-3.0-only
import { Rpc } from "@opencode/plugin/rpc"

/** Native-authenticated UI/server admission, not a model tool, credential issuer or worker-ready
 * assertion. The server derives ownership/current authority from the actual session binding. */
const input={type:"object",additionalProperties:false,required:["sessionID"],properties:{sessionID:{type:"string",maxLength:132}}} as const
const output={type:"object",additionalProperties:false,required:["kind","role","sessionID","projectId"],properties:{
  kind:{type:"string",enum:["governed-planning"]},role:{type:"string",enum:["controller"]},
  sessionID:{type:"string"},projectId:{type:"string"}}} as const
export const ClientAdmission=Rpc.define({id:"writhelm-client-admission",methods:{admitController:{
  // Native 2.2.5 disables JSON-Schema patterns. The handler applies the exact bounded ID regex.
  input,output,
}},events:{}})

const ownerOrderSessionInput={type:"object",additionalProperties:false,required:["sessionID"],
  properties:{sessionID:{type:"string",maxLength:160}}} as const
const ownerOrderSelectInput={type:"object",additionalProperties:false,
  required:["sessionID","proposalId","proposalDigest","expectedDecision"],properties:{
    sessionID:{type:"string",maxLength:160},proposalId:{type:"string",maxLength:64},
    proposalDigest:{type:"string",maxLength:64},expectedDecision:{type:"string",maxLength:64}}} as const
const ownerOrderSelectOutput={type:"object",additionalProperties:false,required:["ok","code"],
  properties:{ok:{type:"boolean"},code:{type:"string",maxLength:96}}} as const
const ownerOrderControlInput={type:"object",additionalProperties:false,
  required:["sessionID","expectedDecision"],properties:{
    sessionID:{type:"string",maxLength:160},expectedDecision:{type:"string",maxLength:64}}} as const
const ownerOrderTaskControlInput={type:"object",additionalProperties:false,
  required:["sessionID","expectedDecision","taskId","transition"],properties:{
    sessionID:{type:"string",maxLength:160},expectedDecision:{type:"string",maxLength:64},
    taskId:{type:"string",maxLength:64},transition:{type:"string",enum:["pause","resume","stop"],maxLength:8}}} as const
const ownerOrderViewOutput={type:"object",additionalProperties:false,required:["ok","code","pageJSON"],
  properties:{ok:{type:"boolean"},code:{type:"string",maxLength:96},pageJSON:{type:"string"}}} as const
const ownerOrderStatusOutput={type:"object",additionalProperties:false,required:["ok","code","statusJSON"],
  properties:{ok:{type:"boolean"},code:{type:"string",maxLength:96},statusJSON:{type:"string"}}} as const
/** Native owner-order TUI selection surface. The server derives project/store/controller/token from
 * the authenticated session binding; exact identifier regexes are enforced by handlers. */
export const OwnerOrderRpc=Rpc.define({id:"writhelm-owner-order-ui",methods:{
  view:{input:ownerOrderSessionInput,output:ownerOrderViewOutput},
  select:{input:ownerOrderSelectInput,output:ownerOrderSelectOutput},
  wake:{input:ownerOrderSessionInput,output:ownerOrderSelectOutput},
  /** P72 read-only implementation status for the currently selected order: per-task canonical
   * assignment states, worker identities, last event times and recovery-hold counts. D10
   * discipline — counts, identities and times only; never transcripts, tokens, paths or proofs. */
  status:{input:ownerOrderSessionInput,output:ownerOrderStatusOutput},
  /** P72 owner dispatch hold/release: stop starting NEW workers for this chat's selected order
   * (hold) or lift that hold and nudge the dispatch loop (release). Running workers are never
   * interrupted by this; the canonical assignment state machine is untouched. The window pins
   * the rendered decision digest; the serve re-validates binding and CAS before any write. */
  hold:{input:ownerOrderControlInput,output:ownerOrderSelectOutput},
  release:{input:ownerOrderControlInput,output:ownerOrderSelectOutput},
  /** P72 owner assignment control: ask the canonical state machine to pause/resume/stop the
   * assignment(s) of one selected task. The serve re-validates binding, CAS and the task's
   * membership in the current selection, then issues exactly one request_native_transition per
   * matching assignment; the service's own prior-state validation and confirmation machinery
   * stay the only authority — a refusal here changes nothing. */
  control:{input:ownerOrderTaskControlInput,output:ownerOrderSelectOutput},
},events:{}})
