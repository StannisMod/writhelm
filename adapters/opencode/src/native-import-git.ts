// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import {execFile} from "node:child_process"
import {createHash,randomUUID} from "node:crypto"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {nativeUnavailable,uuidPattern} from "./native-runtime-client.js"
import {observeSystemGit} from "./linux-system-git.js"
import {contextJSON} from "./native-context-codec.js"

type Item={sourceId:string;intentId:string;evidence:string;path:string;before:string;after:string|null}
export type ImportGitPlan={formatVersion:1;projectId:string;importId:string;rootBinding:string;cleanupPlan:string;sources:Item[]}
export const importGitContext=(p:ImportGitPlan)=>hash(contextJSON({projectId:p.projectId,importId:p.importId,
  rootBinding:p.rootBinding,cleanupPlan:p.cleanupPlan}))
type Base={repositoryId:string;algorithm:"sha1"|"sha256";head:string;tree:string;ref:string;gitIdentity:string}|null
const hash=(b:Uint8Array|string)=>createHash("sha256").update(b).digest("hex")
/** Linux cooperative Git adapter. No checkout/reset/add-all/filters or user-file
 * writes. Unknown dispatched writes stay held, never automatically retried. */
export class NativeImportGit {
  private repositoryRoot:string|undefined
  /** Shared project resource mutex, not a planner lock. Never steal an unknown
   * writer's lock after process death; explicit recovery qualification is required. */
  async exclusiveResource<T>(operation:()=>Promise<T>):Promise<T>{
    const lock=path.join(path.dirname(this.custody.root),".import-resource-"+hash(this.custody.root))
    await fs.mkdir(lock,{mode:0o700})
    try{return await operation()}
    finally{await fs.rmdir(lock)}
  }
  constructor(private readonly source:string,private readonly projectId:string,
    private readonly custody:LinuxNativeCustody,private readonly temporaryRoot:string,
    private readonly admit:(id:string)=>Promise<ImportGitPlan>){
    if(!uuidPattern.test(projectId)||![source,temporaryRoot].every(p=>path.isAbsolute(p)&&path.resolve(p)===p)||
      source===temporaryRoot||temporaryRoot.startsWith(source+path.sep)||source.startsWith(temporaryRoot+path.sep))nativeUnavailable()
  }
  private async run(args:string[],input?:Buffer,index?:string,directory=this.repositoryRoot??this.source):Promise<Buffer>{
    if(process.platform!=="linux"||await fs.realpath(this.source)!==this.source)nativeUnavailable()
    const git="/usr/bin/git" // explicit Linux system-Git adapter, not a portable PATH fallback
    await observeSystemGit(git,AbortSignal.timeout(9000))
    return new Promise((resolve,reject)=>{
      const child=execFile(git,["--no-replace-objects","-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false",
        "-c","commit.gpgsign=false","-c","gc.auto=0","-c","maintenance.auto=false",
        "-c","protocol.allow=never","-C",directory,...args],
      {encoding:"buffer",maxBuffer:8*1024*1024,timeout:10000,env:{
        PATH:"/usr/bin:/bin",LANG:"C",LC_ALL:"C",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",
        GIT_TERMINAL_PROMPT:"0",GIT_OPTIONAL_LOCKS:"0",GIT_LITERAL_PATHSPECS:"1",GIT_NO_REPLACE_OBJECTS:"1",
        GIT_AUTHOR_NAME:"Writhelm import",GIT_AUTHOR_EMAIL:"import@writhelm.invalid",
        GIT_COMMITTER_NAME:"Writhelm import",GIT_COMMITTER_EMAIL:"import@writhelm.invalid",
        GIT_AUTHOR_DATE:"2000-01-01T00:00:00Z",GIT_COMMITTER_DATE:"2000-01-01T00:00:00Z",
        ...(index?{GIT_INDEX_FILE:index}:{})}},
      (error,stdout,stderr)=>{
        if(error)reject(Object.assign(Error("import Git unavailable or outcome unknown"),{
          notRepository:error.code===128&&stderr.toString().startsWith("fatal: not a git repository")}))
        else resolve(stdout)
      })
      child.stdin?.on("error",()=>{})
      child.stdin?.end(input)
    })
  }
  private async text(args:string[]){return (await this.run(args)).toString("utf8").trim()}
  private gitPath(file:string){
    if(!this.repositoryRoot)nativeUnavailable()
    const prefix=path.relative(this.repositoryRoot,this.source)
    return prefix?prefix+"/"+file:file
  }
  private async repository():Promise<boolean>{
    try {
      const root=(await this.run(["rev-parse","--show-toplevel"],undefined,undefined,this.source)).toString("utf8").trim()
      if(await fs.realpath(root)!==root||this.source!==root&&!this.source.startsWith(root+path.sep)||
        this.repositoryRoot!==undefined&&this.repositoryRoot!==root)nativeUnavailable()
      await this.custody.requireOutside(root)
      if(this.temporaryRoot===root||this.temporaryRoot.startsWith(root+path.sep)||
        root.startsWith(this.temporaryRoot+path.sep))nativeUnavailable()
      this.repositoryRoot=root
      return true
    }catch(error){if((error as {notRepository?:boolean}).notRepository)return false;throw error}
  }
  private async gitIdentity(){
    const directory=await this.text(["rev-parse","--absolute-git-dir"])
    if(await fs.realpath(directory)!==directory)nativeUnavailable()
    const s=await fs.lstat(directory)
    if(!s.isDirectory()||s.isSymbolicLink())nativeUnavailable()
    const grafts=await this.text(["rev-parse","--git-path","info/grafts"])
    try {await fs.lstat(path.resolve(this.repositoryRoot??this.source,grafts));nativeUnavailable()}
    catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error}
    return `${directory}:${s.dev}:${s.ino}`
  }
  /** Called before the first destructive cleanup, never first inferred after it. */
  async captureBase(importId:string,context:string):Promise<void>{
    if(!uuidPattern.test(importId)||!/^[0-9a-f]{64}$/.test(context))nativeUnavailable()
    const key=importId+":"+context
    if(await this.custody.read("import-git-base",key)!==undefined)return
    let base:Base=null
    if(await this.repository()){
      const algorithm=await this.text(["rev-parse","--show-object-format"])
      if(algorithm!=="sha1"&&algorithm!=="sha256")nativeUnavailable()
      const ref=await this.text(["symbolic-ref","-q","HEAD"])
      if(!ref.startsWith("refs/heads/"))nativeUnavailable()
      base={repositoryId:randomUUID(),algorithm,head:await this.text(["rev-parse","--verify","HEAD^{commit}"]),
        tree:await this.text(["rev-parse","--verify","HEAD^{tree}"]),ref,gitIdentity:await this.gitIdentity()}
      if(await this.text(["rev-parse","HEAD"])!==base.head)nativeUnavailable()
    }
    await this.custody.retain("import-git-base",key,JSON.stringify(base))
  }
  private async base(importId:string,context:string):Promise<Base>{
    const raw=await this.custody.read("import-git-base",importId+":"+context)
    if(raw===undefined)nativeUnavailable()
    const b=JSON.parse(raw) as Base
    if(b!==null){
      const n=b.algorithm==="sha1"?40:b.algorithm==="sha256"?64:0
      if(!n||!uuidPattern.test(b.repositoryId)||![b.head,b.tree].every(x=>new RegExp(`^[0-9a-f]{${n}}$`).test(x))||
        typeof b.ref!=="string"||!b.ref.startsWith("refs/heads/")||/[\x00-\x20\x7f]/.test(b.ref)||
        typeof b.gitIdentity!=="string")nativeUnavailable()
    }
    return b
  }
  private async checkFiles(plan:ImportGitPlan){
    for(const s of plan.sources){
      if(!s.path||s.path.startsWith("/")||s.path.includes("\\")||s.path.includes(":")||
        s.path.split("/").some(p=>!p||p==="."||p===".."||p.toLowerCase()===".git")||
        /[\x00-\x1f\x7f]/.test(s.path))nativeUnavailable()
      let parent=this.source
      for(const component of s.path.split("/").slice(0,-1)){
        parent=path.join(parent,component)
        const directory=await fs.lstat(parent)
        if(!directory.isDirectory()||directory.isSymbolicLink())nativeUnavailable()
      }
      const file=path.join(this.source,s.path)
      if(s.after===null){
        try {await fs.lstat(file);nativeUnavailable()}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e}
      }else{
        const st=await fs.lstat(file)
        if(!st.isFile()||st.isSymbolicLink()||st.size>1024*1024||st.nlink!==1||hash(await fs.readFile(file))!==s.after)nativeUnavailable()
      }
    }
  }
  async checkpoint(importId:string):Promise<string>{
    return this.exclusiveResource(()=>this.checkpointLocked(importId))
  }
  private async checkpointLocked(importId:string):Promise<string>{
    let claim:string|undefined
    try{return await this.checkpointOnce(importId,key=>{claim=key})}
    finally {
      // This caller owns the atomic attempt. Every spawned mutating Git command
      // has settled before this point; a process crash cannot manufacture it.
      if(claim!==undefined)await this.custody.retain("import-git-closed",claim,JSON.stringify({key:claim,writerClosed:true}))
    }
  }
  private async checkpointOnce(importId:string,claimed:(key:string)=>void):Promise<string>{
    if(!uuidPattern.test(importId))nativeUnavailable()
    const p=await this.admit(importId)
    if(p.importId!==importId||p.projectId!==this.projectId||!p.sources.length||p.sources.length>4096||
      !/^[0-9a-f]{64}$/.test(p.cleanupPlan)||new Set(p.sources.map(s=>s.path)).size!==p.sources.length)nativeUnavailable()
    const plan=JSON.stringify(p)
    const key=importId+":"+p.cleanupPlan,context=importGitContext(p)
    await this.custody.retain("import-git-plan",key,plan)
    const settled=await this.custody.read("import-git-receipt",key)
    if(settled!==undefined)return settled // no second HEAD/index write after lost reply
    if(await this.custody.read("import-git-dispatch",key)!==undefined)nativeUnavailable()
    const base=await this.base(importId,context)
    for(const s of p.sources){
      const receipt=await this.custody.read("import-cleanup-receipt",s.intentId)
      if(receipt===undefined||hash(receipt)!==s.evidence)nativeUnavailable()
    }
    await this.checkFiles(p)
    if(base===null){
      if(await this.repository())nativeUnavailable()
      const receipt=JSON.stringify({kind:"not-a-git-project",cleanupPlan:p.cleanupPlan,
        repositoryId:null,base:null,commit:null,tree:null})
      await this.custody.retain("import-git-receipt",key,receipt);return receipt
    }
    if(!await this.repository()||await this.gitIdentity()!==base.gitIdentity||await this.text(["rev-parse","HEAD"])!==base.head||
      await this.text(["symbolic-ref","-q","HEAD"])!==base.ref)nativeUnavailable()
    // Atomic create-once claim across native processes. A lost preparation reply
    // must not start a second Git writer that races the private temporary index.
    // Unsettled attempts remain held until explicit qualified recovery/fencing.
    if(!await this.custody.retain("import-git-attempt",key,plan))nativeUnavailable()
    claimed(key)
    const edits:Buffer[]=[],indexBefore=new Map<string,string>()
    for(const s of p.sources){
      const file=this.gitPath(s.path)
      const rows=(await this.run(["ls-tree","-z",base.head,"--",file])).toString("utf8")
      const staged=(await this.run(["ls-files","--stage","-z","--",file])).toString("utf8")
      indexBefore.set(file,staged)
      if(!rows){if(staged)nativeUnavailable();continue} // never add untracked owner content
      const match=/^(100644|100755) blob ([0-9a-f]+)\t([^\0]+)\0$/.exec(rows)
      if(!match||match[3]!==file||staged!==`${match[1]} ${match[2]} 0\t${file}\0`)nativeUnavailable()
      const original=hash(await this.run(["cat-file","blob",match[2]!]))
      if(original===s.after)continue // already committed cleanup from a preceding plan
      if(original!==s.before)nativeUnavailable()
      if(s.after===null)edits.push(Buffer.from(`0 ${"0".repeat(base.head.length)}\t${file}\0`))
      else {
        const bytes=await fs.readFile(path.join(this.source,s.path))
        if(hash(bytes)!==s.after)nativeUnavailable()
        const blob=(await this.run(["hash-object","-w","--stdin","--no-filters"],bytes)).toString().trim()
        edits.push(Buffer.from(`${match[1]} ${blob}\t${file}\0`))
      }
    }
    await new LinuxNativeCustody(this.temporaryRoot,[this.source]).initialize()
    await this.custody.requireOutside(this.temporaryRoot)
    const temporary=path.join(this.temporaryRoot,importId+"-"+p.cleanupPlan),index=path.join(temporary,"index")
    await new LinuxNativeCustody(temporary,[this.source]).initialize()
    await this.run(["read-tree",base.head],undefined,index)
    if(edits.length)await this.run(["update-index","-z","--index-info"],Buffer.concat(edits),index)
    const tree=(await this.run(["write-tree"],undefined,index)).toString().trim()
    const commit=(await this.run(["commit-tree",tree,"-p",base.head,"-m",`Import cleanup ${importId}`])).toString().trim()
    const receipt=JSON.stringify({kind:"clean-owned-cleanup-commit",cleanupPlan:p.cleanupPlan,repositoryId:base.repositoryId,
      base:{algorithm:base.algorithm,hex:base.head},commit:{algorithm:base.algorithm,hex:commit},tree:{algorithm:base.algorithm,hex:tree}})
    await this.custody.retain("import-git-prepared",key,receipt)
    // Recapture current authority and exact source before mutating refs/index.
    if(JSON.stringify(await this.admit(importId))!==plan)nativeUnavailable()
    await this.checkFiles(p)
    for(const [file,expected] of indexBefore)
      if((await this.run(["ls-files","--stage","-z","--",file])).toString("utf8")!==expected)nativeUnavailable()
    if(!await this.repository()||await this.gitIdentity()!==base.gitIdentity||await this.text(["rev-parse","HEAD"])!==base.head||
      await this.text(["symbolic-ref","-q","HEAD"])!==base.ref)nativeUnavailable()
    await this.custody.retain("import-git-dispatch",key,receipt)
    await this.run(["update-ref",base.ref,commit,base.head])
    if(await this.text(["symbolic-ref","-q","HEAD"])!==base.ref||
      await this.text(["rev-parse","HEAD"])!==commit)nativeUnavailable()
    // Git's own index lock and atomic index publication preserve every other
    // staged entry. Only explicit verified owned paths are updated, never add -A.
    if(edits.length)await this.run(["update-index","-z","--index-info"],Buffer.concat(edits))
    await this.custody.retain("import-git-receipt",key,receipt)
    return receipt
  }
  async safeToTransfer(importId:string):Promise<boolean>{
    for(const entry of await this.custody.scan("import-git-attempt")){
      const p=JSON.parse(entry.raw) as ImportGitPlan
      if(p.importId!==importId)continue
      const key=importId+":"+p.cleanupPlan
      if(hash(key)!==entry.keyDigest)nativeUnavailable()
      if(await this.custody.read("import-git-receipt",key)!==undefined)continue
      const closed=await this.custody.read("import-git-closed",key)
      if(closed===undefined)return false
      const f=JSON.parse(closed)
      if(f.key!==key||f.writerClosed!==true)nativeUnavailable()
    }
    return true
  }
  /** Fresh readiness only, no H1 callback and no write/retry during audit/read. */
  async proof(importId:string,cleanupPlan:string):Promise<string|null>{
    if(!uuidPattern.test(importId)||!/^[0-9a-f]{64}$/.test(cleanupPlan))nativeUnavailable()
    const key=importId+":"+cleanupPlan
    const raw=await this.custody.read("import-git-receipt",key)
    if(raw===undefined)return null
    const r=JSON.parse(raw)
    if(r.cleanupPlan!==cleanupPlan)nativeUnavailable()
    const plan=await this.custody.read("import-git-plan",key)
    if(plan===undefined)nativeUnavailable()
    try{await this.checkFiles(JSON.parse(plan) as ImportGitPlan)}catch{return null}
    if(r.kind==="not-a-git-project")return await this.repository()?null:raw
    if(r.kind!=="clean-owned-cleanup-commit"||!await this.repository())nativeUnavailable()
    const base=await this.base(importId,importGitContext(JSON.parse(plan) as ImportGitPlan))
    if(!base||await this.gitIdentity()!==base.gitIdentity)nativeUnavailable()
    if(r.repositoryId!==base.repositoryId||r.base?.hex!==base.head||r.base?.algorithm!==base.algorithm||
      r.commit?.algorithm!==base.algorithm||r.tree?.algorithm!==base.algorithm||
      await this.text(["rev-list","--parents","-n","1",r.commit.hex])!==`${r.commit.hex} ${base.head}`)nativeUnavailable()
    const items=(JSON.parse(plan) as ImportGitPlan).sources
    const changed=(await this.run(["diff-tree","--no-commit-id","--name-only","-r","-z",base.head,r.commit.hex]))
      .toString("utf8").split("\0").filter(Boolean)
    if(changed.some(file=>!items.some(s=>this.gitPath(s.path)===file)))nativeUnavailable()
    for(const s of items){
      const file=this.gitPath(s.path)
      const before=(await this.run(["ls-tree","-z",base.head,"--",file])).toString("utf8")
      const after=(await this.run(["ls-tree","-z",r.commit.hex,"--",file])).toString("utf8")
      if(!before){if(after)nativeUnavailable();continue}
      const b=/^(100644|100755) blob ([0-9a-f]+)\t([^\0]+)\0$/.exec(before)
      if(!b||b[3]!==file)nativeUnavailable()
      const original=hash(await this.run(["cat-file","blob",b[2]!]))
      if(original!==s.before&&original!==s.after)nativeUnavailable()
      if(s.after===null){if(after)nativeUnavailable()}
      else {
        const a=/^(100644|100755) blob ([0-9a-f]+)\t([^\0]+)\0$/.exec(after)
        if(!a||a[1]!==b[1]||a[3]!==file||hash(await this.run(["cat-file","blob",a[2]!]))!==s.after)nativeUnavailable()
      }
    }
    if((await this.run(["status","--porcelain=v1","--untracked-files=all"])).length)return null
    await this.run(["merge-base","--is-ancestor",r.commit.hex,"HEAD"])
    if(await this.text(["rev-parse",`${r.commit.hex}^{tree}`])!==r.tree.hex)nativeUnavailable()
    return raw
  }
}
