// SPDX-License-Identifier: AGPL-3.0-only
import type { Schema } from "effect"
import type { OpenCodeClient } from "@opencode/client/promise"
import path from "node:path"
import * as fs from "node:fs/promises"
import { createHash } from "node:crypto"
import { Fault, requireThat, type Session } from "./contracts.js"
import { exactJSON } from "./strict-json.js"
import { closedObject } from "./native-runtime-client.js"

/** H1-TUI-PARITY-001 T1 (owner-approved design §1): the presentation core's port surface — the
 * whole dependency boundary between the transport-agnostic core (presentation-core.ts: every
 * bridge handler family, both watch drivers, the P1 import gate, the P2 registration-state
 * projection and the service health/CLI surface) and its composing entry. The desktop entry
 * (main.ts) builds these ports out of the electron host context; a terminal entry composes the
 * same core over its own adapters. The families are the ones the design fixes: the
 * OpenCodeClient as-is, a storage facade over schema-validated plugin stores, serve discovery,
 * caller identity, native file pickers, a log sink, the WRITHELM_* environment and the window
 * lifecycle. */

/** The registration target serve: an endpoint plus its fillable Basic password. The password
 * never crosses to a window — only the adapter that resolved it ever holds it. */
export interface ServeCredentials { url: string; password: string }

/** Storage the core writes through: a facade over schema-validated plugin stores (the same
 * shape the host context's synchronous main storage offers). */
export interface StoragePort {
  store<S extends Schema.ConstraintCodec<unknown, unknown>>(key: string, options: {
    readonly schema: S
    readonly initial: S["Type"]
  }): { readonly value: S["Type"]; set(next: S["Type"]): void }
}

/** Caller identity. The desktop verifies the calling window and the chat against its serve and
 * enrollment custody; a single-process host degenerates the window gate to its own identity and
 * keeps the same client and disk checks. */
export interface CallerPort {
  verify(session: Session, window: number): Promise<void>
  /** Whether a calling window is live — the foreign-window refusal the sessionless handlers
   * gate on before anything else. */
  ownsWindow(window: number): boolean
}

/** One native pick result, shaped like the desktop dialog's answer. */
export interface FilePick { readonly canceled: boolean; readonly filePaths: string[] }

/** The only surface the two electron-bound Review methods need: a native file chooser. A
 * terminal host answers the same shape from a path prompt, keeping the validation around the
 * picked path in the core. */
export interface FilePickerPort {
  openFile(window: number, options: { title: string; filters: Array<{ name: string; extensions: string[] }> }): Promise<FilePick>
  openDirectory(window: number, title: string): Promise<FilePick>
}

/** The log sink the background watches and the trusted service surface write to. Optional the
 * way the host context's log is: a missing sink never breaks a background observer. */
export interface LogPort {
  write(level: "debug" | "info" | "warn" | "error", message: string, data?: Record<string, unknown>): void
}

/** The WRITHELM_* environment this process was deployed with — delivered by the launcher, read
 * once by the composing adapter. */
export interface EnvPort {
  readonly primaryRoot?: string
  readonly serviceCli?: string
  readonly redemptionRaceWindow?: string
  readonly redemptionRaceDelay?: string
}

/** Window lifetime notifications; a windowless host never fires one and disposes instead. */
export interface LifecyclePort {
  onWindowClose(handler: (window: { id: number }) => void): void
}

/** The whole dependency surface of the presentation core. */
export interface PresentationPorts {
  /** Read it where you call it: the host swaps the client object when the app's own server
   * restarts (SDK BaseContext.client), so the core re-reads through this getter per call. */
  readonly client: () => OpenCodeClient
  readonly storage: StoragePort
  readonly serveDiscovery: () => ServeCredentials | undefined
  readonly caller: CallerPort
  readonly filePicker: FilePickerPort
  readonly log?: LogPort
  readonly env: EnvPort
  readonly lifecycle: LifecyclePort
  /** The host option the setup path validates itself (the desktop's ctx.options.javaRuntime,
   * raw and unchecked until the core's own closed-shape validation runs). */
  readonly javaRuntime?: unknown
}

/** The enrollment-custody binding for an exact session id, when one exists: the trusted record
 * of which directory and project that chat was created in. Registered planner chats carry it
 * (registration writes the same approval-client records the paired-serve admission did);
 * ordinary chats never do. No tokens cross this boundary — only the directory/project match.
 * H1-TUI-PARITY-001 T1: defined by the former main entry for its own verify; now shared by
 * every caller-port implementation (the desktop's verify and a terminal host's caller
 * identity) so the disk check stays identical across surfaces. */
export const nativeSessionBindingRecord = async (root: string | undefined, sessionID: string):
    Promise<{ sessionId: string; directory: string; projectRoot: string } | undefined> => {
  requireThat(root, "UNCONFIGURED")
  if (!/^ses_[A-Za-z0-9_-]{1,240}$/.test(sessionID)) return undefined
  let raw: string
  try { raw = await fs.readFile(path.join(root, "enrollment", "approval-clients",
    createHash("sha256").update(sessionID).digest("hex"), "binding.json"), "utf8") }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error }
  const value = closedObject(exactJSON(raw, () => { throw new Fault("INTEGRITY") }),
    ["formatVersion", "storeId", "projectId", "sessionId", "directory", "projectRoot", "controllerId"])
  requireThat(value.formatVersion?.value === "1" && typeof value.sessionId === "string" &&
    value.sessionId === sessionID && typeof value.directory === "string" && path.isAbsolute(value.directory) &&
    typeof value.projectRoot === "string" && path.isAbsolute(value.projectRoot), "STALE_VIEW")
  return { sessionId: value.sessionId as string, directory: value.directory as string, projectRoot: value.projectRoot as string }
}
