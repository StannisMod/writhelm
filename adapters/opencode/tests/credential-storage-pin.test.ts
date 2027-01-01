// SPDX-License-Identifier: AGPL-3.0-only
import test,{after} from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import {readdirSync} from "node:fs"
import path from "node:path"
import {spawnSync} from "node:child_process"
import {randomBytes,randomUUID} from "node:crypto"
import {NativeCredentialRegistry,type NativeCredentialContext} from "../src/native-credentials.js"
import {NativeRuntimeClient} from "../src/native-runtime-client.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {LinuxWorkRequestCustody} from "../src/connected-tools.js"
import {openProtected,type ProtectedFiles} from "../src/protected.js"
import {credential,verifier} from "../src/helper.js"
import {nativeTestRoot} from "./native-test-root.js"

const base=nativeTestRoot()
assert.ok(base,"explicit protected Linux test root required (WRITHELM_NATIVE_TEST_ROOT)")

/** Exact refusal raised by nativeUnavailable() in native-runtime-client.ts. */
const unavailableMessage="native runtime unavailable or forbidden"
const isNativeRefusal=(e:unknown):boolean=>e instanceof Error&&e.message===unavailableMessage

const staged:string[]=[]
after(async()=>{for(const dir of staged)await fs.rm(dir,{recursive:true,force:true})})

/** Real protected custody plus a real NativeRuntimeClient (no HTTP is made during prepare/secret
 * validation); the service object only supplies the storeId/projectId identity binding. */
async function makeRegistryFixture():Promise<{
  registry:NativeCredentialRegistry
  custody:LinuxNativeCustody
  area:string
  storeId:string
  projectId:string
  principalId:string
  makeRecord:(credentialId:string,tokenSecret:string,tokenStoreId?:string)=>string
}>{
  const area=await fs.mkdtemp(path.join(base,"au03-secret-"))
  staged.push(area)
  const work=path.join(area,"work")
  await fs.mkdir(work,{mode:0o700})
  const custody=new LinuxNativeCustody(path.join(area,"private"),[work])
  await custody.initialize()
  const storeId=randomUUID(),projectId=randomUUID(),principalId=randomUUID()
  const origin="http://127.0.0.1:1"
  const service=new NativeRuntimeClient(origin,Buffer.alloc(32,6).toString("base64url"),
    storeId,projectId,randomUUID(),randomUUID())
  const ctx={app:{version:"2.2.5"},session:{get:async()=>{
    throw new Error("session reads are not part of the secret validation tests")
  }}} as unknown as NativeCredentialContext
  const requests=new LinuxWorkRequestCustody(path.join(area,"requests"),[work])
  const registry=new NativeCredentialRegistry(ctx,custody,service,origin,requests,"a".repeat(64))
  const makeRecord=(credentialId:string,tokenSecret:string,tokenStoreId:string=storeId)=>JSON.stringify({
    formatVersion:1,kind:"native-scoped-key-v1",storeId,projectId,principalId,credentialId,
    token:`wh1.${tokenStoreId}.${credentialId}.${tokenSecret}`})
  return {registry,custody,area,storeId,projectId,principalId,makeRecord}
}

test("AU-03 canonical unpadded 43-char base64url secret record is accepted by NativeCredentialRegistry.prepare with the exact independent verifier digest",async()=>{
  const fixture=await makeRegistryFixture()
  const credentialId=randomUUID(),secret=randomBytes(32).toString("base64url")
  assert.equal(secret.length,43,"32 random bytes encode to exactly 43 unpadded base64url characters")
  // The record is pre-retained in protected custody, so prepare() must validate THIS exact record
  // through secret() instead of generating a fresh secret.
  await fixture.custody.retain("credential",credentialId,fixture.makeRecord(credentialId,secret))
  const prepared=await fixture.registry.prepare(fixture.principalId,credentialId)
  assert.equal(prepared.storeId,fixture.storeId)
  assert.equal(prepared.projectId,fixture.projectId)
  assert.equal(prepared.principalId,fixture.principalId)
  assert.equal(prepared.credentialId,credentialId)
  assert.equal(prepared.verifierDigest,
    verifier(fixture.storeId,fixture.projectId,fixture.principalId,credentialId,Buffer.from(secret,"base64url")),
    "accepted record produces the independent K-CONTENT verifier over the exact retained secret bytes")
  assert.equal(Object.hasOwn(prepared,"token"),false,"the public native credential never exposes the token")
})

