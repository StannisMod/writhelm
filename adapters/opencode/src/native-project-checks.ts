// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import { setTimeout as wait } from "node:timers/promises"
import type { OpenCodeClient } from "@opencode/client"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { LinuxGitWitness, type GitSnapshot } from "./linux-git-witness.js"
import { closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import type { CandidateTestRequest, CandidateTestOutcome } from "./native-result-retention.js"
import {observeCheckExecutable,checkExecutionPath,checkPathSegments,type CheckCompatibility} from "./project-check-executable.js"

type CheckExecutable=Readonly<{path:string;sha256:string;compatibility?:CheckCompatibility}>
export type ProjectCheckProfile=Readonly<{formatVersion:1|2;platform:"linux";nativeProjectId:string;sourceRoot:string;worktreeParent:string;
  envExecutable:CheckExecutable;checks:readonly Readonly<{id:string;executable:CheckExecutable;
    args:readonly string[];environment:Readonly<Record<string,string>>;timeoutMillis:number;outputBytes:number}>[]}>
const hash=(raw:string|Buffer)=>createHash("sha256").update(raw).digest("hex")
export const maximumProjectCheckTimeoutMillis=120000
const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'"
export function decodeProjectCheckProfile(raw:string):ProjectCheckProfile {
  const value=closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","platform","nativeProjectId","sourceRoot","worktreeParent","envExecutable","checks"])
  if(!["1","2"].includes(value.formatVersion?.value)||value.platform!=="linux"||
    typeof value.nativeProjectId!=="string"||!value.nativeProjectId||
    [value.sourceRoot,value.worktreeParent].some(v=>typeof v!=="string"||!path.isAbsolute(v)))nativeUnavailable()
  // lossless-json invokes onDuplicateKey only for unequal values. Protected execution policy
  // rejects equal duplicates too. JSON syntax/escapes have already been validated above.
  const objects:Array<Set<string>|null>=[]
  for(let i=0;i<raw.length;i++){
    if(raw[i]==='"'){
      const start=i++
      while(raw[i]!=='"'){if(raw[i]==="\\")i++;i++}
      let next=i+1;while(/\s/.test(raw[next]??""))next++
      if(raw[next]===":"){
        const keys=objects[objects.length-1],key=JSON.parse(raw.slice(start,i+1)) as string
        if(!keys||keys.has(key))nativeUnavailable()
        keys.add(key)
      }
    }else if(raw[i]==="{")objects.push(new Set())
    else if(raw[i]==="[")objects.push(null)
    else if(raw[i]==="}"||raw[i]==="]")objects.pop()
  }
  const executable=(pin:any)=>{
    const compatible=value.formatVersion?.value==="2"&&pin?.compatibility!==undefined
    closedObject(pin,compatible?["path","sha256","compatibility"]:["path","sha256"])
    if(typeof pin.path!=="string"||!path.isAbsolute(pin.path)||typeof pin.sha256!=="string"||!/^[a-f0-9]{64}$/.test(pin.sha256))nativeUnavailable()
    if(compatible&&!["linux-env-v1","linux-node-test-v1","linux-python-unittest-v1","linux-npm-v1"].includes(pin.compatibility))nativeUnavailable()
  }
  executable(value.envExecutable)
  if(!Array.isArray(value.checks))nativeUnavailable()
  for(const item of value.checks){
    const check=closedObject(item,["id","executable","args","environment","timeoutMillis","outputBytes"])
    executable(check.executable)
    const bounded=(value:any,maximum:number)=>typeof value?.value==="string"&&/^[1-9][0-9]*$/.test(value.value)&&
      BigInt(value.value)<=BigInt(maximum)
    if(typeof check.id!=="string"||!check.id.length||check.id.length>128||!Array.isArray(check.args)||check.args.some(arg=>typeof arg!=="string")||
      !check.environment||typeof check.environment!=="object"||Array.isArray(check.environment)||Object.values(check.environment).some(v=>typeof v!=="string")||
      Object.keys(check.environment).some(key=>!/^[A-Z][A-Z0-9_]*$/.test(key)||/TOKEN|SECRET|AUTH|PASSWORD|CREDENTIAL|API_KEY|^LD_|^DYLD_|BASH_ENV|ENV$/.test(key))||
      Object.hasOwn(check.environment,"PATH")&&checkPathSegments(check.environment.PATH)===undefined||
      !bounded(check.timeoutMillis,maximumProjectCheckTimeoutMillis)||!bounded(check.outputBytes,512*1024))nativeUnavailable()
  }
  return JSON.parse(raw) as ProjectCheckProfile
}
/** Registrar selects policy/path binding; only the actual SDK project identity is supplied here. */
export function bindProjectCheckTemplate(raw:string,nativeProjectId:string):ProjectCheckProfile {
  closedObject(exactJSON(raw,nativeUnavailable),["formatVersion","platform","sourceRoot","worktreeParent","envExecutable","checks"])
  if(typeof nativeProjectId!=="string"||!nativeProjectId.length)nativeUnavailable()
  const offset=raw.indexOf("{")
  return decodeProjectCheckProfile(raw.slice(0,offset+1)+`"nativeProjectId":${JSON.stringify(nativeProjectId)},`+raw.slice(offset+1))
}

/** Cooperative Linux/native-shell profile, not an OS sandbox. Executes only trusted profile argv,
 * never command prose/argv supplied by a worker. A dispatch intent without an exact native job
 * observation remains unknown; a new instance must not dispatch another job. Work areas are never
 * reused for another run, and timeout/cancellation do not claim descendant/writer termination. */
export class NativeProjectChecks {
  private readonly profile:ProjectCheckProfile
  constructor(private readonly native:Pick<OpenCodeClient,"project"|"worktree"|"shell">,private readonly custody:LinuxNativeCustody,
    private readonly git:LinuxGitWitness,profile:ProjectCheckProfile,
    private readonly authorize:(request:CandidateTestRequest,signal:AbortSignal)=>Promise<boolean>){
    this.profile=decodeProjectCheckProfile(JSON.stringify(profile))
  }
  /** Verifies and probes the canonical realpath, and returns that exact path so command execution
   * runs the identical file that was inspected and probed (never one inode checked, another run). */
  private async pin(pin:CheckExecutable,signal:AbortSignal,checkPath:string):Promise<string>{
    if(!path.isAbsolute(pin.path)||!/^[a-f0-9]{64}$/.test(pin.sha256))nativeUnavailable()
    const real=await fs.realpath(pin.path)
    if(!(this.profile.formatVersion===2&&pin.compatibility)&&real!==pin.path)nativeUnavailable()
    const stat=await fs.lstat(real)
    if(!stat.isFile()||stat.size>128*1024*1024||stat.mode&0o022)nativeUnavailable()
    if(this.profile.formatVersion===2&&pin.compatibility)await observeCheckExecutable(real,pin.compatibility,signal,{path:checkPath})
    else if(hash(await fs.readFile(real))!==pin.sha256)nativeUnavailable()
    return real
  }
  /** Called even for cached test receipts. A changed/missing execution profile cannot inherit
   * a pass recorded under another invocation or bypass its original runner custody. */
  async current(request:CandidateTestRequest,base:GitSnapshot):Promise<boolean>{
    if(request.command.length!==2||request.command[0]!=="project-check-v1"||!this.profile.checks.some(check=>check.id===request.command[1]))return false
    const original=await this.custody.read("project-check-original",request.runId)
    if(original!==undefined)return original===JSON.stringify({request,base,profile:this.profile})
    return await this.custody.read("candidate-test-result",request.runId)===undefined
  }
  async run(request:CandidateTestRequest,base:GitSnapshot,signal:AbortSignal):Promise<CandidateTestOutcome>{
    let stage="admission"
    try{return await this.runObserved(request,base,signal,value=>{stage=value})}
    catch{
      // Diagnostics are not a proof of non-execution. Preserve UNKNOWN and the original run ID;
      // never retry a native effect merely because its response/observation failed.
      if(stage!=="admission"&&uuidPattern.test(request.runId))await this.custody.retain("project-check-hold",request.runId,
        JSON.stringify({formatVersion:1,stage,outcome:"unknown",dispatchRetried:false}))
      throw new Error("Project-check observation held at stage: "+stage+"; original dispatch is not retried")
    }
  }
  private async runObserved(request:CandidateTestRequest,base:GitSnapshot,signal:AbortSignal,
    phase:(stage:string)=>void):Promise<CandidateTestOutcome>{
    const unavailable=(output:string):CandidateTestOutcome=>({outcome:"unavailable",output})
    const unknown=(output:string):CandidateTestOutcome=>({outcome:"unknown",output})
    const p=this.profile
    if(process.platform!=="linux"||p.platform!=="linux"||![1,2].includes(p.formatVersion))return unavailable("Unqualified project-check platform")
    if(request.command.length!==2||request.command[0]!=="project-check-v1")return unavailable("Unsupported project-check selector")
    if(!uuidPattern.test(request.runId)||!Array.isArray(p.checks)||p.checks.length>128||new Set(p.checks.map(c=>c.id)).size!==p.checks.length)nativeUnavailable()
    const check=p.checks.find(c=>c.id===request.command[1])
    if(!check)return unavailable("Selected check is not in the protected execution profile")
    if(!Number.isSafeInteger(check.timeoutMillis)||check.timeoutMillis<1||check.timeoutMillis>maximumProjectCheckTimeoutMillis||
      !Number.isSafeInteger(check.outputBytes)||check.outputBytes<1||check.outputBytes>512*1024||check.args.length>128)nativeUnavailable()
    if(Object.keys(check.environment).some(key=>!/^[A-Z][A-Z0-9_]*$/.test(key)||/TOKEN|SECRET|AUTH|PASSWORD|CREDENTIAL|API_KEY|^LD_|^DYLD_|BASH_ENV|ENV$/.test(key)))nativeUnavailable()
    const checkPath=checkExecutionPath(check.environment.PATH)
    const authority=async()=>{if(signal.aborted||!await this.authorize(request,signal))nativeUnavailable()}
    phase("current-authority");await authority();await this.custody.initialize()
    phase("protected-layout")
    if(await fs.realpath(p.sourceRoot)!==p.sourceRoot||await fs.realpath(p.worktreeParent)!==p.worktreeParent)nativeUnavailable()
    await this.custody.requireOutside(p.sourceRoot);await this.custody.requireOutside(p.worktreeParent)
    const parent=await fs.lstat(p.worktreeParent)
    if(!parent.isDirectory()||parent.uid!==process.getuid!()||parent.mode&0o022)nativeUnavailable()
    phase("executable-pins")
    const envExecutablePath=await this.pin(p.envExecutable,signal,checkPath),checkExecutablePath=await this.pin(check.executable,signal,checkPath)
    const retainToolchain=async()=>{if(p.formatVersion===2){
      // Actual invocation provenance is distinct from a policy's historical discovery digests.
      // A replay cannot relabel a different toolchain as the original native job.
      const toolchain=await Promise.all([p.envExecutable,check.executable].map(async executable=>({
        path:executable.path,realPath:await fs.realpath(executable.path),sha256:hash(await fs.readFile(executable.path)),
      })))
      await this.custody.retain("project-check-toolchain",request.runId,JSON.stringify(toolchain))
    }}
    phase("toolchain");await retainToolchain()
    const snapshot={...base,...request.candidate,retainedLocatorId:request.runId}
    const directory=path.join(p.worktreeParent,`check-${request.runId}`),outputRoot=path.join(p.worktreeParent,`output-${request.runId}`)
    const original=JSON.stringify({request,base,profile:p}),digest=hash(original)
    const old=await this.custody.read("project-check-original",request.runId)
    if(old!==undefined&&old!==original)nativeUnavailable()
    if(old===undefined&&!await this.custody.retain("project-check-original",request.runId,original))nativeUnavailable()
    phase("project-inventory");const projects=await this.native.project.list({},{signal})
    if(!projects.some(project=>project.id===p.nativeProjectId&&project.canonical===p.sourceRoot&&project.vcs==="git"&&!project.commands?.start))nativeUnavailable()
    const inventory=()=>this.native.worktree.list({projectID:p.nativeProjectId},{signal})
    phase("worktree");if(await this.custody.read("project-check-area",request.runId)===undefined){
      if((await inventory()).some(area=>area.directory.startsWith(directory)))nativeUnavailable()
      try{await fs.lstat(directory);nativeUnavailable()}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error}
      await authority()
      if(await this.custody.retain("project-check-area",request.runId,original)){
        const area=await this.native.worktree.create({projectID:p.nativeProjectId,from:p.sourceRoot,branch:snapshot.commit.hex,
          directory:p.worktreeParent,name:path.basename(directory)},{signal})
        if(area.directory!==directory)nativeUnavailable()
      }
    }
    if((await inventory()).filter(area=>area.directory===directory&&area.strategy==="git").length!==1)return unknown("Original check worktree outcome unavailable")
    phase("snapshot-verification");await this.git.verify(directory,p.sourceRoot,snapshot,signal)
    const areaStat=await fs.lstat(directory)
    if(!areaStat.isDirectory()||areaStat.isSymbolicLink())nativeUnavailable()
    phase("output-area");if(await this.custody.read("project-check-output-area",request.runId)===undefined){
      await fs.mkdir(outputRoot,{mode:0o700})
      await this.custody.retain("project-check-output-area",request.runId,original)
    }
    const outputStat=await fs.lstat(outputRoot)
    if(!outputStat.isDirectory()||outputStat.isSymbolicLink()||outputStat.uid!==process.getuid!()||outputStat.mode&0o077)nativeUnavailable()
    const expand=(value:string)=>{
      if(typeof value!=="string"||value.includes("\0")||Buffer.byteLength(value)>16384)nativeUnavailable()
      return value.replaceAll("{workRoot}",directory).replaceAll("{outputRoot}",outputRoot)
        .replaceAll("{candidateCommit}",snapshot.commit.hex).replaceAll("{candidateTree}",snapshot.tree.hex)
    }
    const environment:Record<string,string>={...check.environment,HOME:outputRoot,TMPDIR:outputRoot,PATH:checkPath,LANG:"C.UTF-8"}
    const command="exec "+[envExecutablePath,"-i",...Object.entries(environment).map(([key,value])=>`${key}=${expand(value)}`),
      checkExecutablePath,...check.args.map(expand)].map(quote).join(" ")
    const metadata={writhelmProjectCheck:{runId:request.runId,digest}}
    let jobId:string|undefined
    const dispatched=await this.custody.read("project-check-dispatch",request.runId)
    if(dispatched!==undefined&&dispatched!==original)nativeUnavailable()
    phase("shell-dispatch");if(dispatched===undefined){
      await authority()
      if(await this.pin(p.envExecutable,signal,checkPath)!==envExecutablePath||
        await this.pin(check.executable,signal,checkPath)!==checkExecutablePath)nativeUnavailable()
      await retainToolchain()
      if(await this.custody.retain("project-check-dispatch",request.runId,original)){
        try{
          const job=await this.native.shell.create({location:{directory:p.sourceRoot},cwd:directory,command,timeout:check.timeoutMillis,metadata},{signal})
          jobId=job.data.id
        }catch{/* A lost response never authorizes another create. Observe only. */}
      }
    }
    phase("job-inventory");const jobs=(await this.native.shell.list({location:{directory:p.sourceRoot}},{signal})).data
    const matches=jobs.filter(job=>job.metadata?.writhelmProjectCheck&&contextJSON(job.metadata.writhelmProjectCheck)===contextJSON(metadata.writhelmProjectCheck))
    if(matches.length!==1||jobId!==undefined&&matches[0]!.id!==jobId)return unknown("Original native check job is missing or ambiguous; no second dispatch")
    const job=matches[0]!
    if(job.command!==command||job.cwd!==directory)return unknown("Native check job does not match original invocation")
    // Completed jobs need not survive native process restart in its inventory. Retain the exact
    // observed original ID independently; this is custody, never permission for another create.
    const jobWitness=contextJSON({runId:request.runId,digest,id:job.id,command,cwd:directory})
    await this.custody.retain("project-check-job",request.runId,jobWitness)
    if(await this.custody.read("project-check-job",request.runId)!==jobWitness)nativeUnavailable()
    const deadline=Date.now()+check.timeoutMillis+1000
    let current=job
    while(current.status==="running"){
      if(signal.aborted||Date.now()>=deadline)return unknown("Check still running or cancellation unconfirmed; work area remains held")
      await wait(50);current=(await this.native.shell.get({id:job.id,location:{directory:p.sourceRoot}},{signal})).data
    }
    if(current.status!=="exited"||!Number.isSafeInteger(current.exit))return unknown("Native timeout/kill does not establish writer quiescence")
    if(current.id!==job.id||current.command!==command||current.cwd!==directory||
      contextJSON(current.metadata?.writhelmProjectCheck)!==contextJSON(metadata.writhelmProjectCheck))return unknown("Native terminal job identity changed")
    const result=await this.native.shell.output({id:job.id,location:{directory:p.sourceRoot},limit:check.outputBytes},{signal})
    await this.git.verify(directory,p.sourceRoot,snapshot,signal);await authority()
    const text=JSON.stringify(result.data)
    return {outcome:current.exit===0?"passed":"failed",output:`Native project check exit=${current.exit}; output frame${Buffer.byteLength(text)>check.outputBytes?" truncated":""}:\n`+
      Buffer.from(text).subarray(0,check.outputBytes).toString("utf8")}
  }
}
