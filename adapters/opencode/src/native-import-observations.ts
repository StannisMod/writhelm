// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from "node:crypto"
import {isLosslessNumber} from "lossless-json"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {contextJSON} from "./native-context-codec.js"
import {exactJSON} from "./strict-json.js"
import {closedObject,nativeUnavailable,uuidPattern} from "./native-runtime-client.js"

const hash=(raw:string)=>createHash("sha256").update(raw).digest("hex")
const digest=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v)
/** Existing protected custody, not a new key store, model tool or evidence producer.
 * Only a trusted service-side observer may retain observations here. Storing a statement does not
 * establish root qualification, exclusive writers, a completed cleanup or a clean Git checkpoint. */
export class NativeImportObservations {
  private readonly scope:Readonly<{projectId:string;controllerId:string;sessionID:string}>
  constructor(private readonly custody:LinuxNativeCustody,
    scope:Readonly<{projectId:string;controllerId:string;sessionID:string}>){
    if(!uuidPattern.test(scope.projectId)||!uuidPattern.test(scope.controllerId)||!scope.sessionID.startsWith("ses"))nativeUnavailable()
    this.scope=Object.freeze({...scope})
  }
  private check(locatorId:string,raw:string){
    if(!uuidPattern.test(locatorId))nativeUnavailable()
    const envelope=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","locatorId","digest","payload"])
    if(!isLosslessNumber(envelope.formatVersion)||envelope.formatVersion.value!=="1"||
      envelope.locatorId!==locatorId||!digest(envelope.digest)||contextJSON(envelope)!==raw)nativeUnavailable()
    const payload=closedObject(envelope.payload,["context","observation"])
    if(hash(contextJSON(payload))!==envelope.digest)nativeUnavailable()
    const context=closedObject(payload.context,["storeId","head","projectId","importId","owner","rootBinding",
      "basisVersion","requestKey","operation","fingerprint"])
    const owner=closedObject(context.owner,["controllerId","sessionId","generation"])
    if(context.projectId!==this.scope.projectId||owner.controllerId!==this.scope.controllerId||
      owner.sessionId!==this.scope.sessionID||!uuidPattern.test(context.storeId)||!uuidPattern.test(context.importId)||
      !uuidPattern.test(context.requestKey)||!digest(context.rootBinding)||!digest(context.fingerprint)||
      typeof context.operation!=="string"||!context.operation.length||context.operation.length>128||
      typeof owner.generation!=="string"||!/^(0|[1-9][0-9]{0,18})$/.test(owner.generation)||
      BigInt(owner.generation)>9223372036854775807n)nativeUnavailable()
    if(context.basisVersion!==null&&(typeof context.basisVersion!=="string"||
      !/^(0|[1-9][0-9]{0,18})$/.test(context.basisVersion)||BigInt(context.basisVersion)>9223372036854775807n))nativeUnavailable()
    const head=closedObject(context.head,["algorithm","hex"])
    if(!["sha1","sha256"].includes(head.algorithm)||typeof head.hex!=="string"||
      !(head.algorithm==="sha1"?/^[0-9a-f]{40}$/:/^[0-9a-f]{64}$/).test(head.hex))nativeUnavailable()
    closedObject(payload.observation,["profile","rootIdentity","rootReceipt","sources","effects","fence","git"])
  }
  async retain(locatorId:string,raw:string):Promise<void>{
    this.check(locatorId,raw)
    await this.custody.retain("import-observation",locatorId,raw)
    if(await this.proof(locatorId)!==raw)nativeUnavailable()
  }
  /** Immutable original only: no native session lookup, service callback, source read or effect. */
  async proof(locatorId:string):Promise<string|null>{
    if(!uuidPattern.test(locatorId))nativeUnavailable()
    const original=await this.custody.read("import-observation",locatorId)
    if(original===undefined)return null
    this.check(locatorId,original)
    return original
  }
  private checkPlan(key:string,raw:string){
    if(!/^(token:[0-9a-f]{64}|intent:[0-9a-f-]{36})$/.test(key)||Buffer.byteLength(raw)>2*1024*1024)nativeUnavailable()
    const p=exactJSON(raw,nativeUnavailable)
    if(contextJSON(p)!==raw)nativeUnavailable()
    const base64=(s:unknown)=>typeof s==="string"&&s.length<=1900000&&Buffer.from(s,"base64").toString("base64")===s
    if(key.startsWith("token:")){
      closedObject(p,["token","fenceBase64"])
      if(!uuidPattern.test(p.token)||!base64(p.fenceBase64))nativeUnavailable()
    }else{
      if(!uuidPattern.test(key.slice(7)))nativeUnavailable()
      closedObject(p,["projectId","importId","sourceId","tokenKey","device","inode","requestBase64"])
      if(p.projectId!==this.scope.projectId||!uuidPattern.test(p.importId)||!uuidPattern.test(p.sourceId)||
        typeof p.tokenKey!=="string"||!/^token:[0-9a-f]{64}$/.test(p.tokenKey)||
        ![p.device,p.inode].every(v=>typeof v==="string"&&/^-?(0|[1-9][0-9]{0,18})$/.test(v))||
        !base64(p.requestBase64))nativeUnavailable()
    }
  }
  /** Recovery metadata only. Retaining a plan never dispatches it or authorizes
   * physical effects; execute still calls current H1 admission independently. */
  async retainCleanupPlan(key:string,raw:string):Promise<void>{
    this.checkPlan(key,raw)
    await this.custody.retain("import-cleanup-plan",key,raw)
  }
  async cleanupPlanOriginal(key:string):Promise<string|null>{
    if(!/^(token:[0-9a-f]{64}|intent:[0-9a-f-]{36})$/.test(key))nativeUnavailable()
    const raw=await this.custody.read("import-cleanup-plan",key)
    if(raw===undefined)return null
    this.checkPlan(key,raw);return raw
  }
}
