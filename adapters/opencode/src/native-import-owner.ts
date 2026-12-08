// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from "node:crypto"
import {contextJSON} from "./native-context-codec.js"
import {exactJSON} from "./strict-json.js"
import {nativeUnavailable,uuidPattern} from "./native-runtime-client.js"
import type {LinuxNativeCustody} from "./native-runtime-custody.js"
export const importWarning="Import reconstructs canonical knowledge and then deletes only reconciled agent files or explicitly confirmed fragments. Original wording and protected originals are retained. Close competing editors and agents before cleanup. External same-user writers are not excluded by the OS: byte/identity checks detect conflicts but a residual race remains. Ordinary work in this project stays blocked until completion. Import does not initialize source Git."
const hash=(s:string)=>createHash("sha256").update(s).digest("hex")
const identity=(s:string)=>{const h=hash(s);return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`}
type Mode={role:string;importId:string|null;phase:string|null;version:string|null;generation:string|null}
type Scope={storeId:string;projectId:string;controllerId:string;sessionID:string}
/** Native-main owner surface only. Callers verify actual window/chat before entry.
 * No model tool receives this object, owner sender, consent or answer primitive. */
export class NativeImportOwner {
  constructor(private readonly scope:Scope,private readonly custody:Pick<LinuxNativeCustody,"retain"|"read">,
    private readonly mode:()=>Promise<Mode>,private readonly enrollment:()=>Promise<{rootBinding:string}>,
    private readonly send:(route:"commands"|"reads",raw:string)=>Promise<string>,
    private readonly native?:(operation:string,payload:Record<string,unknown>)=>Promise<any>,
    private readonly hostId?:string){}
  private key(purpose:string){return contextJSON([this.scope,purpose])}
  private warningDigest(){return hash(contextJSON({scope:this.scope,warning:importWarning}))}
  private async command(requestKey:string,operation:string,payload:unknown){
    const raw=contextJSON({formatVersion:3,projectId:this.scope.projectId,requestKey,operation,payload})
    await this.custody.retain("import-owner-command",this.key(requestKey),raw)
    const result=exactJSON(await this.send("commands",raw),nativeUnavailable)
    if(result.kind!=="settled"||result.outcome?.kind!=="success"||
      result.identity?.projectId!==this.scope.projectId||result.identity?.requestKey!==requestKey||
      result.identity?.operation!==operation)nativeUnavailable()
  }
  async view(){
    const mode=await this.mode()
    let state:unknown=null
    if(mode.importId){
      const read=exactJSON(await this.send("reads",contextJSON({formatVersion:1,projectId:this.scope.projectId,
        operation:"read_import",subject:{importId:mode.importId}})),nativeUnavailable)
      if(read.kind!=="read"||read.operation!=="read_import"||
        read.data?.projectId!==this.scope.projectId||read.data?.importId!==mode.importId)nativeUnavailable()
      state=read.data
    }
    return {mode,warning:importWarning,warningDigest:this.warningDigest(),
      startIntentId:identity(this.key("explicit-user-start")),state,
      targetBinding:{controllerId:this.scope.controllerId,sessionId:this.scope.sessionID,hostId:this.hostId??null}}
  }
  async start(intentId:string,warningDigest:string,editorsClosed:boolean){
    if(!uuidPattern.test(intentId)||warningDigest!==this.warningDigest()||editorsClosed!==true)nativeUnavailable()
    const key=this.key("start")
    let retained=await this.custody.read("import-owner-start",key)
    if(retained===undefined){
      const view=await this.view(),mode=view.mode
      if(mode.role!=="planner"&&mode.role!=="awaiting-consent")nativeUnavailable()
      const root=await this.enrollment()
      const reopen=(view.state as any)?.state?.declined!==undefined
      retained=contextJSON({intentId,importId:mode.importId??identity(this.key("initial-import")),
        rootBinding:root.rootBinding,warningDigest,open:mode.importId===null,reopen,
        version:mode.version??"0",generation:mode.generation??"0"})
      await this.custody.retain("import-owner-start",key,retained)
    }
    const original=exactJSON(retained,nativeUnavailable)
    if(original.intentId!==intentId||original.warningDigest!==warningDigest)nativeUnavailable()
    if(original.open)await this.command(identity(this.key("open:"+intentId)),"open_import",{importId:original.importId,
      controllerId:this.scope.controllerId,sessionId:this.scope.sessionID,sourceRootBinding:original.rootBinding})
    if(original.reopen){
      const requestKey=identity(this.key("reopen:"+intentId))
      await this.command(requestKey,"import_reopen_declined_import",{command:{formatVersion:1,projectId:this.scope.projectId,
        importId:original.importId,requestKey,expectedVersion:original.version,expectedOwnershipGeneration:original.generation,
        operation:"reopen_declined_import",payload:{}}})
    }
    const requestKey=identity(this.key("begin:"+intentId))
    await this.command(requestKey,"import_begin_import",{command:{formatVersion:1,projectId:this.scope.projectId,
      importId:original.importId,requestKey,expectedVersion:(BigInt(original.version??"0")+(original.reopen?1n:0n)).toString(),
      expectedOwnershipGeneration:original.generation??"0",
      operation:"begin_import",payload:{consentReceipt:warningDigest}}})
    return this.view()
  }
  /** Minimal name discovery may open the warning state, never begin reconstruction. */
  async onboard(){
    const mode=await this.mode()
    if(mode.importId!==null)return this.view()
    const root=await this.enrollment()
    await this.command(identity(this.key("open-onboarding")),"open_import",{
      importId:identity(this.key("initial-import")),controllerId:this.scope.controllerId,
      sessionId:this.scope.sessionID,sourceRootBinding:root.rootBinding})
    return this.view()
  }
  async decline(warningDigest:string,version:string){
    if(warningDigest!==this.warningDigest())nativeUnavailable()
    const view=await this.view()
    if(view.mode.role!=="awaiting-consent"||view.mode.version!==version)nativeUnavailable()
    const requestKey=identity(this.key("decline:"+view.mode.importId+":"+version))
    await this.command(requestKey,"import_decline_import",{command:{formatVersion:1,projectId:this.scope.projectId,
      importId:view.mode.importId,requestKey,expectedVersion:version,expectedOwnershipGeneration:view.mode.generation,
      operation:"decline_import",payload:{receipt:hash(contextJSON({warningDigest,choice:"do-not-import-now"}))}}})
    return this.view()
  }
  async answer(requestKey:string,importId:string,version:string,generation:string,questionId:string,subject:string,answer:string){
    if(![requestKey,importId,questionId].every(v=>uuidPattern.test(v))||!/^[a-f0-9]{64}$/.test(subject)||
      ![version,generation].every(v=>/^(0|[1-9][0-9]{0,18})$/.test(v))||!answer.trim()||answer.length>8192)nativeUnavailable()
    const key=this.key("answer:"+questionId+":"+subject)
    const raw=contextJSON({requestKey,importId,version,generation,subject,answer})
    const old=await this.custody.read("import-owner-answer",key)
    if(old===undefined)await this.custody.retain("import-owner-answer",key,raw)
    else{
      const original=exactJSON(old,nativeUnavailable)
      if(contextJSON({...original,requestKey})!==raw)nativeUnavailable()
      requestKey=original.requestKey
    }
    await this.command(requestKey,"import_resolve_import_question",{command:{formatVersion:1,projectId:this.scope.projectId,
      importId,requestKey,expectedVersion:version,expectedOwnershipGeneration:generation,
      operation:"resolve_import_question",payload:{id:questionId,subject,answer}}})
    return this.view()
  }
  async cleanup(sourceId:string,version:string,recover:boolean){
    if(!uuidPattern.test(sourceId)||!this.native)nativeUnavailable()
    const view=await this.view(),state=(view.state as any)?.state
    if(view.mode.role!=="importer"||view.mode.phase!=="CLEANING"||view.mode.version!==version)nativeUnavailable()
    const item=state?.cleanup?.find((v:any)=>v.sourceId===sourceId)
    if(!item||item.confirmedEvidence!==null||!uuidPattern.test(item.intentId))nativeUnavailable()
    const result=await this.native("import-cleanup",{intentId:item.intentId,mode:recover?"recover":"apply"})
    if(result?.status!=="AFTER")return {view:await this.view(),effect:result}
    const raw=await this.native("import-cleanup-proof",{intentId:item.intentId})
    if(typeof raw!=="string"||hash(raw)!==result.receiptDigest)nativeUnavailable()
    const requestKey=identity(this.key("confirm:"+item.intentId+":"+result.receiptDigest))
    await this.command(requestKey,"import_observe_cleanup_effect",{command:{formatVersion:1,
      projectId:this.scope.projectId,importId:view.mode.importId,requestKey,
      expectedVersion:version,expectedOwnershipGeneration:view.mode.generation,
      operation:"observe_cleanup_effect",payload:{sourceId,evidence:result.receiptDigest}}})
    return {view:await this.view(),effect:result}
  }
  async checkpoint(version:string,recover=false){
    if(!this.native)nativeUnavailable()
    const view=await this.view()
    if(view.mode.role!=="importer"||view.mode.phase!=="FINALIZING"||view.mode.version!==version)nativeUnavailable()
    const receipt=await this.native(recover?"import-git-recover":"import-git-checkpoint",{importId:view.mode.importId})
    if(typeof receipt!=="string")nativeUnavailable()
    return {view:await this.view(),checkpoint:exactJSON(receipt,nativeUnavailable)}
  }
  /** Owner-directed handoff only. Freeze, native fence and activation are separate;
   * none resumes a pending cleanup intent. Exact requests survive lost replies. */
  async freeze(version:string,targetControllerId:string,targetSessionId:string,hostId:string){
    if(![targetControllerId,hostId].every(v=>uuidPattern.test(v))||
      !/^ses.{0,253}$/.test(targetSessionId)||!/^(0|[1-9][0-9]{0,18})$/.test(version))nativeUnavailable()
    const key=this.key("freeze:"+version)
    let raw=await this.custody.read("import-owner-transfer",key)
    if(raw===undefined){
      const view=await this.view()
      if(!view.mode.importId||view.mode.version!==version||view.mode.role!=="importer"&&view.mode.role!=="awaiting-consent")
        nativeUnavailable()
      const generation=(BigInt(view.mode.generation!)+1n).toString()
      raw=contextJSON({importId:view.mode.importId,version,generation:view.mode.generation,
        target:{controllerId:targetControllerId,sessionId:targetSessionId,generation},host:hostId,
        id:identity(this.key("transfer:"+view.mode.importId+":"+version))})
      await this.custody.retain("import-owner-transfer",key,raw)
    }
    const original=exactJSON(raw,nativeUnavailable)
    if(original.target.controllerId!==targetControllerId||original.target.sessionId!==targetSessionId||original.host!==hostId)
      nativeUnavailable()
    const requestKey=identity(this.key("freeze-command:"+original.id))
    await this.command(requestKey,"import_freeze_ownership",{command:{formatVersion:1,projectId:this.scope.projectId,
      importId:original.importId,requestKey,expectedVersion:original.version,
      expectedOwnershipGeneration:original.generation,operation:"freeze_ownership",
      payload:{id:original.id,target:original.target,host:original.host}}})
    return this.view()
  }
  async activate(version:string){
    if(!this.native||!/^(0|[1-9][0-9]{0,18})$/.test(version))nativeUnavailable()
    const key=this.key("activate:"+version)
    let raw=await this.custody.read("import-owner-activation",key)
    if(raw===undefined){
      const view=await this.view(),state=(view.state as any)?.state
      const transfer=state?.ownership?.at(-1)
      if(view.mode.version!==version||view.mode.role!=="held"||!transfer||transfer.fence!==null||
        transfer.target.controllerId!==this.scope.controllerId||transfer.target.sessionId!==this.scope.sessionID)
        nativeUnavailable()
      // The native fence is idempotent and independently checks current canonical
      // target/host. An unknown writer holds here; never activate from old receipts.
      const fenced=await this.native("import-ownership-fence",{importId:view.mode.importId,transferId:transfer.id})
      if(fenced?.status!=="FENCED"||!/^[a-f0-9]{64}$/.test(fenced.evidence))nativeUnavailable()
      const requestKey=identity(this.key("activate-command:"+transfer.id))
      raw=contextJSON({formatVersion:3,projectId:this.scope.projectId,requestKey,
        operation:"import_activate_ownership",payload:{command:{formatVersion:1,projectId:this.scope.projectId,
          importId:view.mode.importId,requestKey,expectedVersion:version,
          expectedOwnershipGeneration:view.mode.generation,operation:"activate_ownership",
          payload:{id:transfer.id,evidence:fenced.evidence}}}})
      await this.custody.retain("import-owner-activation",key,raw)
    }
    const original=exactJSON(raw,nativeUnavailable)
    await this.command(original.requestKey,original.operation,original.payload)
    return this.view()
  }
}
