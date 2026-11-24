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
import {listenNativeTransport} from "../src/native-transport.js"

const exec=promisify(execFile)
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex")
const number=(n:number)=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
const wide=(n:bigint)=>{const b=Buffer.alloc(8);b.writeBigUInt64BE(n);return b}
const text=(s:string)=>Buffer.concat([number(Buffer.byteLength(s)),Buffer.from(s)])
const blob=(b:Buffer)=>Buffer.concat([number(b.length),b])

async function fixture(crash=false) {
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT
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
