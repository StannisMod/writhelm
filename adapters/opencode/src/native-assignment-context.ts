// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from "node:crypto"
import type {Plugin} from "@opencode/plugin"
import type {NativeCredentialRegistry} from "./native-credentials.js"
import {contextJSON} from "./native-context-codec.js"
import {closedObject,nativeUnavailable} from "./native-runtime-client.js"
import {exactJSON} from "./strict-json.js"

type Instructions=Pick<Plugin.Context["session"],"instructions">
type Registry=Pick<NativeCredentialRegistry,"inspect"|"assignmentContext">
/** Deliver only the service's full fixed packet to its actual assigned native receiver. No model
 * wake, tool/permission change, start intent, ACTIVE transition or execution qualification here. */
export async function deliverNativeAssignmentContext(native:Instructions,registry:Registry,sessionID:string,signal:AbortSignal){
  const parse=(raw:string)=>exactJSON(raw,nativeUnavailable)
  if(signal.aborted)nativeUnavailable()
  const binding=await registry.inspect(sessionID)
  if(binding?.scope!=="assignment")nativeUnavailable()
  const original=await registry.assignmentContext(sessionID,signal)
  const entries=parse(original.packet)
  if(!Array.isArray(entries)||!entries.length||entries.length>256||
    Buffer.byteLength(original.packet)>2*1024*1024)nativeUnavailable()
  const keys=new Set<string>()
  for(const value of entries){
    const entry=closedObject(value,["key","value"])
    if(typeof entry.key!=="string"||!/^writhelm-[a-z0-9-]+$/.test(entry.key)||keys.has(entry.key)||
      typeof entry.value!=="string"||Buffer.byteLength(entry.value)>256*1024)nativeUnavailable()
    keys.add(entry.key)
  }
  const current=async()=>{
    if(signal.aborted||contextJSON(await registry.inspect(sessionID))!==contextJSON(binding))nativeUnavailable()
    const frame=await registry.assignmentContext(sessionID,signal)
    if(signal.aborted||frame.assignmentId!==original.assignmentId||frame.executionGeneration!==original.executionGeneration||
      frame.bindingJSON!==original.bindingJSON||frame.profileRecordJSON!==original.profileRecordJSON||
      frame.packet!==original.packet)nativeUnavailable()
  }
  const installed=await native.instructions.entry.list({sessionID})
  // Never silently replace an incompatible fixed context or erase unrelated native instructions.
  if(installed.filter(entry=>entry.key.startsWith("writhelm-"))
    .some(entry=>!entries.some(expected=>expected.key===entry.key&&expected.value===entry.value)))nativeUnavailable()
  for(const entry of entries){
    if(installed.some(old=>old.key===entry.key&&old.value===entry.value))continue
    await current()
    await native.instructions.entry.put({sessionID,key:entry.key,value:entry.value})
  }
  await current()
  const actual=(await native.instructions.entry.list({sessionID})).filter(entry=>entry.key.startsWith("writhelm-"))
  if(actual.length!==entries.length||actual.some(entry=>!entries.some(expected=>expected.key===entry.key&&expected.value===entry.value)))nativeUnavailable()
  await current()
  return Object.freeze({assignmentId:original.assignmentId,executionGeneration:original.executionGeneration,
    packetDigest:createHash("sha256").update(original.packet).digest("hex"),entries:entries.length,executionGranted:false})
}
