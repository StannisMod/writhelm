// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import {constants} from "node:fs"
import path from "node:path"
import {createHash} from "node:crypto"
import {isLosslessNumber} from "lossless-json"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {contextJSON} from "./native-context-codec.js"
import {decodeProjectCheckProfile,maximumProjectCheckTimeoutMillis} from "./native-project-checks.js"
import {ProjectPreparationHold,type PreparationScope,preparationIdentity} from "./project-preparation.js"
import {observeCheckExecutable,checkExecutionPath,isSafeCheckPathSegment,type CheckCompatibility} from "./project-check-executable.js"
import {exactJSON} from "./strict-json.js"

export const projectCheckRecipes=["node-test","python-unittest","npm-test","npm-build"] as const
export type ProjectCheckRecipe=typeof projectCheckRecipes[number]

/** Optional trusted installation/plugin toolchain configuration. Never supplied by model tool input:
 * prepare_checks model input remains exactly {intentId, recipes}. */
export type ProjectCheckToolchainOptions=Readonly<{
  signal?:AbortSignal;authorize?:()=>Promise<void>;
  toolchainDirectories?:readonly string[];toolchainConfigFile?:string
}>

const sha256=(value:string)=>createHash("sha256").update(value).digest("hex")
const policyWithoutNativeProjectId=(raw:string)=>{const value={...JSON.parse(raw) as Record<string,unknown>};delete value.nativeProjectId;return contextJSON(value)}
/** OpenCode can adopt a directory's git root-commit project ID after git init, changing session projectID
 * for the exact same sourceRoot. Re-bind only nativeProjectId through explicit prepare_checks authorization,
 * only when the complete protected policy (executables/pins, argv, env, timeouts, roots) is unchanged and no
 * template profile exists; every other policy difference remains PROJECT_CHECK_POLICY_CONFLICT. */
async function pinProfileForDeployment(deployment:LinuxNativeCustody,raw:string,signal:AbortSignal):Promise<void>{
  const explicit=await deployment.read("project-check-profile","current"),template=await deployment.read("project-check-template","current")
  if(template!==undefined)throw new ProjectPreparationHold("PROJECT_CHECK_POLICY_CONFLICT")
  if(explicit===undefined){await deployment.retain("project-check-profile","current",raw);return}
  if(explicit===raw)return
  decodeProjectCheckProfile(explicit)
  if(policyWithoutNativeProjectId(explicit)!==policyWithoutNativeProjectId(raw))
    throw new ProjectPreparationHold("PROJECT_CHECK_POLICY_CONFLICT")
  if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
  const replaced=await deployment.replace("project-check-profile","current",sha256(explicit),raw)
  if(!replaced||await deployment.read("project-check-profile","current")!==raw)
    throw new ProjectPreparationHold("PROJECT_CHECK_POLICY_CONFLICT")
}

const configInvalid=(reason:string):never=>{throw new ProjectPreparationHold("PROJECT_CHECK_TOOLCHAIN_CONFIG_INVALID",
  `PROJECT_CHECK_TOOLCHAIN_CONFIG_INVALID: ${reason}. Owner action: fix or remove the trusted project-check-toolchain.json file (formatVersion 1, absolute toolchainDirectories, mode without group/other write).`)}

/** Deterministic path of the trusted on-disk toolchain configuration read on EVERY prepareProjectChecks
 * discovery call (no process restart and no serve env change needed when its contents change).
 * Precedence: options.toolchainConfigFile > WRITHELM_CHECK_TOOLCHAIN_CONFIG >
 * $WRITHELM_PRIMARY_ROOT/project-check-toolchain.json (when WRITHELM_PRIMARY_ROOT is set) >
 * <scope.root>/project-check-toolchain.json. */
