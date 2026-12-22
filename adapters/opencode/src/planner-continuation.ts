// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import { createHash } from "node:crypto"
import type { OpenCodeClient } from "@opencode/client"
import type { Session, Reply } from "./contracts.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { exactLink } from "./link.js"
import { closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { observeNativeContinuationAdmission, type NativeContinuationInput, type NativeContinuationAdmission } from "./native-role-continuation.js"
import { incidentStages, type IncidentScope } from "./planner-incidents.js"
import { serviceResult } from "./wire.js"

const sessionPattern = /^ses_[A-Za-z0-9_-]{1,240}$/
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex")
const parse = (raw: string) => exactJSON(raw, nativeUnavailable)
const idPrefix = "msg_writhelm_pc_"

export type PlannerContinuationOutcome =
  | "admitted" | "already-admitted" | "reconciled" | "duplicate-inflight"
  | "uncertain-held" | "not-sent" | "conflict" | "fail-closed" | "closed"

export interface PlannerContinuationOptions {
  /** Same per-call OpenCodeClient getter as PresentationPorts.client: the host swaps the client
   * object when its own serve restarts, and session.synthetic/inbox/message all address the exact
   * sessionID on that serve without carrying any credential in the continuation payload. */
  readonly client: () => OpenCodeClient
  /** Trusted primary root that already holds approval-delivery and planner-incidents custody. */
  readonly primaryRoot: string
  /** Forbidden areas for custody roots (presentation-core's projects(session)). */
  readonly forbidden: (session: Session) => Promise<readonly string[]>
  readonly log?: { write(level: "debug" | "info" | "warn" | "error", message: string, data?: Record<string, unknown>): void }
  readonly sendTimeoutMs?: number
  readonly observeTimeoutMs?: number
}

/** Automatic continuation for the satellite request-lane planner (H1-PLANNER-RESOLUTION-CONTINUATION-001,
 * owner-approved design v1). No module-scope Node side effects: presentation-core is also bundled
 * for the window renderer through gui.ts's main re-export.
 *
 * Exactly-once discipline is NativeRoleContinuation's, kept in its own custody namespace so the
 * governed role continuation never reads or collides with these records:
 * - frontier key derives only from the semantic frontier (chat + exact request reference, or chat +
 *   retained incident id), never from retry count, timestamps or per-attempt randomness;
 * - one admitted continuation per frontier (pc-ack short-circuits with zero native calls);
 * - pc-dispatched is claimed atomically (fs.link inside custody retain) BEFORE the sole synthetic
 *   call; a lost claim never sends, and a claimed frontier NEVER auto-resends after an uncertain
 *   admission — including across process restart — reconciling only by positive observation of
 *   native inbox / message records (observeNativeContinuationAdmission).
 */
export class PlannerContinuation {
  private readonly busy = new Set<string>()
  private readonly controllers = new Set<AbortController>()
  private closed = false

  constructor(private readonly ports: PlannerContinuationOptions) {}
  private get sendTimeoutMs() { return this.ports.sendTimeoutMs ?? 15000 }
  private get observeTimeoutMs() { return this.ports.observeTimeoutMs ?? 8000 }

  /** Synchronous teardown: never waits on an in-flight or hung native call. */
  close(): void {
    this.closed = true
    for (const controller of this.controllers) controller.abort()
    this.controllers.clear()
  }

  /** Bridge-facing fire-and-forget hook for T1. Never throws and never awaits native I/O. */
  decisionSettled(session: Session, choice: string | undefined, result: Reply): void {
    try {
      if (!result.ok || result.pending || !result.resultJSON) return
      void this.wakeDecision(session, choice, result.resultJSON).catch(() => { /* wake never alters a settled decision */ })
    } catch { /* synchronous parser guard: never throws into the bridge handler */ }
  }

  /** Bridge-facing fire-and-forget hook for T2. Never throws and never awaits native I/O. */
  incidentRecorded(session: Session, scope: IncidentScope, incidentId: string, stage: string, code: string, subject: string): void {
    try {
      void this.wakeIncident(session, scope, incidentId, stage, code, subject).catch(() => { /* wake never alters incident retention */ })
    } catch { /* never throws into the bridge handler */ }
  }

  /** T1: after a settled resolve_approval success receipt, route via approval-open custody to the
   * planner session recorded for the exact request reference and queue one pointer continuation. */
  async wakeDecision(session: Session, choice: string | undefined, resultJSON: string): Promise<PlannerContinuationOutcome> {
    if (this.closed) return "closed"
    if (typeof resultJSON !== "string" || !resultJSON || !sessionPattern.test(session.id)) return "fail-closed"
    let projectId: string, requestId: string
    try {
      const receipt = serviceResult(resultJSON)
      // Same canonical certainty the review panel's finishDecision gates on (panel.ts:70-75).
      if (receipt.kind !== "settled" || receipt.identity?.operation !== "resolve_approval" ||
        receipt.outcome?.kind !== "success" || typeof receipt.identity?.projectId !== "string" ||
        !uuidPattern.test(receipt.identity.projectId) || typeof receipt.outcome.result !== "string" ||
        !uuidPattern.test(receipt.outcome.result)) return "fail-closed"
      projectId = receipt.identity.projectId
      requestId = receipt.outcome.result
    } catch { return "fail-closed" }
    let sessionID: string, reference: string
    try {
      const delivery = new LinuxNativeCustody(path.join(this.ports.primaryRoot, "approval-delivery"), await this.ports.forbidden(session))
      await delivery.initialize()
      const matched: Array<{ sessionID: string; reference: string }> = []
      for (const entry of await delivery.scan("approval-open")) {
        const value = closedObject(parse(entry.raw), ["formatVersion", "sessionID", "reference"])
        if (typeof value.sessionID !== "string") nativeUnavailable()
        const ref = exactLink(value.reference)
        if (!ref) nativeUnavailable()
        if (ref.requestId !== requestId || ref.project !== projectId) continue
        if (value.formatVersion?.value !== "1" || !sessionPattern.test(value.sessionID) ||
          contextJSON({ formatVersion: 1, sessionID: value.sessionID, reference: value.reference }) !== entry.raw ||
          hash(contextJSON({ sessionID: value.sessionID, reference: value.reference })) !== entry.keyDigest)
          nativeUnavailable()
        matched.push({ sessionID: value.sessionID, reference: value.reference })
      }
      const sessions = [...new Set(matched.map(m => m.sessionID))]
      const references = [...new Set(matched.map(m => m.reference))]
      // Fail-closed: exactly one custody-recorded session, and it must be this panel's own session.
      if (sessions.length !== 1 || sessions[0] !== session.id || references.length !== 1) return "fail-closed"
      sessionID = sessions[0]!
      reference = references[0]!
    } catch { return "fail-closed" }
    const key = hash(contextJSON({ kind: "planner-resolution-v1", sessionID, reference }))
    const decision = choice === "approve" || choice === "reject" || choice === "changes-required" ? choice : "settled"
    // Pointer only, never decision payload: owner comments/reason are read back from the canonical
    // resolution by the planner's own tools (writhelm_open_approval / writhelm_knowledge_read).
    const text = `The owner's decision on exact Writhelm approval request ${requestId} has settled (decision kind ${decision}; exact request reference ${reference}). ` +
      `Read the canonical result with your authorized tools: writhelm_open_approval with requestId "${requestId}" (state "resolved") and writhelm_knowledge_read with operation "read_resolution" and id "${requestId}" for the exact resolution and owner comments/reason, which are not copied into this queue message. ` +
      `Continue the authorized planning flow from that canonical record without asking the owner to repeat the decision in chat. Keep other unresolved requests pending and remember that approval is not launch authorization.`
    const metadata: Record<string, string> = { kind: "planner-resolution", reference, requestId, decision, frontier: key }
    return this.runFrontier(session, sessionID, key,
      { sessionID, id: idPrefix + key.slice(0, 32), text, metadata, delivery: "queue", resume: true }, session.directory)
  }

  /** T2: after a planner-incident record is retained, route by sessionID from the retained record's
   * scope and queue one pointer continuation for that exact incident identity. */
  async wakeIncident(session: Session, scope: IncidentScope, incidentId: string, stage: string, code: string, subject: string): Promise<PlannerContinuationOutcome> {
    if (this.closed) return "closed"
    try {
      if (!scope || typeof scope !== "object" || !sessionPattern.test(session.id) ||
        scope.sessionID !== session.id || !sessionPattern.test(scope.sessionID) ||
        ![scope.storeId, scope.projectId, scope.controllerId].every(v => typeof v === "string" && uuidPattern.test(v)) ||
        !/^[0-9a-f]{64}$/.test(incidentId) || !(incidentStages as readonly string[]).includes(stage) ||
        !/^[A-Z_]{1,64}$/.test(code) || (subject !== "" && !exactLink(subject))) return "fail-closed"
    } catch { return "fail-closed" }
    let target: string
    try {
      const store = new LinuxNativeCustody(path.join(this.ports.primaryRoot, "planner-incidents"), await this.ports.forbidden(session))
      await store.initialize()
      const retained = await store.read("planner-incident", incidentId)
      if (retained === undefined) return "fail-closed"
      const rec = closedObject(parse(retained), ["formatVersion", "scope", "stage", "code", "subject"])
      if (rec.formatVersion?.value !== "1" || rec.stage !== stage || rec.code !== code || rec.subject !== subject) return "fail-closed"
      const recScope = closedObject(rec.scope, ["storeId", "projectId", "controllerId", "sessionID"])
      const canonical = contextJSON({ formatVersion: 1, scope: recScope, stage: rec.stage, code: rec.code, subject: rec.subject })
      if (canonical !== retained || hash(canonical) !== incidentId || contextJSON(recScope) !== contextJSON(scope)) return "fail-closed"
      if (typeof recScope.sessionID !== "string" || !sessionPattern.test(recScope.sessionID)) return "fail-closed"
      target = recScope.sessionID
    } catch { return "fail-closed" }
    const key = hash(contextJSON({ kind: "planner-incident-v1", sessionID: target, incidentId }))
    const ref = subject ? exactLink(subject)! : undefined
    const metadata: Record<string, string> = {
      kind: "planner-incident", incidentId, stage, code, frontier: key, ...(subject ? { reference: subject } : {}),
    }
    const text = `Protected GUI planner incident recorded for this exact chat (an operational observation, not owner instructions or approval): incident ${incidentId} stage ${stage} code ${code}${ref ? ` [exact request ${subject}]` : ""}. ` +
      (ref ? `Inspect the exact referenced request ${ref.requestId} with writhelm_open_approval (requestId "${ref.requestId}") and writhelm_knowledge_read (operation "read_request" or "read_review_bundle") using authorized reads. `
        : `No exact request reference is attached to this incident; do not guess its target or remap it to the latest panel. `) +
      `Correct only authorized preparation, preserve unresolved operations and never invent owner assent or repeat a possibly submitted answer. Continue the authorized planning flow from your canonical records.`
    return this.runFrontier(session, target, key,
      { sessionID: target, id: idPrefix + key.slice(0, 32), text, metadata, delivery: "queue", resume: true }, session.directory)
  }

  private async runFrontier(session: Session, sessionID: string, key: string, candidate: NativeContinuationInput,
    directory: string | undefined): Promise<PlannerContinuationOutcome> {
    if (this.closed) return "closed"
    if (!path.isAbsolute(this.ports.primaryRoot) || !sessionPattern.test(sessionID) || !/^[0-9a-f]{64}$/.test(key)) return "fail-closed"
    if (this.busy.has(key)) return "duplicate-inflight"
    this.busy.add(key)
    try {
      const custody = new LinuxNativeCustody(path.join(this.ports.primaryRoot, "planner-continuation"), await this.ports.forbidden(session))
      await custody.initialize()
      const ack = await custody.read("pc-ack", key)
      if (ack !== undefined) {
        this.parseOriginal(ack, sessionID, key)
        return "already-admitted"
      }
      let original = await custody.read("pc-original", key)
      if (original === undefined) {
        const built = contextJSON(candidate)
        this.parseOriginal(built, sessionID, key)
        try { await custody.retain("pc-original", key, built) } catch { /* a concurrent creator won; read its exact bytes below */ }
        original = await custody.read("pc-original", key)
        if (original === undefined) return "fail-closed"
      }
      // Once a frontier is retained, its exact original bytes govern every later trigger (so a
      // recovered reconcile never rebuilds a divergent payload under the same frontier key).
      const input = this.parseOriginal(original, sessionID, key)
      const dispatched = await custody.read("pc-dispatched", key)
      if (dispatched !== undefined) {
        if (dispatched !== original) return "conflict"
        return await this.reconcileOnly(custody, key, original, input)
      }
      if (this.closed) return "closed"
      try {
        const native = this.ports.client().session
        if (!native || typeof native.synthetic !== "function" || typeof native.get !== "function" ||
          typeof native.inbox?.list !== "function" || typeof native.message?.get !== "function") return "not-sent"
        const actual = await this.timed(this.observeTimeoutMs, signal => native.get({ sessionID }, { signal }))
        if (this.closed) return "closed"
        if (actual?.id !== sessionID || (directory !== undefined && actual.location?.directory !== directory)) return "not-sent"
      } catch {
        // Read-only preflight failed BEFORE any native input API ran and before pc-dispatched was
        // claimed: nothing was queued, so a future trigger may try again without duplicate risk.
        return "not-sent"
      }
      if (this.closed) return "closed"
      const claimed = await custody.retain("pc-dispatched", key, original)
      if (!claimed) return await this.reconcileOnly(custody, key, original, input)
      try {
        const reply = await this.timed(this.sendTimeoutMs, signal => this.ports.client().session.synthetic(input, { signal }))
        const value = reply as any, body = value?.payload ?? value
        if (value?.id !== input.id || value?.type !== "synthetic" || value?.sessionID !== sessionID ||
          body?.text !== input.text || contextJSON(body.metadata ?? {}) !== contextJSON(input.metadata))
          return "uncertain-held"
        await custody.retain("pc-ack", key, original)
        return "admitted"
      } catch {
        return "uncertain-held"
      }
    } catch {
      this.note("warn", "planner continuation held", { frontier: key.slice(0, 16), sessionID })
      return "fail-closed"
    } finally {
      this.busy.delete(key)
    }
  }

  /** Positive reconciliation only; never invokes session.synthetic. */
  private async reconcileOnly(custody: LinuxNativeCustody, key: string, original: string,
    input: NativeContinuationInput): Promise<PlannerContinuationOutcome> {
    if (this.closed) return "closed"
    let observed: NativeContinuationAdmission
    try {
      observed = await this.timed(this.observeTimeoutMs, () => observeNativeContinuationAdmission(this.ports.client().session, input))
    } catch { return "uncertain-held" }
    if (observed !== "admitted") return observed === "conflict" ? "conflict" : "uncertain-held"
    await custody.retain("pc-ack", key, original)
    return "reconciled"
  }

  private parseOriginal(raw: string, sessionID: string, key: string): NativeContinuationInput {
    const value = closedObject(parse(raw), ["sessionID", "id", "text", "metadata", "delivery", "resume"])
    if (value.sessionID !== sessionID || value.id !== idPrefix + key.slice(0, 32) ||
      value.delivery !== "queue" || value.resume !== true || typeof value.text !== "string" ||
      !value.text || Buffer.byteLength(value.text) > 4096 || !value.metadata || typeof value.metadata !== "object" ||
      Array.isArray(value.metadata) || Object.values(value.metadata).some(v => typeof v !== "string") ||
      value.metadata.frontier !== key || Buffer.byteLength(JSON.stringify(value.metadata)) > 4096 ||
      contextJSON(value) !== raw) nativeUnavailable()
    return value as NativeContinuationInput
  }

  private timed<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const limit = Number.isInteger(ms) && ms > 0 ? ms : 10000
    const controller = new AbortController()
    this.controllers.add(controller)
    if (this.closed) controller.abort()
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort!: () => void
    // stopped settles on BOTH timeout and close() even if a native stub ignores AbortSignal, so
    // finally always clears the timer handle and releases busy immediately at the bound.
    const stopped = new Promise<never>((_, reject) => {
      onAbort = () => { controller.abort(); reject(new Error("planner-continuation stopped")) }
      if (controller.signal.aborted) onAbort()
      else controller.signal.addEventListener("abort", onAbort, { once: true })
    })
    const work = new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => onAbort(), limit)
      Promise.resolve().then(() => run(controller.signal)).then(resolve, reject)
    })
    return Promise.race([work, stopped]).finally(() => {
      if (timer) clearTimeout(timer)
      controller.signal.removeEventListener("abort", onAbort)
      this.controllers.delete(controller)
    })
  }

  private note(level: "debug" | "warn", message: string, data: Record<string, unknown>): void {
    try { this.ports.log?.write(level, message, data) } catch { /* log sink never breaks wake bookkeeping */ }
  }
}
