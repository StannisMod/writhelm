// SPDX-License-Identifier: AGPL-3.0-only
// Explicit MOCK drivers/custody: protocol routing only, not native task execution/qualification.
import test from "node:test"
import assert from "node:assert/strict"
import {contextJSON} from "../src/native-context-codec.js"
import {selectNativeWorkerPreparation} from "../src/native-worker-selection.js"
import type {NativeWorkerPreparer} from "../src/native-worker-preparation.js"

const id=(n:number)=>`00000000-0000-0000-0000-${n.toString(16).padStart(12,"0")}`
test("new preparations use the explicit worker but original/replayed operations never migrate hosts",async()=>{
  const scope={projectId:id(1),controllerId:id(2),controllerSessionID:"ses_origin",legacyHostId:id(3)}
  const records=new Map<string,string>(),calls:Array<{driver:string;method:string;args:unknown[]}>=[]
  const driver=(name:string)=>Object.fromEntries(["run","runController","runPlannedController","restoreController",
    "restorePlannedController","retryEligibilityController"].map(method=>[method,async(...args:unknown[])=>{
      calls.push({driver:name,method,args});return name
    }])) as unknown as NativeWorkerPreparer
  const legacy=driver("legacy"),worker=driver("worker")
  let selected:Readonly<{hostId:string;driver:NativeWorkerPreparer}>|undefined={hostId:id(4),driver:worker},factoryCalls=0
  const selectedDriver=selectNativeWorkerPreparation({read:async(kind:string,key:string)=>records.get(kind+":"+key)} as never,
    scope,legacy,async()=>{factoryCalls++;return selected})
  const signal=new AbortController().signal
  assert.equal(await selectedDriver.runController("exact new selection",id(10),signal),"worker")
  selected=undefined
  assert.equal(await selectedDriver.runController("legacy deployment selection",id(11),signal),"legacy")
  const original=(key:string,host:string)=>contextJSON({formatVersion:1,id:key,controllerSessionID:scope.controllerSessionID,
    selectionJSON:"retained selection",reserveJSON:contextJSON({formatVersion:3,projectId:scope.projectId,
      operation:"reserve_assignment",payload:{intendedExecution:{controllerId:scope.controllerId,nativeHostId:host}}}),
    principalId:id(20),credentialId:id(21),delegationId:id(22),enrollmentKey:id(23),bindKey:id(24)})
  const legacyOriginal=original(id(12),scope.legacyHostId)
  records.set("preparation-driver:"+id(12),legacyOriginal)
  const beforeFactory=factoryCalls
  await selectedDriver.restoreController(id(12),signal)
  assert.equal(calls.at(-1)!.driver,"legacy");assert.equal(factoryCalls,beforeFactory)
  selected={hostId:id(4),driver:worker}
  await selectedDriver.restoreController(id(12),signal)
  assert.equal(calls.at(-1)!.driver,"legacy");assert.equal(factoryCalls,beforeFactory)
  const actual={sessionID:"ses_origin",messageID:"msg_original",id:"call_original",signal} as never
  records.set("preparation-call:"+contextJSON(["ses_origin","msg_original","call_original"]),
    contextJSON({formatVersion:1,preparationId:id(12),selectionJSON:"retained selection"}))
  await selectedDriver.run("unchanged incoming bytes",actual)
  assert.equal(calls.at(-1)!.driver,"legacy")
  assert.equal(calls.at(-1)!.args[0],"unchanged incoming bytes")
  assert.equal(calls.at(-1)!.args[1],actual)
  assert.equal(records.get("preparation-driver:"+id(12)),legacyOriginal)
  records.set("preparation-driver:"+id(13),original(id(13),id(4)))
  await selectedDriver.restorePlannedController(id(13),{planRefJSON:"exact original plan"},signal)
  assert.equal(calls.at(-1)!.driver,"worker")
  const before=calls.length
  selected=undefined
  await assert.rejects(selectedDriver.restoreController(id(13),signal),"Missing worker deployment cannot fall back to primary")
  selected={hostId:id(5),driver:worker}
  await assert.rejects(selectedDriver.retryEligibilityController(id(13),signal),"Another current worker cannot adopt an old effect")
  assert.equal(calls.length,before)
  const beforeForeign=factoryCalls
  await assert.rejects(selectedDriver.run("{}",{sessionID:"ses_foreign",signal} as never))
  assert.equal(factoryCalls,beforeForeign,"Foreign chat refuses before deployment/bootstrap access")
})
