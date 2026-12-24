// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import {spawn} from "node:child_process"
import {createHash} from "node:crypto"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {closedObject,nativeUnavailable,uuidPattern} from "./native-runtime-client.js"
import {exactJSON} from "./strict-json.js"
import {isLosslessNumber} from "lossless-json"
import {NativeImportGit} from "./native-import-git.js"

const hash=(b:Uint8Array|string)=>createHash("sha256").update(b).digest("hex")
export type PreparedImportCleanup=Readonly<{request:Uint8Array;fence:Uint8Array}>
/** Must resolve an authenticated, consented, reconciled, prepared canonical plan
 * under CURRENT import authority. Never implement this using model-supplied edits. */
export type ImportCleanupAdmission=(intentId:string)=>Promise<PreparedImportCleanup>
/** Digest-keyed trusted installation records (H1-CONTROLLER-STARTUP-REPLAY-001): the service
 * publishes one bootstrap record per packaged helper digest, so a rebuilt package — even with
 * byte-identical helper code but a fresh linker build-id — never conflicts with retained history.
 * Every candidate record in the family is validated locally: closed shape, canonical absolute
 * helper path, and a helper binary that still verifies (regular non-symlink file, single link,
 * bounded size, exact digest). The most recently provisioned valid record is selected; a record
 * whose helper no longer verifies is skipped, never repaired; absence of any valid record keeps
 * the original absence semantics. */
async function readCleanupBootstrap(bootstrap:LinuxNativeCustody):Promise<string|undefined> {
  const valid:Array<Readonly<{mtimeMs:number;keyDigest:string;raw:string}>>=[]
  for(const record of await bootstrap.scan("import-cleanup-bootstrap")) {
    try {
      const decoded=exactJSON(record.raw,nativeUnavailable)
      if(decoded.custodyRoot===undefined)closedObject(decoded,["formatVersion","profile","helper","helperDigest","recoveryRoot"])
      else closedObject(decoded,["formatVersion","profile","helper","helperDigest","recoveryRoot","custodyRoot"])
      const p=decoded
      if(!isLosslessNumber(p.formatVersion)||p.formatVersion.value!=="1"||p.profile!=="linux-cooperative-v1"||
        typeof p.helper!=="string"||typeof p.helperDigest!=="string"||typeof p.recoveryRoot!=="string"||
        (p.custodyRoot!==undefined&&typeof p.custodyRoot!=="string"))continue
      if(!/^[0-9a-f]{64}$/.test(p.helperDigest))continue
      if(!path.isAbsolute(p.helper)||path.resolve(p.helper)!==p.helper)continue
      const stat=await fs.lstat(p.helper)
      if(!stat.isFile()||stat.isSymbolicLink()||stat.mode&0o6022||stat.nlink!==1||stat.size>4*1024*1024)continue
      if(await fs.realpath(p.helper)!==p.helper)continue
      if(hash(await fs.readFile(p.helper))!==p.helperDigest)continue
      valid.push({mtimeMs:record.mtimeMs,keyDigest:record.keyDigest,raw:record.raw})
    } catch { continue }
  }
  if(valid.length===0)return undefined
  valid.sort((a,b)=>b.mtimeMs-a.mtimeMs||(a.keyDigest<b.keyDigest?-1:a.keyDigest>b.keyDigest?1:0))
  return valid[0]!.raw
}
export async function loadImportCustody(bootstrap:LinuxNativeCustody,fallback:LinuxNativeCustody,source:string){
  const raw=await readCleanupBootstrap(bootstrap)
  if(raw===undefined)return fallback
  const p=exactJSON(raw,nativeUnavailable)
  if(p.custodyRoot===undefined)return fallback
  closedObject(p,["formatVersion","profile","helper","helperDigest","recoveryRoot","custodyRoot"])
  if(typeof p.custodyRoot!=="string")nativeUnavailable()
  const custody=new LinuxNativeCustody(p.custodyRoot,[source]);await custody.initialize()
  return custody
}
/** Trusted installation record only. Absence means no cleanup executor; never
 * discover a binary on PATH or adopt a model-supplied source/recovery directory. */
