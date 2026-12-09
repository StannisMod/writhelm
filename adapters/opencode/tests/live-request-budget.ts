// SPDX-License-Identifier: AGPL-3.0-only
// Bounded acceptance tooling only. Never enabled by ordinary plugin installation.
import {randomUUID} from "node:crypto"
import {contextJSON} from "../src/native-context-codec.js"
import {exactJSON} from "../src/strict-json.js"
import type {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import type {Plugin} from "@opencode/plugin"

/** Claims precede native provider effects; failed/abandoned attempts consume capacity.
 * Shared protected slots, not a process-local counter, cover overlapping locations/restarts.
 * A retained allowance is never reset, refunded or widened by this helper. No secrets/payloads. */
export class LiveRequestBudget {
  constructor(private readonly store:Pick<LinuxNativeCustody,"read"|"retain">,
    private readonly policy:Readonly<{allowanceId:string;limit:number;providerID:string;modelID:string;variant?:string}>){
    if(!/^[A-Za-z0-9_-]{1,100}$/.test(policy.allowanceId)||!Number.isInteger(policy.limit)||
      policy.limit<1||policy.limit>20||!policy.providerID||!policy.modelID||
      (policy.variant!==undefined&&(!policy.variant||typeof policy.variant!=="string")))throw Error("invalid live allowance")
  }
  async claim(input:{sessionID:string;model:{providerID:string;id:string;variant?:string};kind:string},transport:"http"|"websocket"){
    if(input.model.providerID!==this.policy.providerID||input.model.id!==this.policy.modelID||
      (this.policy.variant!==undefined&&input.model.variant!==this.policy.variant)||
      !/^ses_[A-Za-z0-9_-]{1,240}$/.test(input.sessionID)||
      !["primary","compaction","title","generate"].includes(input.kind))throw Error("live allowance scope mismatch")
    const policy=contextJSON(this.policy)
    await this.store.retain("live-budget-policy","current",policy)
    if(await this.store.read("live-budget-policy","current")!==policy)throw Error("live allowance changed")
    const attemptId=randomUUID()
    for(let slot=1;slot<=this.policy.limit;slot++){
      const key=String(slot)
      const valid=(raw:string)=>{
        const record=exactJSON(raw,()=>{throw Error("corrupt live allowance")})
        if(record.policy!==policy||record.slot?.value!==key||typeof record.attemptId!=="string"||
          !/^[a-f0-9-]{36}$/.test(record.attemptId)||typeof record.sessionID!=="string"||
          !["http","websocket"].includes(record.transport)||
          !["primary","compaction","title","generate"].includes(record.kind)||
          Object.keys(record).sort().join(",")!=="attemptId,kind,policy,sessionID,slot,transport")
          throw Error("corrupt live allowance")
      }
      const old=await this.store.read("live-budget-slot",key)
      if(old!==undefined){valid(old);continue}
      const raw=contextJSON({policy,slot,attemptId,sessionID:input.sessionID,kind:input.kind,transport})
      try{
        await this.store.retain("live-budget-slot",key,raw)
      }catch(error){
        const observed=await this.store.read("live-budget-slot",key)
        if(observed===undefined)throw error // No permission from an uncertain filesystem outcome.
        valid(observed)
        if(observed!==raw)continue // A known concurrent claim won this slot.
      }
      if(await this.store.read("live-budget-slot",key)!==raw)throw Error("live allowance claim held")
      return slot
    }
    throw Error("live model request allowance exhausted")
  }
}

/** Both actual transport boundaries, including auxiliary flows and transport fallbacks/retries.
 * Every outbound WS frame consumes a slot conservatively; no body/header is inspected or retained.
 * The caller must qualify thrown-hook refusal on the pinned native host before enabling a live run. */
export async function registerLiveRequestBudget(ctx:Plugin.Context,budget:LiveRequestBudget,
  authorize:(sessionID:string)=>Promise<void>){
  const http=await ctx.session.hook("http.request",async event=>{
    await authorize(event.sessionID);await budget.claim(event,"http")
  })
  try{
    const websocket=await ctx.session.hook("experimental.ws.send",async event=>{
      await authorize(event.sessionID);await budget.claim(event,"websocket")
    })
    return {dispose:async()=>{await websocket.dispose();await http.dispose()}}
  }catch(error){await http.dispose();throw error}
}
