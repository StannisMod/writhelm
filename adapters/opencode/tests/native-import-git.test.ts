// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {randomUUID,createHash} from "node:crypto"
import {NativeImportGit,importGitContext,type ImportGitPlan} from "../src/native-import-git.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
const exec=promisify(execFile)
const hash=(b:string)=>createHash("sha256").update(b).digest("hex")
async function fixture(dirtyOwned=false,algorithm="sha1",nested=false){
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base)
  const root=await fs.mkdtemp(path.join(base,"import-git-")),repository=path.join(root,"source")
  await fs.mkdir(repository,{mode:0o700})
  const source=nested?path.join(repository,"docs"):repository
  if(nested)await fs.mkdir(source,{mode:0o700})
  const git=async(...args:string[])=>(await exec("/usr/bin/git",["-c","user.name=Synthetic owner",
    "-c","user.email=owner@invalid","-c","core.autocrlf=false","-C",repository,...args],
    {env:{PATH:"/usr/bin:/bin",LANG:"C",LC_ALL:"C",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null"}})).stdout.trim()
  const before="private prefix\r\nrule\r\nprivate suffix\r\n",after="private prefix\r\nprivate suffix\r\n"
  await git("init","-q",`--object-format=${algorithm}`);await fs.writeFile(path.join(source,"README.md"),before)
  await fs.writeFile(path.join(repository,"owner.txt"),"original owner file")
  await git("add","--",nested?"docs/README.md":"README.md","owner.txt");await git("commit","-qm","Original input")
  const head=await git("rev-parse","HEAD"),projectId=randomUUID(),importId=randomUUID(),intentId=randomUUID()
  const custody=new LinuxNativeCustody(path.join(root,"originals"),[source]);await custody.initialize()
  const receipt="explicit synthetic already-validated cleanup receipt fixture"
  await custody.retain("import-cleanup-receipt",intentId,receipt)
  const plan:ImportGitPlan={formatVersion:1,projectId,importId,rootBinding:hash("enrolled root"),cleanupPlan:hash("canonical plan"),
    sources:[{sourceId:randomUUID(),intentId,evidence:hash(receipt),path:"README.md",
      before:hash(dirtyOwned?before+"uncommitted owner text":before),after:hash(after)}]}
  const checkpoint=new NativeImportGit(source,projectId,custody,path.join(root,"temporary"),async()=>plan)
  await checkpoint.captureBase(importId,importGitContext(plan))
  await fs.writeFile(path.join(source,"README.md"),after) // explicit fixture cleanup, not the adapter
  return {source,repository,git,head,checkpoint,plan,custody,after}
}
test("mixed cleanup commit excludes staged owner changes; proof holds while dirty and replay never writes again",async()=>{
  const f=await fixture()
  await fs.writeFile(path.join(f.source,"owner.txt"),"owner staged bytes");await f.git("add","--","owner.txt")
  await fs.writeFile(path.join(f.source,"untracked.txt"),"owner untracked bytes")
  const raw=await f.checkpoint.checkpoint(f.plan.importId),r=JSON.parse(raw)
  assert.equal(r.base.hex,f.head)
  assert.equal(await f.git("diff-tree","--no-commit-id","--name-only","-r","HEAD"),"README.md")
  assert.equal(await f.git("show","HEAD:owner.txt"),"original owner file")
  assert.equal(await f.git("show",":owner.txt"),"owner staged bytes")
  assert.equal(await fs.readFile(path.join(f.source,"README.md"),"utf8"),f.after)
  assert.equal(await fs.readFile(path.join(f.source,"untracked.txt"),"utf8"),"owner untracked bytes")
  assert.equal(await f.checkpoint.proof(f.plan.importId,f.plan.cleanupPlan),null)
  const head=await f.git("rev-parse","HEAD")
  assert.equal(await f.checkpoint.checkpoint(f.plan.importId),raw)
  assert.equal(await f.git("rev-parse","HEAD"),head)
  await f.git("add","--","owner.txt","untracked.txt");await f.git("commit","-qm","User resolves their changes")
  assert.equal(await f.checkpoint.proof(f.plan.importId,f.plan.cleanupPlan),raw)
})
test("dirty imported preimage is not silently committed",async()=>{
  const f=await fixture(true)
  const index=await f.git("ls-files","--stage")
  await assert.rejects(()=>f.checkpoint.checkpoint(f.plan.importId))
  assert.equal(await f.git("rev-parse","HEAD"),f.head)
  assert.equal(await f.git("ls-files","--stage"),index)
})
test("source SHA-256 object format retains exact commit and tree identities",async()=>{
  const f=await fixture(false,"sha256")
  const raw=await f.checkpoint.checkpoint(f.plan.importId),r=JSON.parse(raw)
  assert.equal(r.commit.algorithm,"sha256");assert.equal(r.commit.hex.length,64)
  assert.equal(r.tree.algorithm,"sha256");assert.equal(r.tree.hex.length,64)
  assert.equal(await f.checkpoint.proof(f.plan.importId,f.plan.cleanupPlan),raw)
})
test("an imported subfolder changes only its prefix in the containing repository",async()=>{
  const f=await fixture(false,"sha1",true)
  await fs.writeFile(path.join(f.repository,"owner.txt"),"staged outside imported folder")
  await f.git("add","--","owner.txt")
  await f.checkpoint.checkpoint(f.plan.importId)
  assert.equal(await f.git("diff-tree","--no-commit-id","--name-only","-r","HEAD"),"docs/README.md")
  assert.equal(await f.git("show","HEAD:owner.txt"),"original owner file")
  assert.equal(await f.git("show",":owner.txt"),"staged outside imported folder")
  assert.equal(await f.checkpoint.proof(f.plan.importId,f.plan.cleanupPlan),null)
})
test("replaced parent directory cannot redirect checkpoint source observation through a symlink",async()=>{
  const f=await fixture(),directory=path.join(f.source,"docs"),outside=path.join(path.dirname(f.source),"outside")
  await fs.mkdir(directory);await fs.mkdir(outside)
  await fs.writeFile(path.join(directory,"SOP.md"),"instruction")
  await f.git("add","--","docs/SOP.md");await f.git("commit","-qm","User commits source")
  const head=await f.git("rev-parse","HEAD"),intentId=randomUUID(),receipt="synthetic second receipt"
  await f.custody.retain("import-cleanup-receipt",intentId,receipt)
  f.plan.cleanupPlan=hash("directory replacement plan")
  f.plan.sources.push({sourceId:randomUUID(),intentId,evidence:hash(receipt),path:"docs/SOP.md",
    before:hash("instruction"),after:null})
  await f.checkpoint.captureBase(f.plan.importId,importGitContext(f.plan))
  await fs.unlink(path.join(directory,"SOP.md"));await fs.rmdir(directory);await fs.symlink(outside,directory)
  await assert.rejects(()=>f.checkpoint.checkpoint(f.plan.importId))
  assert.equal(await f.git("rev-parse","HEAD"),head)
  assert.deepEqual(await fs.readdir(outside),[])
})
test("concurrent native controllers cannot dispatch two checkpoint writers for one plan",async()=>{
  const f=await fixture()
  const peer=new NativeImportGit(f.source,f.plan.projectId,f.custody,path.join(path.dirname(f.custody.root),"temporary"),async()=>f.plan)
  const results=await Promise.allSettled([f.checkpoint.checkpoint(f.plan.importId),peer.checkpoint(f.plan.importId)])
  assert.ok(results.some(r=>r.status==="fulfilled"))
  assert.equal(await f.git("rev-list","--count","HEAD"),"2")
  const settled=results.find(r=>r.status==="fulfilled") as PromiseFulfilledResult<string>
  assert.equal(await peer.checkpoint(f.plan.importId),settled.value)
})
test("moved HEAD or unknown original dispatch refuses instead of blind commit or retry",async()=>{
  for(const unknown of [false,true]){
    const f=await fixture()
    if(unknown)await f.custody.retain("import-git-dispatch",f.plan.importId+":"+f.plan.cleanupPlan,"synthetic unresolved dispatch")
    else await f.git("commit","--allow-empty","-qm","Owner moved HEAD")
    const head=await f.git("rev-parse","HEAD"),index=await f.git("ls-files","--stage")
    await assert.rejects(()=>f.checkpoint.checkpoint(f.plan.importId))
    assert.equal(await f.git("rev-parse","HEAD"),head)
    assert.equal(await f.git("ls-files","--stage"),index)
  }
})
test("a changed canonical cleanup plan pins a new base without overwriting the previous checkpoint",async()=>{
  const f=await fixture()
  const first=await f.checkpoint.checkpoint(f.plan.importId)
  await fs.writeFile(path.join(f.source,"SOP.md"),"newly discovered instruction")
  await f.git("add","--","SOP.md");await f.git("commit","-qm","User commits a newly discovered source")
  const nextBase=await f.git("rev-parse","HEAD")
  const intentId=randomUUID(),receipt="explicit second synthetic cleanup receipt"
  await f.custody.retain("import-cleanup-receipt",intentId,receipt)
  f.plan.cleanupPlan=hash("second canonical plan")
  f.plan.sources.push({sourceId:randomUUID(),intentId,evidence:hash(receipt),path:"SOP.md",
    before:hash("newly discovered instruction"),after:null})
  await f.checkpoint.captureBase(f.plan.importId,importGitContext(f.plan))
  await fs.unlink(path.join(f.source,"SOP.md"))
  const second=await f.checkpoint.checkpoint(f.plan.importId)
  assert.notEqual(first,second)
  assert.equal(JSON.parse(second).base.hex,nextBase)
  assert.equal(await f.git("diff-tree","--no-commit-id","--name-only","-r","HEAD"),"SOP.md")
  assert.equal(await fs.readFile(path.join(f.source,"README.md"),"utf8"),f.after)
  assert.equal(await f.checkpoint.proof(f.plan.importId,f.plan.cleanupPlan),second)
})