export async function loadNativeImportCleanup(bootstrap:LinuxNativeCustody,custody:LinuxNativeCustody,
  enrolledSourceRoot:string,admit:ImportCleanupAdmission,git?:NativeImportGit):Promise<NativeImportCleanup|undefined> {
  const raw=await readCleanupBootstrap(bootstrap)
  if(raw===undefined)return undefined
  const decoded=exactJSON(raw,nativeUnavailable)
  const p=closedObject(decoded,["formatVersion","profile","helper","helperDigest","recoveryRoot",
    ...(decoded.custodyRoot===undefined?[]:["custodyRoot"])])
  if(!isLosslessNumber(p.formatVersion)||p.formatVersion.value!=="1"||p.profile!=="linux-cooperative-v1"||
    typeof p.helper!=="string"||typeof p.helperDigest!=="string"||typeof p.recoveryRoot!=="string")nativeUnavailable()
  await custody.requireOutside(enrolledSourceRoot)
  await custody.requireOutside(p.recoveryRoot)
  git?.configureProcessHelper({helper:p.helper,helperDigest:p.helperDigest})
  return new NativeImportCleanup(custody,{helper:p.helper,helperDigest:p.helperDigest,
    sourceRoot:enrolledSourceRoot,recoveryRoot:p.recoveryRoot},admit,git)
}
type Decoded={command:number;root:string;custody:string;token:string;effect:string;context:string;rootDev:string;rootIno:string}
function decode(bytes:Buffer):Decoded {
  if(bytes.length>1400000||bytes.length<12||!bytes.subarray(0,8).equals(Buffer.from([87,73,67,76,0,0,0,1])))nativeUnavailable()
  let at=8
  const take=(n:number)=>{if(n<0||at+n>bytes.length)nativeUnavailable();const v=bytes.subarray(at,at+n);at+=n;return v}
  const u32=()=>take(4).readUInt32BE()
  const text=()=>{const n=u32();if(n>4096)nativeUnavailable();const s=new TextDecoder("utf-8",{fatal:true}).decode(take(n));if(s.includes("\0"))nativeUnavailable();return s}
  const command=u32(),root=text(),custody=text(),rootDev=take(8).readBigUInt64BE().toString(),rootIno=take(8).readBigUInt64BE().toString()
  take(16)
  const token=take(16).toString("hex")
  take(16)
  const effect=take(16).toString("hex"),context=take(32).toString("hex")
  text();take(16);u32()
  for(let i=0;i<2;i++){const n=u32();if(n>1024*1024)nativeUnavailable();take(n)}
  if(at!==bytes.length||![1,2].includes(command))nativeUnavailable()
  return {command,root,custody,token,effect,context,rootDev,rootIno}
}

/** Private native control only. No raw path/edit endpoint and no shell. The
 * installed helper is pinned by trusted bootstrap, not selected by a request.
 * Cooperative profile: no hostile same-UID or arbitrary-editor exclusion claim. */