test("AU-03 non-canonical base64url pad bits decoding to the same 32 bytes are refused by exact decode/re-encode equality",async()=>{
  const fixture=await makeRegistryFixture()
  const credentialId=randomUUID(),secret=randomBytes(32).toString("base64url")
  // A canonical 43-char encoding of 32 bytes always ends with a symbol whose low 2 bits (pad bits)
  // are zero; flipping them yields a DIFFERENT string decoding to the SAME 32 bytes.
  const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
  const tailIndex=alphabet.indexOf(secret[42]!)
  assert.ok(tailIndex>=0&&tailIndex%4===0&&tailIndex<=60,
    `precondition: canonical base64url tail symbol has zero pad bits (index ${tailIndex})`)
  const altSecret=secret.slice(0,42)+alphabet[tailIndex+1]!
  assert.equal(altSecret.length,43)
  assert.equal(Buffer.from(altSecret,"base64url").toString("hex"),Buffer.from(secret,"base64url").toString("hex"),
    "precondition: the alternate encoding decodes to the SAME 32 bytes")
  assert.notEqual(Buffer.from(altSecret,"base64url").toString("base64url"),altSecret,
    "precondition: the alternate encoding is not the canonical re-encoding of those bytes")
  await fixture.custody.retain("credential",credentialId,fixture.makeRecord(credentialId,altSecret))
  await assert.rejects(fixture.registry.prepare(fixture.principalId,credentialId),isNativeRefusal,
    "an alternate encoding of the same secret bytes must be refused by exact decode/re-encode equality")
})

test("AU-03 base64url padding character appended to the token secret segment is refused",async()=>{
  const fixture=await makeRegistryFixture()
  const credentialId=randomUUID(),secret=randomBytes(32).toString("base64url")
  await fixture.custody.retain("credential",credentialId,fixture.makeRecord(credentialId,secret+"="))
  await assert.rejects(fixture.registry.prepare(fixture.principalId,credentialId),isNativeRefusal,
    "padded base64url must be refused (unpadded 43 characters are the only accepted form)")
})

test("AU-03 whitespace as the 43rd token secret character is refused",async()=>{
  const fixture=await makeRegistryFixture()
  const credentialId=randomUUID(),secret=randomBytes(32).toString("base64url")
  await fixture.custody.retain("credential",credentialId,fixture.makeRecord(credentialId,secret.slice(0,42)+" "))
  await assert.rejects(fixture.registry.prepare(fixture.principalId,credentialId),isNativeRefusal,
    "whitespace inside the token secret segment must be refused")
})

test("AU-03 short 42-character token secret segment is refused",async()=>{
  const fixture=await makeRegistryFixture()
  const credentialId=randomUUID(),secret=randomBytes(32).toString("base64url")
  await fixture.custody.retain("credential",credentialId,fixture.makeRecord(credentialId,secret.slice(0,42)))
  await assert.rejects(fixture.registry.prepare(fixture.principalId,credentialId),isNativeRefusal,
    "a 42-character segment cannot be 32 canonical base64url bytes and must be refused")
})

test("AU-03 token whose storeId segment belongs to a foreign store is refused",async()=>{
  const fixture=await makeRegistryFixture()
  const credentialId=randomUUID(),secret=randomBytes(32).toString("base64url")
  const foreignStore=randomUUID()
  assert.notEqual(foreignStore,fixture.storeId)
  await fixture.custody.retain("credential",credentialId,fixture.makeRecord(credentialId,secret,foreignStore))
  await assert.rejects(fixture.registry.prepare(fixture.principalId,credentialId),isNativeRefusal,
    "a token bound to another store must not validate against this store's credential record")
})

