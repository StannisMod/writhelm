// SPDX-License-Identifier: AGPL-3.0-only
import test, {after} from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import {existsSync,readdirSync} from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {randomUUID} from "node:crypto"
import {prepareProjectChecks,projectCheckToolchainConfigFile,trustedToolchainDirectories} from "../src/project-check-preparation.js"
import {observeCheckExecutable,checkExecutionPath} from "../src/project-check-executable.js"
import {decodeProjectCheckProfile,NativeProjectChecks} from "../src/native-project-checks.js"
import {ProjectPreparationHold,type PreparationScope} from "../src/project-preparation.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import type {LinuxGitWitness} from "../src/linux-git-witness.js"
import {addPlannerCycleTools,type PlannerCycleToolDeps} from "../src/native-runtime.js"
import type {TestContext} from "node:test"
const skipNoToolchain=(t:TestContext):boolean=>{if(!W){t.skip("npm-bearing node toolchain not available on this host");return true}return false}
import type {Plugin} from "@opencode/plugin"

/** Portable discovery of a node+npm toolchain root (containing bin/node and lib/node_modules/npm/bin/npm-cli.js).
 * Order: explicit env override -> standard node installation root -> local uv nodejs wheels (by scan, never a hardcoded user path).
 * When no npm-bearing toolchain exists on the host, tests skip cleanly instead of failing module load. */
function findToolchainRoot():string|undefined{
  const valid=(dir:string|undefined):dir is string=>!!dir&&path.isAbsolute(dir)&&existsSync(path.join(dir,"bin","node"))&&existsSync(path.join(dir,"lib","node_modules","npm","bin","npm-cli.js"))
  const fromEnv=process.env.WRITHELM_TEST_NPM_TOOLCHAIN_DIR
  if(valid(fromEnv))return fromEnv
  const nodeRoot=path.resolve(path.dirname(process.execPath),"..")
  if(valid(nodeRoot))return nodeRoot
  const uvRoot=path.join(os.homedir(),".cache","uv","archive-v0")
  try{
    for(const entry of readdirSync(uvRoot)){
      const candidate=path.join(uvRoot,entry,"nodejs_wheel")
      if(valid(candidate))return candidate
    }
  }catch{/* uv cache absent */}
  return undefined
}

const W:string|undefined=findToolchainRoot()
const base = process.env.WRITHELM_NATIVE_TEST_ROOT!;assert.ok(base,"explicit protected Linux test root required")

/** ONE master staged copy for the whole test file (no 126 MiB copy per test). Permissions normalized
 * on the COPY only. A deterministic broken 54-byte bin/npm shim (referencing nonexistent ../lib/cli.js)
 * is written into the COPY so capability probing (not mere file existence) has to reject it. */
let masterRoot:string|undefined
const getMaster=async():Promise<string>=>{
  assert.ok(W,"npm-bearing node toolchain available (guarded by t.skip)")
  if(masterRoot)return masterRoot
  const root=await fs.mkdtemp(path.join(base,"tc-master-"))
  try{
    await fs.cp(path.join(W,"bin"),path.join(root,"bin"),{recursive:true,verbatimSymlinks:true})
    await fs.cp(path.join(W,"lib"),path.join(root,"lib"),{recursive:true,verbatimSymlinks:true})
    await fs.writeFile(path.join(root,"bin","npm"),"#!/usr/bin/env node\nrequire('../lib/cli.js')(process)\n",{mode:0o755})
    const walk=async(dir:string):Promise<void>=>{
      for(const entry of await fs.readdir(dir,{withFileTypes:true})){
        const full=path.join(dir,entry.name)
        if(entry.isSymbolicLink())continue
        if(entry.isDirectory()){await fs.chmod(full,0o755);await walk(full)}
        else if(entry.isFile()){
          const stat=await fs.lstat(full)
          await fs.chmod(full,(stat.mode&0o111)!==0?0o755:0o644)
        }
      }
    }
    await walk(root);await fs.chmod(root,0o700)
    const nodeStat=await fs.lstat(path.join(root,"bin","node"))
    const npmStat=await fs.lstat(path.join(root,"lib","node_modules","npm","bin","npm-cli.js"))
    assert.equal(nodeStat.mode&0o022,0,"staged master node is not group/other writable")
    assert.equal(npmStat.mode&0o022,0,"staged master npm-cli.js is not group/other writable")
    assert.ok(nodeStat.size>1&&nodeStat.size<128*1024*1024,`staged node size ${nodeStat.size} < 128 MiB`)
    const binNpmStat=await fs.lstat(path.join(root,"bin","npm"))
    assert.ok(binNpmStat.isFile()&&!binNpmStat.isSymbolicLink(),"fixture master keeps wheel's regular 54-byte bin/npm")
    assert.equal(binNpmStat.mode&0o022,0,"broken bin/npm passes pin mode gate and is filtered ONLY by capability probe")
    masterRoot=root
    return root
  }catch(error){await fs.rm(root,{recursive:true,force:true});throw error}
}
after(async()=>{if(masterRoot)await fs.rm(masterRoot,{recursive:true,force:true})})

