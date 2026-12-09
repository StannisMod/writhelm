// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {nativeRuntimeForSession,nativeRuntimeReference} from "../src/native-runtime.js"

test("native module instances share only exact operational role attachment, never a planner fallback",async()=>{
  const registry=Reflect.get(globalThis,Symbol.for("dev.writhelm.native-runtime-references.v1")) as Map<string,unknown>
  assert.ok(registry instanceof Map)
  const root="/synthetic-host-registry/"+randomUUID(),other=root+"/other",host=randomUUID(),session="ses_scoped_"+randomUUID()
  const runtime={hostId:host,controllerSessionID:"ses_distinct_planner",
    registry:{bound:(id:string)=>id===session}} // explicit classification double, no authority methods
  const separate=await import(new URL("../src/native-runtime.js?separate-native-location",import.meta.url).href)
  try{
    registry.set(root,runtime)
    assert.equal(nativeRuntimeForSession(session)?.runtime,runtime)
    assert.equal(separate.nativeRuntimeForSession(session)?.runtime,runtime,
      "Worker location must find the original operational adapter, not enroll another planner")
    assert.equal(nativeRuntimeReference(root,host),runtime)
    assert.equal(separate.nativeRuntimeReference(root,"foreign-host"),undefined)
    assert.equal(separate.nativeRuntimeForSession("ses_other_chat"),undefined)
    registry.set(other,runtime)
    assert.throws(()=>separate.nativeRuntimeForSession(session),"Conflicting attachment must hold")
  }finally{registry.delete(root);registry.delete(other)}
  assert.equal(separate.nativeRuntimeForSession(session),undefined,"Closed references cannot survive as ready/authority state")
})