test("SETUP-03 client credential lifecycle stores the agent token and registry credential only in protected 0600/0700 storage outside the project and never reads browser localStorage/sessionStorage",async()=>{
  const area=await fs.mkdtemp(path.join(base,"setup03-storage-"))
  staged.push(area)
  const projectDir=path.join(area,"project"),protectedRoot=path.join(area,"protected"),custodyRoot=path.join(area,"native")
  await fs.mkdir(projectDir,{mode:0o700})
  await fs.writeFile(path.join(projectDir,"README.txt"),"fixture project file\n",{mode:0o600})
  const storeId=randomUUID(),projectId=randomUUID(),agentPrincipalId=randomUUID(),registryPrincipalId=randomUUID()
  const agent=credential(storeId,projectId,agentPrincipalId)
  const accesses:string[]=[]
  const savedDescriptors:Readonly<Record<"localStorage"|"sessionStorage",PropertyDescriptor|undefined>>={
    localStorage:Object.getOwnPropertyDescriptor(globalThis,"localStorage"),
    sessionStorage:Object.getOwnPropertyDescriptor(globalThis,"sessionStorage"),
  }
  const installDetector=(name:"localStorage"|"sessionStorage")=>{
    Object.defineProperty(globalThis,name,{configurable:true,get(){
      accesses.push(name)
      throw new Error("browser storage must never be used as a client credential token store: "+name)
    }})
  }
  const restoreDetector=(name:"localStorage"|"sessionStorage")=>{
    const descriptor=savedDescriptors[name]
    if(descriptor)Object.defineProperty(globalThis,name,descriptor)
    else Reflect.deleteProperty(globalThis,name)
  }
  installDetector("localStorage")
  installDetector("sessionStorage")
  let files:ProtectedFiles|undefined
  let retainedRaw:string|undefined
  let firstVerifierDigest:string|undefined
  try{
    files=await openProtected(protectedRoot,[projectDir],true)
    await files.writeAgent({formatVersion:1,origin:"http://127.0.0.1:45678",storeId,projectId,
      agent:{principalId:agentPrincipalId,credentialId:agent.credentialId,token:agent.token}})
    const stored=await files.readAgent()
    const storedAgent=(stored as {agent:{principalId:string;credentialId:string;token:string}}).agent
    assert.equal(storedAgent.token,agent.token,"protected agent record round-trips the exact token")
    assert.equal(storedAgent.credentialId,agent.credentialId)
    assert.equal(storedAgent.principalId,agentPrincipalId)
    await files.close()
    files=undefined

    const custody=new LinuxNativeCustody(custodyRoot,[projectDir])
    await custody.initialize()
    const origin="http://127.0.0.1:1"
    const service=new NativeRuntimeClient(origin,Buffer.alloc(32,8).toString("base64url"),
      storeId,projectId,randomUUID(),randomUUID())
    const ctx={app:{version:"2.2.5"},session:{get:async()=>{
      throw new Error("session reads are not part of the storage lifecycle test")
    }}} as unknown as NativeCredentialContext
    const requests=new LinuxWorkRequestCustody(path.join(area,"requests"),[projectDir])
    const registry=new NativeCredentialRegistry(ctx,custody,service,origin,requests,"a".repeat(64))
    const registryCredentialId=randomUUID()
    const first=await registry.prepare(registryPrincipalId,registryCredentialId)
    const second=await registry.prepare(registryPrincipalId,registryCredentialId)
    assert.match(first.verifierDigest,/^[0-9a-f]{64}$/)
    assert.equal(second.verifierDigest,first.verifierDigest,
      "second prepare re-reads the retained protected record through the same strict validation")
    assert.equal(Object.hasOwn(first,"token"),false,"the public native credential exposes no token")
    firstVerifierDigest=first.verifierDigest
    retainedRaw=await custody.read("credential",registryCredentialId)
    assert.ok(retainedRaw!==undefined&&retainedRaw.includes(`wh1.${storeId}.${registryCredentialId}.`),
      "the scoped key is retained inside the protected custody namespace 'credential'")
    assert.deepEqual(accesses,[],"the whole client credential lifecycle never reads browser localStorage/sessionStorage")
  }finally{
    restoreDetector("localStorage")
    restoreDetector("sessionStorage")
    if(files!==undefined)await files.close().catch(()=>{})
  }
  assert.ok(retainedRaw!==undefined&&firstVerifierDigest!==undefined)
  const agentSecret=agent.token.split(".")[3]!
  const retainedRecord=JSON.parse(retainedRaw) as {token:string;principalId:string;credentialId:string}
  const registrySecret=retainedRecord.token.split(".")[3]!
  assert.equal(retainedRecord.principalId,registryPrincipalId)
  assert.equal(verifier(storeId,projectId,retainedRecord.principalId,retainedRecord.credentialId,
    Buffer.from(registrySecret,"base64url")),firstVerifierDigest,
    "the retained registry record reproduces the published verifier digest")
  const collectFileContents=async(dir:string):Promise<string[]>=>{
    const contents:string[]=[]
    const walk=async(current:string):Promise<void>=>{
      for(const entry of await fs.readdir(current,{withFileTypes:true})){
        const full=path.join(current,entry.name)
        if(entry.isDirectory())await walk(full)
        else if(entry.isFile())contents.push(await fs.readFile(full,"utf8"))
      }
    }
    await walk(dir)
    return contents
  }
  const contents=await collectFileContents(projectDir)
  assert.ok(contents.length>=1,"project fixture contains at least one file (non-vacuous scan)")
  for(const content of contents){
    assert.ok(!content.includes(agentSecret),"agent token secret must never be written inside the project directory")
    assert.ok(!content.includes(registrySecret),"registry credential secret must never be written inside the project directory")
  }
  const agentFileStat=await fs.stat(path.join(protectedRoot,"agent.json"))
  assert.equal(agentFileStat.mode&0o777,0o600,"protected agent.json is owner-only 0600")
  const protectedRootStat=await fs.stat(protectedRoot)
  assert.equal(protectedRootStat.mode&0o777,0o700,"protected root is owner-only 0700")
  for(const entry of await fs.readdir(custodyRoot)){
    const entryStat=await fs.lstat(path.join(custodyRoot,entry))
    if(entryStat.isFile())assert.equal(entryStat.mode&0o777,0o600,`custody record ${entry} is owner-only 0600`)
  }
})