export class NativeImportCleanup {
  constructor(private readonly custody:LinuxNativeCustody,private readonly config:Readonly<{
    helper:string;helperDigest:string;sourceRoot:string;recoveryRoot:string
  }>,private readonly admit:ImportCleanupAdmission,private readonly git?:NativeImportGit) {
    for(const p of [config.helper,config.sourceRoot,config.recoveryRoot])
      if(!path.isAbsolute(p)||path.resolve(p)!==p)nativeUnavailable()
    if(!/^[0-9a-f]{64}$/.test(config.helperDigest))nativeUnavailable()
    this.config=Object.freeze({...config})
  }
  private async run(request:Buffer):Promise<string> {
    if(process.platform!=="linux")nativeUnavailable()
    let ancestor=path.dirname(this.config.helper)
    for(;;) {
      const s=await fs.lstat(ancestor)
      if(!s.isDirectory()||s.isSymbolicLink()||s.mode&0o022&&!(s.uid===0&&s.mode&0o1000)||
        s.uid!==0&&s.uid!==process.getuid!())nativeUnavailable()
      const parent=path.dirname(ancestor);if(parent===ancestor)break;ancestor=parent
    }
    const stat=await fs.lstat(this.config.helper)
    if(!stat.isFile()||stat.isSymbolicLink()||stat.mode&0o6022||stat.nlink!==1||
      stat.size>4*1024*1024||await fs.realpath(this.config.helper)!==this.config.helper||
      hash(await fs.readFile(this.config.helper))!==this.config.helperDigest)nativeUnavailable()
    return new Promise<string>((resolve,reject)=>{
      const child=spawn(this.config.helper,["--request"],{env:{LANG:"C",LC_ALL:"C"},stdio:["pipe","pipe","pipe"]})
      let bytes=0,stderr=false,settled=false
      const chunks:Buffer[]=[]
      const fail=()=>{if(!settled){settled=true;reject(Error("import cleanup outcome unknown"))}}
      // A deadline is not evidence the child stopped. Do not retry effects here.
      const timer=setTimeout(fail,8000)
      child.stdout.on("data",(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>4096)fail();else chunks.push(chunk)})
      child.stderr.on("data",()=>{stderr=true})
      child.on("error",fail);child.stdin.on("error",fail)
      child.on("close",code=>{
        clearTimeout(timer)
        if(settled)return
        if(code!==0||stderr){fail();return}
        settled=true;resolve(Buffer.concat(chunks).toString("utf8"))
      })
      child.stdin.end(request)
    })
  }
  private receipt(raw:string,expected:Decoded,statuses:readonly string[]):string {
    const r=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","profile","status","effectId",
      "leaseToken","contextDigest","rootDevice","rootInode"])
    if(!isLosslessNumber(r.formatVersion)||r.formatVersion.value!=="1"||r.profile!=="linux-cooperative-v1"||
      !statuses.includes(r.status)||r.effectId!==expected.effect||r.leaseToken!==expected.token||
      r.contextDigest!==expected.context||r.rootDevice!==expected.rootDev||r.rootInode!==expected.rootIno)nativeUnavailable()
    return r.status
  }
  /** Bounded prospective-owner fencing only. No arbitrary file effect or argv. */
  async fencePrepared(request:Uint8Array):Promise<string>{
    const bytes=Buffer.from(request),p=decode(bytes)
    if(p.command!==1||p.root!==this.config.sourceRoot||p.custody!==this.config.recoveryRoot)nativeUnavailable()
    const raw=await this.run(bytes)
    return this.receipt(raw,p,["FENCED","STALE","HELD","UNKNOWN","UNSUPPORTED","SOURCE_CHANGED"])
  }
  async execute(intentId:string,mode:"apply"|"recover"):Promise<Readonly<{status:string;receiptDigest:string}>> {
    if(!uuidPattern.test(intentId)||!["apply","recover"].includes(mode))nativeUnavailable()
    const admitted=await this.admit(intentId)
    const request=Buffer.from(admitted.request),fence=Buffer.from(admitted.fence)
    const parsed=decode(request),f=decode(fence)
    if(parsed.command!==2||f.command!==1||parsed.root!==this.config.sourceRoot||
      parsed.custody!==this.config.recoveryRoot||f.root!==parsed.root||f.custody!==parsed.custody||
      f.rootDev!==parsed.rootDev||f.rootIno!==parsed.rootIno||f.token!==parsed.token||
      parsed.effect!==intentId.replaceAll("-",""))nativeUnavailable()
    const retained=JSON.stringify({formatVersion:1,request:request.toString("base64"),fence:fence.toString("base64")})
    if(Buffer.byteLength(retained)>2*1024*1024)nativeUnavailable()
    const original=await this.custody.read("import-cleanup-intent",intentId)
    const transferred=original!==undefined&&original!==retained
    if(transferred&&mode!=="recover")nativeUnavailable()
    if(transferred){
      const old=closedObject(exactJSON(original,nativeUnavailable),["formatVersion","request","fence"])
      if(typeof old.request!=="string")nativeUnavailable()
      const before=Buffer.from(old.request,"base64"),prior=decode(before)
      const offset=12+8+Buffer.byteLength(parsed.root)+Buffer.byteLength(parsed.custody)+32
      if(prior.token===parsed.token||before.length!==request.length||
        !before.subarray(0,offset).equals(request.subarray(0,offset))||
        !before.subarray(offset+32).equals(request.subarray(offset+32)))nativeUnavailable()
    }
    const executionKey=transferred?intentId+":"+parsed.token:intentId
    await this.custody.retain("import-cleanup-intent",executionKey,retained)
    if(this.git){
      const canonical=await this.custody.read("import-cleanup-plan","intent:"+intentId)
      if(canonical===undefined)nativeUnavailable()
      const plan=JSON.parse(canonical)
      if(typeof plan.importId!=="string"||!uuidPattern.test(plan.importId))nativeUnavailable()
      await this.git.captureBase(plan.importId,parsed.context)
    }
    // Same identity with substituted plan/token is rejected by immutable custody.
    const settled=await this.proof(intentId)
    if(settled!==null)return {status:transferred?"AFTER":this.receipt(settled,parsed,["AFTER"]),receiptDigest:hash(settled)}
    const dispatched=await this.custody.read("import-cleanup-dispatch",executionKey)
    // An unanswered original call is not safely repeatable as APPLY.
    if(dispatched!==undefined&&mode==="apply")nativeUnavailable()
    const requireCurrent=async()=>{
      const current=await this.admit(intentId)
      if(!request.equals(Buffer.from(current.request))||!fence.equals(Buffer.from(current.fence)))nativeUnavailable()
    }
    await requireCurrent()
    const fenceRaw=await this.run(fence)
    const fenceStatus=this.receipt(fenceRaw,f,["FENCED","HELD","STALE","UNKNOWN","SOURCE_CHANGED","UNSUPPORTED"])
    await this.custody.retain("import-cleanup-observation",hash(fenceRaw),fenceRaw)
    if(fenceStatus!=="FENCED")return {status:fenceStatus,receiptDigest:hash(fenceRaw)}
    await this.custody.retain("import-cleanup-fence",hash(fence),fenceRaw)
    await this.custody.retain("import-cleanup-dispatch",executionKey,JSON.stringify({requestDigest:hash(request)}))
    await requireCurrent()
    const effect=Buffer.from(request);if(mode==="recover")effect.writeUInt32BE(4,8)
    const raw=await this.run(effect)
    const status=this.receipt(raw,parsed,["AFTER","BEFORE","PARTIAL","UNKNOWN","HELD","SOURCE_CHANGED","STALE","UNSUPPORTED"])
    await this.custody.retain("import-cleanup-observation",hash(raw),raw)
    if(status==="AFTER"){
      await this.custody.retain("import-cleanup-settled",intentId,retained)
      await this.custody.retain("import-cleanup-receipt",intentId,raw)
    }
    return {status,receiptDigest:hash(raw)}
  }
  /** Immutable custody read only; never re-authorizes or retries a physical effect. */
  async proof(intentId:string):Promise<string|null> {
    if(!uuidPattern.test(intentId))nativeUnavailable()
    const raw=await this.custody.read("import-cleanup-receipt",intentId)
    if(raw===undefined)return null
    const intent=await this.custody.read("import-cleanup-settled",intentId)??
      await this.custody.read("import-cleanup-intent",intentId)
    if(intent===undefined)nativeUnavailable()
    const p=closedObject(exactJSON(intent,nativeUnavailable),["formatVersion","request","fence"])
    if(!isLosslessNumber(p.formatVersion)||p.formatVersion.value!=="1"||typeof p.request!=="string")nativeUnavailable()
    const bytes=Buffer.from(p.request,"base64")
    if(bytes.toString("base64")!==p.request)nativeUnavailable()
    const expected=decode(bytes)
    if(expected.command!==2||expected.effect!==intentId.replaceAll("-","")||
      expected.root!==this.config.sourceRoot||expected.custody!==this.config.recoveryRoot)nativeUnavailable()
    this.receipt(raw,expected,["AFTER"])
    return raw
  }
}
