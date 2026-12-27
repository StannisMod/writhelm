// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import { execFile } from "node:child_process"
import { nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import {observeSystemGit,GitCompatibilityError} from "./linux-system-git.js"

export type GitObject = Readonly<{algorithm:"sha1"|"sha256";hex:string}>
export type GitSnapshot = Readonly<{repositoryId:string;commit:GitObject;tree:GitObject;dirtyContentDigest:null;retainedLocatorId:string}>
/** sha256 is legacy historical metadata, not an executable compatibility/authorization pin. */
export type GitExecutable = Readonly<{path:string;sha256:string}>
/** Resolve the deployment's git executable inside THIS process's mount namespace for satellite
 * worker contexts. `sha256` stays historical metadata (`LinuxGitWitness` never pins binary digest);
 * every candidate must pass `observeSystemGit` capability, file-mode and before/after stamp checks.
 * Returns `pinned` unchanged whenever its path is present and capable (host/governed/non-sandbox
 * behavior identical). Only when the pinned path is not usable AND this process runs inside a
 * Flatpak sandbox (`/.flatpak-info` present, where host `/usr/bin` is hidden by the runtime's `/usr`)
 * is the sandbox runtime's `/app/bin/git` admitted on the same capability qualification. Outside
 * Flatpak a missing/unqualified pinned binary refuses explicitly — never silent PATH hunting.
 * Optional `locations` only overrides the marker/fallback paths for isolated model-free tests. */
export async function resolveSatelliteGitExecutable(pinned:GitExecutable,signal:AbortSignal,
  locations?:Readonly<{flatpakInfoPath?:string;fallbackGitPath?:string}>):Promise<GitExecutable>{
  if(process.platform!=="linux"||!path.isAbsolute(pinned.path)||!/^[0-9a-f]{64}$/.test(pinned.sha256))nativeUnavailable()
  const flatpakInfoPath=locations?.flatpakInfoPath??"/.flatpak-info"
  const fallbackGitPath=locations?.fallbackGitPath??"/app/bin/git"
  try{
    await observeSystemGit(pinned.path,signal)
    return Object.freeze({path:pinned.path,sha256:pinned.sha256})
  }catch(error){
    if(signal.aborted||!(error instanceof GitCompatibilityError))throw error
  }
  const flatpakSandbox=await fs.access(flatpakInfoPath).then(()=>true,()=>false)
  if(flatpakSandbox&&pinned.path!==fallbackGitPath){
    try{
      await observeSystemGit(fallbackGitPath,signal)
      return Object.freeze({path:fallbackGitPath,sha256:pinned.sha256})
    }catch(error){
      if(signal.aborted)throw error
    }
  }
  throw new GitCompatibilityError("GIT_UNAVAILABLE")
}
export type GitDiffObservation = Readonly<{base:GitSnapshot;result:GitSnapshot;sha256:string;byteLength:number;bytes:Buffer}>
export type CandidateMergeInput = Readonly<{base:GitSnapshot;result:GitSnapshot}>

/** Explicit Linux Git/work-area witness with narrowly named one-shot ref/object primitives,
 * not a portable executable default, authority decision or writer fence. No checkout/reset/clean,
 * shell, filters, credentials or source-tree mutation here. */
export class LinuxGitWitness {
  /** Read-only observation of the opened source, never staging/committing owner input. Ignored
   * build/dependency files are not task inputs; tracked changes and untracked source hold. */
  async observeSource(source:string,repositoryId:string,retainedLocatorId:string,signal:AbortSignal):Promise<GitSnapshot>{
    if(process.platform!=="linux"||!uuidPattern.test(repositoryId)||!uuidPattern.test(retainedLocatorId)||
      await fs.realpath(source)!==source)nativeUnavailable()
    const text=async(args:string[])=>(await this.run(source,args,signal)).toString("utf8").trim()
    if(await text(["rev-parse","--show-toplevel"])!==source)nativeUnavailable()
    if((await this.run(source,["status","--porcelain=v1","--untracked-files=all"],signal)).length)
      throw new Error("PROJECT_INPUT_DIRTY: tracked changes or untracked files require explicit input handling; nothing was staged or committed")
    const algorithm=await text(["rev-parse","--show-object-format"])
    if(algorithm!=="sha1"&&algorithm!=="sha256")nativeUnavailable()
    const commit=await text(["rev-parse","--verify","HEAD^{commit}"]),tree=await text(["rev-parse","--verify","HEAD^{tree}"])
    const entries=(await this.run(source,["ls-tree","-rz","--full-tree",commit],signal)).toString("utf8").split("\0").filter(Boolean)
    if(entries.length>8192||entries.some(row=>! /^(100644|100755|120000) blob [0-9a-f]+\t/.test(row)))
      throw new Error("PROJECT_INPUT_UNSUPPORTED: submodules or oversized source tree require a qualified input adapter")
    const snapshot:GitSnapshot={repositoryId,commit:{algorithm,hex:commit},tree:{algorithm,hex:tree},dirtyContentDigest:null,retainedLocatorId}
    await this.qualifySource(source,snapshot,signal)
    if(await text(["rev-parse","--verify","HEAD^{commit}"])!==commit||
      (await this.run(source,["status","--porcelain=v1","--untracked-files=all"],signal)).length)
      throw new Error("PROJECT_INPUT_CHANGED: retry observation, never substitute a task's assigned base")
    return snapshot
  }
  /** Retain an observed input commit under its exact locator without touching HEAD/index/files.
   * A same-ref CAS is recoverable after a lost reply; conflicting contents are never overwritten. */
  async retainSource(source:string,snapshot:GitSnapshot,signal:AbortSignal){
    if(!uuidPattern.test(snapshot.retainedLocatorId))nativeUnavailable()
    await this.qualifySource(source,snapshot,signal)
    const ref=`refs/writhelm/inputs/${snapshot.retainedLocatorId}`
    const current=async()=>(await this.run(source,["for-each-ref","--format=%(objectname)",ref],signal)).toString("utf8").trim()
    const old=await current()
    if(old&&old!==snapshot.commit.hex)nativeUnavailable()
    if(!old) {
      try{await this.run(source,["update-ref",ref,snapshot.commit.hex,"0".repeat(snapshot.commit.hex.length)],signal)}
      catch(error){if(signal.aborted||await current()!==snapshot.commit.hex)throw error}
    }
    if(await current()!==snapshot.commit.hex)nativeUnavailable()
    await this.qualifySource(source,snapshot,signal)
  }
  private readonly executable:GitExecutable
  constructor(executable:GitExecutable){this.executable=Object.freeze({...executable})}
  private gitEnv(dates?:Readonly<{time:string}>){
    // Include the selected git binary's own directory first so sandbox installs (e.g. /app/bin/git)
    // find sibling helpers, while keeping the system directories and all Git isolation flags.
    const segments=[path.dirname(this.executable.path),"/usr/bin","/bin"].filter((value,index,all)=>all.indexOf(value)===index)
    return {PATH:segments.join(":"),LC_ALL:"C",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_TERMINAL_PROMPT:"0",GIT_OPTIONAL_LOCKS:"0",
      ...(dates?{GIT_AUTHOR_DATE:dates.time,GIT_COMMITTER_DATE:dates.time}:{})}
  }
  private async run(directory:string,args:readonly string[],signal:AbortSignal,dates?:Readonly<{time:string}>):Promise<Buffer>{
    if(process.platform!=="linux"||!path.isAbsolute(this.executable.path)||!/^[0-9a-f]{64}$/.test(this.executable.sha256))nativeUnavailable()
    // sha256 remains well-formed historical deployment metadata. System Git compatibility is not
    // binary identity; an ordinary compatible package update does not invalidate this binding.
    await observeSystemGit(this.executable.path,signal)
    return new Promise((resolve,reject)=>{
      execFile(this.executable.path,["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-C",directory,...args],
         {encoding:"buffer",maxBuffer:8*1024*1024,timeout:10000,signal,env:this.gitEnv(dates)},
        (error,stdout)=>error?reject(new Error("qualified Git witness unavailable")):resolve(stdout))
    })
  }
  /** Dedicated stdin-closing runner for `hash-object --stdin` only: swallows early-close EPIPE on stdin
   * (exit status decides via execFile callback) and never touches the shared `run()` path. */
  private async runStdin(directory:string,args:readonly string[],input:string,signal:AbortSignal,dates?:Readonly<{time:string}>):Promise<Buffer>{
    if(process.platform!=="linux"||!path.isAbsolute(this.executable.path)||!/^[0-9a-f]{64}$/.test(this.executable.sha256))nativeUnavailable()
    await observeSystemGit(this.executable.path,signal)
    return new Promise((resolve,reject)=>{
      const child=execFile(this.executable.path,["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-C",directory,...args],
         {encoding:"buffer",maxBuffer:8*1024*1024,timeout:10000,signal,env:this.gitEnv(dates)},
        (error,stdout)=>error?reject(new Error("qualified Git witness unavailable")):resolve(stdout))
      child.stdin?.on("error",()=>{/* child exited and closed stdin; execFile callback reports the outcome */})
      try{child.stdin?.end(input)}catch{/* EPIPE on already-exited child; execFile callback reports the outcome */}
    })
  }
  /** Non-zero git exit codes are observed as values; spawn/timeout/abort failures still reject
   * (never interpret a timeout or missing binary as "no repository"). Environment is identical to run(). */
  private async probeGit(directory:string,args:readonly string[],signal:AbortSignal):Promise<{code:number;stdout:string}>{
    if(process.platform!=="linux"||!path.isAbsolute(this.executable.path)||!/^[0-9a-f]{64}$/.test(this.executable.sha256))nativeUnavailable()
    await observeSystemGit(this.executable.path,signal)
    return new Promise((resolve,reject)=>{
      execFile(this.executable.path,["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-C",directory,...args],
        {encoding:"buffer",maxBuffer:8*1024*1024,timeout:10000,signal,env:this.gitEnv()},
        (error,stdout)=>{
          if(!error){resolve({code:0,stdout:stdout.toString("utf8")});return}
          const code=(error as NodeJS.ErrnoException).code
          if(typeof code!=="number"||signal.aborted){reject(new Error("qualified Git witness unavailable"));return}
          resolve({code,stdout:stdout.toString("utf8")})
        })
    })
  }
  /** Explicit code-task project preparation only (never onboarding/import discovery, which must use
   * read-only observation): if a brand-new, completely empty source directory has no repository at all,
   * create branch `main` with one empty root commit (zero files staged) and publish HEAD via CAS.
   * Existing repositories (including unborn or corrupt `.git` entries), subdirectories of an enclosing
   * repository, and NON-EMPTY non-Git directories (pre-existing user files, I13 source preservation) are
   * never initialized, repaired or mutated at all — refusal leaves the filesystem untouched. */
  async initializeSourceForPreparation(source:string,signal:AbortSignal):Promise<"existing"|"initialized">{
    if(process.platform!=="linux"||signal.aborted||await fs.realpath(source)!==source)nativeUnavailable()
    const stat=await fs.lstat(source)
    if(!stat.isDirectory())nativeUnavailable()
    const hasLocalGit=await fs.lstat(path.join(source,".git")).then(()=>true,error=>{
      if((error as NodeJS.ErrnoException).code==="ENOENT")return false
      throw error
    })
    const top=await this.probeGit(source,["rev-parse","--show-toplevel"],signal)
    if(top.code===0){
      // A git repository already resolves here: accept only an exact top-level match, never repair it.
      if(top.stdout.trim()!==source)nativeUnavailable()
      return "existing"
    }
    // rev-parse failed. Any local `.git` (dir or gitfile) means an unborn/corrupt repo — never re-init.
    if(hasLocalGit)nativeUnavailable()
    // Non-empty non-Git directories hold WITHOUT creating .git or touching any file (I13 source preservation).
    const entries=await fs.readdir(source)
    if(entries.length!==0)
      throw new Error("PROJECT_INPUT_DIRTY: non-Git source directory is not empty; explicit repository/source initialization required, nothing was created, staged or committed")
    // Refuse if any ancestor carries a `.git` (inside a parent worktree with broken discovery, or a
    // parent repository subdirectory) — never create a nested repository implicitly.
    let ancestor=path.dirname(source)
    for(;;){
      const entry=await fs.lstat(path.join(ancestor,".git")).then(()=>true,error=>{
        if((error as NodeJS.ErrnoException).code==="ENOENT")return false
        throw error
      })
      if(entry)nativeUnavailable()
      const parent=path.dirname(ancestor)
      if(parent===ancestor)break
      ancestor=parent
    }
    if(signal.aborted)nativeUnavailable()
    await this.run(source,["init","--template=","--initial-branch=main"],signal)
    const tree=(await this.runStdin(source,["hash-object","-t","tree","-w","--stdin"],"",signal)).toString("utf8").trim()
    if(!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(tree))nativeUnavailable()
    const time=`${Math.floor(Date.now()/1000)} +0000`
    if(!/^\d{10} \+0000$/.test(time))nativeUnavailable()
    const commit=(await this.run(source,["-c","user.name=Writhelm setup","-c","user.email=setup@writhelm.invalid",
      "commit-tree",tree,"-m","Initialize Writhelm project without staging user files"],signal,{time})).toString("utf8").trim()
    if(!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(commit))nativeUnavailable()
    try{
      await this.run(source,["update-ref","HEAD",commit,"0".repeat(commit.length)],signal)
    }catch(error){
      // Another initializer may have won the CAS. Accept only a verified committed HEAD; never retry/clobber.
      const head=await this.probeGit(source,["rev-parse","--verify","HEAD^{commit}"],signal)
      if(signal.aborted||head.code!==0)throw error
      return "existing"
    }
    const published=(await this.run(source,["rev-parse","--verify","HEAD^{commit}"],signal)).toString("utf8").trim()
    if(published!==commit)nativeUnavailable()
    // Structural non-staging proof: the index still contains zero tracked/staged entries.
    const staged=(await this.run(source,["ls-files","-z"],signal)).length
    if(staged!==0)nativeUnavailable()
    return "initialized"
  }
  /** Low-level candidate object construction only. The caller supplies service-selected, observed
   * inputs and must retain original operation identity before dispatch. No acceptance, checkout,
   * worktree mutation or branch publication. Conflict rejects rather than selecting a resolution. */
  async buildCandidate(source:string,head:GitSnapshot,inputs:readonly CandidateMergeInput[],operationId:string,
    time:string,signal:AbortSignal):Promise<Readonly<{commit:GitObject;tree:GitObject}>>{
    if(!uuidPattern.test(operationId)||!/^\d{10} \+0000$/.test(time)||!inputs.length||inputs.length>256)nativeUnavailable()
    await this.qualifySource(source,head,signal)
    let commit=head.commit.hex,tree=head.tree.hex
    for(const input of inputs){
      if(input.base.repositoryId!==head.repositoryId||input.result.repositoryId!==head.repositoryId||
        input.base.commit.algorithm!==head.commit.algorithm||input.result.commit.algorithm!==head.commit.algorithm)nativeUnavailable()
      await this.qualifySource(source,input.base,signal)
      await this.verifyRetainedRef(source,input.result,signal)
      tree=(await this.run(source,["merge-tree","--write-tree",`--merge-base=${input.base.commit.hex}`,commit,input.result.commit.hex],signal)).toString("utf8").trim()
      if(!new RegExp(`^[0-9a-f]{${head.commit.algorithm==="sha1"?40:64}}$`).test(tree))nativeUnavailable()
      commit=(await this.run(source,["-c","user.name=Writhelm candidate","-c","user.email=candidate@writhelm.invalid",
        "commit-tree",tree,"-p",commit,"-m",`Candidate operation ${operationId}; result ${input.result.commit.hex}`],signal,{time})).toString("utf8").trim()
      if(!new RegExp(`^[0-9a-f]{${head.commit.algorithm==="sha1"?40:64}}$`).test(commit))nativeUnavailable()
    }
    return Object.freeze({commit:Object.freeze({algorithm:head.commit.algorithm,hex:commit}),tree:Object.freeze({algorithm:head.tree.algorithm,hex:tree})})
  }
  /** One-shot CAS on a dedicated candidate ref, never main. Caller must retain intent before this
   * effect and reconcile unknown outcomes without a new operation or a second dispatch. */
  async publishCandidateOnce(source:string,candidateId:string,expected:GitObject,next:GitObject,signal:AbortSignal):Promise<void>{
    if(!uuidPattern.test(candidateId)||expected.algorithm!==next.algorithm||
      ![expected.hex,next.hex].every(hex=>new RegExp(`^[0-9a-f]{${expected.algorithm==="sha1"?40:64}}$`).test(hex)))nativeUnavailable()
    const ref=`refs/heads/writhelm-candidate-${candidateId}`
    const observed=(await this.run(source,["for-each-ref","--format=%(objectname)",ref],signal)).toString("utf8").trim()
    // Fresh service-owned candidates have no branch yet. Empty successful enumeration, not an
    // arbitrary Git error, establishes absence. CAS still excludes concurrent/foreign publication.
    if(observed!==""&&observed!==expected.hex)nativeUnavailable()
    await this.run(source,["update-ref",ref,next.hex,observed===""?"0".repeat(expected.hex.length):expected.hex],signal)
  }
  /** Explicit Linux immutable-object check adapter, not an arbitrary process/project-test runner.
   * Reads one blob from the selected candidate without checkout, filters or worktree writes. */
  async checkCandidateFile(source:string,candidate:GitSnapshot,relative:string,expectedDigest:string,signal:AbortSignal){
    if(!relative||relative.startsWith("/")||relative.includes("\\")||relative.split("/").some(part=>["",".",".."].includes(part))||
      !/^[0-9a-f]{64}$/.test(expectedDigest))nativeUnavailable()
    await this.qualifySource(source,candidate,signal)
    const entry=(await this.run(source,["ls-tree","-z",candidate.commit.hex,"--",relative],signal)).toString("utf8")
    if(!new RegExp(`^100(?:644|755) blob [0-9a-f]+\\t`).test(entry)||entry.split("\0").length!==2||entry.slice(entry.indexOf("\t")+1,-1)!==relative)nativeUnavailable()
    const bytes=await this.run(source,["cat-file","blob",`${candidate.commit.hex}:${relative}`],signal)
    const actualDigest=createHash("sha256").update(bytes).digest("hex")
    return {outcome:actualDigest===expectedDigest?"passed" as const:"failed" as const,
      output:JSON.stringify({method:"immutable-git-file-sha256-v1",candidate:{commit:candidate.commit,tree:candidate.tree},relative,expectedDigest,actualDigest,byteLength:bytes.length})}
  }
  async qualifySource(source:string,snapshot:GitSnapshot,signal:AbortSignal):Promise<void>{
    if(await fs.realpath(source)!==source||!snapshot.commit||snapshot.dirtyContentDigest!==null||
      !["sha1","sha256"].includes(snapshot.commit.algorithm)||snapshot.tree.algorithm!==snapshot.commit.algorithm)nativeUnavailable()
    const length=snapshot.commit.algorithm==="sha1"?40:64
    if(![snapshot.commit.hex,snapshot.tree.hex].every(s=>new RegExp(`^[0-9a-f]{${length}}$`).test(s)))nativeUnavailable()
    const text=async(args:string[])=>(await this.run(source,args,signal)).toString("utf8").trim()
    if(await text(["rev-parse","--show-object-format"])!==snapshot.commit.algorithm||
      await text(["rev-parse","--verify",snapshot.commit.hex+"^{tree}"])!==snapshot.tree.hex)nativeUnavailable()
  }
  /** Read-only original-input observation. Never creates/repairs a missing retained ref. A newer
   * clean HEAD does not retarget the selected immutable input; dirty owner bytes remain untouched. */
  async verifyRetainedInput(source:string,snapshot:GitSnapshot,signal:AbortSignal):Promise<void>{
    await this.observeSource(source,snapshot.repositoryId,snapshot.retainedLocatorId,signal)
    await this.qualifySource(source,snapshot,signal)
    const ref=`refs/writhelm/inputs/${snapshot.retainedLocatorId}`
    for(let i=0;i<2;i++){
      const actual=(await this.run(source,["show-ref","--verify","--hash",ref],signal)).toString("utf8").trim()
      if(actual!==snapshot.commit.hex)nativeUnavailable()
      await this.qualifySource(source,snapshot,signal)
    }
  }
  /** Checks one locator-specific ref and exact commit/tree. Observation alone is neither an
   * authorized retention operation nor a durability, assignment-binding or fencing guarantee. */
  async verifyRetainedRef(source:string,snapshot:GitSnapshot,signal:AbortSignal):Promise<void>{
    return this.verifyRetainedNamespace(source,snapshot,"results",signal)
  }
  async verifyRetainedSource(source:string,snapshot:GitSnapshot,signal:AbortSignal):Promise<void>{
    return this.verifyRetainedNamespace(source,snapshot,"inputs",signal)
  }
  private async verifyRetainedNamespace(source:string,snapshot:GitSnapshot,namespace:"inputs"|"results",signal:AbortSignal):Promise<void>{
    if(!uuidPattern.test(snapshot.retainedLocatorId))nativeUnavailable()
    await this.qualifySource(source,snapshot,signal)
    const ref=`refs/writhelm/${namespace}/${snapshot.retainedLocatorId}`
    const actual=(await this.run(source,["show-ref","--verify","--hash",ref],signal)).toString("utf8").trim()
    if(actual!==snapshot.commit.hex)nativeUnavailable()
    await this.qualifySource(source,snapshot,signal)
    const after=(await this.run(source,["show-ref","--verify","--hash",ref],signal)).toString("utf8").trim()
    if(after!==actual)nativeUnavailable()
  }
  /** Read-only original candidate publication witness; object existence alone is not retention. */
  async verifyCandidateRef(source:string,candidateId:string,snapshot:GitSnapshot,signal:AbortSignal):Promise<void>{
    if(!uuidPattern.test(candidateId)||snapshot.retainedLocatorId!==candidateId||!snapshot.commit)nativeUnavailable()
    await this.qualifySource(source,snapshot,signal)
    const ref=`refs/heads/writhelm-candidate-${candidateId}`
    const actual=(await this.run(source,["for-each-ref","--format=%(objectname)",ref],signal)).toString("utf8").trim()
    if(actual!==snapshot.commit.hex)nativeUnavailable()
    await this.qualifySource(source,snapshot,signal)
  }
  async verifyReachableSnapshot(source:string,snapshot:GitSnapshot,anchor:GitSnapshot,signal:AbortSignal):Promise<void>{
    if(!snapshot.commit||!anchor.commit||snapshot.repositoryId!==anchor.repositoryId)nativeUnavailable()
    await this.qualifySource(source,snapshot,signal);await this.qualifySource(source,anchor,signal)
    await this.run(source,["merge-base","--is-ancestor",snapshot.commit.hex,anchor.commit.hex],signal)
  }
  /** Observe immutable objects, not an executor's mutable worktree or a writer-fencing claim. */
  async observeRetainedDiff(source:string,base:GitSnapshot,result:GitSnapshot,signal:AbortSignal){
    await this.verifyRetainedRef(source,result,signal)
    await this.verifyReachableSnapshot(source,base,result,signal)
    if(!base.commit||!result.commit)nativeUnavailable()
    const bytes=await this.run(source,["diff","--no-ext-diff","--no-textconv","--no-color","--binary","--full-index",base.commit.hex,result.commit.hex,"--"],signal)
    await this.verifyRetainedRef(source,result,signal)
    return {sha256:createHash("sha256").update(bytes).digest("hex"),byteLength:bytes.length}
  }
  /** Low-level, uninstalled one-shot effect. The caller MUST first durably record the exact
   * authorized operation and MUST NOT retry this effect after dispatch, including on error or
   * timeout. A read of the ref alone is not an operation receipt. Does not establish retention,
   * assignment authority, synchronization, process fencing or recovery qualification. */
  async pinRetainedRefOnce(source:string,snapshot:GitSnapshot,signal:AbortSignal):Promise<void>{
    if(!uuidPattern.test(snapshot.retainedLocatorId)||signal.aborted)nativeUnavailable()
    await this.qualifySource(source,snapshot,signal)
    const ref=`refs/writhelm/results/${snapshot.retainedLocatorId}`
    const zero="0".repeat(snapshot.commit.algorithm==="sha1"?40:64)
    await this.run(source,["update-ref",ref,snapshot.commit.hex,zero],signal)
    await this.verifyRetainedRef(source,snapshot,signal)
  }
  async verify(directory:string,source:string,snapshot:GitSnapshot,signal:AbortSignal):Promise<void>{
    if(await fs.realpath(directory)!==directory||await fs.realpath(source)!==source||snapshot.dirtyContentDigest!==null||!snapshot.commit)nativeUnavailable()
    const algorithm=snapshot.commit.algorithm,length=algorithm==="sha1"?40:64
    if(!["sha1","sha256"].includes(algorithm)||snapshot.tree.algorithm!==algorithm||
      ![snapshot.commit.hex,snapshot.tree.hex].every(s=>new RegExp(`^[0-9a-f]{${length}}$`).test(s)))nativeUnavailable()
    const text=async(root:string,args:string[])=>(await this.run(root,args,signal)).toString("utf8").trim()
    if(await text(directory,["rev-parse","--show-object-format"])!==algorithm||await text(directory,["rev-parse","--show-toplevel"])!==directory||
      await text(directory,["rev-parse","--verify","HEAD^{commit}"])!==snapshot.commit.hex||
      await text(directory,["rev-parse","--verify","HEAD^{tree}"])!==snapshot.tree.hex)nativeUnavailable()
    const common=async(root:string)=>fs.realpath(path.resolve(root,await text(root,["rev-parse","--git-common-dir"])))
    if(await common(directory)!==await common(source))nativeUnavailable()
    const entries=new TextDecoder("utf-8",{fatal:true}).decode(await this.run(directory,["ls-tree","-rz","--full-tree","HEAD"],signal)).split("\0").filter(Boolean)
    if(entries.length>8192)nativeUnavailable()
    const expected=new Map<string,{mode:string;oid:string}>()
    for(const row of entries){
      const match=/^(100644|100755|120000) blob ([0-9a-f]+)\t(.+)$/.exec(row)
      if(!match||!match[3]!.isWellFormed()||path.isAbsolute(match[3]!)||match[3]!.split("/").some(x=>["",".","..",".git"].includes(x)))nativeUnavailable()
      expected.set(match[3]!,{mode:match[1]!,oid:match[2]!})
    }
    let bytes=0,count=0
    const walk=async(relative:string):Promise<void>=>{
      for(const entry of await fs.readdir(path.join(directory,relative),{withFileTypes:true})){
        if(!relative&&entry.name===".git")continue
        if(++count>16384)nativeUnavailable()
        const name=relative?relative+"/"+entry.name:entry.name,file=path.join(directory,name)
        if(entry.isDirectory()){await walk(name);continue}
        const item=expected.get(name);if(!item)nativeUnavailable()
        const before=await fs.lstat(file);if(before.size>16*1024*1024)nativeUnavailable()
        let digest:string,size=0
        if(item.mode==="120000"){
          if(!before.isSymbolicLink())nativeUnavailable()
          const data=await fs.readlink(file,{encoding:"buffer"});size=data.length
          digest=createHash(algorithm).update(Buffer.from(`blob ${size}\0`)).update(data).digest("hex")
        }else{
          if(!before.isFile()||Boolean(before.mode&0o111)!==(item.mode==="100755"))nativeUnavailable()
          const handle=await fs.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
          try{
            const opened=await handle.stat();if(opened.dev!==before.dev||opened.ino!==before.ino)nativeUnavailable()
            const hash=createHash(algorithm).update(Buffer.from(`blob ${before.size}\0`)),buffer=Buffer.alloc(65536)
            for(;;){
              if(signal.aborted)nativeUnavailable()
              const next=await handle.read(buffer,0,buffer.length,null);if(!next.bytesRead)break
              size+=next.bytesRead;if(size>before.size)nativeUnavailable();hash.update(buffer.subarray(0,next.bytesRead))
            }
            digest=hash.digest("hex")
          }finally{await handle.close()}
        }
        bytes+=size;if(bytes>64*1024*1024)nativeUnavailable()
        const after=await fs.lstat(file)
        if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||
          size!==before.size||digest!==item.oid)nativeUnavailable()
        expected.delete(name)
      }
    }
    await walk("");if(expected.size)nativeUnavailable()
    if(await text(directory,["rev-parse","--verify","HEAD^{commit}"])!==snapshot.commit.hex||
      await text(directory,["rev-parse","--verify","HEAD^{tree}"])!==snapshot.tree.hex)nativeUnavailable()
  }
  /** Linux read-only observation of a clean worktree and the exact Git-generated binary diff.
   * This is not writer fencing, a service fact, result acceptance, or proof of semantic scope. */
  async observeDiff(directory:string,source:string,base:GitSnapshot,result:GitSnapshot,signal:AbortSignal):Promise<GitDiffObservation>{
    const capture=(s:GitSnapshot):GitSnapshot=>Object.freeze({...s,commit:Object.freeze({...s.commit}),tree:Object.freeze({...s.tree})})
    base=capture(base);result=capture(result)
    if(base.repositoryId!==result.repositoryId||base.commit.algorithm!==result.commit.algorithm||
      base.dirtyContentDigest!==null||result.dirtyContentDigest!==null)nativeUnavailable()
    await this.qualifySource(source,base,signal)
    await this.qualifySource(source,result,signal)
    await this.verify(directory,source,result,signal)
    await this.run(directory,["merge-base","--is-ancestor",base.commit.hex,result.commit.hex],signal)
    const bytes=await this.run(directory,["diff","--no-ext-diff","--no-textconv","--no-color","--binary","--full-index",
      base.commit.hex,result.commit.hex,"--"],signal)
    await this.verify(directory,source,result,signal)
    const captured=Buffer.from(bytes),sha256=createHash("sha256").update(captured).digest("hex")
    return Object.freeze({base,result,sha256,byteLength:captured.length,get bytes(){return Buffer.from(captured)}})
  }
}
