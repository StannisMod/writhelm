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
const ownerOrderViewOutput={type:"object",additionalProperties:false,required:["ok","code","pageJSON"],
  properties:{ok:{type:"boolean"},code:{type:"string",maxLength:96},pageJSON:{type:"string"}}} as const
/** Native owner-order TUI selection surface. The server derives project/store/controller/token from
 * the authenticated session binding; exact identifier regexes are enforced by handlers. */
export const OwnerOrderRpc=Rpc.define({id:"writhelm-owner-order-ui",methods:{
  view:{input:ownerOrderSessionInput,output:ownerOrderViewOutput},
  select:{input:ownerOrderSelectInput,output:ownerOrderSelectOutput},
  wake:{input:ownerOrderSessionInput,output:ownerOrderSelectOutput},
},events:{}})
