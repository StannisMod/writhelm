// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import * as fs from "node:fs/promises"
import { createHash } from "node:crypto"
import { Controller, type HostBoundary } from "./controller.js"
import { LinuxProtectedFiles } from "./protected.js"
import { requireThat, NATIVE_SERVER_ID, type Session } from "./contracts.js"
import { closedObject, uuidPattern } from "./native-runtime-client.js"
import { contextJSON } from "./native-context-codec.js"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {AutomaticEnrollmentClient} from "./primary-bootstrap.js"
import {NativeRuntimeClient,nativeUnavailable} from "./native-runtime-client.js"
import {NativeImportOwner} from "./native-import-owner.js"
import {httpImport} from "./wire.js"
import {exactJSON} from "./strict-json.js"

export const approvalClientDirectory=(root:string,sessionID:string)=>
  path.join(root,"enrollment","approval-clients",createHash("sha256").update(sessionID).digest("hex"))

/** Native main owns these clients. Neither root nor owner credentials are model/RPC arguments.
 * One controller per exact chat keeps pending answers isolated across project/window switches. */
export class AutomaticApprovalClients {
  private readonly clients=new Map<string,Promise<{controller:Controller;identity:string;storeId:string;projectId:string;controllerId:string}>>()
  private closed=false
  constructor(private readonly root:string,private readonly host:HostBoundary,
    private readonly forbidden:(session:Session)=>Promise<readonly string[]>,private readonly fetcher:typeof fetch=fetch){}
  /** Idle delivery polling is not enrollment. A fresh chat may legitimately have no completed
   * owner-client files yet. Only exact absence is pending; malformed/insecure existing files fail
   * through get(), and a retained delivery intent must always use the required get() path. */
  async ifEnrolled(session:Session,window:number){
    requireThat(!this.closed&&path.isAbsolute(this.root),"UNAVAILABLE")
    await this.host.verify(session,window)
    // Governed planner chats live on the plugin's contributed native serve; the app's own
    // sidecar hosts the ordinary chats. Both are verified against their real serve by the
    // host boundary; the deeper binding checks below refuse anything not admitted.
    requireThat((session.server==="sidecar"||session.server===NATIVE_SERVER_ID)&&
      session.key===`${session.server}\n${session.id}`&&
      /^ses_[A-Za-z0-9_-]{1,240}$/.test(session.id),"FORBIDDEN")
    const directory=approvalClientDirectory(this.root,session.id)
    for(const name of ["binding.json","profile.json"]){
      try{await fs.lstat(path.join(directory,name))}
      catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return undefined;throw error}
    }
    return this.get(session,window)
  }
  async get(session:Session,window:number):Promise<{controller:Controller;storeId:string;projectId:string;controllerId:string}>{
    requireThat(!this.closed && path.isAbsolute(this.root) && /^ses_[A-Za-z0-9_-]{1,240}$/.test(session.id),"UNAVAILABLE")
    await this.host.verify(session,window)
    requireThat((session.server==="sidecar"||session.server===NATIVE_SERVER_ID) &&
      session.key===`${session.server}\n${session.id}`,"FORBIDDEN")
    // Recheck the protected binding/profile on every call, not just first activation.
    const files=await LinuxProtectedFiles.open(approvalClientDirectory(this.root,session.id),await this.forbidden(session))
    let handedOff=false
    try{
      const b=closedObject(await files.readBinding(),["formatVersion","storeId","projectId","sessionId","directory","projectRoot","controllerId"])
      requireThat(b.formatVersion?.value==="1" && [b.storeId,b.projectId,b.controllerId].every(x=>typeof x==="string"&&uuidPattern.test(x)) &&
        b.sessionId===session.id && b.directory===session.directory && b.projectRoot===session.projectRoot,"STALE_VIEW")
      const profile=await files.read()
      requireThat(profile.storeId===b.storeId && profile.projectId===b.projectId && profile.pending?.kind!=="setup","FORBIDDEN")
      const identity=contextJSON({session, binding:b})
      requireThat(!this.closed,"UNAVAILABLE")
      let pending=this.clients.get(session.key)
      if(!pending){
        requireThat(this.clients.size<128,"BUSY")
        const controller=new Controller(this.host,this.fetcher)
        pending=controller.attach(files).then(()=>({controller,identity,storeId:b.storeId as string,projectId:b.projectId as string,controllerId:b.controllerId as string}))
        handedOff=true;this.clients.set(session.key,pending)
        // Failed attachment remains a hold for this incarnation, never another fresh client.
      }
      const selected=await pending
      requireThat(!this.closed && selected.identity===identity,"STALE_VIEW")
      return selected
    }finally{if(!handedOff)await files.close()}
  }
  /** Native-main-only owner actions. Revalidate the window, exact chat and protected
   * owner profile every time; never export either credential to the renderer. */
  async importer(session:Session,window:number){
    const client=await this.get(session,window)
    const forbidden=await this.forbidden(session)
    const files=await LinuxProtectedFiles.open(approvalClientDirectory(this.root,session.id),forbidden)
    try{
      const profile=await files.read()
      const bootstrap=new LinuxNativeCustody(path.join(this.root,"bootstrap"),forbidden)
      await bootstrap.initialize()
      const raw=await bootstrap.read("automatic-bootstrap","current")
      if(raw===undefined)nativeUnavailable()
      const cfg=exactJSON(raw,nativeUnavailable)
      if(cfg.storeId!==client.storeId||typeof cfg.enrollmentProof!=="string")nativeUnavailable()
      const proof=Buffer.from(cfg.enrollmentProof,"base64url")
      const enrollment=new AutomaticEnrollmentClient(cfg.serviceOrigin,proof,cfg.storeId,this.fetcher);proof.fill(0)
      const binding=await enrollment.openSession(session.id)
      if(binding.controllerId!==client.controllerId||binding.projectId!==client.projectId||
        binding.credentialId!==profile.agent.credentialId||binding.token!==profile.agent.token)nativeUnavailable()
      const selected=await enrollment.activateSession(binding)
      const service=new NativeRuntimeClient(cfg.serviceOrigin,selected.serviceProof,cfg.storeId,
        binding.projectId,binding.controllerId,selected.hostId,this.fetcher)
      const custody=new LinuxNativeCustody(path.join(this.root,"import-owner",hashSession(session.id)),forbidden)
      await custody.initialize()
      return new NativeImportOwner({storeId:client.storeId,projectId:client.projectId,
        controllerId:client.controllerId,sessionID:session.id},custody,
        ()=>service.importMode(binding.token),()=>service.importEnrollment(binding.token),
        async(route,body)=>{
          const response=await httpImport(profile.origin,profile.active.token,route,body,this.fetcher)
          if(response.status<200||response.status>=300)nativeUnavailable()
          return response.raw // NativeImportOwner exact-parses and validates the import envelope.
        },
        async(operation,payload)=>{
          const response=await this.fetcher(selected.transportOrigin+"/native/v1",{method:"POST",redirect:"error",
            credentials:"omit",headers:{"Content-Type":"application/json","X-Writhelm-Native-Proof":selected.transportProof},
            body:contextJSON({formatVersion:1,operation,...payload}),signal:AbortSignal.timeout(30000)})
          if(!response.ok||!response.body)nativeUnavailable()
          const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0
          try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length
            if(size>4*1024*1024)nativeUnavailable();parts.push(part.value)}
          }finally{await reader.cancel();reader.releaseLock()}
          const result=closedObject(exactJSON(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts)),nativeUnavailable),
            ["formatVersion","kind","result"])
          if(result.kind!=="native-result")nativeUnavailable()
          return result.result
        },selected.hostId)
    }finally{await files.close()}
  }
  closeWindow(window:number){for(const client of this.clients.values())void client.then(x=>x.controller.closeWindow(window),()=>{})}
  async close(){this.closed=true;await Promise.allSettled([...this.clients.values()].map(async client=>(await client).controller.close()))}
}
const hashSession=(id:string)=>createHash("sha256").update(id).digest("hex")
