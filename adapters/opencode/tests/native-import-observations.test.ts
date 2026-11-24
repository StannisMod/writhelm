// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import {createHash,randomUUID} from "node:crypto"
import {NativeImportObservations} from "../src/native-import-observations.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {contextJSON} from "../src/native-context-codec.js"
import {createServer} from "node:net"
import {listenNativeTransport} from "../src/native-transport.js"

const scope={projectId:randomUUID(),controllerId:randomUUID(),sessionID:"ses_import_originals"}
const hash=(raw:string)=>createHash("sha256").update(raw).digest("hex")
function original(locatorId:string,contextChanges:Record<string,unknown>={},profile="synthetic-test-only"){
  const payload={context:{storeId:"00000000-0000-0000-0000-000000000001",head:{algorithm:"sha1",hex:"1".repeat(40)},
    projectId:scope.projectId,importId:"00000000-0000-0000-0000-000000000003",
    owner:{controllerId:scope.controllerId,sessionId:scope.sessionID,generation:"0"},rootBinding:"2".repeat(64),basisVersion:"1",
    requestKey:"00000000-0000-0000-0000-000000000005",operation:"import_record_source",fingerprint:"3".repeat(64),...contextChanges},
    observation:{profile,rootIdentity:"4".repeat(64),rootReceipt:"5".repeat(64),sources:[],effects:[],fence:null,git:null}}
  return contextJSON({formatVersion:1,locatorId,digest:hash(contextJSON(payload)),payload})
}
async function fixture(){
  const base=process.env.WRITHELM_NATIVE_TEST_ROOT;assert.ok(base,"explicit protected Linux test root required")
  const root=await fs.mkdtemp(path.join(base,"import-originals-")),source=path.join(root,"source"),privateRoot=path.join(root,"private")
  await fs.mkdir(source)
  const custody=new LinuxNativeCustody(privateRoot,[source]);await custody.initialize()
  return {source,privateRoot,custody,observer:new NativeImportObservations(custody,scope)}
}
test("existing native custody restores exact immutable import originals without signing keys or source reads",async()=>{
  const f=await fixture(),locator=randomUUID(),raw=original(locator)
  await fs.writeFile(path.join(f.source,"instructions.md"),"Synthetic source.")
  assert.equal(await f.observer.proof(locator),null)
  await f.observer.retain(locator,raw);await f.observer.retain(locator,raw)
  await fs.unlink(path.join(f.source,"instructions.md"))
  const reopened=new LinuxNativeCustody(f.privateRoot,[f.source]);await reopened.initialize()
  assert.equal(await new NativeImportObservations(reopened,scope).proof(locator),raw)
  assert.equal((await fs.readdir(f.privateRoot)).length,1)
  await assert.rejects(()=>f.observer.retain(locator,original(locator,{},"different observation")))
  assert.equal(await f.observer.proof(locator),raw)
})
test("project chat locator and digest substitutions cannot acquire custody provenance",async()=>{
  const f=await fixture(),locator=randomUUID()
  for(const changes of [{projectId:randomUUID()},{owner:{controllerId:scope.controllerId,sessionId:"ses_other",generation:"0"}},
    {owner:{controllerId:randomUUID(),sessionId:scope.sessionID,generation:"0"}}])
    await assert.rejects(()=>f.observer.retain(locator,original(locator,changes)))
  await assert.rejects(()=>f.observer.retain(randomUUID(),original(locator)))
  const tampered=original(locator).replace('"digest":"','"digest":"0')
  await assert.rejects(()=>f.observer.retain(locator,tampered))
  assert.equal(await f.observer.proof(locator),null)
  assert.deepEqual(await fs.readdir(f.privateRoot),[])
})
test("cleanup plan originals persist exact token and native source identity without granting physical authority",async()=>{
  const f=await fixture(),intent=randomUUID(),key="intent:"+intent
  const tokenKey="token:"+"a".repeat(64)
  const token=contextJSON({token:randomUUID(),fenceBase64:Buffer.from("synthetic bounded fence").toString("base64")})
  const plan=contextJSON({projectId:scope.projectId,importId:randomUUID(),sourceId:randomUUID(),tokenKey,
    device:"1",inode:"2",requestBase64:Buffer.from("synthetic native bytes, NOT an executable fixture").toString("base64")})
  await f.observer.retainCleanupPlan(tokenKey,token);await f.observer.retainCleanupPlan(key,plan)
  const reopened=new LinuxNativeCustody(f.privateRoot,[f.source]);await reopened.initialize()
  const restored=new NativeImportObservations(reopened,scope)
  assert.equal(await restored.cleanupPlanOriginal(tokenKey),token)
  assert.equal(await restored.cleanupPlanOriginal(key),plan)
  await assert.rejects(()=>restored.retainCleanupPlan(key,plan.replace('"inode":"2"','"inode":"3"')))
  await assert.rejects(()=>restored.retainCleanupPlan("intent:"+randomUUID(),plan.replace(scope.projectId,randomUUID())))
  assert.equal(await restored.cleanupPlanOriginal(key),plan)
  assert.deepEqual(await fs.readdir(f.source),[])
})
test("existing private native transport retains originals but exposes neither public writes nor cleanup",async()=>{
  const f=await fixture(),locator=randomUUID(),raw=original(locator)
  const port=await new Promise<number>((resolve,reject)=>{
    const server=createServer();server.once("error",reject)
    server.listen(0,"127.0.0.1",()=>{
      const address=server.address()
      if(!address||typeof address==="string"){server.close();reject(Error("missing port"));return}
      server.close(error=>error?reject(error):resolve(address.port))
    })
  })
  const origin=`http://127.0.0.1:${port}`,proof=Buffer.alloc(32,7)
  const transport=await listenNativeTransport(origin,proof,{} as never,{} as never,
    undefined,undefined,undefined,undefined,undefined,f.observer)
  const call=(input:unknown,authorized=true)=>fetch(origin+"/native/v1",{method:"POST",
    headers:{"Content-Type":"application/json",...(authorized?{"X-Writhelm-Native-Proof":proof.toString("base64url")}:{})},
    body:JSON.stringify({formatVersion:1,...input as Record<string,unknown>})})
  try{
    assert.equal((await call({operation:"import-observation-retain",locatorId:locator,rawJSON:raw},false)).status,403)
    assert.equal(await f.observer.proof(locator),null)
    assert.equal((await call({operation:"import-observation-retain",locatorId:locator,rawJSON:raw})).status,200)
    const read=await call({operation:"import-observation-proof",locatorId:locator})
    assert.equal(read.status,200);assert.equal((await read.json() as any).result,raw)
    assert.equal((await call({operation:"import-observation-proof",locatorId:locator,path:"/outside"})).status,403)
    assert.equal((await call({operation:"import-cleanup",locatorId:locator})).status,403)
    assert.equal(await f.observer.proof(locator),raw)
  }finally{await transport.close()}
})
