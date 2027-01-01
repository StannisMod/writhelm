// SPDX-License-Identifier: AGPL-3.0-only
import test,{after} from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {createHash,randomUUID} from "node:crypto"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {NativeProjectChecks,type ProjectCheckProfile} from "../src/native-project-checks.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import type {LinuxGitWitness,GitSnapshot} from "../src/linux-git-witness.js"
import type {CandidateTestRequest,CandidateTestOutcome} from "../src/native-result-retention.js"
import {nativeTestRoot} from "./native-test-root.js"

const base=nativeTestRoot()
assert.ok(base,"explicit protected Linux test root required (WRITHELM_NATIVE_TEST_ROOT)")

/** Identical single-quote shell escaping to native-project-checks.ts, so command assertions
 * compare against the exact production quoting of the dispatched command string. */
const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'"
const sha256File=async(file:string)=>createHash("sha256").update(await fs.readFile(file)).digest("hex")

const staged:string[]=[]
after(async()=>{for(const dir of staged)await fs.rm(dir,{recursive:true,force:true})})

type RunnerState={shellCreates:number;commands:string[]}
type MockJob={id:string;command:string;cwd:string;metadata:unknown;status:"exited";exit:number;output:string}

/** Self-contained pinned-executable harness for NativeProjectChecks RUN dispatch (not preparation):
 * a private copy of the REAL node ELF and /usr/bin/env (mode 0755, sha256 pinned by content), a
 * formatVersion 1 profile whose single check runs `node -e <checkScript>`, a real LinuxNativeCustody
 * laid out exactly like project-check-toolchain.test.ts prepFixture (private root beside the work
 * areas so ancestors/requireOutside qualify), and a mock native client whose shell.create records
 * every dispatch and executes the command through a real /bin/sh -c child process. */
async function makeRunnerHarness(checkScript:string,extraEnv:Readonly<Record<string,string>>={}):Promise<{
  area:string
  runner:NativeProjectChecks
  custody:LinuxNativeCustody
  profile:ProjectCheckProfile
  sourceRoot:string
  worktreeParent:string
  binDir:string
  nodePath:string
  envPath:string
  state:RunnerState
  nativeMock:unknown
  request:(runId:string)=>CandidateTestRequest
  snapshot:(runId:string)=>GitSnapshot
}>{
  const area=await fs.realpath(await fs.mkdtemp(path.join(base,"pin-runtime-")))
  staged.push(area)
  const sourceRoot=path.join(area,"source"),worktreeParent=path.join(area,"areas"),binDir=path.join(area,"bin")
  await fs.mkdir(sourceRoot,{mode:0o700})
  await fs.mkdir(worktreeParent,{mode:0o700})
  await fs.chmod(sourceRoot,0o700)
  await fs.chmod(worktreeParent,0o700)
  await fs.mkdir(binDir,{mode:0o755})
  const nodePath=path.join(binDir,"node"),envPath=path.join(binDir,"env")
  await fs.copyFile(process.execPath,nodePath)
  await fs.copyFile("/usr/bin/env",envPath)
  await fs.chmod(nodePath,0o755)
  await fs.chmod(envPath,0o755)
  const nodeStat=await fs.lstat(nodePath)
  assert.ok(nodeStat.isFile()&&nodeStat.size>1&&nodeStat.size<=128*1024*1024,
    `staged real node copy is a regular file within pin's 128 MiB size bound (size ${nodeStat.size})`)
  assert.equal(nodeStat.mode&0o022,0,"staged node copy starts without group/other write bits")
  const shaNode=await sha256File(nodePath),shaEnv=await sha256File(envPath)
  const profile:ProjectCheckProfile={
    formatVersion:1,platform:"linux",nativeProjectId:"np-pin",sourceRoot,worktreeParent,
    envExecutable:{path:envPath,sha256:shaEnv},
    checks:[{id:"pin-check",executable:{path:nodePath,sha256:shaNode},args:["-e",checkScript],
      environment:{PATH:binDir+":/usr/bin:/bin",...extraEnv},timeoutMillis:30000,outputBytes:65536}],
  }
  const custody=new LinuxNativeCustody(path.join(area,"private","native"),[sourceRoot,worktreeParent])
  await custody.initialize()
  const state:RunnerState={shellCreates:0,commands:[]}
  const worktrees:Array<{directory:string;strategy:string}>=[]
  const jobs=new Map<string,MockJob>()
  const mockNative={
    project:{list:async()=>[{id:"np-pin",canonical:sourceRoot,vcs:"git"}]},
    worktree:{
      list:async()=>worktrees,
      create:async(input:{name:string})=>{
        const dir=path.join(worktreeParent,input.name)
        await fs.mkdir(dir,{mode:0o700})
        worktrees.push({directory:dir,strategy:"git"})
        return {directory:dir}
      },
    },
    shell:{
      create:async(input:{command:string;cwd:string;timeout:number;metadata:unknown})=>{
        state.shellCreates++
        state.commands.push(input.command)
        let exit=0,output=""
        try{
          const result=await promisify(execFile)("/bin/sh",["-c",input.command],
            {cwd:input.cwd,timeout:input.timeout,maxBuffer:4*1024*1024})
          output=result.stdout+result.stderr
        }catch(error){
          const failure=error as {code?:number|string;stdout?:string;stderr?:string}
          exit=typeof failure.code==="number"?failure.code:1
          output=(failure.stdout??"")+(failure.stderr??"")
        }
        const job:MockJob={id:"job-"+randomUUID(),command:input.command,cwd:input.cwd,
          metadata:input.metadata,status:"exited",exit,output}
        jobs.set(job.id,job)
        return {data:{...job}}
      },
      list:async()=>({data:[...jobs.values()].map(job=>({...job}))}),
      get:async(input:{id:string})=>({data:{...jobs.get(input.id)!}}),
      output:async(input:{id:string})=>({data:{text:jobs.get(input.id)!.output}}),
    },
  }
  const gitStub={verify:async()=>{}} as unknown as LinuxGitWitness
  const runner=new NativeProjectChecks(mockNative as never,custody,gitStub,profile,async()=>true)
  const request=(runId:string):CandidateTestRequest=>({runId,
    candidate:{commit:{algorithm:"sha1",hex:"1".repeat(40)},tree:{algorithm:"sha1",hex:"2".repeat(40)}},
    checkId:"pin-check",command:["project-check-v1","pin-check"],safeRepeat:true,previousRunId:null})
  const snapshot=(runId:string):GitSnapshot=>({repositoryId:randomUUID(),
    commit:{algorithm:"sha1",hex:"1".repeat(40)},tree:{algorithm:"sha1",hex:"2".repeat(40)},
    dirtyContentDigest:null,retainedLocatorId:runId})
  return {area,runner,custody,profile,sourceRoot,worktreeParent,binDir,nodePath,envPath,state,
    nativeMock:mockNative,request,snapshot}
}