const realExecPath=process.execPath
async function withEnvAndExec<T>(overrides:{execPath?:string;PATH?:string;WRITHELM_PRIMARY_ROOT?:string;WRITHELM_CHECK_TOOLCHAIN_DIRS?:string;WRITHELM_CHECK_TOOLCHAIN_CONFIG?:string},fn:()=>Promise<T>):Promise<T>{
  const saved={execPath:process.execPath,PATH:process.env.PATH,WRITHELM_PRIMARY_ROOT:process.env.WRITHELM_PRIMARY_ROOT,
    WRITHELM_CHECK_TOOLCHAIN_DIRS:process.env.WRITHELM_CHECK_TOOLCHAIN_DIRS,WRITHELM_CHECK_TOOLCHAIN_CONFIG:process.env.WRITHELM_CHECK_TOOLCHAIN_CONFIG}
  try{
    if(overrides.execPath!==undefined)Object.defineProperty(process,"execPath",{value:overrides.execPath,configurable:true})
    for(const key of ["PATH","WRITHELM_PRIMARY_ROOT","WRITHELM_CHECK_TOOLCHAIN_DIRS","WRITHELM_CHECK_TOOLCHAIN_CONFIG"] as const){
      if(Object.hasOwn(overrides,key)){
        const value=overrides[key]
        if(value===undefined)delete process.env[key];else process.env[key]=value
      }
    }
    return await fn()
  }finally{
    Object.defineProperty(process,"execPath",{value:saved.execPath,configurable:true})
    for(const key of ["PATH","WRITHELM_PRIMARY_ROOT","WRITHELM_CHECK_TOOLCHAIN_DIRS","WRITHELM_CHECK_TOOLCHAIN_CONFIG"] as const){
      if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key]
    }
    void realExecPath
  }
}

async function prepFixture(prefix:string){
  const area=await fs.realpath(await fs.mkdtemp(path.join(base,prefix)))
  const workRoot=path.join(area,"source"),worktreeParent=path.join(area,"areas")
  await fs.mkdir(workRoot,{mode:0o700});await fs.mkdir(worktreeParent,{mode:0o700})
  await fs.chmod(workRoot,0o700);await fs.chmod(worktreeParent,0o700)
  const s:PreparationScope={storeId:randomUUID(),projectId:randomUUID(),controllerId:randomUUID(),sessionID:"ses_"+randomUUID().replaceAll("-",""),
    root:path.join(area,"private"),workRoot,worktreeParent,repositoryId:randomUUID()}
  const custody=new LinuxNativeCustody(path.join(s.root,"native"),[workRoot,worktreeParent])
  const deployment=new LinuxNativeCustody(path.join(s.root,"bootstrap"),[workRoot,worktreeParent])
  return {s,custody,deployment,area}
}

const writeToolchainConfig=async(file:string,dirs:readonly string[])=>{
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700})
  await fs.writeFile(file,JSON.stringify({formatVersion:1,toolchainDirectories:dirs}),{mode:0o600})
  await fs.chmod(file,0o600)
}

