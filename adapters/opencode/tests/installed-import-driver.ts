// SPDX-License-Identifier: AGPL-3.0-only
// Model-free native control driver for the JVM installed-package journey.
// Uses production custody, protected bootstrap loader, transport and H1 client.
import * as fs from "node:fs/promises"
import path from "node:path"
import {LinuxNativeCustody} from "../src/native-runtime-custody.js"
import {NativeImportObservations} from "../src/native-import-observations.js"
import {loadNativeImportCleanup,loadImportCustody} from "../src/native-import-cleanup.js"
import {NativeRuntimeClient} from "../src/native-runtime-client.js"
import {listenNativeTransport} from "../src/native-transport.js"
import {NativeImportGit} from "../src/native-import-git.js"
import {NativeImportOwnership} from "../src/native-import-ownership.js"

const c=JSON.parse(await fs.readFile(process.argv[2]!,"utf8"))
const custody=new LinuxNativeCustody(path.join(c.root,"native"),[c.source]);await custody.initialize()
const bootstrap=new LinuxNativeCustody(path.join(c.root,"bootstrap"),[c.source]);await bootstrap.initialize()
const importCustody=await loadImportCustody(bootstrap,custody,c.source)
if(c.gitCut){
  const retain=importCustody.retain.bind(importCustody)
  importCustody.retain=async(kind,key,raw)=>{
    const result=await retain(kind,key,raw)
    if(kind==="import-git-dispatch"){
      try{
        await fs.writeFile(path.join(c.root,"git-crash-once"),"original dispatch retained\n",{mode:0o600,flag:"wx"})
      }catch(error){if((error as NodeJS.ErrnoException).code==="EEXIST")return result;throw error}
      process.exit(86) // Actual coordinator loss, not a fabricated closed/receipt.
    }
    return result
  }
}
const client=new NativeRuntimeClient(c.serviceOrigin,c.serviceProof,c.storeId,c.projectId,c.controllerId,c.hostId)
const git=new NativeImportGit(c.source,c.projectId,importCustody,path.join(path.dirname(importCustody.root),"import-git"),
  id=>client.importGitPlan(c.token,id,AbortSignal.timeout(7000)))
const cleanup=await loadNativeImportCleanup(bootstrap,importCustody,c.source,
  intent=>client.importCleanupPlan(c.token,intent,AbortSignal.timeout(7000)),git)
if(!cleanup)throw Error("Installer did not provision cleanup bootstrap")
const observations=new NativeImportObservations(importCustody,{projectId:c.projectId,controllerId:c.controllerId,sessionID:c.sessionId})
const ownership=new NativeImportOwnership(cleanup,git,
  (importId,transferId)=>client.importOwnershipPlan(c.token,importId,transferId,AbortSignal.timeout(7000)))
const transport=await listenNativeTransport(c.transportOrigin,Buffer.from(c.transportProof,"base64url"),
  {} as never,{} as never,undefined,undefined,undefined,undefined,undefined,observations,cleanup,git,ownership)
process.stdout.write("READY\n")
process.on("SIGTERM",()=>{void transport.close().then(()=>process.exit(0))})