export function projectCheckToolchainConfigFile(scopeRoot:string,options:Pick<ProjectCheckToolchainOptions,"toolchainConfigFile">={}):string{
  const fromPath=(value:unknown,source:string):string=>{
    if(typeof value!=="string"||!isSafeCheckPathSegment(value)||value.includes("\0")||value.length>4096)
      return configInvalid(`${source} must be an absolute path without control characters`)
    return path.resolve(value)
  }
  if(options.toolchainConfigFile!==undefined)return fromPath(options.toolchainConfigFile,"options.toolchainConfigFile")
  if(process.env.WRITHELM_CHECK_TOOLCHAIN_CONFIG!==undefined)
    return fromPath(process.env.WRITHELM_CHECK_TOOLCHAIN_CONFIG,"WRITHELM_CHECK_TOOLCHAIN_CONFIG")
  if(process.env.WRITHELM_PRIMARY_ROOT!==undefined&&process.env.WRITHELM_PRIMARY_ROOT.length){
    if(!path.isAbsolute(process.env.WRITHELM_PRIMARY_ROOT))return configInvalid("WRITHELM_PRIMARY_ROOT must be an absolute path when set")
    return path.join(path.resolve(process.env.WRITHELM_PRIMARY_ROOT),"project-check-toolchain.json")
  }
  return path.join(path.resolve(scopeRoot),"project-check-toolchain.json")
}

function validDirectoryList(value:unknown,source:string):string[]{
  if(!Array.isArray(value)||value.length>64||
    value.some(entry=>!isSafeCheckPathSegment(entry)||entry.length>4096))
    return configInvalid(`${source} must be an array of at most 64 absolute path strings without control characters`)
  return value.map(entry=>path.resolve(entry))
}

async function readToolchainConfigFile(file:string):Promise<string[]>{
  // Immediate parent directory must not be group/other writable (root-owned sticky dirs excepted).
  let parentStat
  try{parentStat=await fs.lstat(path.dirname(file))}
  catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return [];throw error}
  if(!parentStat.isDirectory()||parentStat.isSymbolicLink()||
    (parentStat.mode&0o022&&!(parentStat.uid===0&&(parentStat.mode&0o1000)))||
    (parentStat.uid!==0&&parentStat.uid!==process.getuid!()))
    return configInvalid("configuration parent directory is missing, a symlink, or writable by group/others")

  let handle:fs.FileHandle
  try{handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)}
  catch(error){
    if((error as NodeJS.ErrnoException).code==="ENOENT")return []
    return configInvalid("configuration file is unreadable or is a symlink (O_NOFOLLOW required)")
  }
  try{
    const before=await handle.stat()
    if(!before.isFile()||before.uid!==process.getuid!()||(before.mode&0o022)!==0||before.nlink!==1||
      before.size<1||before.size>16384)
      return configInvalid("configuration file must be a single-link regular file owned by this user, not group/other writable, 1..16384 bytes")
    const bytes=await handle.readFile()
    const after=await handle.stat()
    if(before.ino!==after.ino||before.dev!==after.dev||bytes.length!==before.size||
      before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)
      return configInvalid("configuration file changed while being read")
    let text:string
    try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes)}catch{return configInvalid("configuration file is not valid UTF-8")}
    // Reject duplicate object keys even when their values are equal (lossless-json only reports unequal ones).
    const keySets:Array<Set<string>|null>=[]
    for(let i=0;i<text.length;i++){
      if(text[i]==='"'){
        const start=i++
        while(i<text.length&&text[i]!=='"'){if(text[i]==="\\")i++;i++}
        let next=i+1;while(next<text.length&&/\s/.test(text[next]!))next++
        if(text[next]===":"){
          const keys=keySets[keySets.length-1],key=JSON.parse(text.slice(start,i+1)) as string
          if(!keys||keys.has(key))return configInvalid("configuration JSON contains duplicate object keys")
          keys.add(key)
        }
      }else if(text[i]==="{")keySets.push(new Set())
      else if(text[i]==="[")keySets.push(null)
      else if(text[i]==="}"||text[i]==="]")keySets.pop()
    }
    let value:any
    try{value=exactJSON(text,()=>{throw new ProjectPreparationHold("PROJECT_CHECK_TOOLCHAIN_CONFIG_INVALID")})}
    catch(error){
      if(error instanceof ProjectPreparationHold&&error.code!=="PROJECT_CHECK_TOOLCHAIN_CONFIG_INVALID")throw error
      return configInvalid("configuration file is not strict JSON (duplicate keys, comments, trailing data or bad syntax refused)")
    }
    if(!value||typeof value!=="object"||Array.isArray(value))return configInvalid("top-level JSON value must be an object")
    if(Object.keys(value).sort().join(",")!=="formatVersion,toolchainDirectories")
      return configInvalid('object must have exactly the keys "formatVersion" and "toolchainDirectories" (no extra keys)')
    if(!isLosslessNumber(value.formatVersion)||value.formatVersion.value!=="1")
      return configInvalid("formatVersion must be the integer 1")
    return validDirectoryList(value.toolchainDirectories,"toolchainDirectories")
  }finally{await handle.close()}
}

