// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {GitCompatibilityError,observeSystemGit} from "../src/linux-system-git.js"
import {LinuxGitWitness,resolveSatelliteGitExecutable} from "../src/linux-git-witness.js"
import {randomUUID,createHash} from "node:crypto"

test("Linux capability cache admits compatible changed builds and refuses missing/incompatible replacements",async()=>{
  const root=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(root)
  const area=await fs.mkdtemp(path.join(root,"system-git-")),file=path.join(area,"git")
  const write=async(version:string,bad=false)=>{
    await fs.writeFile(file,`#!/bin/sh\nif [ "$1" = --version ]; then echo 'git version ${version}'; exit 0; fi\n`+
      (bad?"echo unsupported; exit 1\n":'exec /usr/bin/git "$@"\n'),{mode:0o700})
  }
  // Synthetic launchers test observation invalidation, not qualification of another Git release.
  await write("2.43.0.synthetic")
  assert.equal((await observeSystemGit(file,new AbortController().signal)).version,"git version 2.43.0.synthetic")
  await write("2.56.1.synthetic-build")
  assert.equal((await observeSystemGit(file,new AbortController().signal)).version,"git version 2.56.1.synthetic-build")
  const link=path.join(area,"system-git-link");await fs.symlink(file,link)
  assert.equal((await observeSystemGit(link,new AbortController().signal)).version,"git version 2.56.1.synthetic-build")
  await write("2.56.1.synthetic-build",true)
  await assert.rejects(observeSystemGit(file,new AbortController().signal),(e:unknown)=>
    e instanceof GitCompatibilityError&&e.code==="GIT_INCOMPATIBLE")
  await assert.rejects(observeSystemGit(link,new AbortController().signal),(e:unknown)=>
    e instanceof GitCompatibilityError&&e.code==="GIT_INCOMPATIBLE")
  await assert.rejects(observeSystemGit(path.join(area,"missing"),new AbortController().signal),(e:unknown)=>
    e instanceof GitCompatibilityError&&e.code==="GIT_UNAVAILABLE")
})
test("legacy executable digest does not block a real exact-object Git witness",async()=>{
  const root=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(root)
  const area=await fs.mkdtemp(path.join(root,"legacy-git-witness-")),run=promisify(execFile)
  const git=async(args:string[],input?:string)=>{
    assert.equal(input,undefined)
    return (await run("/usr/bin/git",["-c","core.hooksPath=/dev/null","-c","user.name=Synthetic",
      "-c","user.email=synthetic@invalid","-C",area,...args],{env:{PATH:"/usr/bin:/bin",LC_ALL:"C",
        GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null"}})).stdout.trim()
  }
  await git(["init","--template=","--initial-branch=main"])
  await fs.writeFile(path.join(area,"source.txt"),"Exact synthetic source.")
  await git(["add","source.txt"]);await git(["commit","-m","synthetic"])
  const commit=await git(["rev-parse","HEAD"]),tree=await git(["rev-parse","HEAD^{tree}"])
  const witness=new LinuxGitWitness({path:"/usr/bin/git",sha256:"0".repeat(64)})
  await witness.qualifySource(area,{repositoryId:"00000000-0000-0000-0000-000000000001",
    commit:{algorithm:"sha1",hex:commit},tree:{algorithm:"sha1",hex:tree},
    dirtyContentDigest:null,retainedLocatorId:"00000000-0000-0000-0000-000000000002"},new AbortController().signal)
})

async function realGitRepo(area:string){
  await fs.mkdir(area,{mode:0o700});await fs.chmod(area,0o700)
  const run=promisify(execFile)
  const git=async(args:string[])=> (await run("/usr/bin/git",["-c","core.hooksPath=/dev/null","-c","user.name=Synthetic",
    "-c","user.email=synthetic@invalid","-C",area,...args],{env:{PATH:"/usr/bin:/bin",LC_ALL:"C",GIT_CONFIG_NOSYSTEM:"1",
      GIT_CONFIG_GLOBAL:"/dev/null",GIT_AUTHOR_DATE:"1700000000 +0000",GIT_COMMITTER_DATE:"1700000000 +0000"}})).stdout.trim()
  await git(["init","--template=","--initial-branch=main"])
  await fs.writeFile(path.join(area,"tracked.txt"),"Flatpak witness selection fixture\n")
  await git(["add","tracked.txt"]);await git(["commit","--no-gpg-sign","-m","fixture"])
  const commit=await git(["rev-parse","HEAD"]),tree=await git(["rev-parse","HEAD^{tree}"])
  const repositoryId=randomUUID(),retainedLocatorId=randomUUID()
  return {area,commit,tree,snapshot:{repositoryId,commit:{algorithm:"sha1" as const,hex:commit},
    tree:{algorithm:"sha1" as const,hex:tree},dirtyContentDigest:null,retainedLocatorId}}
}

test("Flatpak fallback witness: (a) capable pin first, (b) /app/bin equivalent selected and used exclusively for qualify/verify",async t=>{
  if(process.platform!=="linux")return t.skip("Linux git adapter")
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"flatpak-git-resolve-")),signal=AbortSignal.timeout(20000)
  const gitReal=await fs.realpath("/usr/bin/git")
  const pinnedCapable={path:gitReal,sha256:createHash("sha256").update(await fs.readFile(gitReal)).digest("hex")}

  // (a) Capable pinned git is returned unchanged even inside a Flatpak sandbox with a working fallback.
  const flatpakMarker=path.join(area,".flatpak-info");await fs.writeFile(flatpakMarker,"[Application]\n")
  const fallbackLog=path.join(area,"fallback.log"),pinnedLog=path.join(area,"pinned.log")
  const fallbackBinDir=path.join(area,"app","bin");await fs.mkdir(fallbackBinDir,{recursive:true})
  const fallbackGit=path.join(fallbackBinDir,"git")
  await fs.writeFile(fallbackGit,`#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(fallbackLog)}\nexec ${JSON.stringify(gitReal)} "$@"\n`,{mode:0o755})
  await fs.chmod(fallbackGit,0o755)

  const chosenA=await resolveSatelliteGitExecutable(pinnedCapable,signal,{flatpakInfoPath:flatpakMarker,fallbackGitPath:fallbackGit})
  assert.deepEqual(chosenA,pinnedCapable,"(a) capable pinned.path wins first and keeps exact pin metadata")
  const witnessA=new LinuxGitWitness(chosenA)
  const repo=await realGitRepo(path.join(area,"repo-a"))
  await witnessA.qualifySource(repo.area,repo.snapshot,signal);await witnessA.verify(repo.area,repo.area,repo.snapshot,signal)
  assert.equal(await fs.readFile(fallbackLog,"utf8").catch(()=>""),"","fallback binary never executed when pinned git is capable")

  // (b) pinned.path (/usr/bin/git stand-in) fails capability; Flatpak marker present; fallback (/app/bin/git stand-in) capable.
  const badPinnedDir=path.join(area,"usr","bin");await fs.mkdir(badPinnedDir,{recursive:true})
  const badPinned=path.join(badPinnedDir,"git")
  await fs.writeFile(badPinned,`#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(pinnedLog)}\necho 'simulated sandbox missing /usr/bin/git' >&2\nexit 127\n`,{mode:0o755})
  await fs.chmod(badPinned,0o755)
  const pinnedBad={path:badPinned,sha256:pinnedCapable.sha256}
  const resolvedB=await resolveSatelliteGitExecutable(pinnedBad,signal,{flatpakInfoPath:flatpakMarker,fallbackGitPath:fallbackGit})
  assert.equal(resolvedB.path,fallbackGit,"(b) Flatpak fallback path selected after pinned path failed capability")
  assert.equal(resolvedB.sha256,pinnedBad.sha256,"historical sha256 metadata preserved")
  assert.ok(await fs.readFile(pinnedLog,"utf8").then(s=>s.length>0),"pinned probe was actually attempted before fallback")

  // Confirm selected fallback path itself passes observeSystemGit (AC3: qualify/verify pass observeSystemGit on selected path).
  assert.equal((await observeSystemGit(resolvedB.path,signal)).profile,"system-git-worktree-v1")

  await fs.writeFile(pinnedLog,"");await fs.writeFile(fallbackLog,"")
  const witnessB=new LinuxGitWitness(resolvedB)
  const repoB=await realGitRepo(path.join(area,"repo-b"))
  await witnessB.qualifySource(repoB.area,repoB.snapshot,signal)
  await witnessB.verify(repoB.area,repoB.area,repoB.snapshot,signal)
  assert.equal(await fs.readFile(pinnedLog,"utf8"),"","selected witness never re-invokes the broken /usr/bin/git path")
  assert.ok((await fs.readFile(fallbackLog,"utf8")).trim().length>0,"selected witness executes operations through the resolved fallback binary")

  // Also verify LinuxGitWitness child PATH includes executable directory and works for a copied git layout.
  const pinOwnDirPath=path.join(area,"pin-own-bin","git")
  await fs.mkdir(path.dirname(pinOwnDirPath),{recursive:true});await fs.symlink(gitReal,pinOwnDirPath)
  const ownWitness=new LinuxGitWitness(await resolveSatelliteGitExecutable({path:pinOwnDirPath,sha256:pinnedCapable.sha256},signal))
  await ownWitness.qualifySource(repoB.area,repoB.snapshot,signal)
})

test("Flatpak fallback witness: (c) outside Flatpak refusal is GIT_UNAVAILABLE with no fallback and no PATH hunting",async t=>{
  if(process.platform!=="linux")return t.skip("Linux git adapter")
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const area=await fs.mkdtemp(path.join(base,"nonflatpak-git-resolve-")),signal=AbortSignal.timeout(15000)
  const gitReal=await fs.realpath("/usr/bin/git")
  const fallbackGit=path.join(area,"app","bin","git");await fs.mkdir(path.dirname(fallbackGit),{recursive:true})
  await fs.symlink(gitReal,fallbackGit)
  const missingMarker=path.join(area,"absent-flatpak-info")
  const pathBaitDir=path.join(area,"path-bait");await fs.mkdir(pathBaitDir);await fs.symlink(gitReal,path.join(pathBaitDir,"git"))
  const oldPath=process.env.PATH
  try{
    process.env.PATH=pathBaitDir
    await assert.rejects(resolveSatelliteGitExecutable({path:path.join(area,"missing-usr-bin-git"),sha256:"0".repeat(64)},signal,
      {flatpakInfoPath:missingMarker,fallbackGitPath:fallbackGit}),
      (error:unknown)=>error instanceof GitCompatibilityError&&error.code==="GIT_UNAVAILABLE"&&error.message==="GIT_UNAVAILABLE")

    // Even when /.flatpak-info exists, if fallback itself is missing/incompatible it refuses GIT_UNAVAILABLE (no PATH scan).
    const marker=path.join(area,".flatpak-info");await fs.writeFile(marker,"marker")
    await assert.rejects(resolveSatelliteGitExecutable({path:path.join(area,"missing-usr-bin-git"),sha256:"0".repeat(64)},signal,
      {flatpakInfoPath:marker,fallbackGitPath:path.join(area,"missing-app-git")}),
      (error:unknown)=>error instanceof GitCompatibilityError&&error.code==="GIT_UNAVAILABLE")
  }finally{if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath}
})
