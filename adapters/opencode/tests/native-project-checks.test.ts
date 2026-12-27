// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import { NativeProjectChecks, decodeProjectCheckProfile, bindProjectCheckTemplate, type ProjectCheckProfile } from "../src/native-project-checks.js"

const profile:ProjectCheckProfile={formatVersion:1,platform:"linux",nativeProjectId:"explicit-test-project",sourceRoot:"/fixture/source",worktreeParent:"/fixture/areas",
  envExecutable:{path:"/fixture/env",sha256:"a".repeat(64)},checks:[{id:"test",executable:{path:"/fixture/node",sha256:"b".repeat(64)},
    args:["--test"],environment:{},timeoutMillis:1000,outputBytes:1024}]}
test("protected project-check profile is closed and never accepts task-supplied shell policy",()=>{
  assert.deepEqual(decodeProjectCheckProfile(JSON.stringify(profile)),profile)
  assert.throws(()=>decodeProjectCheckProfile(JSON.stringify({...profile,allowArbitraryShell:true})))
  assert.throws(()=>decodeProjectCheckProfile(JSON.stringify({...profile,checks:[{...profile.checks[0],shell:"untrusted"}]})))
  assert.throws(()=>decodeProjectCheckProfile(JSON.stringify(profile).replace('{','{"formatVersion":1,')))
  assert.throws(()=>decodeProjectCheckProfile(JSON.stringify(profile).replace('"environment":{}','"environment":{"A":"x","\\u0041":"x"}')))
})
test("enrollment template binds the actual native project without accepting a model-selected identity",()=>{
  const {nativeProjectId,...template}=profile
  assert.deepEqual(bindProjectCheckTemplate(JSON.stringify(template),nativeProjectId),profile)
  assert.throws(()=>bindProjectCheckTemplate(JSON.stringify(profile),"other-project"))
  assert.throws(()=>bindProjectCheckTemplate(JSON.stringify(template).replace('{','{"formatVersion":1,'),nativeProjectId))
})
test("capability policy v2 is explicit; legacy v1 pins and unknown capability names are never relaxed",()=>{
  const compatible={...profile,formatVersion:2,envExecutable:{...profile.envExecutable,compatibility:"linux-env-v1"},
    checks:profile.checks.map(check=>({...check,executable:{...check.executable,compatibility:"linux-node-test-v1"}}))}
  assert.deepEqual(decodeProjectCheckProfile(JSON.stringify(compatible)),compatible)
  assert.throws(()=>decodeProjectCheckProfile(JSON.stringify({...compatible,formatVersion:1})))
  assert.throws(()=>decodeProjectCheckProfile(JSON.stringify({...compatible,envExecutable:{...compatible.envExecutable,compatibility:"arbitrary-command"}})))
})
test("unknown selectors and credential-bearing environment refuse before native execution or custody",async()=>{
  let authorizations=0
  const create=(p:ProjectCheckProfile)=>new NativeProjectChecks({} as never,{} as never,{} as never,p,async()=>{authorizations++;return true})
  const request={runId:"10000000-0000-4000-8000-000000000001",candidate:{commit:{algorithm:"sha1" as const,hex:"1".repeat(40)},tree:{algorithm:"sha1" as const,hex:"2".repeat(40)}},
    checkId:"test",command:["project-check-v1","not-approved"],safeRepeat:false,previousRunId:null}
  const base={repositoryId:request.runId,...request.candidate,dirtyContentDigest:null,retainedLocatorId:request.runId}
  assert.equal((await create(profile).run(request,base,new AbortController().signal)).outcome,"unavailable")
  assert.equal((await create(profile).run({...request,command:["project-check-v1","test","arbitrary-argv"]},base,new AbortController().signal)).outcome,"unavailable")
  await assert.rejects(async()=>create({...profile,checks:[{...profile.checks[0]!,environment:{OPENAI_API_KEY:"must-not-reach-execution"}}]})
    .run({...request,command:["project-check-v1","test"]},base,new AbortController().signal))
  assert.equal(authorizations,0)
})
test("profile decoder refuses secret/LD_* keys and unsafe PATH segments, and runner refuses them before authority",async()=>{
  for(const environment of [
    {LD_PRELOAD:"/tmp/libevil.so"},{LD_LIBRARY_PATH:"/tmp/lib"},{MY_SECRET:"x"},{AUTH_TOKEN:"x"},{SERVICE_PASSWORD:"x"},
    {PATH:"relative/bin"},{PATH:"/usr/bin::/bin"},{PATH:"/usr/bin/\0bad"},{PATH:"/usr/bin\n/bin"},{PATH:""},
  ] as Array<Record<string,string>>)assert.throws(()=>decodeProjectCheckProfile(JSON.stringify({...profile,checks:[{...profile.checks[0]!,environment}]})))
  const withPath={...profile,checks:[{...profile.checks[0]!,environment:{PATH:"/opt/toolchain/bin:/usr/bin:/bin"}}]}
  assert.deepEqual(decodeProjectCheckProfile(JSON.stringify(withPath)),withPath)

  let authorizations=0
  const runId="10000000-0000-4000-8000-000000000001"
  const request={runId,candidate:{commit:{algorithm:"sha1" as const,hex:"1".repeat(40)},tree:{algorithm:"sha1" as const,hex:"2".repeat(40)}},
    checkId:"test",command:["project-check-v1","test"],safeRepeat:false,previousRunId:null}
  const base={repositoryId:runId,...request.candidate,dirtyContentDigest:null,retainedLocatorId:runId}
  for(const environment of [
    {LD_PRELOAD:"/tmp/libevil.so"},{LD_LIBRARY_PATH:"/tmp/lib"},{MY_SECRET:"x"},{AUTH_TOKEN:"x"},{SERVICE_PASSWORD:"x"},
  ] as Array<Record<string,string>>){
    const p:ProjectCheckProfile={...profile,checks:[{...profile.checks[0]!,environment}]}
    assert.throws(()=>new NativeProjectChecks({} as never,{} as never,{} as never,p,async()=>{authorizations++;return true}))
    void request;void base
  }
  assert.equal(authorizations,0)
})
test("protected profile refuses out-of-runner bounds at preparation rather than losing a later execution outcome",()=>{
  for(const timeoutMillis of [0,120001,300000,1.5]){
    assert.throws(()=>decodeProjectCheckProfile(JSON.stringify({...profile,checks:[{...profile.checks[0]!,timeoutMillis}]})))
  }
  for(const outputBytes of [0,524289,1.5]){
    assert.throws(()=>decodeProjectCheckProfile(JSON.stringify({...profile,checks:[{...profile.checks[0]!,outputBytes}]})))
  }
  assert.equal(decodeProjectCheckProfile(JSON.stringify({...profile,checks:[{...profile.checks[0]!,timeoutMillis:120000}]}))
    .checks[0]!.timeoutMillis,120000)
})