test("PP-05 execution pin: group-writable check executable (0o775, sha256 unchanged) is refused with zero shell.create dispatches; positive control at 0o755 passes again",async()=>{
  const harness=await makeRunnerHarness(`process.stdout.write("OK_EXECUTED")`)
  const signal=AbortSignal.timeout(60000)
  try{
    // Sanity: with mode 0755 the exact same fixture completes a full observed run.
    const sanityId=randomUUID()
    const sanity=await harness.runner.run(harness.request(sanityId),harness.snapshot(sanityId),signal)
    assert.equal(sanity.outcome,"passed",sanity.output)
    assert.ok(sanity.output.includes("OK_EXECUTED"),`sanity run executed the pinned node copy: ${sanity.output.slice(0,200)}`)
    assert.equal(harness.state.shellCreates,1,"sanity run dispatched exactly one shell.create")

    // Only the mode changes; the file content (and therefore the pinned sha256) does not.
    await fs.chmod(harness.nodePath,0o775)
    assert.notEqual((await fs.lstat(harness.nodePath)).mode&0o022,0,
      "fixture: the pinned check executable is now group-writable while its sha256 is unchanged")
    const before=harness.state.shellCreates
    const refusedId=randomUUID()
    let held:Error|undefined
    let outcome:CandidateTestOutcome|undefined
    try{outcome=await harness.runner.run(harness.request(refusedId),harness.snapshot(refusedId),signal)}
    catch(error){held=error as Error}
    if(held===undefined){
      assert.notEqual(outcome!.outcome,"passed",
        "a group-writable executable must never produce a passed project-check outcome")
    }else{
      assert.ok(held.message.includes("Project-check observation held at stage"),
        `refusal must be the defensive project-check hold wrapper, got: ${held.message}`)
    }
    assert.equal(harness.state.shellCreates,before,
      "group-writable executable must never reach shell.create (zero native dispatches of the unsafe file)")

    // Positive control: restoring only the mode bits makes the very next run pass again, proving
    // the refusal above was caused by the 0o022 mode bits alone and not by a broken fixture.
    await fs.chmod(harness.nodePath,0o755)
    const recoveryId=randomUUID()
    const recovery=await harness.runner.run(harness.request(recoveryId),harness.snapshot(recoveryId),signal)
    assert.equal(recovery.outcome,"passed",recovery.output)
    assert.equal(harness.state.shellCreates,before+1,
      "positive control after restoring 0o755 dispatches exactly one more shell.create job")
  }finally{
    await fs.chmod(harness.nodePath,0o755).catch(()=>{})
  }
})