test("AC5 + npm double-loading fix: real npm-cli.js 11.17.0 passes probe with toolchain PATH, fails without node, broken bin/npm fails probe",async(t)=>{
  if(skipNoToolchain(t))return
  const master=await getMaster(),signal=AbortSignal.timeout(15000)
  const nodeDir=path.join(master,"bin"),npmCli=path.join(master,"lib","node_modules","npm","bin","npm-cli.js")
  const probePath=nodeDir+":/usr/bin:/bin"
  const emptyDir=await fs.mkdtemp(path.join(base,"empty-probe-path-"))

  // Real npm 11.17.0 is itself the oracle against double-loading /dev/null and shebang node lookup.
  await observeCheckExecutable(npmCli,"linux-npm-v1",signal,{path:probePath})
  await observeCheckExecutable(npmCli,"linux-npm-v1",{path:probePath}) // 3rd-arg options overload

  // Direct measurement with the exact probe env: real npm 11.17.0 exits 0 and prints 11.17.0 with empty stderr.
  const directNpm=await promisify(execFile)(npmCli,["--version"],{cwd:"/",env:{
    PATH:probePath,LANG:"C",HOME:"/nonexistent",
    NPM_CONFIG_USERCONFIG:"/nonexistent/writhelm-user-npmrc",NPM_CONFIG_GLOBALCONFIG:"/nonexistent/writhelm-global-npmrc",
    NPM_CONFIG_UPDATE_NOTIFIER:"false"},timeout:10000})
  assert.equal(directNpm.stdout.trim(),"11.17.0")
  assert.equal(directNpm.stderr,"","no double-loading warning/error on stderr for real npm 11.17.0")

  // PATH parameter is really applied: without node dir in PATH shebang /usr/bin/env node fails with 127.
  await assert.rejects(observeCheckExecutable(npmCli,"linux-npm-v1",signal,{path:emptyDir}),
    (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")

  // Broken 54-byte bin/npm fails capability probe even when node IS in PATH.
  await assert.rejects(observeCheckExecutable(path.join(master,"bin","npm"),"linux-npm-v1",signal,{path:probePath}),
    (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")

  // Invalid PATH arguments are refused explicitly (only absolute segments, no NUL/control/empty segments).
  for(const bad of ["","relative/bin","/ok::/usr/bin","/a\0b","/a\nb"]){
    await assert.rejects(observeCheckExecutable(npmCli,"linux-npm-v1",signal,{path:bad}),
      (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
  }

  // Explicit env assertion wrapper: NPM_CONFIG_USERCONFIG and NPM_CONFIG_GLOBALCONFIG are distinct and set,
  // then exec real npm-cli.js --version (npm 11 itself verifies clean rc=0 / 11.17.0 parsing).
  const wrapperDir=path.join(base,"npm-env-wrapper-"+randomUUID());await fs.mkdir(wrapperDir,{mode:0o700})
  const wrapper=path.join(wrapperDir,"npm-wrapper.sh")
  await fs.writeFile(wrapper,`#!/bin/sh
[ -n "$NPM_CONFIG_USERCONFIG" ] || { echo "missing userconfig" >&2; exit 21; }
[ -n "$NPM_CONFIG_GLOBALCONFIG" ] || { echo "missing globalconfig" >&2; exit 22; }
[ "$NPM_CONFIG_USERCONFIG" != "$NPM_CONFIG_GLOBALCONFIG" ] || { echo "identical user/global config" >&2; exit 23; }
exec ${JSON.stringify(npmCli)} "$@"
`,{mode:0o755})
  await observeCheckExecutable(wrapper,"linux-npm-v1",signal,{path:probePath})

  // Non-npm probes keep working with the same shared env block.
  await observeCheckExecutable("/usr/bin/env","linux-env-v1",signal,{path:probePath})
  await observeCheckExecutable(path.join(master,"bin","node"),"linux-node-test-v1",signal,{path:probePath})
  await observeCheckExecutable("/usr/bin/python3","linux-python-unittest-v1",signal,{path:probePath})
})

test("AC4: config-file toolchain discovery finds node and working npm-cli.js despite broken bin/npm, fake execPath and empty PATH; deterministic across calls and processes",async(t)=>{
  if(skipNoToolchain(t))return
  const master=await getMaster()
  const realMasterNode=path.join(master,"bin","node")
  const realNodeReal=await fs.realpath(realMasterNode),npmReal=await fs.realpath(path.join(master,"lib","node_modules","npm","bin","npm-cli.js"))
  const {s,custody,deployment,area}=await prepFixture("tc-discover-")
  const fakeHostDir=path.join(area,"fake-host");await fs.mkdir(fakeHostDir,{mode:0o700})
  const fakeHost=path.join(fakeHostDir,"opencode-host");await fs.writeFile(fakeHost,"#!/bin/sh\nexit 64\n",{mode:0o755})
  const emptyPathDir=path.join(area,"empty-path");await fs.mkdir(emptyPathDir,{mode:0o700})

  await withEnvAndExec({execPath:fakeHost,PATH:emptyPathDir,WRITHELM_PRIMARY_ROOT:undefined,WRITHELM_CHECK_TOOLCHAIN_DIRS:undefined,WRITHELM_CHECK_TOOLCHAIN_CONFIG:undefined},async()=>{
    // Default config path resolution: $WRITHELM_PRIMARY_ROOT/project-check-toolchain.json when set, else <scope.root>/project-check-toolchain.json.
    const defaultCfg=projectCheckToolchainConfigFile(s.root)
    assert.equal(defaultCfg,path.join(s.root,"project-check-toolchain.json"))
    assert.deepEqual(await trustedToolchainDirectories(s.root),[],"absent config file is backwards compatible (empty extra dirs)")

    await writeToolchainConfig(defaultCfg,[master])
    const recipes=["node-test","npm-test","npm-build"] as const
    const first=await prepareProjectChecks(s,deployment,custody,"det-recipes",recipes,"native-proj-det")
    const raw1=(await deployment.read("project-check-profile","current"))!
    const profile=decodeProjectCheckProfile(raw1)
    const nodeCheck=profile.checks.find(c=>c.id==="node-test")!
    const npmTest=profile.checks.find(c=>c.id==="npm-test")!,npmBuild=profile.checks.find(c=>c.id==="npm-build")!
    assert.equal(nodeCheck.executable.path,realNodeReal)
    assert.equal(npmTest.executable.path,npmReal,"working lib/node_modules/npm/bin/npm-cli.js selected via realpath")
    assert.equal(npmBuild.executable.path,npmReal)
    assert.notEqual(npmTest.executable.path,path.join(master,"bin","npm"),"broken bin/npm was NOT selected")
    assert.deepEqual(nodeCheck.args,["--test"])
    assert.deepEqual(npmTest.args,["test","--offline"])
    assert.deepEqual(npmBuild.args,["run","build","--offline"])
    const expectedPath=path.dirname(realNodeReal)+":/usr/bin:/bin"
    for(const check of profile.checks)assert.equal(check.environment.PATH,expectedPath)
    assert.equal(first.profileDigest,createHashHex(raw1))

    // Repeat with different garbage PATH order and even config file mtime/order changes -> identical profile, no POLICY_CONFLICT.
    process.env.PATH=emptyPathDir+":/nonexistent/zzz:"+emptyPathDir
    const second=await prepareProjectChecks(s,deployment,custody,"det-recipes",recipes,"native-proj-det")
    assert.deepEqual(second,first)
    assert.equal(await deployment.read("project-check-profile","current"),raw1)

    // Cross-process check: a separate node process with a different garbage process.env.PATH produces byte-identical profile JSON.
    const {s:s2,custody:c2,deployment:d2}=await prepFixture("tc-discover-otherproc-")
    const sameScope={...s2,workRoot:s.workRoot,worktreeParent:s.worktreeParent}
    void sameScope
    const childSrc=`
      import {prepareProjectChecks} from ${JSON.stringify(new URL("../src/project-check-preparation.js",import.meta.url).href)};
      import {LinuxNativeCustody} from ${JSON.stringify(new URL("../src/native-runtime-custody.js",import.meta.url).href)};
      const scope=JSON.parse(process.argv[1]);
      const deployment=new LinuxNativeCustody(scope.deploymentRoot,[scope.workRoot,scope.worktreeParent]);
      const custody=new LinuxNativeCustody(scope.custodyRoot,[scope.workRoot,scope.worktreeParent]);
      const res=await prepareProjectChecks(scope,deployment,custody,"det-recipes",["node-test","npm-test","npm-build"],"native-proj-det",{toolchainConfigFile:process.argv[2]});
      process.stdout.write(await deployment.read("project-check-profile","current"));
    `
    process.env.PATH="/nonexistent/other-proc-junk2:/nonexistent/other-proc-junk1"
    const childOut=await promisify(execFile)(realExecPath,["--input-type=module","-e",childSrc,
      JSON.stringify({...s,root:s2.root,custodyRoot:c2.root,deploymentRoot:d2.root}),defaultCfg],
      {cwd:area,env:{PATH:"/nonexistent/junkA:/nonexistent/junkB",HOME:process.env.HOME??"/nonexistent",WRITHELM_NATIVE_TEST_ROOT:base},maxBuffer:1024*1024})
    assert.equal(childOut.stdout,raw1,"second process with different garbage PATH yields byte-identical canonical profile JSON")

    // Passing <root>/bin directly instead of <root> yields the same canonical node/npm realpaths.
    const {s:s3,custody:c3,deployment:d3}=await prepFixture("tc-discover-bindir-")
    const cfgBin=path.join(s3.root,"tc-bin-config.json");await writeToolchainConfig(cfgBin,[path.join(master,"bin")])
    await prepareProjectChecks(s3,d3,c3,"det-recipes",["node-test","npm-test"],"native-proj-det",{toolchainConfigFile:cfgBin})
    const profile3=decodeProjectCheckProfile((await d3.read("project-check-profile","current"))!)
    assert.equal(profile3.checks.find(c=>c.id==="node-test")!.executable.path,realNodeReal)
    assert.equal(profile3.checks.find(c=>c.id==="npm-test")!.executable.path,npmReal)
  })

  // Staged layout like parent's recipe (bin/npm as relative symlink to npm-cli.js) also works and dedupes by realpath.
  const linkLayout=path.join(base,"tc-symlink-layout-"+randomUUID())
  await fs.mkdir(path.join(linkLayout,"bin"),{recursive:true,mode:0o755})
  await fs.link(realMasterNode,path.join(linkLayout,"bin","node"))
  await fs.symlink(npmReal,path.join(linkLayout,"bin","npm"))
  const {s:sl,custody:cl,deployment:dl}=await prepFixture("tc-link-layout-")
  const cfgLink=path.join(sl.root,"link-config.json");await writeToolchainConfig(cfgLink,[linkLayout])
  await prepareProjectChecks(sl,dl,cl,"link-intent",["npm-test"],sl.projectId,{toolchainConfigFile:cfgLink})
  const profileLink=decodeProjectCheckProfile((await dl.read("project-check-profile","current"))!)
  assert.equal(profileLink.checks[0]!.executable.path,npmReal)
})

const createHashHex=(value:string)=>{
  // local deterministic sha256 hex without importing crypto twice
  return requireCreateHash(value)
}
import {createHash as nodeCreateHash} from "node:crypto"
const requireCreateHash=(value:string)=>nodeCreateHash("sha256").update(value).digest("hex")

test("AC4: pin still rejects group-writable node/npm (mode & 0o022 != 0) before execution and npm discovery error gives owner guidance",async(t)=>{
  if(skipNoToolchain(t))return
  const master=await getMaster()
  const masterNode=path.join(master,"bin","node"),realMasterNode=await fs.realpath(masterNode)

  // 1. Group-writable fake node script records whether it was executed: pin must refuse on mode BEFORE probe spawn.
  const gwDir=await fs.mkdtemp(path.join(base,"tc-groupwrite-node-")),marker=path.join(gwDir,"EXECUTED-MARKER")
  await fs.mkdir(path.join(gwDir,"bin"),{mode:0o755})
  const gwNode=path.join(gwDir,"bin","node")
  await fs.writeFile(gwNode,`#!/bin/sh\ntouch ${JSON.stringify(marker)}\necho 'Usage: node --test ...'\n`,{mode:0o775})
  await fs.chmod(gwNode,0o775)
  assert.ok((await fs.lstat(gwNode)).mode&0o020,"fixture node is group-writable")
  const emptyPath=path.join(gwDir,"empty-path");await fs.mkdir(emptyPath)
  const fakeHost=path.join(gwDir,"host");await fs.writeFile(fakeHost,"#!/bin/sh\nexit 1\n",{mode:0o755})

  const {s,custody,deployment}=await prepFixture("tc-gw-node-scope-")
  await withEnvAndExec({execPath:fakeHost,PATH:emptyPath,WRITHELM_CHECK_TOOLCHAIN_DIRS:undefined,WRITHELM_CHECK_TOOLCHAIN_CONFIG:undefined},async()=>{
    await assert.rejects(prepareProjectChecks(s,deployment,custody,"gw-node-intent",["node-test"],s.projectId,
      {toolchainConfigFile:path.join(gwDir,"nonexistent-config.json"),toolchainDirectories:[path.join(gwDir,"bin")]}),
      (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_EXECUTABLE_UNAVAILABLE"&&e.message.includes("PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")&&e.message.includes("Owner action"))
    assert.equal(await fs.stat(marker).then(()=>true,()=>false),false,"group-writable node was NEVER executed during pin/discovery")

    // A real node binary copied with group-writable mode 0775 is refused by pin's realpath lstat mode check.
    const gwRealDir=await fs.mkdtemp(path.join(base,"tc-groupwrite-realnode-"))
    await fs.mkdir(path.join(gwRealDir,"bin"),{mode:0o755})
    const gwRealNode=path.join(gwRealDir,"bin","node")
    await fs.copyFile(realMasterNode,gwRealNode);await fs.chmod(gwRealNode,0o775)
    assert.notEqual((await fs.lstat(gwRealNode)).mode&0o022,0,"fixture real node copy is group-writable (0775)")
    await assert.rejects(prepareProjectChecks(s,deployment,custody,"gw-w-node-intent",["node-test"],s.projectId,
      {toolchainConfigFile:path.join(gwDir,"nonexistent-config.json"),toolchainDirectories:[gwRealDir]}),
      (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")
    assert.equal(existsSync(marker),false)
  })

  // 2. Group-writable npm: symlink npm-cli.js to a group-writable real npm-cli.js copy (mode 0775).
  // pin() checks lstat mode on the realpath; the group-writable realpath must NEVER enter the pinned profile
  // (either preparation refuses, or a mode-safe fallback such as /usr/bin/npm on hosts that have it is selected instead).
  const npmOnlyDir=await fs.mkdtemp(path.join(base,"tc-groupwrite-npm-"))
  await fs.mkdir(path.join(npmOnlyDir,"bin"),{mode:0o755})
  await fs.link(realMasterNode,path.join(npmOnlyDir,"bin","node"))
  const brokenBinDir=path.join(npmOnlyDir,"lib","node_modules","npm","bin")
  await fs.mkdir(brokenBinDir,{recursive:true,mode:0o755})
  const gwNpmRealDir=await fs.mkdtemp(path.join(base,"tc-groupwrite-npmreal-"))
  const gwNpmTarget=path.join(gwNpmRealDir,"npm-cli.js")
  await fs.copyFile(path.join(master,"lib","node_modules","npm","bin","npm-cli.js"),gwNpmTarget)
  await fs.chmod(gwNpmTarget,0o775)
  const npmLink=path.join(brokenBinDir,"npm-cli.js")
  await fs.symlink(gwNpmTarget,npmLink)
  const wNpmReal=await fs.realpath(npmLink)
  assert.notEqual((await fs.lstat(wNpmReal)).mode&0o022,0,"group-writable npm target is mode 0775")

  const {s:sN,custody:cN,deployment:dN}=await prepFixture("tc-groupwrite-npm-scope-")
  await withEnvAndExec({PATH:path.join(npmOnlyDir,"bin"),WRITHELM_CHECK_TOOLCHAIN_DIRS:undefined,WRITHELM_CHECK_TOOLCHAIN_CONFIG:undefined},async()=>{
    const cfg=path.join(npmOnlyDir,"config.json");await writeToolchainConfig(cfg,[npmOnlyDir])
    let selectedOrRefused="refused"
    try{
      await prepareProjectChecks(sN,dN,cN,"gw-npm-intent",["npm-test"],sN.projectId,{toolchainConfigFile:cfg})
      selectedOrRefused="prepared"
    }catch(e){
      assert.ok(e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_EXECUTABLE_UNAVAILABLE",`expected categorized refusal if none accepted, got ${e}`)
    }
    if(selectedOrRefused==="prepared"){
      const prof=decodeProjectCheckProfile((await dN.read("project-check-profile","current"))!)
      const chosen=prof.checks.map(c=>c.executable.path)
      for(const cp of chosen){
        assert.notEqual(await fs.realpath(cp),wNpmReal,"group-writable npm realpath NEVER selected into pinned profile")
      }
      const npmPaths=chosen.filter(p=>p.includes("npm"))
      for(const np of npmPaths)assert.equal((await fs.lstat(np)).mode&0o022,0,"selected npm executable mode has no group/other write")
    }

    // Positive control: point toolchainDirectories at staged master (0755 npm-cli.js) -> npm found.
    const cfgGood=path.join(npmOnlyDir,"config-good.json");await writeToolchainConfig(cfgGood,[npmOnlyDir,master])
    await prepareProjectChecks(sN,dN,cN,"gw-npm-good-intent",["npm-test"],sN.projectId,{toolchainConfigFile:cfgGood})
  })
})

test("AC4 + config security: corrupt/non-absolute/extra-key/group-writable/symlink config refused explicitly; file edits visible on very next call",async(t)=>{
  if(skipNoToolchain(t))return
  const master=await getMaster()
  const cfgDir=await fs.mkdtemp(path.join(base,"tc-config-rules-")),cfgFile=path.join(cfgDir,"project-check-toolchain.json")
  const {s,custody,deployment}=await prepFixture("tc-config-scope-")

  await withEnvAndExec({WRITHELM_CHECK_TOOLCHAIN_DIRS:undefined,WRITHELM_CHECK_TOOLCHAIN_CONFIG:undefined,WRITHELM_PRIMARY_ROOT:undefined},async()=>{
    for(const badText of [
      "{not json",
      '{"formatVersion":1,"toolchainDirectories":[],"extra":true}',
      '{"formatVersion":1,"toolchainDirectories":["relative/bin"]}',
      '{"formatVersion":2,"toolchainDirectories":[]}',
      '{"formatVersion":1,"toolchainDirectories":[""]}',
      '{"formatVersion":1,"toolchainDirectories":[]}',
      '{"formatVersion":1,"formatVersion":1,"toolchainDirectories":[]}',
      '{"formatVersion":1,"toolchainDirectories":["/abs/dir\\u0000bad"]}',
    ]){
      if(badText==='{"formatVersion":1,"toolchainDirectories":[]}')continue // valid empty case checked separately below
      await writeToolchainConfig(cfgFile,[]);await fs.writeFile(cfgFile,badText,{mode:0o600});await fs.chmod(cfgFile,0o600)
      await assert.rejects(prepareProjectChecks(s,deployment,custody,"cfg-bad-"+randomUUID(),["node-test"],s.projectId,{toolchainConfigFile:cfgFile}),
        (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_TOOLCHAIN_CONFIG_INVALID"&&e.message.includes("PROJECT_CHECK_TOOLCHAIN_CONFIG_INVALID"),
        "config refusal must be explicit PROJECT_CHECK_TOOLCHAIN_CONFIG_INVALID for "+badText)
    }

    // Group-writable config file refused.
    await writeToolchainConfig(cfgFile,[master]);await fs.chmod(cfgFile,0o0666)
    await assert.rejects(prepareProjectChecks(s,deployment,custody,"cfg-0666",["node-test"],s.projectId,{toolchainConfigFile:cfgFile}),
      (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_TOOLCHAIN_CONFIG_INVALID")
    await fs.chmod(cfgFile,0o600)

    // Symlink config file refused (O_NOFOLLOW).
    const realTarget=path.join(cfgDir,"target.json");await writeToolchainConfig(realTarget,[master])
    const linkCfg=path.join(cfgDir,"link-config.json");await fs.symlink(realTarget,linkCfg)
    await assert.rejects(prepareProjectChecks(s,deployment,custody,"cfg-symlink",["node-test"],s.projectId,{toolchainConfigFile:linkCfg}),
      (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_TOOLCHAIN_CONFIG_INVALID")

    // Next-call visibility without restart: empty config + PATH fallback -> then config write switches node on next call.
    const altBinDir=path.join(cfgDir,"alt-bin");await fs.mkdir(altBinDir,{mode:0o755})
    await fs.link(path.join(master,"bin","node"),path.join(altBinDir,"node")) // hard link -> distinct realpath, identical node
    await writeToolchainConfig(cfgFile,[])
    await withEnvAndExec({PATH:altBinDir},async()=>{
      await prepareProjectChecks(s,deployment,custody,"cfg-switch-1",["node-test"],s.projectId,{toolchainConfigFile:cfgFile})
      const p1=decodeProjectCheckProfile((await deployment.read("project-check-profile","current"))!)
      assert.equal(p1.checks[0]!.executable.path,path.join(altBinDir,"node"),"PATH fallback node chosen when config list is empty")
    })

    // Change protected deployment policy conflict would occur if we changed recipe pin under different deployment;
    // use a fresh custody/deployment with same scope root for second policy to observe discovery choice cleanly.
    const area2=await prepFixture("tc-config-switch2-")
    await writeToolchainConfig(cfgFile,[])
    await withEnvAndExec({PATH:altBinDir},async()=>{
      await prepareProjectChecks(area2.s,area2.deployment,area2.custody,"cfg-switch-1",["node-test"],area2.s.projectId,{toolchainConfigFile:cfgFile})
      await writeToolchainConfig(cfgFile,[master]) // overwrite on disk — NO process restart, NO env change
      // Protected deployment profile still refuses a changed executable pin under the SAME profile custody:
      await assert.rejects(prepareProjectChecks(area2.s,area2.deployment,area2.custody,"cfg-switch-2",["node-test"],area2.s.projectId,{toolchainConfigFile:cfgFile}),
        (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_POLICY_CONFLICT")
      // A fresh deployment custody in the SAME running process with the SAME unchanged env sees the edited file immediately:
      const freshDeployment=new LinuxNativeCustody(path.join(area2.area,"bootstrap-after-edit"),[area2.s.workRoot,area2.s.worktreeParent])
      await prepareProjectChecks(area2.s,freshDeployment,area2.custody,"cfg-switch-3",["node-test"],area2.s.projectId,{toolchainConfigFile:cfgFile})
      const raw2=decodeProjectCheckProfile((await freshDeployment.read("project-check-profile","current"))!)
      assert.equal(raw2.checks[0]!.executable.path,path.join(master,"bin","node"),"second call after file write sees new toolchainDirectories immediately")
    })

    // Env WRITHELM_CHECK_TOOLCHAIN_DIRS additional channel works and validates absolute paths.
    await withEnvAndExec({PATH:altBinDir,WRITHELM_CHECK_TOOLCHAIN_DIRS:master},async()=>{
      const area3=await prepFixture("tc-env-dirs-")
      const missingCfg=path.join(area3.s.root,"absent-config.json")
      await prepareProjectChecks(area3.s,area3.deployment,area3.custody,"env-dirs-1",["node-test"],area3.s.projectId,{toolchainConfigFile:missingCfg})
      const p=decodeProjectCheckProfile((await area3.deployment.read("project-check-profile","current"))!)
      assert.equal(p.checks[0]!.executable.path,path.join(master,"bin","node"))
    })
    await withEnvAndExec({WRITHELM_CHECK_TOOLCHAIN_DIRS:"relative/not-absolute"},async()=>{
      await assert.rejects(trustedToolchainDirectories(s.root,{toolchainConfigFile:path.join(cfgDir,"none.json")}),
        (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_TOOLCHAIN_CONFIG_INVALID")
    })
  })
})

test("AC5: NativeProjectChecks keeps verified PATH in pin() probe and in env -i command, executes real npm test via env -i, preserves invariants",async(t)=>{
  if(skipNoToolchain(t))return
  const master=await getMaster()
  const nodeDirReal=path.dirname(await fs.realpath(path.join(master,"bin","node")))
  const {s,custody,deployment}=await prepFixture("tc-npc-exec-")
  const cfgFile=path.join(s.root,"npc-config.json");await writeToolchainConfig(cfgFile,[master])
  await prepareProjectChecks(s,deployment,custody,"npc-intent",["npm-test"],s.projectId,{toolchainConfigFile:cfgFile})
  const profile=decodeProjectCheckProfile((await deployment.read("project-check-profile","current"))!)
  assert.equal(profile.checks[0]!.environment.PATH,nodeDirReal+":/usr/bin:/bin")
  await assert.rejects(Promise.resolve().then(()=>decodeProjectCheckProfile(JSON.stringify({...profile,
    checks:[{...profile.checks[0]!,environment:{LD_PRELOAD:"/evil.so",PATH:profile.checks[0]!.environment.PATH}}]}))))

  // Fake non-node process.execPath dir proves NativeProjectChecks.pin() uses checkPath (not default dirname(process.execPath)).
  const fakeHostDir=path.join(s.root,"fake-exec-dir");await fs.mkdir(fakeHostDir,{recursive:true})
  const fakeHost=path.join(fakeHostDir,"bun-or-opencode");await fs.writeFile(fakeHost,"#!/bin/sh\nexit 1\n",{mode:0o755})

  const areas:Array<{directory:string;strategy:string}>=[],jobs=new Map<string,any>(),commands:string[]=[]
  let tamperList=false,createFailures=0
  const mockNative={
    project:{list:async()=>[{id:profile.nativeProjectId,canonical:s.workRoot,vcs:"git"}]},
    worktree:{
      list:async()=>areas,
      create:async(input:any)=>{
        const dir=path.join(s.worktreeParent,input.name)
        await fs.mkdir(dir,{mode:0o700})
        await fs.writeFile(path.join(dir,"package.json"),JSON.stringify({name:"wh-fixture-pkg",version:"1.0.0",private:true,
          scripts:{test:"node -e \"process.stdout.write('NPM_SCRIPT_OK:'+process.execPath)\""}}),{mode:0o600})
        areas.push({directory:dir,strategy:"git"})
        return {directory:dir}
      },
    },
    shell:{
      create:async(input:any)=>{
        commands.push(input.command)
        if(createFailures){createFailures--;throw new Error("simulated lost shell.create response")}
        let exit=0,output=""
        try{
          const r=await promisify(execFile)("/bin/sh",["-c",input.command],{cwd:input.cwd,timeout:input.timeout,maxBuffer:4*1024*1024})
          output=r.stdout+r.stderr
        }catch(error){
          const err=error as {code?:number|string;stdout?:string;stderr?:string}
          exit=typeof err.code==="number"?err.code:1;output=(err.stdout??"")+(err.stderr??"")
        }
        const job={id:"job-"+randomUUID(),command:input.command,cwd:input.cwd,metadata:input.metadata,status:"exited",exit,output}
        jobs.set(job.id,job)
        return {data:{...job}}
      },
      list:async()=>({data:[...jobs.values()].map(job=>tamperList?{...job,command:job.command+" #tampered"}:{...job})}),
      get:async(input:any)=>({data:{...jobs.get(input.id)}}),
      output:async(input:any)=>({data:{text:jobs.get(input.id).output}}),
    },
  }
  const gitStub={verify:async()=>{}} as unknown as LinuxGitWitness
  let permitCalls=0
  const runner=new NativeProjectChecks(mockNative as never,custody,gitStub,profile,async()=>{permitCalls++;return true})

  await withEnvAndExec({execPath:fakeHost,PATH:"/nonexistent/host-only-path"},async()=>{
    const runId=randomUUID()
    const request={runId,candidate:{commit:{algorithm:"sha1" as const,hex:"1".repeat(40)},tree:{algorithm:"sha1" as const,hex:"2".repeat(40)}},
      checkId:"npm-test",command:["project-check-v1","npm-test"],safeRepeat:true,previousRunId:null}
    const baseSnapshot={repositoryId:randomUUID(),...request.candidate,dirtyContentDigest:null,retainedLocatorId:runId}
    const outcome=await runner.run(request,baseSnapshot,new AbortController().signal)
    assert.equal(outcome.outcome,"passed",outcome.output)
    assert.equal(commands.length,1,"exactly one shell.create dispatch")
    const command=commands[0]!
    assert.ok(command.startsWith("exec "),command.slice(0,60))
    assert.ok(command.includes(`'PATH=${nodeDirReal}:/usr/bin:/bin'`),"final env -i command carries pinned node directory in PATH")
    assert.ok(!command.includes("'PATH=/usr/bin:/bin'"),"literal /usr/bin:/bin PATH never overwrites check.environment.PATH")
    assert.ok(!command.includes("NPM_CONFIG_USERCONFIG")&&!command.includes("NPM_CONFIG_GLOBALCONFIG"),"env -i check run carries no conflicting NPM_CONFIG paths")
    assert.ok(outcome.output.includes("NPM_SCRIPT_OK:"),`real npm test script ran through shebang node: ${outcome.output.slice(0,300)}`)
    assert.ok(outcome.output.includes(await fs.realpath(path.join(master,"bin","node"))),"child npm script executed the pinned staged node")
    assert.ok(permitCalls>0,"authorize ran before native dispatch")
    // Replay with identical request returns original observed result without second shell.create dispatch.
    const replay=await runner.run(request,baseSnapshot,new AbortController().signal)
    assert.equal(replay.outcome,"passed")
    assert.equal(commands.length,1,"completed replay never dispatches a second job")
  })

  // Negative: job.command tampering still yields unknown (never accepted, never redispatched).
  const tamperRunId=randomUUID()
  const tamperReq={runId:tamperRunId,candidate:{commit:{algorithm:"sha1" as const,hex:"1".repeat(40)},tree:{algorithm:"sha1" as const,hex:"2".repeat(40)}},
    checkId:"npm-test",command:["project-check-v1","npm-test"],safeRepeat:false,previousRunId:null}
  const tamperBase={repositoryId:randomUUID(),...tamperReq.candidate,dirtyContentDigest:null,retainedLocatorId:tamperRunId}
  tamperList=true
  const tampered=await runner.run(tamperReq,tamperBase,new AbortController().signal)
  assert.equal(tampered.outcome,"unknown")
  tamperList=false

  // Symlink pin.path in formatVersion 2: command executes the exact canonical realpath that pin() verified and probed.
  const symlinkDir=path.join(s.root,"symlink-pins");await fs.mkdir(symlinkDir,{mode:0o700})
  const symEnv=path.join(symlinkDir,"env-link"),symNpm=path.join(symlinkDir,"npm-link")
  await fs.symlink(profile.envExecutable.path,symEnv);await fs.symlink(profile.checks[0]!.executable.path,symNpm)
  const symProfile:typeof profile={...profile,envExecutable:{...profile.envExecutable,path:symEnv},checks:[{...profile.checks[0]!,executable:{...profile.checks[0]!.executable,path:symNpm}}]}
  const symRunner=new NativeProjectChecks(mockNative as never,custody,gitStub,symProfile,async()=>true)
  const symRunId=randomUUID()
  const symReq={...tamperReq,runId:symRunId}
  const symBase={...tamperBase,retainedLocatorId:symRunId}
  const symOutcome=await symRunner.run(symReq,symBase,new AbortController().signal)
  assert.equal(symOutcome.outcome,"passed",symOutcome.output)
  const symCommand=commands.at(-1)!
  assert.ok(symCommand.includes(profile.envExecutable.path)&&!symCommand.includes(symEnv),"command runs verified realpath, not unverified symlink alias")
  assert.ok(symCommand.includes(profile.checks[0]!.executable.path)&&!symCommand.includes(symNpm))
  void checkExecutionPath
})

test("prepare_checks model-facing input schema stays exactly {intentId, recipes} (no paths/argv/env/toolchain fields)",()=>{
  const tools=new Map<string,any>()
  const deps:PlannerCycleToolDeps={
    preparationCaller:async()=>{throw new Error("not called")},
    recordReviewInputs:async()=>({content:""}),
    getContext:async()=>{throw new Error("not called")},
  }
  addPlannerCycleTools({add:(tool:any)=>{tools.set(tool.name,tool)}} as unknown as Parameters<Parameters<Plugin.Context["tool"]["transform"]>[0]>[0],deps)
  const input=tools.get("writhelm_prepare_checks").input
  assert.equal(input.additionalProperties,false)
  assert.deepEqual(Object.keys(input.properties).sort(),["intentId","recipes"])
  assert.deepEqual(input.required,["intentId","recipes"])
})

test("G2 live-stand config channel: $WRITHELM_PRIMARY_ROOT/project-check-toolchain.json discovered without env PATH or model input paths",async(t)=>{
  if(skipNoToolchain(t))return
  const master=await getMaster(),realNodeReal=await fs.realpath(path.join(master,"bin","node"))
  const primaryRoot=await fs.mkdtemp(path.join(base,"live-primary-root-"));await fs.chmod(primaryRoot,0o700)
  const cfg=path.join(primaryRoot,"project-check-toolchain.json")
  const {s,custody,deployment}=await prepFixture("live-stand-scope-")
  const fakeHostDir=path.join(primaryRoot,"host");await fs.mkdir(fakeHostDir,{mode:0o700})
  const fakeHost=path.join(fakeHostDir,"opencode-bin");await fs.writeFile(fakeHost,"#!/bin/sh\nexit 1\n",{mode:0o755})
  const emptyDir=path.join(primaryRoot,"empty");await fs.mkdir(emptyDir,{mode:0o700})

  await withEnvAndExec({WRITHELM_PRIMARY_ROOT:primaryRoot,WRITHELM_CHECK_TOOLCHAIN_CONFIG:undefined,WRITHELM_CHECK_TOOLCHAIN_DIRS:undefined,PATH:emptyDir,execPath:fakeHost},async()=>{
    assert.equal(projectCheckToolchainConfigFile(s.root),cfg,"WRITHELM_PRIMARY_ROOT selects <WRITHELM_PRIMARY_ROOT>/project-check-toolchain.json")
    // Absent config file is backwards-compatible and fails closed with actionable node unavailability when PATH has no node.
    await assert.rejects(prepareProjectChecks(s,deployment,custody,"live-no-cfg",["node-test"],s.projectId),
      (e:unknown)=>e instanceof ProjectPreparationHold&&e.code==="PROJECT_CHECK_EXECUTABLE_UNAVAILABLE")

    // Owner drops the JSON file on disk — next call in same process/env finds staged toolchain (no restart, no env change).
    await writeToolchainConfig(cfg,[master])
    const result=await prepareProjectChecks(s,deployment,custody,"live-with-cfg",["node-test","npm-test"],s.projectId) as {kind:string;executed:boolean}
    assert.equal(result.kind,"project-checks-prepared")
    assert.equal(result.executed,false,"prepare_checks never executes checks itself")
    const profile=decodeProjectCheckProfile((await deployment.read("project-check-profile","current"))!)
    assert.equal(profile.checks.find(c=>c.id==="node-test")!.executable.path,realNodeReal)
    assert.equal(profile.checks[0]!.environment.PATH,path.dirname(realNodeReal)+":/usr/bin:/bin")

    // Rebinding nativeProjectId via pinProfileForDeployment still works when nativeProjectId differs.
    await prepareProjectChecks(s,deployment,custody,"live-with-cfg-rebind",["node-test","npm-test"],s.projectId+"-git-root-rebind")
    const rebound=decodeProjectCheckProfile((await deployment.read("project-check-profile","current"))!)
    assert.equal(rebound.nativeProjectId,s.projectId+"-git-root-rebind")
  })
})
