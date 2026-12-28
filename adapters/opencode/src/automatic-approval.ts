// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import * as fs from "node:fs/promises"
import { createHash } from "node:crypto"
import { Controller, type HostBoundary } from "./controller.js"
import { LinuxProtectedFiles } from "./protected.js"
import { requireThat, type Session } from "./contracts.js"
import { closedObject, uuidPattern } from "./native-runtime-client.js"
import { contextJSON } from "./native-context-codec.js"
import {LinuxNativeCustody} from "./native-runtime-custody.js"
import {AutomaticEnrollmentClient} from "./primary-bootstrap.js"
import {NativeRuntimeClient,nativeUnavailable} from "./native-runtime-client.js"
import {NativeImportOwner} from "./native-import-owner.js"
import {registeredControllerLocator} from "./registered-controllers.js"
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
    // Registered planner chats live on the app's own serve (the sidecar); the interim paired
    // native serve entries are gone. Each chat is verified against its real serve by the host
    // boundary; the deeper binding checks below refuse anything not registered.
    requireThat(session.server==="sidecar"&&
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
    requireThat(session.server==="sidecar" &&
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
  /** Native-main-only execution-model context for the exact enrolled chat. Revalidates window,
   * chat binding and protected controller profile; the controller token and service proof never
   * cross to a window/renderer and are never used for model calls. */
  async ownerModelContext(session:Session,window:number){
    const client=await this.get(session,window)
    const forbidden=await this.forbidden(session)
    const files=await LinuxProtectedFiles.open(approvalClientDirectory(this.root,session.id),forbidden)
    try{
      const profile=await files.read()
      const b=closedObject(await files.readBinding(),["formatVersion","storeId","projectId","sessionId","directory","projectRoot","controllerId"])
      requireThat(b.storeId===client.storeId&&b.projectId===client.projectId&&b.controllerId===client.controllerId&&
        b.sessionId===session.id,"STALE_VIEW")
      const origin=(profile as {origin?:unknown}).origin
      requireThat(typeof origin==="string","FORBIDDEN")
      const bootstrap=new LinuxNativeCustody(path.join(this.root,"bootstrap"),forbidden)
      await bootstrap.initialize()
      const rawBootstrap=await bootstrap.read("automatic-bootstrap","current")
      if(rawBootstrap===undefined)nativeUnavailable()
      const cfg=closedObject(exactJSON(rawBootstrap,nativeUnavailable),["formatVersion","storeId","serviceOrigin","nativeOrigin",
        "nativeRegistrationFile","enrollmentProof","clientPolicyFile","schemas"])
      requireThat(cfg.storeId===client.storeId&&typeof cfg.serviceOrigin==="string"&&cfg.serviceOrigin===origin,"FORBIDDEN")

      let deploymentRoot:string,service:NativeRuntimeClient
      const runtimeRaw=await bootstrap.read("automatic-worker-runtime",client.controllerId)
      if(runtimeRaw!==undefined){
        const c=closedObject(exactJSON(runtimeRaw,nativeUnavailable),["formatVersion","storeId","projectId","controllerId","hostId",
          "root","controllerSessionID","sourceRoot","nativeOrigin","serviceOrigin","serviceProof","ownerOrderRoot"])
        if(c.storeId!==client.storeId||c.projectId!==client.projectId||c.controllerId!==client.controllerId||
          c.controllerSessionID!==session.id||c.ownerOrderRoot!==this.root||typeof c.hostId!=="string"||!uuidPattern.test(c.hostId)||
          c.serviceOrigin!==cfg.serviceOrigin||typeof c.serviceProof!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(c.serviceProof))nativeUnavailable()
        const relative=path.relative(this.root,c.root)
        if(!relative||relative.startsWith(".."+path.sep)||relative===".."||path.isAbsolute(relative))nativeUnavailable()
        deploymentRoot=c.root
        service=new NativeRuntimeClient(c.serviceOrigin,c.serviceProof,client.storeId,client.projectId,client.controllerId,c.hostId,this.fetcher)
      }else{
        // Registered satellite planner (H1-PLANNER-REGISTRATION-001 B2): the service retains
        // registered-controller under the shared primary bootstrap, and the controller's unified
        // runtime root is <primaryRoot>/controllers/controller-<controllerId> (controllerRootDir).
        const locator=await registeredControllerLocator(this.root,{storeId:client.storeId,projectId:client.projectId,
          controllerId:client.controllerId,origin:origin as string} as unknown as Parameters<typeof registeredControllerLocator>[1])
        if(locator===undefined)nativeUnavailable()
        deploymentRoot=path.join(this.root,"controllers","controller-"+client.controllerId)
        const relative=path.relative(this.root,deploymentRoot)
        if(!relative||relative.startsWith(".."+path.sep)||relative===".."||path.isAbsolute(relative))nativeUnavailable()
        service=new NativeRuntimeClient(locator.serviceOrigin,locator.serviceProof,client.storeId,client.projectId,client.controllerId,locator.hostId,this.fetcher)
      }

      // Controller-scoped token from the protected native custody of THIS exact chat (never the
      // assignment/agent token: record_dispatch_plan and native dispatch-context require scope
      // Controller bound to this controllerId with TASK_PLAN and TASK_DISPATCH).
      const nativeCustody=new LinuxNativeCustody(path.join(deploymentRoot,"native"),forbidden)
      await nativeCustody.initialize()
      const sessionRaw=await nativeCustody.read("session",session.id)
      if(sessionRaw===undefined)nativeUnavailable()
      const s=closedObject(exactJSON(sessionRaw,nativeUnavailable),["formatVersion","kind","sessionID","hostId","epoch","workRoot",
        "principalId","credentialId","scope","delegationId","assignmentId","executionGeneration","bindingJSON"])
      if(s.kind!=="native-session-v1"||s.sessionID!==session.id||s.scope!=="controller"||s.hostId!==service.hostId||
        s.delegationId!==null||s.assignmentId!==null||s.executionGeneration!==null||s.bindingJSON!==null||
        typeof s.principalId!=="string"||!uuidPattern.test(s.principalId)||typeof s.credentialId!=="string"||!uuidPattern.test(s.credentialId))nativeUnavailable()
      const credRaw=await nativeCustody.read("credential",s.credentialId)
      if(credRaw===undefined)nativeUnavailable()
      const cred=closedObject(exactJSON(credRaw,nativeUnavailable),["formatVersion","kind","storeId","projectId","principalId","credentialId","token"])
      const credId=s.credentialId as string
      if(cred.kind!=="native-scoped-key-v1"||cred.storeId!==client.storeId||cred.projectId!==client.projectId||
        cred.principalId!==s.principalId||cred.credentialId!==credId||typeof cred.token!=="string"||
        !new RegExp(`^wh1\\.${client.storeId}\\.${credId}\\.[A-Za-z0-9_-]{43}$`).test(cred.token))nativeUnavailable()
      const token=cred.token
      const identity=await service.identity(token)
      if(identity.scope!=="controller"||identity.credentialId!==credId||identity.principalId!==s.principalId)nativeUnavailable()
      return Object.freeze({origin,token,deploymentRoot,service,forbidden})
    }finally{await files.close()}
  }
  closeWindow(window:number){for(const client of this.clients.values())void client.then(x=>x.controller.closeWindow(window),()=>{})}
  async close(){this.closed=true;await Promise.allSettled([...this.clients.values()].map(async client=>(await client).controller.close()))}
}
const hashSession=(id:string)=>createHash("sha256").update(id).digest("hex")
