// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import path from "node:path"
import { ReviewDraftStore, validateDraft, type DraftScope } from "../src/review-drafts.js"
import { Schema } from "effect"
import { Inputs, DraftInputs, MAX_REVIEW_COMMENTS } from "../src/contracts.js"
import { randomUUID } from "node:crypto"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import {nativeTestRoot} from "./native-test-root.js"
const hash=(raw:string)=>createHash("sha256").update(raw).digest("hex")
const scope:DraftScope={storeId:"store",projectId:"project",controllerId:"controller",sessionID:"ses_draft",
  requestId:"request",requestDigest:"a".repeat(64),packetDigest:"b".repeat(64)}
const items=new Set(["point-a","point-b"])
const content={comments:[{itemId:"point-a",text:"Уточнить этот пункт.\r\nБез изменения смысла."}],reason:""}
function memory(){
  const rows=new Map<string,string>(),key=(kind:string,k:string)=>kind+":"+k
  return {rows,read:async(kind:string,k:string)=>rows.get(key(kind,k)),
    retain:async(kind:string,k:string,raw:string)=>{assert.equal(rows.has(key(kind,k)),false);rows.set(key(kind,k),raw);return true},
    replace:async(kind:string,k:string,expected:string,raw:string)=>{
      assert.equal(hash(rows.get(key(kind,k))!),expected);rows.set(key(kind,k),raw);return true
    }}
}
test("draft exact scope survives reopen; every request/chat/version discriminator isolates content",async()=>{
  const custody=memory(),store=new ReviewDraftStore(custody)
  const saved=await store.save(scope,"",content,items)
  assert.deepEqual(await new ReviewDraftStore(custody).load(scope,items),{digest:saved.digest,...content})
  for(const key of Object.keys(scope) as (keyof DraftScope)[]){
    const other={...scope,[key]:scope[key]+"changed"}
    assert.deepEqual(await store.load(other,items),{digest:"",comments:[],reason:""},key)
  }
})
test("concurrent differing drafts refuse, identical original replay reconciles lost acknowledgement",async()=>{
  const custody=memory(),a=new ReviewDraftStore(custody),b=new ReviewDraftStore(custody)
  const first=await a.save(scope,"",content,items)
  assert.deepEqual(await b.save(scope,"",content,items),first)
  await assert.rejects(b.save(scope,"",{comments:[],reason:"Another edit"},items))
  assert.equal((await a.load(scope,items)).digest,first.digest)
  const next={comments:[],reason:"Explicit replacement after a fresh read."}
  await b.save(scope,first.digest,next,items)
  assert.equal((await a.load(scope,items)).reason,next.reason)
})
test("unknown/duplicate anchors, invalid UTF-8 and excess bytes refuse without a write",async()=>{
  const custody=memory(),store=new ReviewDraftStore(custody)
  for(const value of [
    {comments:[{itemId:"other",text:"wrong"}],reason:""},
    {comments:[content.comments[0],content.comments[0]],reason:""},
    {comments:[],reason:"\ud800"},
    {comments:[],reason:"я".repeat(2049)}
  ])await assert.rejects(store.save(scope,"",value,items))
  assert.equal(custody.rows.size,0)
  const saved=await store.save(scope,"",content,items)
  await assert.rejects(store.load(scope,new Set(["point-b"])),"no remap after point-set change")
  assert.equal((await store.load(scope,items)).digest,saved.digest)
})
test("actual protected files reopen exact multiline draft without a canonical command or source cache",async()=>{
  const base=nativeTestRoot()
  const root=await fs.mkdtemp(path.join(base,"review-drafts-")),work=path.join(root,"work")
  await fs.mkdir(work)
  const files=new LinuxNativeCustody(path.join(root,"private"),[work]);await files.initialize()
  const saved=await new ReviewDraftStore(files).save(scope,"",content,items)
  const reopened=new LinuxNativeCustody(path.join(root,"private"),[work]);await reopened.initialize()
  assert.deepEqual(await new ReviewDraftStore(reopened).load(scope,items),{digest:saved.digest,...content})
  const entries=await reopened.scan("review-draft");assert.equal(entries.length,1)
  const record=JSON.parse(entries[0].raw)
  assert.deepEqual(Object.keys(record).sort(),["comments","formatVersion","reason","scope"])
})
test("review comment limit is 128 (not 16): 17 and 128 pass store, validateDraft and IPC schemas; 129 refuse without writing", async () => {
  assert.equal(MAX_REVIEW_COMMENTS, 128)
  const allIds = Array.from({ length: 129 }, (_, i) => ({ id: "point-" + i, uuid: randomUUID() }))
  const itemSet = new Set(allIds.map(x => x.id))
  const store = new ReviewDraftStore(memory())
  let expectedDigest = ""
  for (const n of [17, 128]) {
    const draft = { comments: allIds.slice(0, n).map(x => ({ itemId: x.id, text: "Замечание " + x.id })), reason: "" }
    assert.doesNotThrow(() => validateDraft(draft, itemSet))
    const saved = await store.save(scope, expectedDigest, draft, itemSet)
    expectedDigest = saved.digest
    assert.equal((await store.load(scope, itemSet)).comments.length, n)
    assert.ok(saved.digest)
  }
  const before = await store.load(scope, itemSet)
  const tooMany = { comments: allIds.slice(0, 129).map(x => ({ itemId: x.id, text: "x" })), reason: "" }
  assert.throws(() => validateDraft(tooMany, itemSet))
  await assert.rejects(store.save(scope, expectedDigest, tooMany, itemSet))
  assert.deepEqual(await store.load(scope, itemSet), before, "129-comment draft is never persisted over a valid one")

  const session = { key: "sidecar\ns", id: "s", server: "sidecar", directory: "/d", projectRoot: "/d" }
  const answerBase = { session, handle: randomUUID(), choice: "changes-required" as const }
  for (const n of [17, 128]) {
    const input = { ...answerBase, comments: allIds.slice(0, n).map(x => ({ itemId: x.uuid, text: "а".repeat(2000) })) }
    const encoded = Schema.decodeUnknownSync(Inputs.answer)(input)
    assert.equal(encoded.comments.length, n)
    assert.ok(Buffer.byteLength(JSON.stringify(input)) <= 1024 * 1024, "128 max-byte comments fit the answer byte budget")
    const draftInput = Schema.decodeUnknownSync(DraftInputs.save)({
      session, requestId: randomUUID(), requestDigest: "a".repeat(64), packetDigest: "b".repeat(64),
      expectedDigest: "", reason: "", comments: input.comments })
    assert.equal(draftInput.comments.length, n)
  }
  assert.throws(() => Schema.decodeUnknownSync(Inputs.answer)({ ...answerBase, comments: tooMany.comments.map((c, i) => ({ itemId: allIds[i]!.uuid, text: c.text })) }))
  assert.throws(() => Schema.decodeUnknownSync(DraftInputs.save)({
    session, requestId: randomUUID(), requestDigest: "a".repeat(64), packetDigest: "b".repeat(64),
    expectedDigest: "", reason: "", comments: allIds.slice(0, 129).map(x => ({ itemId: x.uuid, text: "x" })) }))
})
