// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import {createHash} from "node:crypto"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {contextJSON} from "./native-context-codec.js"
import {decodeProjectCheckProfile,maximumProjectCheckTimeoutMillis} from "./native-project-checks.js"
import {ProjectPreparationHold,type PreparationScope,preparationIdentity} from "./project-preparation.js"
import {observeCheckExecutable,type CheckCompatibility} from "./project-check-executable.js"

export const projectCheckRecipes=["node-test","python-unittest","npm-test","npm-build"] as const
export type ProjectCheckRecipe=typeof projectCheckRecipes[number]
/** Fixed trusted Linux recipes. Models select names, never executable paths/argv/environment.
 * Repository tests still run under E-COOP-1, not an arbitrary-shell sandbox claim. No run occurs. */
export async function prepareProjectChecks(scope:PreparationScope,deployment:LinuxNativeCustody,
  custody:LinuxNativeCustody,intentId:string,recipes:readonly ProjectCheckRecipe[],nativeProjectId:string,
  options:{signal?:AbortSignal;authorize?:()=>Promise<void>}={}){
  const signal=options.signal??new AbortController().signal
  if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
  if(process.platform!=="linux")throw new ProjectPreparationHold("PROJECT_CHECK_PLATFORM_UNSUPPORTED")
  if(!Array.isArray(recipes)||!recipes.length||recipes.length>projectCheckRecipes.length||
    new Set(recipes).size!==recipes.length||recipes.some(r=>!projectCheckRecipes.includes(r)))throw new ProjectPreparationHold("PROJECT_CHECK_RECIPE_UNSUPPORTED")
  const pin=async(file:string,compatibility:CheckCompatibility)=>{
    const real=await fs.realpath(file),stat=await fs.lstat(real)
    if(!stat.isFile()||stat.mode&0o022||stat.size<1||stat.size>128*1024*1024)throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
    await observeCheckExecutable(file,compatibility,signal)
    return {path:file,sha256:createHash("sha256").update(await fs.readFile(real)).digest("hex"),compatibility}
  }
  await custody.initialize();await deployment.initialize()
  const intent=preparationIdentity(scope,intentId,"checks")
  const result=(profile:any,raw:string)=>({kind:"project-checks-prepared",checks:profile.checks.map((c:any)=>({id:c.id,timeoutMillis:c.timeoutMillis,outputBytes:c.outputBytes})),
    profileDigest:createHash("sha256").update(raw).digest("hex"),executed:false,launchAuthorized:false})
  const original=await custody.read("check-preparation",intent)
  if(original!==undefined){
    const selected=JSON.parse(original)
    if(contextJSON(selected.recipes)!==contextJSON(recipes)||selected.profile.sourceRoot!==scope.workRoot||
      selected.profile.worktreeParent!==scope.worktreeParent||selected.profile.nativeProjectId!==nativeProjectId)
      throw new ProjectPreparationHold("PROJECT_CHECK_POLICY_CONFLICT")
    const raw=contextJSON(selected.profile)
    decodeProjectCheckProfile(raw)
    for(const executable of [selected.profile.envExecutable,...selected.profile.checks.map((c:any)=>c.executable)]){
      const stat=await fs.stat(executable.path)
      if(!stat.isFile()||stat.mode&0o022)throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
      await observeCheckExecutable(executable.path,executable.compatibility,signal)
    }
    const existing=await deployment.read("project-check-profile","current")
    if(await deployment.read("project-check-template","current")!==undefined||existing!==undefined&&existing!==raw)
      throw new ProjectPreparationHold("PROJECT_CHECK_POLICY_CONFLICT")
    if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
    await options.authorize?.()
    await deployment.retain("project-check-profile","current",raw)
    return result(selected.profile,raw)
  }
  const checks=[]
  for(const recipe of recipes){
    let executable:string,args:string[],compatibility:CheckCompatibility
    if(recipe==="node-test"){
      // A packaged native host may be Bun/OpenCode, not Node. Probe the selected host's
      // explicit Linux PATH rather than treating its own executable as a Node capability.
      const candidates=[process.execPath,...(process.env.PATH??"").split(path.delimiter)
        .filter(directory=>path.isAbsolute(directory)).map(directory=>path.join(directory,"node"))]
      let selected:string|undefined
      for(const candidate of new Set(candidates)){
        try{await pin(candidate,"linux-node-test-v1");selected=candidate;break}
        catch{if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")}
      }
      if(selected===undefined)throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
      executable=selected;args=["--test"];compatibility="linux-node-test-v1"
    }
    else if(recipe==="python-unittest"){executable="/usr/bin/python3";args=["-m","unittest","discover","-s","tests"];compatibility="linux-python-unittest-v1"}
    else {
      executable="/usr/bin/npm";args=recipe==="npm-test"?["test","--offline"]:["run","build","--offline"]
      compatibility="linux-npm-v1"
    }
    try{checks.push({id:recipe,executable:await pin(executable,compatibility),args,environment:{PATH:`${path.dirname(process.execPath)}:/usr/bin:/bin`},
      timeoutMillis:maximumProjectCheckTimeoutMillis,outputBytes:262144})}
    catch{throw new ProjectPreparationHold("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")}
  }
  const profile={formatVersion:2,platform:"linux",nativeProjectId,sourceRoot:scope.workRoot,worktreeParent:scope.worktreeParent,
    envExecutable:await pin("/usr/bin/env","linux-env-v1"),checks}
  const raw=contextJSON(profile)
  decodeProjectCheckProfile(raw)
  if(signal.aborted)throw new ProjectPreparationHold("PROJECT_PREPARATION_CANCELLED")
  await options.authorize?.()
  await custody.retain("check-preparation",intent,contextJSON({recipes,profile}))
  const explicit=await deployment.read("project-check-profile","current"),template=await deployment.read("project-check-template","current")
  if(template!==undefined||explicit!==undefined&&explicit!==raw)throw new ProjectPreparationHold("PROJECT_CHECK_POLICY_CONFLICT")
  await deployment.retain("project-check-profile","current",raw)
  return result(profile,raw)
}
