// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {fileURLToPath} from "node:url"
import {createHash,randomUUID} from "node:crypto"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {createServer} from "node:net"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {loadNativeImportCleanup,type PreparedImportCleanup} from "../src/native-import-cleanup.js"
import type {NativeImportGit} from "../src/native-import-git.js"
import {listenNativeTransport} from "../src/native-transport.js"
import {nativeTestRoot} from "./native-test-root.js"

const exec=promisify(execFile)
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex")
const number=(n:number)=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
const wide=(n:bigint)=>{const b=Buffer.alloc(8);b.writeBigUInt64BE(n);return b}
const text=(s:string)=>Buffer.concat([number(Buffer.byteLength(s)),Buffer.from(s)])
const blob=(b:Buffer)=>Buffer.concat([number(b.length),b])

async function fixture(crash=false) {
  const base=nativeTestRoot()
  assert.ok(base,"explicit protected Linux test root required")
  const root=await fs.mkdtemp(path.join(base,"cleanup-control-"))
  const source=path.join(root,"source"),recovery=path.join(root,"recovery"),originals=path.join(root,"originals")
  await fs.mkdir(source,{mode:0o700});await fs.mkdir(recovery,{mode:0o700})
  const custody=new LinuxNativeCustody(originals,[source]);await custody.initialize()
  const sourcePath=path.join(source,"README.md"),before=Buffer.from("private\r\nrule\r\ntail\r\n"),after=Buffer.from("private\r\ntail\r\n")
  await fs.writeFile(sourcePath,before)
  const r=await fs.stat(source,{bigint:true}),c=await fs.stat(recovery,{bigint:true}),f=await fs.stat(sourcePath,{bigint:true})
  const intentId=randomUUID(),token=Buffer.from(randomUUID().replaceAll("-",""),"hex")
  function request(fence:boolean) {
    return Buffer.concat([Buffer.from([87,73,67,76,0,0,0,1]),number(fence?1:2),text(source),text(recovery),
      wide(r.dev),wide(r.ino),wide(c.dev),wide(c.ino),token,Buffer.alloc(16),
      fence?Buffer.alloc(16):Buffer.from(intentId.replaceAll("-",""),"hex"),Buffer.alloc(32,3),
      text(fence?"":"README.md"),wide(fence?0n:f.dev),wide(fence?0n:f.ino),number(fence?0:1),
      blob(fence?Buffer.alloc(0):before),blob(fence?Buffer.alloc(0):after)])
  }
  // Compiles Writhelm's real helper. The crash variant changes ONLY the test hook
  // to terminate once after capture; production transport inherits no hook env.
  const canonical=fileURLToPath(new URL("../../../../backend/server/native/import-cleanup/linux/main.c",import.meta.url))
  let code=await fs.readFile(canonical,"utf8")
  if(crash) {
    const marker=JSON.stringify(path.join(root,"crashed-once"))
    code=code.replace('const char *stop=getenv("WRITHELM_CLEANUP_TEST_STOP");','const char *stop="captured";')
      .replace('if(stop && !strcmp(stop,name))_exit(86);',
        `if(stop && !strcmp(stop,name) && access(${marker},F_OK)){int once=open(${marker},O_CREAT|O_EXCL|O_WRONLY,0600);if(once>=0){close(once);_exit(86);}}`)
  }
  const cfile=path.join(root,"helper.c"),helper=path.join(root,"cleanup")
  await fs.writeFile(cfile,code)
  await exec("/usr/bin/cc",["-std=c11","-O2","-Wall","-Wextra","-Werror",...(crash?["-DWRITHELM_TESTING"]:[]),"-o",helper,cfile])
  await fs.chmod(helper,0o700) // newly created synthetic test executable only
  const config={helper,helperDigest:hash(await fs.readFile(helper)),sourceRoot:source,recoveryRoot:recovery}
  const prepared={request:request(false),fence:request(true)}
  let admitted=true,selected:PreparedImportCleanup=prepared
  const admission=async(id:string)=>{assert.ok(admitted);assert.equal(id,intentId);return selected}
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[source]);await bootstrap.initialize()
  assert.equal(await loadNativeImportCleanup(bootstrap,custody,source,admission),undefined)
  await bootstrap.retain("import-cleanup-bootstrap","current",JSON.stringify({formatVersion:1,profile:"linux-cooperative-v1",
    helper,helperDigest:config.helperDigest,recoveryRoot:recovery}))
  const cleanup=await loadNativeImportCleanup(bootstrap,custody,source,admission);assert.ok(cleanup)
  return {sourcePath,source,recovery,originals,before,after,intentId,cleanup,prepared,config,admission,bootstrap,
    deny:()=>{admitted=false},substitute:()=>{selected={...prepared,request:Buffer.from(prepared.request)};selected.request[selected.request.length-1]^=1}}
}
async function transport(cleanup:NonNullable<Awaited<ReturnType<typeof loadNativeImportCleanup>>>) {
  const port=await new Promise<number>((resolve,reject)=>{
    const server=createServer();server.once("error",reject);server.listen(0,"127.0.0.1",()=>{
      const address=server.address();assert.ok(address&&typeof address!=="string")
      server.close(error=>error?reject(error):resolve(address.port))
    })
  })
  const origin=`http://127.0.0.1:${port}`,proof=Buffer.alloc(32,9)
  const listener=await listenNativeTransport(origin,proof,{} as never,{} as never,
    undefined,undefined,undefined,undefined,undefined,undefined,cleanup)
  const call=(input:object,authorized=true)=>fetch(origin+"/native/v1",{method:"POST",
    headers:{"Content-Type":"application/json",...(authorized?{"X-Writhelm-Native-Proof":proof.toString("base64url")}:{})},
    body:JSON.stringify({formatVersion:1,...input})})
  return {listener,call}
}
test("private control executes canonical prepared mixed cleanup and retains immutable receipts",async()=>{
  const f=await fixture(),t=await transport(f.cleanup)
  const command={operation:"import-cleanup",intentId:f.intentId,mode:"apply"}
  try {
    assert.equal((await t.call(command,false)).status,403)
    assert.equal((await t.call({...command,path:"/outside"})).status,403)
    assert.deepEqual(await fs.readFile(f.sourcePath),f.before)
    const response=await t.call(command);assert.equal(response.status,200)
    assert.equal((await response.json() as any).result.status,"AFTER")
    assert.deepEqual(await fs.readFile(f.sourcePath),f.after)
    const receipt=await f.cleanup.proof(f.intentId);assert.ok(receipt)
    await fs.writeFile(f.sourcePath,"new source")
    assert.equal((await (await t.call(command)).json() as any).result.status,"AFTER")
    assert.equal(await fs.readFile(f.sourcePath,"utf8"),"new source")
    f.deny()
    assert.equal((await t.call(command)).status,403)
    const retained=await t.call({operation:"import-cleanup-proof",intentId:f.intentId})
    assert.equal((await retained.json() as any).result,receipt)
  }finally{await t.listener.close()}
})
test("cleanup bootstrap records are digest-keyed; the newest valid record is selected",async()=>{
  const base=nativeTestRoot()
  assert.ok(base,"explicit protected Linux test root required")
  const root=await fs.mkdtemp(path.join(base,"cleanup-bootstrap-"))
  const source=path.join(root,"source"),originals=path.join(root,"originals"),recovery=path.join(root,"recovery")
  await fs.mkdir(source,{mode:0o700});await fs.mkdir(recovery,{mode:0o700})
  const custody=new LinuxNativeCustody(originals,[source]);await custody.initialize()
  const bootstrap=new LinuxNativeCustody(path.join(root,"bootstrap"),[source]);await bootstrap.initialize()
  const admit=async()=>{throw Error("admission must not run at load time")}
  const captured:Array<{helper:string;helperDigest:string}>=[]
  const git={configureProcessHelper:(p:{helper:string;helperDigest:string})=>{captured.push(p)}} as unknown as NativeImportGit
  assert.equal(await loadNativeImportCleanup(bootstrap,custody,source,admit,git),undefined,
    "No retained record keeps the original absence semantics")
  // Two helper binaries built from the same source: identical code, different digests — the
  // measured rebuild condition (the linker writes a fresh ELF build-id).
  const canonical=fileURLToPath(new URL("../../../../backend/server/native/import-cleanup/linux/main.c",import.meta.url))
  const code=await fs.readFile(canonical,"utf8")
  const helpers:Array<{helper:string;digest:string}>=[]
  for(const name of ["helper-old","helper-new"]) {
    const cfile=path.join(root,name+".c"),helper=path.join(root,name)
    await fs.writeFile(cfile,code)
    await exec("/usr/bin/cc",["-std=c11","-O2","-Wall","-Wextra","-Werror","-o",helper,cfile])
    await fs.chmod(helper,0o700)
    helpers.push({helper,digest:hash(await fs.readFile(helper))})
  }
  assert.notEqual(helpers[0]!.digest,helpers[1]!.digest)
  const record=(h:{helper:string;digest:string})=>JSON.stringify({formatVersion:1,profile:"linux-cooperative-v1",
    helper:h.helper,helperDigest:h.digest,recoveryRoot:recovery})
  const retained=async(key:string,raw:string,age:number)=>{
    await bootstrap.retain("import-cleanup-bootstrap",key,raw)
    const file=path.join(bootstrap.root,`import-cleanup-bootstrap-${hash(Buffer.from(key,"utf8"))}.json`)
    const at=new Date(Date.now()-age);await fs.utimes(file,at,at)
  }
  // The legacy fixed-key record (older package) is selected while it is the only valid one.
  await retained("current",record(helpers[0]!),2000)
  assert.ok(await loadNativeImportCleanup(bootstrap,custody,source,admit,git))
  assert.equal(captured[captured.length-1]!.helper,helpers[0]!.helper)
  // A digest-keyed record from the rebuilt package wins as the newest valid record.
  await retained(helpers[1]!.digest,record(helpers[1]!),1000)
  assert.ok(await loadNativeImportCleanup(bootstrap,custody,source,admit,git))
  assert.equal(captured[captured.length-1]!.helper,helpers[1]!.helper)
  // A newer record whose helper no longer verifies is skipped, never repaired or selected.
  await retained("f".repeat(64),JSON.stringify({formatVersion:1,profile:"linux-cooperative-v1",
    helper:helpers[1]!.helper,helperDigest:"0".repeat(64),recoveryRoot:recovery}),0)
  assert.ok(await loadNativeImportCleanup(bootstrap,custody,source,admit,git))
  assert.equal(captured[captured.length-1]!.helper,helpers[1]!.helper,"The newest VALID record is selected")
})
test("crash after capture requires explicit recovery and restores from retained intent across restart",async()=>{
  const f=await fixture(true),t=await transport(f.cleanup)
  const command={operation:"import-cleanup",intentId:f.intentId,mode:"apply"}
  try {
    assert.equal((await t.call(command)).status,403)
    await assert.rejects(()=>fs.stat(f.sourcePath),{code:"ENOENT"})
    assert.equal(await f.cleanup.proof(f.intentId),null)
    assert.equal((await t.call(command)).status,403) // no automatic redispatch
  }finally{await t.listener.close()}
  const reopened=new LinuxNativeCustody(f.originals,[f.source]);await reopened.initialize()
  const resumed=await loadNativeImportCleanup(f.bootstrap,reopened,f.source,f.admission);assert.ok(resumed)
  const next=await transport(resumed)
  try {
    const result=await next.call({...command,mode:"recover"})
    assert.equal(result.status,200);assert.equal((await result.json() as any).result.status,"AFTER")
    assert.deepEqual(await fs.readFile(f.sourcePath),f.after)
    const scope=(await fs.readdir(f.recovery)).find(s=>s!=="lock")!
    assert.deepEqual(await fs.readFile(path.join(f.recovery,scope,f.intentId.replaceAll("-",""),"before")),f.before)
    f.substitute()
    assert.equal((await next.call({...command,mode:"recover"})).status,403)
    assert.deepEqual(await fs.readFile(f.sourcePath),f.after)
  }finally{await next.listener.close()}
})
test("production deadline leaves real helper held; reopening cannot repeat APPLY and explicit recovery follows reaped writer",
  {timeout:60000},async()=>{
  assert.equal(process.platform,"linux");assert.equal(process.arch,"x64")
  const f=await fixture()
  await fs.writeFile(path.join(f.source,"application.bin"),Buffer.from([0,255,13,10,1]))
  const control=path.dirname(f.config.helper)
  const supervisor=path.join(control,"supervisor")
  // Trace the real Node parent and follow execs, rather than replacing run/spawn,
  // changing the helper, or injecting environment into its sanitized execution.
  await fs.writeFile(supervisor+".c",String.raw`
#define _GNU_SOURCE
#include <sys/ptrace.h>
#include <sys/wait.h>
#include <sys/syscall.h>
#include <stdint.h>
#include <signal.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
struct info { uint8_t op,pad[3]; uint32_t arch; uint64_t ip,sp,data[8]; };
static int record(const char *root,const char *name,pid_t pid,int reaped){
  char p[4096];if(snprintf(p,sizeof p,"%s/%s",root,name)>=(int)sizeof p)return -1;
  int fd=open(p,O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC,0600);if(fd<0)return -1;
  int ok=dprintf(fd,"{\"pid\":%ld,\"reaped\":%s,\"signal\":%d}\n",(long)pid,reaped?"true":"false",reaped?9:0)>0;
  if(fsync(fd)){ok=0;}close(fd);return ok?0:-1;
}
int main(int argc,char **argv){
  if(argc<4)return 2;
  const char *root=argv[1],*helper=argv[2];pid_t leader=fork(),held=0;int killed=0,execs=0;
  if(leader<0)return 3;
  if(!leader){if(ptrace(PTRACE_TRACEME,0,0,0))_exit(4);raise(SIGSTOP);
    execv(argv[3],argv+3);_exit(5);}
  int status;if(waitpid(leader,&status,0)!=leader||!WIFSTOPPED(status))return 6;
  long options=PTRACE_O_TRACESYSGOOD|PTRACE_O_TRACEEXEC|PTRACE_O_TRACEFORK|
    PTRACE_O_TRACEVFORK|PTRACE_O_TRACECLONE|PTRACE_O_EXITKILL;
  if(ptrace(PTRACE_SETOPTIONS,leader,0,options)||ptrace(PTRACE_CONT,leader,0,0))return 7;
  char terminate[4096];if(snprintf(terminate,sizeof terminate,"%s/terminate",root)>=(int)sizeof terminate)return 8;
  for(;;){
    if(held&&!killed&&!access(terminate,F_OK)){if(kill(held,SIGKILL))return 9;killed=1;}
    pid_t pid=waitpid(-1,&status,__WALL|WNOHANG);
    if(pid<0)return 10;
    if(!pid){struct timespec t={0,100000};nanosleep(&t,0);continue;}
    if(WIFEXITED(status)||WIFSIGNALED(status)){
      if(pid==held){if(!killed||!WIFSIGNALED(status)||WTERMSIG(status)!=SIGKILL)return 11;
        if(record(root,"closed.json",pid,1))return 12;}
      if(pid==leader)return WIFEXITED(status)?WEXITSTATUS(status):13;
      continue;
    }
    if(!WIFSTOPPED(status))return 14;
    char proc[128],exe[4096];snprintf(proc,sizeof proc,"/proc/%ld/exe",(long)pid);
    ssize_t n=readlink(proc,exe,sizeof exe-1);if(n<0)return 15;exe[n]=0;
    const char *base=strrchr(exe,'/');
    if(!strcmp(helper,"@arm")&&base&&!strcmp(base+1,"ai.opencode")){
      if(ptrace(PTRACE_DETACH,pid,0,0)&&errno!=ESRCH)return 21;
      continue; /* Desktop cannot spawn the service-side cleanup helper. */
    }
    char selected[4096];const char *expected=helper;
    if(!strcmp(helper,"@arm")){
      char arm[4096];if(snprintf(arm,sizeof arm,"%s/arm",root)>=(int)sizeof arm)return 20;
      int fd=open(arm,O_RDONLY|O_CLOEXEC);ssize_t count=fd<0?-1:read(fd,selected,sizeof selected-1);
      if(fd>=0)close(fd);
      if(count>0){selected[count]=0;selected[strcspn(selected,"\r\n")]=0;expected=selected;}
    }
    int is_helper=!strcmp(exe,expected),sig=WSTOPSIG(status);
    if(is_helper&&((unsigned int)status>>16)==PTRACE_EVENT_EXEC){
      char name[64];snprintf(name,sizeof name,"exec-%d.json",++execs);
      if(record(root,name,pid,0))return 19;
    }
    if(is_helper&&sig==(SIGTRAP|0x80)){
      struct info i={0};if(ptrace(PTRACE_GET_SYSCALL_INFO,pid,sizeof i,&i)<0)return 16;
      if(i.op==1&&i.arch==0xc000003e&&i.data[0]==SYS_renameat2){
        errno=0;long word=ptrace(PTRACE_PEEKDATA,pid,(void *)(uintptr_t)i.data[4],0);
        if(!errno&&!memcmp(&word,"before",7)&&!held){
          held=pid;if(record(root,"paused.json",pid,0))return 17;continue;
        }
      }
    }
    int deliver=(sig==SIGSTOP||sig==SIGTRAP||sig==(SIGTRAP|0x80))?0:sig;
    if(ptrace(is_helper?PTRACE_SYSCALL:PTRACE_CONT,pid,0,deliver)&&errno!=ESRCH)return 18;
  }
}
`)
  await exec("/usr/bin/cc",["-std=c11","-O2","-Wall","-Wextra","-Werror",supervisor+".c","-o",supervisor])
  const input=path.join(control,"deadline-input.json")
  await fs.writeFile(input,JSON.stringify({control,source:f.source,sourcePath:f.sourcePath,originals:f.originals,
    intentId:f.intentId,recovery:f.recovery,request:f.prepared.request.toString("base64"),fence:f.prepared.fence.toString("base64"),
    before:f.before.toString("base64"),after:f.after.toString("base64")}),{mode:0o600})
  const script=String.raw`
    import assert from 'node:assert/strict';
    import * as fs from 'node:fs/promises';
    import path from 'node:path';
    import {performance} from 'node:perf_hooks';
    import {LinuxNativeCustody} from ${JSON.stringify(new URL("../src/native-runtime-custody.js",import.meta.url).href)};
    import {loadNativeImportCleanup} from ${JSON.stringify(new URL("../src/native-import-cleanup.js",import.meta.url).href)};
    const x=JSON.parse(await fs.readFile(process.argv[1],'utf8'));
    const custody=new LinuxNativeCustody(x.originals,[x.source]);await custody.initialize();
    const bootstrap=new LinuxNativeCustody(path.join(x.control,'bootstrap'),[x.source]);await bootstrap.initialize();
    const prepared={request:Buffer.from(x.request,'base64'),fence:Buffer.from(x.fence,'base64')};
    const admit=async(id)=>{assert.equal(id,x.intentId);return prepared};
    const first=await loadNativeImportCleanup(bootstrap,custody,x.source,admit);assert.ok(first);
    const started=performance.now();
    await assert.rejects(first.execute(x.intentId,'apply'),/import cleanup outcome unknown/);
    const elapsed=performance.now()-started;assert.ok(elapsed>=8000&&elapsed<20000,String(elapsed));
    const paused=JSON.parse(await fs.readFile(path.join(x.control,'paused.json'),'utf8'));
    assert.equal(paused.reaped,false);process.kill(paused.pid,0);
    assert.deepEqual(await fs.readFile(x.sourcePath),Buffer.from(x.before,'base64'));
    assert.equal(await first.proof(x.intentId),null);
    const requestPath=(await fs.readdir(x.recovery)).filter(s=>s!=='lock').map(s=>
      path.join(x.recovery,s,x.intentId.replaceAll('-',''),'request'));
    assert.equal(requestPath.length,1);const original=await fs.readFile(requestPath[0]);
    const snapshot=async()=>Object.fromEntries(await Promise.all((await fs.readdir(x.originals)).map(async n=>
      [n,(await fs.readFile(path.join(x.originals,n))).toString('base64')])));
    const retained=await snapshot();
    assert.equal(await first.fencePrepared(prepared.fence),'HELD');
    const reopenedCustody=new LinuxNativeCustody(x.originals,[x.source]);await reopenedCustody.initialize();
    const reopened=await loadNativeImportCleanup(bootstrap,reopenedCustody,x.source,admit);assert.ok(reopened);
    assert.equal(await reopened.fencePrepared(prepared.fence),'HELD');
    const execCount=async()=>(await fs.readdir(x.control)).filter(n=>/^exec-\d+\.json$/.test(n)).length;
    const beforeDuplicate=await execCount();assert.equal(beforeDuplicate,4);
    await assert.rejects(reopened.execute(x.intentId,'apply'));
    assert.equal(await execCount(),beforeDuplicate,'Duplicate APPLY must not even spawn another helper');
    assert.equal(await reopened.proof(x.intentId),null);
    assert.deepEqual(await snapshot(),retained);
    assert.deepEqual(await fs.readFile(x.sourcePath),Buffer.from(x.before,'base64'));
    await fs.writeFile(path.join(x.control,'terminate'),'explicit owner termination of owned child\n');
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){
      try{await fs.stat(path.join(x.control,'closed.json'));break}catch{}
      await new Promise(r=>setTimeout(r,10));
    }
    const closed=JSON.parse(await fs.readFile(path.join(x.control,'closed.json'),'utf8'));
    assert.equal(closed.pid,paused.pid);assert.equal(closed.reaped,true);
    assert.equal(await reopened.fencePrepared(prepared.fence),'FENCED');
    assert.equal(await reopened.proof(x.intentId),null);
    assert.deepEqual(await fs.readFile(x.sourcePath),Buffer.from(x.before,'base64'));
    const recovered=await reopened.execute(x.intentId,'recover');assert.equal(recovered.status,'AFTER');
    assert.equal(await execCount(),7,'Original fence/APPLY, two held fences, released fence and recovery fence/CONTINUE only');
    assert.ok(await reopened.proof(x.intentId));
    assert.deepEqual(await fs.readFile(x.sourcePath),Buffer.from(x.after,'base64'));
    assert.deepEqual(await fs.readFile(requestPath[0]),original);
    assert.deepEqual(await fs.readFile(path.join(path.dirname(requestPath[0]),'before')),Buffer.from(x.before,'base64'));
    assert.deepEqual(await fs.readFile(path.join(x.source,'application.bin')),Buffer.from([0,255,13,10,1]));
    await assert.rejects(fs.stat(path.join(x.source,'.git')),{code:'ENOENT'});
    await fs.writeFile(path.join(x.control,'production-deadline-result.json'),JSON.stringify({
      elapsedMillis:Math.round(elapsed),runUnmodified:true,heldAfterDeadline:true,heldAfterReopen:true,
      duplicateApplyRefused:true,duplicateApplyExecs:0,helperExecs:await execCount(),
      ownedWriterReaped:true,explicitOriginalIntentRecovery:true,intentId:x.intentId}));
  `
  const result=await exec(supervisor,[control,f.config.helper,process.execPath,"--input-type=module","-e",script,input],{timeout:45000,maxBuffer:65536})
  assert.equal(result.stderr,"")
  const evidence=JSON.parse(await fs.readFile(path.join(control,"production-deadline-result.json"),"utf8"))
  assert.equal(evidence.intentId,f.intentId);assert.equal(evidence.runUnmodified,true)
  console.log("PRODUCTION_DEADLINE_EVIDENCE",JSON.stringify(evidence))
})
