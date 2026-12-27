// SPDX-License-Identifier: AGPL-3.0-only
import {spawn} from "node:child_process"
import path from "node:path"
import {ProjectPreparationHold} from "./project-preparation.js"

export type CheckCompatibility="linux-env-v1"|"linux-node-test-v1"|"linux-python-unittest-v1"|"linux-npm-v1"
export type CheckProbeOptions=Readonly<{path?:string}>

export const checkSystemPathDirectories:readonly string[]=["/usr/bin","/bin"]

/** Safe PATH segment: non-empty absolute path, no NUL or other control characters. */
export function isSafeCheckPathSegment(segment:unknown):segment is string{
  return typeof segment==="string"&&segment.length>0&&path.isAbsolute(segment)&&!/[\u0000-\u001f\u007f]/.test(segment)
}

/** Validated list of segments from a colon-delimited PATH string, or undefined when malformed. */
export function checkPathSegments(value:unknown):string[]|undefined{
  if(typeof value!=="string"||!value.length)return undefined
  const raw=value.split(path.delimiter)
  if(raw.some(segment=>!isSafeCheckPathSegment(segment)))return undefined
  return raw.map(segment=>path.resolve(segment))
}

/** Deterministic PATH join: preserves first-seen segment order, deduplicates, and ensures
 * /usr/bin and /bin are present at the tail. Used identically by preparation and execution. */
export function normalizeCheckPath(segments:readonly string[]):string{
  const seen=new Set<string>(),out:string[]=[]
  for(const segment of segments){
    if(!isSafeCheckPathSegment(segment))
      throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE",
        "PROJECT_CHECK_EXECUTABLE_UNAVAILABLE: check PATH segments must be absolute paths without control characters")
    const resolved=path.resolve(segment)
    if(!seen.has(resolved)){seen.add(resolved);out.push(resolved)}
  }
  for(const system of checkSystemPathDirectories)if(!seen.has(system)){seen.add(system);out.push(system)}
  return out.join(path.delimiter)
}

/** Shared check PATH rule: node/toolchain directories first, then existing environment.PATH
 * segments, then safe system directories (/usr/bin, /bin), deduplicated. */
export function checkExecutionPath(environmentPath?:string,preferredDirectories:readonly string[]=[]):string{
  const existing=environmentPath===undefined?[]:checkPathSegments(environmentPath)
  if(existing===undefined)
    throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE",
      "PROJECT_CHECK_EXECUTABLE_UNAVAILABLE: profile check PATH must contain only non-empty absolute segments without control characters")
  return normalizeCheckPath([...preferredDirectories,...existing])
}

/** Validate an explicit probe PATH and return it verbatim (never silently rewritten for spawn). */
function explicitProbePath(value:unknown):string{
  if(typeof value!=="string"||!value.length||value.includes("\0"))
    throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE",
      "PROJECT_CHECK_EXECUTABLE_UNAVAILABLE: probe PATH must be a non-empty string without NUL bytes")
  if(value.split(path.delimiter).some(segment=>!isSafeCheckPathSegment(segment)))
    throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE",
      "PROJECT_CHECK_EXECUTABLE_UNAVAILABLE: probe PATH segments must be non-empty absolute paths without control characters")
  return value
}

/** Operation capability observation, not an executable sandbox or immutable attestation. No file,
 * network, project script or dependency-install effect. Ordinary compatible OS updates need no
 * hash repinning. Actual check execution/results retain their separate exact-run admission. */
export function observeCheckExecutable(file:string,profile:CheckCompatibility,signal:AbortSignal,options?:CheckProbeOptions):Promise<void>
export function observeCheckExecutable(file:string,profile:CheckCompatibility,options?:CheckProbeOptions):Promise<void>
export async function observeCheckExecutable(file:string,profile:CheckCompatibility,
  signalOrOptions:AbortSignal|CheckProbeOptions=new AbortController().signal,maybeOptions?:CheckProbeOptions):Promise<void>{
  const isSignal=typeof (signalOrOptions as AbortSignal|undefined)?.aborted==="boolean"&&
    typeof (signalOrOptions as AbortSignal|undefined)?.addEventListener==="function"
  const signal=isSignal?signalOrOptions as AbortSignal:new AbortController().signal
  const options=isSignal?maybeOptions:signalOrOptions as CheckProbeOptions|undefined
  if(process.platform!=="linux"||signal.aborted)throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
  const specifications={
    "linux-env-v1":{args:["--help"],accept:(s:string)=>/Usage:.*env/.test(s)&&s.includes("--ignore-environment")},
    "linux-node-test-v1":{args:["--help"],accept:(s:string)=>/Usage: node/.test(s)&&/--test\s/.test(s)},
    "linux-python-unittest-v1":{args:["-I","-m","unittest","--help"],accept:(s:string)=>s.includes("unittest")&&s.includes("discover")},
    "linux-npm-v1":{args:["--version"],accept:(s:string)=>/^(?:[89]|[1-9][0-9]+)\.[0-9]+\.[0-9]+/.test(s.trim())},
  } as const
  const selected=specifications[profile]
  if(!selected)throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
  const probePath=options?.path===undefined?path.dirname(process.execPath)+":/usr/bin:/bin":explicitProbePath(options.path)
  // npm >= 11 refuses user and global config resolving to the same file (e.g. both /dev/null:
  // 'double-loading config "/dev/null" as "global", previously loaded as "user"'). Keep user and
  // global npmrc paths distinct and nonexistent under nonexistent HOME so host ~/.npmrc is never read.
  const output=await new Promise<string>((resolve,reject)=>{
    const child=spawn(file,[...selected.args],{cwd:"/",env:{PATH:probePath,LANG:"C",HOME:"/nonexistent",
      NPM_CONFIG_USERCONFIG:"/nonexistent/writhelm-user-npmrc",NPM_CONFIG_GLOBALCONFIG:"/nonexistent/writhelm-global-npmrc",
      NPM_CONFIG_UPDATE_NOTIFIER:"false"},
      signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),stdio:["ignore","pipe","pipe"]})
    const chunks:Buffer[]=[];let size=0,overflow=false
    for(const stream of [child.stdout,child.stderr])stream.on("data",(data:Buffer)=>{
      size+=data.length;if(size>131072){overflow=true;child.kill()}else chunks.push(data)
    })
    child.on("error",reject)
    child.on("close",code=>code===0&&!overflow?resolve(Buffer.concat(chunks).toString("utf8")):
      reject(new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")))
  })
  if(!selected.accept(output))throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_INCOMPATIBLE")
}