/** Trusted toolchain directories in stable priority order: internal options, on-disk JSON config file
 * (re-read every call), then optional WRITHELM_CHECK_TOOLCHAIN_DIRS env channel. Deduped by resolved path. */
export async function trustedToolchainDirectories(scopeRoot:string,options:ProjectCheckToolchainOptions={}):Promise<string[]>{
  if(process.platform!=="linux")return []
  const fromOptions=options.toolchainDirectories===undefined?[]:validDirectoryList(options.toolchainDirectories,"options.toolchainDirectories")
  const configFile=projectCheckToolchainConfigFile(scopeRoot,options)
  const fromFile=await readToolchainConfigFile(configFile)
  let fromEnv:string[]=[]
  if(process.env.WRITHELM_CHECK_TOOLCHAIN_DIRS!==undefined){
    if(!process.env.WRITHELM_CHECK_TOOLCHAIN_DIRS.length)configInvalid("WRITHELM_CHECK_TOOLCHAIN_DIRS, when set, must not be empty")
    fromEnv=process.env.WRITHELM_CHECK_TOOLCHAIN_DIRS.split(path.delimiter)
      .map(entry=>{if(!isSafeCheckPathSegment(entry))return configInvalid("WRITHELM_CHECK_TOOLCHAIN_DIRS entries must be non-empty absolute paths");return path.resolve(entry)})
  }
  const seen=new Set<string>(),out:string[]=[]
  for(const dir of [...fromOptions,...fromFile,...fromEnv])if(!seen.has(dir)){seen.add(dir);out.push(dir)}
  return out
}

const executableUnavailable=(what:string,searched:string,guidance:string)=>new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE",
  `PROJECT_CHECK_EXECUTABLE_UNAVAILABLE: no pinned ${what} passed file-mode, size and capability checks (searched ${searched}). Owner action: ${guidance}`)

/** Fixed trusted Linux recipes. Models select names, never executable paths/argv/environment.
 * Repository tests still run under E-COOP-1, not an arbitrary-shell sandbox claim. No run occurs. */