test("PP-05 profile environment refuses secret/linker/lowercase keys before any native effect and accepts safe keys",async()=>{
  const harness=await makeRunnerHarness(`process.stdout.write("OK_ENV_PROFILE")`)
  const beforeShell=harness.state.shellCreates
  const beforeCustody=(await harness.custody.scan("project-check-original")).map(e=>e.raw)
  const gitStub={verify:async()=>{}} as unknown as LinuxGitWitness
  const badKeys=["LD_PRELOAD","DYLD_INSERT_LIBRARIES","BASH_ENV","ENV","MY_API_TOKEN","APP_SECRET","AUTH_TOKEN","DB_PASSWORD","API_KEY","lowercase"]
  for(const key of badKeys){
    const badProfile:ProjectCheckProfile={...harness.profile,
      checks:harness.profile.checks.map(c=>({...c,environment:{PATH:harness.binDir+":/usr/bin:/bin",[key]:"injected-value"}}))}
    assert.throws(()=>new NativeProjectChecks(harness.nativeMock as never,harness.custody,gitStub,badProfile,async()=>true),
      Error,`environment key ${key} must be refused at profile decode`)
  }
  assert.equal(harness.state.shellCreates,beforeShell,"refused profiles never dispatch shell.create")
  assert.deepEqual((await harness.custody.scan("project-check-original")).map(e=>e.raw),beforeCustody,"refused profiles never retain project-check state")
  // Positive control: the same harness profile with an additional safe variable constructs and executes.
  const okProfile:ProjectCheckProfile={...harness.profile,
    checks:harness.profile.checks.map(c=>({...c,environment:{PATH:harness.binDir+":/usr/bin:/bin",LC_ALL:"C.UTF-8"}}))}
  const okRunner=new NativeProjectChecks(harness.nativeMock as never,harness.custody,gitStub,okProfile,async()=>true)
  const runId=randomUUID()
  const outcome=await okRunner.run(harness.request(runId),harness.snapshot(runId),AbortSignal.timeout(60000))
  assert.equal(outcome.outcome,"passed",outcome.output)
  assert.equal(harness.state.shellCreates,beforeShell+1,"safe positive-control profile dispatches exactly once")
})

test("PP-05 env -i isolation: dispatched command starts with the pinned env executable and '-i', and the real child process sees only declared profile variables (no parent canary, no NPM_CONFIG_USERCONFIG)",async()=>{
  const harness=await makeRunnerHarness(
    `process.stdout.write("ENVJSON:"+JSON.stringify({canary:process.env.WRITHELM_PARENT_CANARY??null,npmCfg:process.env.NPM_CONFIG_USERCONFIG??null,declared:process.env.WRITHELM_DECLARED??null,pathVal:process.env.PATH??null}))`,
    {WRITHELM_DECLARED:"declared-value"})
  const expectedPinnedPath=harness.binDir+":/usr/bin:/bin"
  const savedCanary=process.env.WRITHELM_PARENT_CANARY
  const savedUserConfig=process.env.NPM_CONFIG_USERCONFIG
  process.env.WRITHELM_PARENT_CANARY="PARENT_LEAK_SECRET_991"
  process.env.NPM_CONFIG_USERCONFIG=path.join(harness.area,"evil-npmrc")
  try{
    const runId=randomUUID()
    const outcome=await harness.runner.run(harness.request(runId),harness.snapshot(runId),AbortSignal.timeout(60000))
    assert.equal(outcome.outcome,"passed",outcome.output)
    assert.equal(harness.state.shellCreates,1,"exactly one shell.create dispatch")
    const command=harness.state.commands[0]!
    assert.ok(command.startsWith(`exec ${quote(harness.envPath)} '-i' `),
      `command must exec the pinned env executable with an empty (-i) environment: ${command.slice(0,180)}`)
    assert.ok(command.includes(quote(harness.nodePath)),"command executes the pinned node copy")
    const frameStart=outcome.output.indexOf("{")
    assert.ok(frameStart>=0,"output carries the native output frame")
    const frame=JSON.parse(outcome.output.slice(frameStart)) as {text:string}
    assert.ok(frame.text.startsWith("ENVJSON:"),`child printed the environment probe: ${frame.text.slice(0,200)}`)
    const observed=JSON.parse(frame.text.slice("ENVJSON:".length)) as
      {canary:string|null;npmCfg:string|null;declared:string|null;pathVal:string|null}
    assert.equal(observed.canary,null,
      "parent-process WRITHELM_PARENT_CANARY must not reach the check child (env -i scrub)")
    assert.equal(observed.npmCfg,null,
      "parent-process NPM_CONFIG_USERCONFIG must not reach the check child (env -i scrub)")
    assert.equal(observed.declared,"declared-value","declared profile environment reaches the child verbatim")
    assert.equal(observed.pathVal,expectedPinnedPath,"child PATH is exactly the pinned profile PATH")
  }finally{
    if(savedCanary===undefined)delete process.env.WRITHELM_PARENT_CANARY
    else process.env.WRITHELM_PARENT_CANARY=savedCanary
    if(savedUserConfig===undefined)delete process.env.NPM_CONFIG_USERCONFIG
    else process.env.NPM_CONFIG_USERCONFIG=savedUserConfig
  }
})
