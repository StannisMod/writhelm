// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import { constants } from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { isLosslessNumber } from "lossless-json"
import { uuidPattern } from "./native-runtime-client.js"
import { exactJSON, exactLoopback } from "./strict-json.js"
import type { RegisteredSessionBinding } from "./registered-sessions.js"

/** The service-side registered-controller locator (H1-PLANNER-REGISTRATION-001 B2): the
 * contract-first record the service's registration-time activation retains under the shared
 * primary bootstrap custody. It is the ONLY channel through which a satellite plugin learns the
 * controller's dispatch identity — the native host id plus the service/transport proofs —
 * because the registration records name no native host and the dispatch file is a private
 * service format. Malformed, foreign or incomplete records are absence, never an error, so the
 * caller can degrade to "worker runtime unavailable" without breaking the chat; only filesystem
 * transport failures surface as plain errors. Server-import-safe by construction: like
 * registered-sessions.ts this module must stay out of the renderer SDK closure. */
export interface RegisteredControllerLocator {
  readonly storeId: string
  readonly projectId: string
  readonly controllerId: string
  readonly hostId: string
  readonly serviceOrigin: string
  readonly transportOrigin: string
  readonly serviceProof: string
  readonly transportProof: string
}

const integrity = (): never => { throw new Error("registered controller locator integrity failure") }

export const registeredControllerLocatorFile = (root: string, controllerId: string) =>
  path.join(root, "bootstrap", `registered-controller-${createHash("sha256").update(controllerId).digest("hex")}.json`)

/** Bounded exact-record read (the registered-sessions.ts reader discipline): ENOENT is absence,
 * every other open/stat refusal is a plain error, the final path component is opened without
 * following links, and the regular-file identity is stat-checked around the read. */
async function readRecord(file: string, limit: number): Promise<string | undefined> {
  let handle: fs.FileHandle
  try { handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw new Error("registered controller custody read refused")
  }
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size > limit) throw new Error("registered controller custody read refused")
    const bytes = await handle.readFile()
    const after = await handle.stat()
    if (bytes.length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      throw new Error("registered controller custody read refused")
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
    catch { return undefined } // undecodable bytes are a malformed record, not transport evidence
  } finally { await handle.close() }
}

const proof = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) &&
  Buffer.from(value, "base64url").toString("base64url") === value

/** Exact-controller lookup of the retained locator. The record must name the SAME store, project
 * and controller as the verified registration binding and the service origin the binding's
 * scoped key was minted for; any divergence is a foreign record and therefore absence. The
 * transport proof never leaves this module's caller boundary as anything but the transport
 * listener's own authentication secret. */
export async function registeredControllerLocator(root: string, binding: RegisteredSessionBinding): Promise<RegisteredControllerLocator | undefined> {
  if (typeof root !== "string" || !path.isAbsolute(root)) return undefined
  const raw = await readRecord(registeredControllerLocatorFile(root, binding.controllerId), 16384)
  if (raw === undefined) return undefined
  try {
    const value = exactJSON(raw, integrity)
    if (Object.keys(value).sort().join(",") !==
      ["formatVersion", "kind", "storeId", "projectId", "controllerId", "hostId", "serviceOrigin", "transportOrigin", "serviceProof", "transportProof"].sort().join(","))
      return undefined
    if (!isLosslessNumber(value.formatVersion) || value.formatVersion.value !== "1" || value.kind !== "registered-controller-locator-v1" ||
      value.storeId !== binding.storeId || value.projectId !== binding.projectId || value.controllerId !== binding.controllerId ||
      ![value.storeId, value.projectId, value.controllerId, value.hostId].every(v => typeof v === "string" && uuidPattern.test(v)) ||
      typeof value.serviceOrigin !== "string" || value.serviceOrigin !== binding.origin ||
      typeof value.transportOrigin !== "string" || !proof(value.serviceProof) || !proof(value.transportProof) ||
      value.serviceProof === value.transportProof) return undefined
    exactLoopback(value.serviceOrigin, integrity)
    exactLoopback(value.transportOrigin, integrity)
    return Object.freeze({ storeId: value.storeId, projectId: value.projectId, controllerId: value.controllerId,
      hostId: value.hostId, serviceOrigin: value.serviceOrigin, transportOrigin: value.transportOrigin,
      serviceProof: value.serviceProof, transportProof: value.transportProof })
  } catch { return undefined } // malformed/foreign records are absence, never an error
}
