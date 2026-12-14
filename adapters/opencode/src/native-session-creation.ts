// SPDX-License-Identifier: AGPL-3.0-only
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { closedObject, nativeUnavailable } from "./native-runtime-client.js"
import { exactJSON } from "./strict-json.js"
import path from "node:path"

type Session=Readonly<{id:string;location:Readonly<{directory:string}>;parentID?:string|null;fork?:unknown;revert?:unknown;
  permissions?:ReadonlyArray<PermissionRule>}>
type PermissionRule=Readonly<{action:string;resource:string;effect:"allow"|"ask"|"deny"}>
type NativeCreation=Readonly<{observe:(sessionID:string)=>Promise<Session|undefined>;create:(sessionID:string,permissions:ReadonlyArray<PermissionRule>)=>Promise<Session>}>
export const userSessionID=(value:unknown):value is string=>typeof value==="string"&&/^ses_[A-Za-z0-9_-]{1,128}$/.test(value)

/** One immutable original creation per future chat, never a shared project/UI pending pointer.
 * A retained request with an absent native session is UNKNOWN, not permission to create again.
 * This journal records native effects only; current controller authority is checked separately.
 * Session permission invariant: the governed permission set is defined BEFORE start and passed
 * at create; it is never appended or repaired after the session exists. Legacy formatVersion 1
 * records (created without an explicit set) reconcile read-only and fail governed verification. */
export class NativeSessionCreation {
  private readonly pending=new Map<string,Promise<Session>>()
  private closed=false
  constructor(private readonly custody:LinuxNativeCustody,private readonly directory:string,private readonly native:NativeCreation,
    private readonly permissions:ReadonlyArray<PermissionRule>){}
  async initialize(){
    await this.custody.initialize()
    for(const entry of await this.custody.scan("session-creation"))await this.record(entry.raw)
  }
  private async record(raw:string){
    const value=exactJSON(raw,nativeUnavailable)
    if(!value||typeof value!=="object"||Array.isArray(value))nativeUnavailable()
    const version=(value as {formatVersion?:unknown}).formatVersion
    if(typeof version!=="object"||version===null||typeof (version as {value?:unknown}).value!=="string")nativeUnavailable()
    if((version as {value:string}).value==="1"){
      // Legacy pre-invariant creations carry no explicit set; they reconcile read-only and their
      // sessions fail governed verification (held), never silently gaining a post-start policy.
      const record=closedObject(value,["formatVersion","sessionID","directory"])
      if(!userSessionID(record.sessionID)||typeof record.directory!=="string"||
        !path.isAbsolute(record.directory)||await this.custody.read("session-creation",record.sessionID)!==raw)nativeUnavailable()
      return {sessionID:record.sessionID,directory:record.directory}
    }
    const record=closedObject(value,["formatVersion","sessionID","directory","permissions"])
    if((version as {value:string}).value!=="2"||!userSessionID(record.sessionID)||typeof record.directory!=="string"||
      !path.isAbsolute(record.directory)||!Array.isArray(record.permissions)||
      JSON.stringify(record.permissions)!==JSON.stringify(this.permissions)||
      await this.custody.read("session-creation",record.sessionID)!==raw)nativeUnavailable()
    return {sessionID:record.sessionID,directory:record.directory}
  }
  create(sessionID:string):Promise<Session>{
    if(this.closed)return Promise.reject(Error("Native session creation is closed"))
    if(!userSessionID(sessionID))return Promise.reject(Error("Invalid native user session identity"))
    const existing=this.pending.get(sessionID);if(existing)return existing
    if(this.pending.size>=32)return Promise.reject(Error("Native session creation capacity held"))
    const request=this.reconcile(sessionID)
    this.pending.set(sessionID,request)
    void request.then(()=>this.pending.delete(sessionID),()=>this.pending.delete(sessionID))
    return request
  }
  async close(){this.closed=true;await Promise.allSettled(this.pending.values())}
  /** Observed client-issued creation (H1-PLANNER-REGISTRATION-001): a UI's own create went to
   * this serve, so the native effect is watched here rather than journaled ahead of time by the
   * server. The record is written read-only after the fact and only for a chat this serve can
   * still see was BORN governed — exact id, this directory, no parent/fork/revert, and the
   * journal-verified pre-start permission set already part of the session. A foreign, moved,
   * derived or ungoverned chat is never adopted into the journal; failure stays silent because
   * observation is not authority — actual admission still runs its own custody checks. */
  async observed(sessionID:string):Promise<void>{
    if(this.closed||!userSessionID(sessionID))return
    try{
      const actual=await this.native.observe(sessionID)
      if(actual===undefined||actual.id!==sessionID||actual.location.directory!==this.directory||
        actual.parentID||actual.fork||actual.revert)return
      if(JSON.stringify(actual.permissions?.slice(-this.permissions.length))!==JSON.stringify(this.permissions))return
      const original=JSON.stringify({formatVersion:2,sessionID,directory:this.directory,permissions:this.permissions})
      await this.custody.retain("session-creation",sessionID,original)
    }catch{/* observational loss never grants or revokes admission */}
  }
  /** Reconcile retained chats after normal startup. Never replay create or wake a model. Missing
   * outcomes remain recorded; another view cannot claim them merely by opening the same folder. */
  async recover():Promise<readonly Session[]>{
    if(this.closed)nativeUnavailable()
    const found:Session[]=[]
    for(const entry of await this.custody.scan("session-creation")){
      const record=await this.record(entry.raw)
      if(record.directory!==this.directory)continue
      const actual=await this.native.observe(record.sessionID)
      if(actual!==undefined)found.push(this.checked(record.sessionID,actual))
    }
    if(this.closed)nativeUnavailable()
    return Object.freeze(found)
  }
  private checked(sessionID:string,session:Session|undefined):Session {
    if(!session||session.id!==sessionID||session.location.directory!==this.directory||session.parentID||session.fork||session.revert)nativeUnavailable()
    return session
  }
  private async reconcile(sessionID:string):Promise<Session>{
    const original=JSON.stringify({formatVersion:2,sessionID,directory:this.directory,permissions:this.permissions})
    const retained=await this.custody.read("session-creation",sessionID)
    if(retained!==undefined){
      const record=await this.record(retained)
      if(record.sessionID!==sessionID||record.directory!==this.directory)nativeUnavailable()
      return this.checked(sessionID,await this.native.observe(sessionID))
    }
    // Do not adopt an arbitrary pre-existing conversation under a caller-selected ID.
    if(await this.native.observe(sessionID)!==undefined)nativeUnavailable()
    const won=await this.custody.retain("session-creation",sessionID,original)
    if(!won)return this.checked(sessionID,await this.native.observe(sessionID))
    // Durable intent precedes the ONLY create; the permission set is part of that intent and is
    // applied at create, never appended afterwards. Lost replies keep it for read-only
    // reconciliation.
    return this.checked(sessionID,await this.native.create(sessionID,this.permissions))
  }
}
