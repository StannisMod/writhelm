// SPDX-License-Identifier: AGPL-3.0-only
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { closedObject, nativeUnavailable } from "./native-runtime-client.js"
import { exactJSON } from "./strict-json.js"
import path from "node:path"

type Session=Readonly<{id:string;location:Readonly<{directory:string}>;parentID?:string|null;fork?:unknown;revert?:unknown}>
type NativeCreation=Readonly<{observe:(sessionID:string)=>Promise<Session|undefined>}>
export const userSessionID=(value:unknown):value is string=>typeof value==="string"&&/^ses_[A-Za-z0-9_-]{1,128}$/.test(value)
/** Shape-only integrity check for legacy formatVersion 2 permission tails: malformed history
 * refuses (a held journal, never a silent skip); there is no current governed set to compare
 * against, because session rights are no longer a creation-record concern (goodwill). */
const requirePermissionRule=(value:unknown)=>{
  const rule=closedObject(value,["action","resource","effect"])
  if(typeof rule.action!=="string"||rule.action.length===0||rule.action.length>64||
    typeof rule.resource!=="string"||rule.resource.length===0||rule.resource.length>4096||
    !["allow","ask","deny"].includes(rule.effect))nativeUnavailable()
}

/** One immutable original creation per future chat, never a shared project/UI pending pointer.
 * A retained request with an absent native session is UNKNOWN, not permission to create again.
 * This journal records native effects only; current controller authority is checked separately.
 * Server-issued creations are gone with the interim paired-serve createController path
 * (H1-PLANNER-REGISTRATION-001 A4): chats are born client-side by their own UI and journaled
 * here read-only through observed(). The retained record is formatVersion 3 {formatVersion,
 * sessionID, directory} — the chat's own rights are never part of it (goodwill, owner decision
 * 3: the planner surface is per-request context supply, not birth rights). Legacy formatVersion
 * 1 records (no explicit set) and formatVersion 2 records (the retired governed pre-start set)
 * reconcile read-only exactly as before; nothing appends or repairs any permission after start. */
export class NativeSessionCreation {
  private closed=false
  constructor(private readonly custody:LinuxNativeCustody,private readonly directory:string,private readonly native:NativeCreation){}
  async initialize(){
    await this.custody.initialize()
    for(const entry of await this.custody.scan("session-creation"))await this.record(entry.raw)
  }
  private async record(raw:string){
    const value=exactJSON(raw,nativeUnavailable)
    if(!value||typeof value!=="object"||Array.isArray(value))nativeUnavailable()
    const version=(value as {formatVersion?:unknown}).formatVersion
    if(typeof version!=="object"||version===null||typeof (version as {value?:unknown}).value!=="string")nativeUnavailable()
    if((version as {value:string}).value==="1"||(version as {value:string}).value==="3"){
      // Current records (v3) and legacy pre-invariant creations (v1) carry no permission set;
      // both reconcile read-only through the same closed three-key shape.
      const record=closedObject(value,["formatVersion","sessionID","directory"])
      if(!userSessionID(record.sessionID)||typeof record.directory!=="string"||
        !path.isAbsolute(record.directory)||await this.custody.read("session-creation",record.sessionID)!==raw)nativeUnavailable()
      return {sessionID:record.sessionID,directory:record.directory}
    }
    // Legacy formatVersion 2: the retired governed pre-start set is validated shape-only
    // (read-only history); there is no current governed set to compare against anymore.
    const record=closedObject(value,["formatVersion","sessionID","directory","permissions"])
    if((version as {value:string}).value!=="2"||!userSessionID(record.sessionID)||typeof record.directory!=="string"||
      !path.isAbsolute(record.directory)||!Array.isArray(record.permissions)||
      record.permissions.length>64||await this.custody.read("session-creation",record.sessionID)!==raw)nativeUnavailable()
    record.permissions.forEach(requirePermissionRule)
    return {sessionID:record.sessionID,directory:record.directory}
  }
  async close(){this.closed=true}
  /** Observed client-issued creation (H1-PLANNER-REGISTRATION-001): a UI's own create went to
   * this serve, so the native effect is watched here rather than journaled ahead of time by the
   * server. The record is written read-only after the fact and only for a chat this serve can
   * still see was BORN here — exact id, this directory, no parent/fork/revert. The chat's own
   * rights are deliberately not part of the record or of this check (goodwill): any ordinary
   * chat of this directory is adopted, a foreign, moved or derived one never is; failure stays
   * silent because observation is not authority — actual admission still runs its own custody
   * checks. */
  async observed(sessionID:string):Promise<void>{
    if(this.closed||!userSessionID(sessionID))return
    try{
      const actual=await this.native.observe(sessionID)
      if(actual===undefined||actual.id!==sessionID||actual.location.directory!==this.directory||
        actual.parentID||actual.fork||actual.revert)return
      const original=JSON.stringify({formatVersion:3,sessionID,directory:this.directory})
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
}