test("SETUP-06/PB-09 unsupported-platform guard: openProtected under overridden win32/darwin process.platform fails explicitly UNSUPPORTED_PLATFORM with zero filesystem creation",async()=>{
  const targetParent=await fs.mkdtemp(path.join(base,"sp06-target-"))
  staged.push(targetParent)
  const childTmp=await fs.mkdtemp(path.join(base,"sp06-childtmp-"))
  staged.push(childTmp)
  const targetDir=path.join(targetParent,"created-profile")
  const protectedUrl=new URL("../src/protected.js",import.meta.url).href
  const script=`
const fs=await import("node:fs");
const protectedUrl=${JSON.stringify(protectedUrl)};
const targetDir=${JSON.stringify(targetDir)};
const results=[];
for(const platform of ["win32","darwin"]){
  Object.defineProperty(process,"platform",{value:platform,configurable:true});
  const entry={platform,refused:false,code:null,message:null,targetCreated:false};
  try{
    const m=await import(protectedUrl);
    await m.openProtected(targetDir,[],true);
  }catch(e){
    entry.refused=true;
    entry.code=(e&&typeof e.code==="string")?e.code:null;
    entry.message=String((e&&e.message)||e);
  }
  entry.targetCreated=fs.existsSync(targetDir);
  results.push(entry);
}
process.stdout.write(JSON.stringify(results));
`
  const run=spawnSync(process.execPath,["--conditions=browser","--input-type=module","-e",script],
    {encoding:"utf8",timeout:60000,killSignal:"SIGKILL",maxBuffer:32*1024*1024,
      env:{...process.env,TMPDIR:childTmp}})
  assert.equal(run.error,undefined,"child spawn failed: "+String(run.error))
  assert.equal(run.signal,null,"child killed by signal "+String(run.signal)+": "+run.stderr)
  assert.equal(run.status,0,"child exited with "+String(run.status)+"\nstdout:\n"+run.stdout+"\nstderr:\n"+run.stderr)
  const results=JSON.parse(run.stdout) as Array<
    {platform:string;refused:boolean;code:string|null;message:string|null;targetCreated:boolean}>
  assert.equal(results.length,2,"both unsupported platforms are probed in the child")
  assert.deepEqual(results.map(entry=>entry.platform),["win32","darwin"])
  for(const entry of results){
    assert.equal(entry.refused,true,`openProtected must refuse explicitly under ${entry.platform}`)
    assert.equal(entry.code,"UNSUPPORTED_PLATFORM",
      `explicit UNSUPPORTED_PLATFORM fault under ${entry.platform}, got: ${entry.message}`)
    assert.equal(entry.targetCreated,false,`no target directory created under ${entry.platform}`)
  }
  assert.equal(readdirSync(targetParent).length,0,
    "unsupported-OS adapters create zero files/directories (fail closed, no insecure fallback)")
})
