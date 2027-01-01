// SPDX-License-Identifier: AGPL-3.0-only
// Real protected filesystem journal; native read port is an explicit MOCK. The server-issued
// create port is gone with the interim paired-serve createController path
// (H1-PLANNER-REGISTRATION-001 A4): every record now arrives through observed().
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { NativeSessionCreation } from "../src/native-session-creation.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import {nativeTestRoot} from "./native-test-root.js"

type Observed=Readonly<{id:string;location:Readonly<{directory:string}>;parentID?:string;fork?:unknown;revert?:unknown;
  permissions?:ReadonlyArray<{action:string;resource:string;effect:"allow"|"ask"|"deny"}>}>

async function fixture(){
  const base=nativeTestRoot()
  const area=await fs.mkdtemp(path.join(base,"chat-creation-")),directory=path.join(area,"work")
  await fs.mkdir(directory)
  const root=path.join(area,"creations"),custody=new LinuxNativeCustody(root,[directory])
  const sessions=new Map<string,Observed>()
  const native={observe:async(id:string):Promise<Observed|undefined>=>sessions.get(id)}
  const creation=new NativeSessionCreation(custody,directory,native);await creation.initialize()
  return {creation,custody,directory,root,sessions,native,
    reopen:()=>new NativeSessionCreation(new LinuxNativeCustody(root,[directory]),directory,native)}
}
test("separate observed chats retain distinct records; repeated observation never writes another",async()=>{
  const f=await fixture()
  f.sessions.set("ses_one",{id:"ses_one",location:{directory:f.directory},permissions:[]})
  f.sessions.set("ses_two",{id:"ses_two",location:{directory:f.directory},permissions:[{action:"shell",resource:"*",effect:"deny"}]})
  await f.creation.observed("ses_one")
  await f.creation.observed("ses_one") // idempotent for the exact chat
  await f.creation.observed("ses_two")
  assert.equal((await f.custody.scan("session-creation")).length,2)
  assert.deepEqual(JSON.parse((await f.custody.read("session-creation","ses_one"))!),
    {formatVersion:3,sessionID:"ses_one",directory:f.directory})
  assert.deepEqual(JSON.parse((await f.custody.read("session-creation","ses_two"))!),
    {formatVersion:3,sessionID:"ses_two",directory:f.directory},
    "the chat's own rights are never part of the record (goodwill)")
})
test("observed client-issued creations journal the watched birth read-only",async()=>{
  // H1-PLANNER-REGISTRATION-001: a UI's own create reaches this serve already born, so the
  // journal records it after the fact. Only an exact top-level chat of this directory is
  // adopted — its own rights are deliberately NOT a filter (goodwill, owner decision 3);
  // foreign, moved, derived and transport-failed observations never write.
  const f=await fixture()
  f.sessions.set("ses_governed",{id:"ses_governed",location:{directory:f.directory},
    permissions:[{action:"shell",resource:"*",effect:"deny"}]})
  f.sessions.set("ses_ordinary",{id:"ses_ordinary",location:{directory:f.directory},permissions:[]})
  await f.creation.observed("ses_governed")
  await f.creation.observed("ses_ordinary")
  assert.equal((await f.custody.scan("session-creation")).length,2)
  assert.equal(await f.custody.read("session-creation","ses_ordinary"),
    JSON.stringify({formatVersion:3,sessionID:"ses_ordinary",directory:f.directory}),
    "an ordinary-born chat is adopted exactly like a self-restricted one")
  const refused:[string,Observed][]=[
    ["foreign directory",{id:"ses_foreign",location:{directory:f.directory+"-other"},
      permissions:[{action:"shell",resource:"*",effect:"deny"}]}],
    ["derived chat",{id:"ses_child",location:{directory:f.directory},parentID:"ses_parent",
      permissions:[{action:"shell",resource:"*",effect:"deny"}]}],
    ["forked chat",{id:"ses_fork",location:{directory:f.directory},fork:"ses_parent",
      permissions:[{action:"shell",resource:"*",effect:"deny"}]}]]
  for(const [name,session] of refused){
    f.sessions.set(session.id,session)
    await f.creation.observed(session.id)
    assert.equal(await f.custody.read("session-creation",session.id),undefined,name)
  }
  const unavailable=new NativeSessionCreation(f.custody,f.directory,
    {...f.native,observe:async()=>{throw Error("MOCK transport failure, not not-found")}})
  await unavailable.observed("ses_transport") // observation loss is silent, never authority
  assert.equal(await f.custody.read("session-creation","ses_transport"),undefined)
  await f.creation.observed("invalid") // malformed identity is silently ignored, never journaled
  assert.equal((await f.custody.scan("session-creation")).length,2)
})
test("a closed creator refuses further observation without deleting retained records",async()=>{
  const f=await fixture()
  f.sessions.set("ses_original",{id:"ses_original",location:{directory:f.directory},permissions:[]})
  await f.creation.observed("ses_original")
  await f.creation.close()
  f.sessions.set("ses_after",{id:"ses_after",location:{directory:f.directory},permissions:[]})
  await f.creation.observed("ses_after")
  assert.equal(await f.custody.read("session-creation","ses_after"),undefined)
  assert.equal((await f.custody.scan("session-creation")).length,1)
  await assert.rejects(f.creation.recover())
})
test("startup refuses a retained record whose filename key does not match its chat",async()=>{
  const f=await fixture()
  await f.custody.retain("session-creation","ses_file",
    JSON.stringify({formatVersion:3,sessionID:"ses_other",directory:f.directory}))
  await assert.rejects(f.reopen().initialize())
})
test("legacy formatVersion 1 records reconcile read-only and survive alongside current v3",async()=>{
  const f=await fixture()
  const original=JSON.stringify({formatVersion:1,sessionID:"ses_legacy_one",directory:f.directory})
  await f.custody.retain("session-creation","ses_legacy_one",original)
  f.sessions.set("ses_legacy_one",{id:"ses_legacy_one",location:{directory:f.directory},permissions:[]})
  f.sessions.set("ses_current",{id:"ses_current",location:{directory:f.directory},permissions:[]})
  await f.creation.observed("ses_current")
  const reopened=f.reopen();await reopened.initialize()
  const recovered=await reopened.recover()
  assert.deepEqual(recovered.map(session=>session.id).sort(),["ses_current","ses_legacy_one"])
  assert.equal(await f.custody.read("session-creation","ses_legacy_one"),original,
    "legacy history is never rewritten or migrated")
  await reopened.observed("ses_legacy_one") // exact same chat: retain is a no-op, not a rewrite
  assert.equal(await f.custody.read("session-creation","ses_legacy_one"),original)
})
test("legacy formatVersion 2 records keep their retired governed tail and reconcile read-only",async()=>{
  const f=await fixture()
  const governed=[{action:"shell",resource:"*",effect:"deny" as const},{action:"edit",resource:"*",effect:"deny" as const}]
  const original=JSON.stringify({formatVersion:2,sessionID:"ses_legacy_two",directory:f.directory,permissions:governed})
  await f.custody.retain("session-creation","ses_legacy_two",original)
  f.sessions.set("ses_legacy_two",{id:"ses_legacy_two",location:{directory:f.directory},permissions:governed})
  const reopened=f.reopen();await reopened.initialize()
  const recovered=await reopened.recover()
  assert.deepEqual(recovered.map(session=>session.id),["ses_legacy_two"])
  assert.equal(await f.custody.read("session-creation","ses_legacy_two"),original,
    "the retired pre-start set stays byte-identical history; nothing appends or repairs it")
  for(const malformed of [
    {formatVersion:2,sessionID:"ses_bad_tail",directory:f.directory,permissions:[{action:"shell",resource:"*",effect:"maybe"}]},
    {formatVersion:2,sessionID:"ses_bad_tail",directory:f.directory,permissions:[{action:"shell",effect:"deny"}]},
    {formatVersion:2,sessionID:"ses_bad_tail",directory:f.directory,permissions:"deny"},
    {formatVersion:2,sessionID:"ses_bad_tail",directory:f.directory},
  ])await assert.rejects((async()=>{
    await f.custody.retain("session-creation","ses_bad_tail",JSON.stringify(malformed))
    await f.reopen().initialize()
  })(),"malformed legacy permission history must refuse, never silently skip")
})
test("recover returns only this directory's live chats and never replays a native effect",async()=>{
  const f=await fixture()
  const other=path.join(path.dirname(f.directory),"other-work")
  await f.custody.retain("session-creation","ses_elsewhere",
    JSON.stringify({formatVersion:3,sessionID:"ses_elsewhere",directory:other}))
  await f.custody.retain("session-creation","ses_absent",
    JSON.stringify({formatVersion:3,sessionID:"ses_absent",directory:f.directory}))
  f.sessions.set("ses_live",{id:"ses_live",location:{directory:f.directory},permissions:[]})
  await f.creation.observed("ses_live")
  assert.deepEqual((await f.creation.recover()).map(session=>session.id),["ses_live"])
  assert.equal(await f.custody.read("session-creation","ses_absent"),
    JSON.stringify({formatVersion:3,sessionID:"ses_absent",directory:f.directory}),
    "a retained record with an absent native session stays UNKNOWN, never a new native effect")
})
test("independent observers of the same chat converge on one retained record",async()=>{
  const f=await fixture()
  f.sessions.set("ses_race",{id:"ses_race",location:{directory:f.directory},permissions:[]})
  const other=f.reopen();await other.initialize()
  await Promise.all([f.creation.observed("ses_race"),other.observed("ses_race")])
  const records=await f.custody.scan("session-creation")
  assert.equal(records.length,1)
  assert.equal(records[0]!.raw,JSON.stringify({formatVersion:3,sessionID:"ses_race",directory:f.directory}))
})