export async function prepareProjectChecks(scope:PreparationScope,deployment:LinuxNativeCustody,
  custody:LinuxNativeCustody,intentId:string,recipes:readonly ProjectCheckRecipe[],nativeProjectId:string,
  options:ProjectCheckToolchainOptions={}){
  const signal=options.signal??new AbortController().signal
  if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
  if(process.platform!=="linux")throw new ProjectPreparationHold("PROJECT_CHECK_PLATFORM_UNSUPPORTED")
  if(!Array.isArray(recipes)||!recipes.length||recipes.length>projectCheckRecipes.length||
    new Set(recipes).size!==recipes.length||recipes.some(r=>!projectCheckRecipes.includes(r)))throw new ProjectPreparationHold("PROJECT_CHECK_RECIPE_UNSUPPORTED")
  /** pin verifies and probes the canonical realpath and stores that exact canonical path in the profile,
   * so NativeProjectChecks pin(), command and toolchain provenance all reference the same file. */
  const pin=async(file:string,compatibility:CheckCompatibility,probePath?:string)=>{
    const real=await fs.realpath(file),stat=await fs.lstat(real)
    if(!stat.isFile()||stat.mode&0o022||stat.size<1||stat.size>128*1024*1024)throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
    const effectiveProbePath=probePath??checkExecutionPath(undefined,[path.dirname(real)])
    await observeCheckExecutable(real,compatibility,signal,{path:effectiveProbePath})
    return {path:real,sha256:createHash("sha256").update(await fs.readFile(real)).digest("hex"),compatibility}
  }
  await custody.initialize();await deployment.initialize()
  const intent=preparationIdentity(scope,intentId,"checks")
  const result=(profile:any,raw:string)=>({kind:"project-checks-prepared",checks:profile.checks.map((c:any)=>({id:c.id,timeoutMillis:c.timeoutMillis,outputBytes:c.outputBytes})),
    profileDigest:createHash("sha256").update(raw).digest("hex"),executed:false,launchAuthorized:false})
  const original=await custody.read("check-preparation",intent)
  if(original!==undefined){
    const selected=JSON.parse(original)
    if(contextJSON(selected.recipes)!==contextJSON(recipes)||selected.profile.sourceRoot!==scope.workRoot||
      selected.profile.worktreeParent!==scope.worktreeParent)
      throw new ProjectPreparationHold("PROJECT_CHECK_POLICY_CONFLICT")
    const profile={...selected.profile,nativeProjectId}
    const raw=contextJSON(profile)
    decodeProjectCheckProfile(raw)
    const defaultCheckPath=selected.profile.checks.length?checkExecutionPath(selected.profile.checks[0].environment?.PATH):checkExecutionPath(undefined)
    const executables:[any,string][]=[[selected.profile.envExecutable,defaultCheckPath],
      ...selected.profile.checks.map((c:any)=>[c.executable,checkExecutionPath(c.environment?.PATH)] as [any,string])]
    for(const [executable,probePath] of executables){
      const stat=await fs.stat(executable.path)
      if(!stat.isFile()||stat.mode&0o022)throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
      await observeCheckExecutable(executable.path,executable.compatibility,signal,{path:probePath})
    }
    if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
    await options.authorize?.()
    await pinProfileForDeployment(deployment,raw,signal)
    return result(profile,raw)
  }
  // Toolchain config is read on every new preparation (and never from model input). Invalid config is an explicit refusal.
  const toolchainDirs=await trustedToolchainDirectories(scope.root,options)
  const toolchainLabel=toolchainDirs.length?`${toolchainDirs.length} configured toolchain directorie(s)`:"no configured toolchain directories"

  // Deterministic candidate discovery with realpath dedupe (stable order, first fully qualified candidate wins).
  const firstQualified=async(candidates:readonly string[],compatibility:CheckCompatibility,probePath?:string)=>{
    const seenReal=new Set<string>()
    for(const candidate of candidates){
      if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
      let real:string
      try{real=await fs.realpath(candidate)}catch{continue}
      if(seenReal.has(real))continue
      seenReal.add(real)
      try{return await pin(real,compatibility,probePath)}catch{
        if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
      }
    }
    return undefined
  }

  const needsNodeForRecipes=recipes.some(recipe=>recipe!=="python-unittest")
  const nodeCandidates=[
    ...toolchainDirs.flatMap(dir=>[path.join(dir,"node"),path.join(dir,"bin","node")]),
    ...(process.env.PATH??"").split(path.delimiter).filter(directory=>path.isAbsolute(directory)).map(directory=>path.join(directory,"node")),
    process.execPath,
  ]
  const nodePin=needsNodeForRecipes?await firstQualified(nodeCandidates,"linux-node-test-v1"):undefined
  if(needsNodeForRecipes&&nodePin===undefined)
    throw executableUnavailable("Node.js runtime (linux-node-test-v1)",toolchainLabel+", process PATH node entries and process.execPath",
      "stage a Node.js toolchain inside a directory visible in the serve mount namespace with mode & 0o022 == 0 on bin/node (size < 128 MiB) and add that directory (root or bin) to toolchainDirectories in project-check-toolchain.json")

  const profilePath=checkExecutionPath(undefined,nodePin?[path.dirname(nodePin.path)]:[])

  let npmPin:{path:string;sha256:string;compatibility:CheckCompatibility}|undefined
  const findNpm=async()=>{
    if(npmPin)return npmPin
    const nodeRealDir=nodePin?path.dirname(nodePin.path):undefined
    const candidates=[
      ...toolchainDirs.flatMap(dir=>[
        path.join(dir,"npm"),path.join(dir,"bin","npm"),
        path.join(dir,"lib","node_modules","npm","bin","npm-cli.js"),
        path.join(path.dirname(dir),"lib","node_modules","npm","bin","npm-cli.js"),
      ]),
      ...(nodeRealDir?[
        path.join(nodeRealDir,"npm"),path.join(nodeRealDir,"lib","node_modules","npm","bin","npm-cli.js"),
        path.join(path.dirname(nodeRealDir),"lib","node_modules","npm","bin","npm-cli.js"),
      ]:[]),
      "/usr/bin/npm",
    ]
    npmPin=await firstQualified(candidates,"linux-npm-v1",profilePath)
    if(npmPin===undefined)
      throw executableUnavailable("npm CLI (linux-npm-v1)",toolchainLabel+", selected node directory, node sibling lib/node_modules/npm and /usr/bin/npm",
        "ensure the staged toolchain provides a working lib/node_modules/npm/bin/npm-cli.js with mode & 0o022 == 0 and executable shebang node available via the pinned node directory (broken bin/npm shims without ../lib/cli.js are rejected by capability probing)")
    return npmPin
  }

  const checks=[]
  for(const recipe of recipes){
    if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
    if(recipe==="node-test"){
      checks.push({id:recipe,executable:nodePin!,args:["--test"],environment:{PATH:profilePath},
        timeoutMillis:maximumProjectCheckTimeoutMillis,outputBytes:262144})
    }else if(recipe==="python-unittest"){
      const pythonPin=await pin("/usr/bin/python3","linux-python-unittest-v1",profilePath)
        .catch(()=>{if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
          throw executableUnavailable("python3 unittest runtime (linux-python-unittest-v1)","/usr/bin/python3","install python3 at /usr/bin/python3 inside the serve runtime with mode & 0o022 == 0")})
      checks.push({id:recipe,executable:pythonPin,args:["-m","unittest","discover","-s","tests"],environment:{PATH:profilePath},
        timeoutMillis:maximumProjectCheckTimeoutMillis,outputBytes:262144})
    }else {
      const selectedNpm=await findNpm()
      checks.push({id:recipe,executable:selectedNpm,args:recipe==="npm-test"?["test","--offline"]:["run","build","--offline"],
        environment:{PATH:profilePath},timeoutMillis:maximumProjectCheckTimeoutMillis,outputBytes:262144})
    }
  }
  const profile={formatVersion:2,platform:"linux",nativeProjectId,sourceRoot:scope.workRoot,worktreeParent:scope.worktreeParent,
    envExecutable:await pin("/usr/bin/env","linux-env-v1",profilePath),checks}
  const raw=contextJSON(profile)
  decodeProjectCheckProfile(raw)
  if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
  await options.authorize?.()
  await custody.retain("check-preparation",intent,contextJSON({recipes,profile}))
  await pinProfileForDeployment(deployment,raw,signal)
  return result(profile,raw)
}
