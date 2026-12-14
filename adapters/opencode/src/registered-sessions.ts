// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import { constants } from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { isLosslessNumber } from "lossless-json"
import { closedObject, uuidPattern } from "./native-runtime-client.js"
import { exactJSON, exactLoopback } from "./strict-json.js"

/** The enrollment-custody registration of one exact chat (H1-PLANNER-REGISTRATION-001): the
 * service's register endpoint writes the same approval-client records admission used, keyed by
 * sha256(sessionId), so registration introduces no new store contract. This reader is the only
 * authority source of the session-keyed satellite gate: it returns the binding plus the AGENT
 * scoped key (never the owner `active` credential, never the global enrollment proof) and the
 * service origin that key was minted for. Malformed or foreign records are absence, never an
 * error; only filesystem transport failures surface as plain errors. Server-import-safe by
 * construction: like governed-directories.ts this module must stay out of the renderer SDK
 * closure (no contracts import), so integrity failures are reported as plain errors. */
export interface RegisteredSessionBinding {
  readonly sessionId: string
  readonly directory: string
  readonly projectRoot: string
  readonly storeId: string
  readonly projectId: string
  readonly controllerId: string
  readonly principalId: string
  readonly agentCredentialId: string
  readonly agentToken: string
  readonly origin: string
}

const sessionPattern = /^ses_[A-Za-z0-9_-]{1,240}$/
const integrity = (): never => { throw new Error("registered session record integrity failure") }

export const registeredSessionDirectory = (root: string, sessionID: string) =>
  path.join(root, "enrollment", "approval-clients", createHash("sha256").update(sessionID).digest("hex"))

/** Bounded exact-record read. ENOENT is absence; every other open/stat refusal is a plain error,
 * so callers can distinguish "no binding" from "custody unreadable". The final path component is
 * opened without following links and the regular-file identity is stat-checked around the read,
 * mirroring the protected-file readers; a record above its service-side size cap is refused. */
async function readRecord(file: string, limit: number): Promise<string | undefined> {
  let handle: fs.FileHandle
  try { handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw new Error("registered session custody read refused")
  }
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size > limit) throw new Error("registered session custody read refused")
    const bytes = await handle.readFile()
    const after = await handle.stat()
    if (bytes.length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      throw new Error("registered session custody read refused")
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
    catch { return undefined } // undecodable bytes are a malformed record, not transport evidence
  } finally { await handle.close() }
}

/** Exact-session lookup of a chat's planner registration. Absence — no directory, a missing
 * file, garbage JSON, a foreign or incomplete record — means "no binding", and the caller then
 * treats the chat as unregistered; only filesystem transport failures propagate as plain
 * errors. The agent token is validated to the exact wh1 store/credential shape before it is
 * returned, so a foreign record can never hand the runtime a mismatched scoped key. */
export async function registeredSessionBinding(root: string, sessionID: string): Promise<RegisteredSessionBinding | undefined> {
  if (typeof root !== "string" || !path.isAbsolute(root) || !sessionPattern.test(sessionID)) return undefined
  const directory = registeredSessionDirectory(root, sessionID)
  const rawBinding = await readRecord(path.join(directory, "binding.json"), 16384)
  if (rawBinding === undefined) return undefined
  const rawProfile = await readRecord(path.join(directory, "profile.json"), 256 * 1024)
  if (rawProfile === undefined) return undefined
  try {
    const binding = closedObject(exactJSON(rawBinding, integrity),
      ["formatVersion", "storeId", "projectId", "sessionId", "directory", "projectRoot", "controllerId"])
    if (!isLosslessNumber(binding.formatVersion) || binding.formatVersion.value !== "1" ||
      ![binding.storeId, binding.projectId, binding.controllerId].every(v => typeof v === "string" && uuidPattern.test(v)) ||
      typeof binding.sessionId !== "string" || binding.sessionId !== sessionID || !sessionPattern.test(binding.sessionId) ||
      typeof binding.directory !== "string" || !path.isAbsolute(binding.directory) || binding.directory.length > 4096 ||
      typeof binding.projectRoot !== "string" || !path.isAbsolute(binding.projectRoot) || binding.projectRoot.length > 4096 ||
      binding.directory.includes("\0") || binding.projectRoot.includes("\0")) return undefined
    const profile = closedObject(exactJSON(rawProfile, integrity),
      ["formatVersion", "origin", "storeId", "projectId", "principalId", "active", "agent", "pending"])
    // The owner `active` credential is validated for closed-shape evidence only; it is never
    // read, retained or dispatched by this runtime. The scoped key is exactly the AGENT token.
    const active = closedObject(profile.active, ["credentialId", "token"])
    const agent = closedObject(profile.agent, ["principalId", "credentialId", "token"])
    if (!isLosslessNumber(profile.formatVersion) || profile.formatVersion.value !== "1" ||
      typeof profile.origin !== "string") return undefined
    exactLoopback(profile.origin, integrity)
    if (profile.storeId !== binding.storeId || profile.projectId !== binding.projectId ||
      typeof profile.principalId !== "string" || !uuidPattern.test(profile.principalId) ||
      typeof active.credentialId !== "string" || !uuidPattern.test(active.credentialId) || typeof active.token !== "string" ||
      typeof agent.principalId !== "string" || !uuidPattern.test(agent.principalId) ||
      typeof agent.credentialId !== "string" || !uuidPattern.test(agent.credentialId) ||
      typeof agent.token !== "string" ||
      !new RegExp(`^wh1\\.${binding.storeId}\\.${agent.credentialId}\\.[A-Za-z0-9_-]{43}$`).test(agent.token) ||
      (profile.pending !== null && (typeof profile.pending !== "object" || Array.isArray(profile.pending)))) return undefined
    const secret = agent.token.split(".")[3]!
    const bytes = Buffer.from(secret, "base64url")
    try {
      if (bytes.length !== 32 || bytes.toString("base64url") !== secret) return undefined
    } finally { bytes.fill(0) }
    return Object.freeze({ sessionId: binding.sessionId, directory: binding.directory, projectRoot: binding.projectRoot,
      storeId: binding.storeId, projectId: binding.projectId, controllerId: binding.controllerId,
      principalId: agent.principalId, agentCredentialId: agent.credentialId, agentToken: agent.token, origin: profile.origin })
  } catch { return undefined } // malformed/foreign records are absence, never an error
}
