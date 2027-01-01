// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {randomUUID,createHash} from "node:crypto"
import {fileURLToPath} from "node:url"
import {createServer} from "node:net"
import {listenNativeTransport} from "../src/native-transport.js"
import {NativeImportGit,importGitContext,type ImportGitPlan} from "../src/native-import-git.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {nativeTestRoot} from "./native-test-root.js"
const exec=promisify(execFile)
const hash=(b:string|Uint8Array)=>createHash("sha256").update(b).digest("hex")
async function fixture(dirtyOwned=false,algorithm="sha1",nested=false){
  const base=nativeTestRoot()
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
  const native=path.join(root,"native");await fs.mkdir(native,{mode:0o700})
  const helper=path.join(native,"git-helper")
  await exec("/usr/bin/cc",["-std=c11","-O2","-Wall","-Wextra","-Werror",
    fileURLToPath(new URL("../../../../backend/server/native/import-cleanup/linux/main.c",import.meta.url)),"-o",helper])
  await fs.chmod(helper,0o700) // Only the executable just created by this private fixture.
  const processHelper={helper,helperDigest:hash(await fs.readFile(helper))}
  checkpoint.configureProcessHelper(processHelper)
  await checkpoint.captureBase(importId,importGitContext(plan))
  await fs.writeFile(path.join(source,"README.md"),after) // explicit fixture cleanup, not the adapter
  return {source,repository,git,head,checkpoint,plan,custody,after,processHelper}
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
  peer.configureProcessHelper(f.processHelper)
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
test("explicit recovery resumes every retained Git checkpoint cut without a second commit and keeps unrelated dirt",async()=>{
 for(const selected of ["import-git-attempt","import-git-index-expectations","import-git-object-intent",
   "import-git-prepared","import-git-dispatch","ref","index","import-git-receipt","sha256-prepared"]){
  const cut=selected==="sha256-prepared"?"import-git-prepared":selected
  const f=await fixture(false,selected==="sha256-prepared"?"sha256":"sha1"),key=f.plan.importId+":"+f.plan.cleanupPlan
  await fs.writeFile(path.join(f.source,"owner.txt"),"staged owner");await f.git("add","--","owner.txt")
  await fs.writeFile(path.join(f.source,"owner.txt"),"unstaged owner")
  await fs.writeFile(path.join(f.source,"untracked.bin"),Buffer.from([0,255,1]))
  const ownerIndex=await f.git("ls-files","--stage","--","owner.txt")
  const retain=f.custody.retain.bind(f.custody),run=(f.checkpoint as any).run.bind(f.checkpoint)
  let stopped=false,commitWrites=0
  ;(f.custody as any).retain=async(kind:string,...args:any[])=>{
   const result=await (retain as any)(kind,...args)
   if(!stopped&&kind===cut){stopped=true;throw Error("fixture cut "+cut)}
   return result
  }
  ;(f.checkpoint as any).run=async(args:string[],input?:Buffer,index?:string,directory?:string)=>{
   if(args[0]==="hash-object"&&args.includes("commit")&&args.includes("-w"))commitWrites++
   const result=await run(args,input,index,directory)
   if(!stopped&&(cut==="ref"&&args[0]==="update-ref"||
      cut==="index"&&args[0]==="update-index"&&index===undefined)){
    stopped=true;throw Error("fixture cut "+cut)
   }
   return result
  }
  await assert.rejects(f.checkpoint.checkpoint(f.plan.importId),cut)
  assert.equal(stopped,true,cut)
  const original=f.plan.importId,prepared=await f.custody.read("import-git-prepared",key)
  if(cut!=="import-git-receipt")await assert.rejects(f.checkpoint.checkpoint(original),cut+" no automatic retry")
  const receipt=await f.checkpoint.recover(original),r=JSON.parse(receipt)
  if(prepared!==undefined)assert.equal(receipt,prepared,cut)
  assert.equal(commitWrites,1,cut+" one original commit object")
  assert.equal(await f.git("rev-list","--count","HEAD"),"2",cut)
  assert.equal(await f.git("rev-parse","HEAD"),r.commit.hex,cut)
  assert.equal(await f.git("ls-files","--stage","--","owner.txt"),ownerIndex,cut)
  assert.equal(await fs.readFile(path.join(f.source,"owner.txt"),"utf8"),"unstaged owner",cut)
  assert.deepEqual(await fs.readFile(path.join(f.source,"untracked.bin")),Buffer.from([0,255,1]),cut)
  assert.equal(await f.checkpoint.proof(original,f.plan.cleanupPlan),null,cut+" dirt holds readiness")
  assert.equal(await f.checkpoint.recover(original),receipt,cut+" lost recovery reply")
  assert.equal(commitWrites,1,cut)
 }
})
test("recovery refuses changed owned bytes/index/ref/authority and never adopts an unmarked legacy lock",async()=>{
 for(const conflict of ["bytes","index","ref","authority","legacy"]){
  const f=await fixture(),retain=f.custody.retain.bind(f.custody)
  if(conflict==="legacy"){
   const directory=path.join(path.dirname(f.custody.root),".import-resource-"+hash(f.custody.root))
   await fs.mkdir(directory,{mode:0o700})
   await assert.rejects(f.checkpoint.checkpoint(f.plan.importId))
   assert.deepEqual(await fs.readdir(directory),[])
   assert.equal(await f.git("rev-parse","HEAD"),f.head)
   continue
  }
  let stopped=false
  ;(f.custody as any).retain=async(kind:string,...args:any[])=>{
   const result=await (retain as any)(kind,...args)
   if(!stopped&&kind==="import-git-prepared"){stopped=true;throw Error("fixture retained preparation")}
   return result
  }
  await assert.rejects(f.checkpoint.checkpoint(f.plan.importId))
  if(conflict==="bytes")await fs.writeFile(path.join(f.source,"README.md"),"owner replacement")
  if(conflict==="index"){await fs.writeFile(path.join(f.source,"README.md"),"owner staged");await f.git("add","--","README.md");await fs.writeFile(path.join(f.source,"README.md"),f.after)}
  if(conflict==="ref")await f.git("commit","--allow-empty","-qm","Owner moved HEAD")
  if(conflict==="authority")(f.checkpoint as any).admit=async()=>{throw Error("current authority revoked")}
  const head=await f.git("rev-parse","HEAD"),index=await fs.readFile(path.join(f.source,".git/index"))
  await assert.rejects(f.checkpoint.recover(f.plan.importId),conflict)
  assert.equal(await f.git("rev-parse","HEAD"),head,conflict)
  assert.deepEqual(await fs.readFile(path.join(f.source,".git/index")),index,conflict)
 }
})
test("private Git recovery transport needs its proof and never treats ordinary checkpoint retry as recovery",async()=>{
 const f=await fixture(),retain=f.custody.retain.bind(f.custody)
 let stopped=false
 ;(f.custody as any).retain=async(kind:string,...args:any[])=>{
  const result=await (retain as any)(kind,...args)
  if(!stopped&&kind==="import-git-prepared"){stopped=true;throw Error("retained original preparation")}
  return result
 }
 await assert.rejects(f.checkpoint.checkpoint(f.plan.importId))
 const port=await new Promise<number>((resolve,reject)=>{
  const server=createServer();server.once("error",reject);server.listen(0,"127.0.0.1",()=>{
   const address=server.address();assert.ok(address&&typeof address!=="string")
   server.close(error=>error?reject(error):resolve(address.port))
  })
 })
 const origin="http://127.0.0.1:"+port,proof=Buffer.alloc(32,17)
 const listener=await listenNativeTransport(origin,proof,{} as never,{} as never,
  undefined,undefined,undefined,undefined,undefined,undefined,undefined,f.checkpoint)
 const call=(operation:string,authorized=true,extra={})=>fetch(origin+"/native/v1",{method:"POST",
  headers:{"Content-Type":"application/json",...(authorized?{"X-Writhelm-Native-Proof":proof.toString("base64url")}:{})},
  body:JSON.stringify({formatVersion:1,operation,importId:f.plan.importId,...extra})})
 try{
  assert.equal(await f.git("rev-parse","HEAD"),f.head)
  assert.equal((await call("import-git-recover",false)).status,403)
  assert.equal((await call("import-git-recover",true,{writerClosed:true})).status,403)
  assert.equal((await call("import-git-checkpoint")).status,403)
  assert.equal(await f.git("rev-parse","HEAD"),f.head)
  const response=await call("import-git-recover")
  assert.equal(response.status,200)
  const result=await response.json() as any
  assert.equal(result.kind,"native-result")
  const receipt=JSON.parse(result.result)
  assert.equal(await f.git("rev-parse","HEAD"),receipt.commit.hex)
  assert.equal(await f.git("rev-list","--count","HEAD"),"2")
 }finally{await listener.close()}
})
test("abnormal service crash holds the actual Git child until reaping and explicitly recovers its original commit",
  {timeout:45000},async()=>{
  assert.equal(process.platform,"linux")
  const f=await fixture(),root=path.dirname(f.custody.root)
  await fs.writeFile(path.join(f.source,"owner.txt"),"unrelated staged bytes")
  await f.git("add","--","owner.txt")
  await fs.writeFile(path.join(f.source,"owner.txt"),"unrelated unstaged bytes")
  await fs.writeFile(path.join(f.source,"untracked.bin"),Buffer.from([0,255,1,13,10]))
  const index=await fs.readFile(path.join(f.source,".git/index"))
  const control=path.join(root,"writer-control");await fs.mkdir(control,{mode:0o700})
  const supervisor=path.join(control,"supervisor")
  // Own process-tree supervisor. Stop the actual system Git at exec(update-ref),
  // then crash its Node coordinator AND native helper before either can close
  // the original attempt. Only the actual Git child keeps the inherited lock.
  await fs.writeFile(supervisor+".c",String.raw`
#define _GNU_SOURCE
#include <sys/ptrace.h>
#include <sys/wait.h>
#include <signal.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
static int save(const char *root,const char *name,pid_t pid){
  char p[4096];if(snprintf(p,sizeof p,"%s/%s",root,name)>=(int)sizeof p)return -1;
  int fd=open(p,O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);if(fd<0)return -1;
  int ok=dprintf(fd,"{\"pid\":%ld}\n",(long)pid)>0;if(fsync(fd)){ok=0;}close(fd);return ok?0:-1;
}
int main(int argc,char **argv){
  if(argc<4){return 2;}
  const char *root=argv[1];pid_t leader=fork(),writer=0,guard=0;int dead=0,closed=0,killed=0;
  if(leader<0)return 3;
  if(!leader){if(ptrace(PTRACE_TRACEME,0,0,0))_exit(4);raise(SIGSTOP);execv(argv[2],argv+2);_exit(5);}
  int status;if(waitpid(leader,&status,0)!=leader||!WIFSTOPPED(status))return 6;
  long flags=PTRACE_O_TRACEEXEC|PTRACE_O_TRACEFORK|PTRACE_O_TRACEVFORK|PTRACE_O_TRACECLONE|PTRACE_O_EXITKILL;
  if(ptrace(PTRACE_SETOPTIONS,leader,0,flags)||ptrace(PTRACE_CONT,leader,0,0))return 7;
  char terminate[4096];snprintf(terminate,sizeof terminate,"%s/terminate",root);
  while(!dead||!closed){
    if(writer&&!killed&&!access(terminate,F_OK)){if(kill(writer,SIGKILL))return 8;killed=1;}
    pid_t pid=waitpid(-1,&status,__WALL|WNOHANG);if(pid<0)return 9;
    if(!pid){struct timespec t={0,100000};nanosleep(&t,0);continue;}
    if(WIFEXITED(status)||WIFSIGNALED(status)){
      if(pid==leader){if(!writer||!WIFSIGNALED(status)||WTERMSIG(status)!=SIGKILL)return 10;
        dead=1;if(save(root,"coordinator-reaped.json",pid))return 11;}
      if(pid==writer){if(!killed||!WIFSIGNALED(status)||WTERMSIG(status)!=SIGKILL)return 12;
        closed=1;if(save(root,"writer-reaped.json",pid))return 13;}
      if(pid==guard){if(!WIFSIGNALED(status)||WTERMSIG(status)!=SIGKILL)return 17;
        if(save(root,"native-helper-reaped.json",pid))return 18;}
      continue;
    }
    if(!WIFSTOPPED(status))return 14;
    if(!writer&&((unsigned int)status>>16)==PTRACE_EVENT_EXEC){
      char p[128],args[32768];snprintf(p,sizeof p,"/proc/%ld/cmdline",(long)pid);
      int fd=open(p,O_RDONLY|O_CLOEXEC);ssize_t n=fd<0?-1:read(fd,args,sizeof args-1);if(fd>=0)close(fd);
      if(n>0){args[n]=0;int update=0;
        for(ssize_t i=0;i<n;i+=(ssize_t)strlen(args+i)+1)if(!strcmp(args+i,"update-ref"))update=1;
        for(ssize_t i=0;i<n;i+=(ssize_t)strlen(args+i)+1)if(!strcmp(args+i,"--git-resource"))guard=pid;
        if(!strcmp(args,"/usr/bin/git")&&update){
          writer=pid;if(!guard||save(root,"writer-paused.json",pid)||kill(leader,SIGKILL)||kill(guard,SIGKILL))return 15;continue;
        }
      }
    }
    int sig=WSTOPSIG(status);if(sig==SIGSTOP||sig==SIGTRAP)sig=0;
    if(ptrace(PTRACE_CONT,pid,0,sig)&&errno!=ESRCH)return 16;
  }
  return 0;
}
`)
  await exec("/usr/bin/cc",["-std=c11","-O2","-Wall","-Wextra","-Werror",supervisor+".c","-o",supervisor])
  const input=path.join(control,"input.json")
  await fs.writeFile(input,JSON.stringify({source:f.source,plan:f.plan,originals:f.custody.root,temporary:path.join(root,"temporary"),processHelper:f.processHelper}),{mode:0o600})
  const script=String.raw`
    import * as fs from 'node:fs/promises';
    import {NativeImportGit} from ${JSON.stringify(new URL("../src/native-import-git.js",import.meta.url).href)};
    import {LinuxNativeCustody} from ${JSON.stringify(new URL("../src/native-runtime-custody.js",import.meta.url).href)};
    const x=JSON.parse(await fs.readFile(process.argv[1],'utf8'));
    const custody=new LinuxNativeCustody(x.originals,[x.source]);await custody.initialize();
    const git=new NativeImportGit(x.source,x.plan.projectId,custody,x.temporary,async()=>x.plan);
    git.configureProcessHelper(x.processHelper);await git.checkpoint(x.plan.importId);
    throw Error('Supervisor must stop the original writer before update-ref');
  `
  const supervised=exec(supervisor,[control,process.execPath,"--input-type=module","-e",script,input],{timeout:35000,maxBuffer:65536})
  // Attach rejection handling immediately while the control plane inspects its owned tree.
  void supervised.catch(()=>{})
  const waitFile=async(name:string)=>{
    const end=Date.now()+10000
    while(Date.now()<end){try{return JSON.parse(await fs.readFile(path.join(control,name),"utf8"))}
      catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;await new Promise(r=>setTimeout(r,10))}}
    throw Error("Missing owned-process evidence: "+name)
  }
  try{
    const paused=await waitFile("writer-paused.json");await waitFile("coordinator-reaped.json")
    await waitFile("native-helper-reaped.json")
    assert.equal(await fs.realpath(`/proc/${paused.pid}/exe`),await fs.realpath("/usr/bin/git"))
    const key=f.plan.importId+":"+f.plan.cleanupPlan
    const prepared=await f.custody.read("import-git-prepared",key),dispatch=await f.custody.read("import-git-dispatch",key)
    assert.ok(prepared);assert.equal(dispatch,prepared)
    assert.equal(await f.custody.read("import-git-closed",key),undefined)
    const reopened=new NativeImportGit(f.source,f.plan.projectId,f.custody,path.join(root,"temporary"),async()=>f.plan)
    reopened.configureProcessHelper(f.processHelper)
    const unchanged=async()=>{
      assert.equal(await f.git("rev-parse","HEAD"),f.head)
      assert.equal(await f.git("rev-list","--count","HEAD"),"1")
      assert.deepEqual(await fs.readFile(path.join(f.source,".git/index")),index)
      assert.equal(await fs.readFile(path.join(f.source,"owner.txt"),"utf8"),"unrelated unstaged bytes")
      assert.equal(await f.git("show",":owner.txt"),"unrelated staged bytes")
      assert.deepEqual(await fs.readFile(path.join(f.source,"untracked.bin")),Buffer.from([0,255,1,13,10]))
      assert.equal(await fs.readFile(path.join(f.source,"README.md"),"utf8"),f.after)
      assert.equal(await reopened.proof(f.plan.importId,f.plan.cleanupPlan),null)
      assert.equal(await reopened.safeToTransfer(f.plan.importId),false)
      await assert.rejects(reopened.checkpoint(f.plan.importId))
      assert.equal(await f.custody.read("import-git-dispatch",key),dispatch)
    }
    await unchanged()
    const started=Date.now();await new Promise(r=>setTimeout(r,11000))
    process.kill(paused.pid,0);await unchanged()
    await fs.writeFile(path.join(control,"terminate"),"explicit test-owner termination\n")
    const reaped=await waitFile("writer-reaped.json");assert.equal(reaped.pid,paused.pid)
    const result=await supervised;assert.equal(result.stderr,"")
    await unchanged()
    const receipt=await reopened.recover(f.plan.importId)
    assert.equal(receipt,prepared)
    assert.equal(await f.git("rev-parse","HEAD"),JSON.parse(prepared).commit.hex)
    assert.equal(await f.git("rev-list","--count","HEAD"),"2")
    assert.equal(await f.git("diff-tree","--no-commit-id","--name-only","-r","HEAD"),"README.md")
    assert.equal(await f.git("show",":owner.txt"),"unrelated staged bytes")
    assert.equal(await fs.readFile(path.join(f.source,"owner.txt"),"utf8"),"unrelated unstaged bytes")
    assert.deepEqual(await fs.readFile(path.join(f.source,"untracked.bin")),Buffer.from([0,255,1,13,10]))
    assert.equal(await reopened.proof(f.plan.importId,f.plan.cleanupPlan),null)
    assert.equal(await reopened.recover(f.plan.importId),receipt)
    assert.equal(await f.git("rev-list","--count","HEAD"),"2")
    console.log("ABNORMAL_GIT_EVIDENCE",JSON.stringify({heldMillis:Date.now()-started,writerReaped:true,
      noAutomaticRecommit:true,unrelatedDirtPreserved:true,explicitRecovery:true,originalCommit:JSON.parse(prepared).commit.hex}))
  }finally{
    await fs.writeFile(path.join(control,"terminate"),"explicit teardown of owned writer\n")
    await supervised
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
