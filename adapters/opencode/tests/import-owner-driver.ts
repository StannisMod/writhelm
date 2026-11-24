// SPDX-License-Identifier: AGPL-3.0-only
// Model-free synthetic fixture driver. Owner key exists only in its private test
// input, never in the production server plugin or a model tool.
import * as fs from "node:fs/promises"
import path from "node:path"
import {NativeImportOwner} from "../src/native-import-owner.js"
import {NativeRuntimeClient} from "../src/native-runtime-client.js"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
const c=JSON.parse(await fs.readFile(process.argv[2]!,"utf8"))
const client=new NativeRuntimeClient(c.serviceOrigin,c.serviceProof,c.storeId,c.projectId,c.controllerId,c.hostId)
const custody=new LinuxNativeCustody(path.join(c.root,"owner-intents"),[c.source]);await custody.initialize()
const owner=new NativeImportOwner({storeId:c.storeId,projectId:c.projectId,controllerId:c.controllerId,sessionID:c.sessionId},
  custody,()=>client.importMode(c.token),()=>client.importEnrollment(c.token),async(route,raw)=>{
    const r=await fetch(c.serviceOrigin+"/api/v1/"+route,{method:"POST",redirect:"error",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+c.ownerToken},body:raw,
      signal:AbortSignal.timeout(10000)})
    if(!r.ok)throw Error("Synthetic owner service call held")
    return r.text()
  })
const offered=await owner.onboard()
const declined=await owner.decline(offered.warningDigest,offered.mode.version!)
if(declined.mode.role!=="planner"||declined.mode.phase!=="AWAITING_CONSENT")throw Error("Decline is not a completed import")
const view=await owner.view()
const started=await owner.start(view.startIntentId,view.warningDigest,true)
if(started.mode.role!=="importer"||started.mode.phase!=="RECONSTRUCTING")throw Error("Owner start not settled")
console.log(JSON.stringify({role:started.mode.role,phase:started.mode.phase,importId:started.mode.importId}))
