// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import { closedObject } from "./native-runtime-client.js"
import { exactJSON } from "./strict-json.js"

/** The enrolled governed project directories of an installation's primary root: the directories
 * of chats that completed enrollment (approval-client custody bindings). Read-only evidence
 * shared by the desktop main boundary (creation targeting) and the satellite fence; a directory
 * outside this set can never be named as a creation target. Malformed/foreign records are
 * skipped, not merged: a shrunken set only refuses creation, it never redirects it.
 * Server-import-safe by construction: this module must stay out of the renderer SDK closure
 * (no contracts import), so it reports integrity failures as plain errors. */
export async function governedEnrollmentDirectories(root:string):Promise<Set<string>>{
  const found=new Set<string>()
  let entries:import("node:fs").Dirent[]
  try{entries=await fs.readdir(path.join(root,"enrollment","approval-clients"),{withFileTypes:true})}
  catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return found;throw error}
  for(const entry of entries.slice(0,64)){
    if(!entry.isDirectory()||found.size>=32)continue
    try{
      const raw=await fs.readFile(path.join(root,"enrollment","approval-clients",entry.name,"binding.json"),"utf8")
      const value=closedObject(exactJSON(raw,()=>{throw new Error("governed enrollment record integrity failure")}),
        ["formatVersion","storeId","projectId","sessionId","directory","projectRoot","controllerId"])
      if(value.formatVersion?.value!=="1"||typeof value.sessionId!=="string"||
        !/^ses_[A-Za-z0-9_-]{1,240}$/.test(value.sessionId)||typeof value.directory!=="string"||
        !path.isAbsolute(value.directory))continue
      found.add(value.directory)
    }catch{/* unreadable record never becomes a governed candidate */}
  }
  return found
}
