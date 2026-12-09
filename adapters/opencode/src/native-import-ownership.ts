// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from "node:crypto"
import {NativeImportCleanup} from "./native-import-cleanup.js"
import {NativeImportGit} from "./native-import-git.js"
import {nativeUnavailable,uuidPattern} from "./native-runtime-client.js"
export type ImportOwnershipPlan={formatVersion:1;importId:string;transferId:string;requests:string[]}
/** Frozen canonical target only. This adapter rotates a shared OS resource token;
 * ownership activation is a separate owner-channel publisher command. No delete. */
export class NativeImportOwnership {
  constructor(private readonly cleanup:NativeImportCleanup,private readonly git:NativeImportGit,
    private readonly admit:(importId:string,transferId:string)=>Promise<ImportOwnershipPlan>){}
  async fence(importId:string,transferId:string){
    return this.git.exclusiveResource(()=>this.fenceLocked(importId,transferId))
  }
  private async fenceLocked(importId:string,transferId:string){
    if(!uuidPattern.test(importId)||!uuidPattern.test(transferId))nativeUnavailable()
    const p=await this.admit(importId,transferId)
    if(p.importId!==importId||p.transferId!==transferId||!Array.isArray(p.requests)||
      p.requests.length<1||p.requests.length>2)nativeUnavailable()
    if(!await this.git.safeToTransfer(importId))return {status:"HELD",evidence:null}
    for(const raw of p.requests){
      if(typeof raw!=="string"||raw.length>32768)nativeUnavailable()
      const bytes=Buffer.from(raw,"base64")
      if(bytes.toString("base64")!==raw)nativeUnavailable()
      const status=await this.cleanup.fencePrepared(bytes)
      if(status==="FENCED")return {status,evidence:createHash("sha256").update(bytes).digest("hex")}
      if(status!=="STALE")return {status,evidence:null}
    }
    return {status:"STALE",evidence:null}
  }
}
