// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from "node:crypto"
import {contextJSON} from "./native-context-codec.js"
import {exactJSON} from "./strict-json.js"
import {nativeUnavailable,uuidPattern} from "./native-runtime-client.js"
import type {LinuxNativeCustody} from "./native-runtime-custody.js"
import {exactLink} from "./link.js"

export type IncidentScope=Readonly<{storeId:string;projectId:string;controllerId:string;sessionID:string}>
export const incidentStages=["approval-poll","approval-render","approval-ack","review-operation","owner-order"] as const
export type IncidentStage=typeof incidentStages[number]
const hash=(v:string)=>createHash("sha256").update(v).digest("hex")
/** Protected operational records, not owner decisions, source text or model instructions.
 * Stable scope/stage/code identity deduplicates repeated polling and survives process restart. */
export class PlannerIncidents {
  constructor(private readonly store:Pick<LinuxNativeCustody,"read"|"retain"|"scan">){}
  private validate(scope:IncidentScope){
    if(Object.keys(scope).sort().join(",")!=="controllerId,projectId,sessionID,storeId"||
      [scope.storeId,scope.projectId,scope.controllerId].some(v=>typeof v!=="string"||!uuidPattern.test(v))||
      !/^ses_[A-Za-z0-9_-]{1,240}$/.test(scope.sessionID))nativeUnavailable()
  }
  async retain(scope:IncidentScope,stage:IncidentStage,code:string,subject=""){
    this.validate(scope)
    if(!incidentStages.includes(stage)||!/^[A-Z_]{1,64}$/.test(code))nativeUnavailable()
    if(subject&&!exactLink(subject))nativeUnavailable()
    const raw=contextJSON({formatVersion:1,scope,stage,code,subject}),id=hash(raw)
    await this.store.retain("planner-incident",id,raw)
    return id
  }
  async pending(scope:IncidentScope){
    this.validate(scope)
    const result:{id:string;stage:IncidentStage;code:string;subject:string}[]=[]
    for(const entry of await this.store.scan("planner-incident")){
      const value=exactJSON(entry.raw,nativeUnavailable)
      this.validate(value.scope)
      if(value.formatVersion?.value!=="1"||!incidentStages.includes(value.stage)||
        !/^[A-Z_]{1,64}$/.test(value.code)||
        typeof value.subject!=="string"||(value.subject&&!exactLink(value.subject))||
        Object.keys(value).sort().join(",")!=="code,formatVersion,scope,stage,subject")nativeUnavailable()
      const raw=contextJSON({formatVersion:1,scope:value.scope,stage:value.stage,code:value.code,subject:value.subject}),id=hash(raw)
      if(raw!==entry.raw||hash(id)!==entry.keyDigest)nativeUnavailable()
      if(contextJSON(value.scope)!==contextJSON(scope))continue
      const ack=await this.store.read("planner-incident-delivered",id)
      if(ack!==undefined&&ack!==raw)nativeUnavailable()
      if(ack===undefined)result.push({id,stage:value.stage,code:value.code,subject:value.subject})
    }
    if(result.length>64)nativeUnavailable()
    return result.sort((a,b)=>a.id.localeCompare(b.id))
  }
  async acknowledge(scope:IncidentScope,ids:readonly string[]){
    const pending=await this.pending(scope)
    for(const id of ids){
      if(!pending.some(p=>p.id===id))nativeUnavailable()
      const raw=await this.store.read("planner-incident",id)
      if(raw===undefined)nativeUnavailable()
      await this.store.retain("planner-incident-delivered",id,raw)
    }
  }
}
