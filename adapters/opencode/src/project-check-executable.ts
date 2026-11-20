// SPDX-License-Identifier: AGPL-3.0-only
import {spawn} from "node:child_process"
import path from "node:path"
import {ProjectPreparationHold} from "./project-preparation.js"

export type CheckCompatibility="linux-env-v1"|"linux-node-test-v1"|"linux-python-unittest-v1"|"linux-npm-v1"
/** Operation capability observation, not an executable sandbox or immutable attestation. No file,
 * network, project script or dependency-install effect. Ordinary compatible OS updates need no
 * hash repinning. Actual check execution/results retain their separate exact-run admission. */
export async function observeCheckExecutable(file:string,profile:CheckCompatibility,signal:AbortSignal){
  if(process.platform!=="linux"||signal.aborted)throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
  const specifications={
    "linux-env-v1":{args:["--help"],accept:(s:string)=>/Usage:.*env/.test(s)&&s.includes("--ignore-environment")},
    "linux-node-test-v1":{args:["--help"],accept:(s:string)=>/Usage: node/.test(s)&&/--test\s/.test(s)},
    "linux-python-unittest-v1":{args:["-I","-m","unittest","--help"],accept:(s:string)=>s.includes("unittest")&&s.includes("discover")},
    "linux-npm-v1":{args:["--version"],accept:(s:string)=>/^(?:[89]|[1-9][0-9]+)\.[0-9]+\.[0-9]+/.test(s.trim())},
  } as const
  const selected=specifications[profile]
  if(!selected)throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
  const output=await new Promise<string>((resolve,reject)=>{
    const child=spawn(file,[...selected.args],{cwd:"/",env:{PATH:path.dirname(process.execPath)+":/usr/bin:/bin",LANG:"C",HOME:"/nonexistent",
      NPM_CONFIG_USERCONFIG:"/dev/null",NPM_CONFIG_GLOBALCONFIG:"/dev/null",NPM_CONFIG_UPDATE_NOTIFIER:"false"},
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
