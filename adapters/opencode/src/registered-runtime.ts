// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import type { Scope } from "effect"
import { Plugin } from "@opencode/plugin"
import { Plugin as EffectPlugin } from "@opencode/plugin/effect"
import { fromPromise } from "@opencode/plugin/promise/adapter"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { registeredSessionBinding, type RegisteredSessionBinding } from "./registered-sessions.js"
import { boundedWorkChannel, LinuxWorkRequestCustody, registerConnectedWorkTools,
  type BoundWorkChannel, type NativeWorkCredentialResolver, type WorkRequestCustody } from "./connected-tools.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { ModelReads } from "./model-read.js"
import { primaryInstructions } from "./native-primary.js"
import { contextJSON } from "./native-context-codec.js"

/** Session-keyed runtime for chats registered through the human interface
 * (H1-PLANNER-REGISTRATION-001, A2). It loads in the satellite branch of nativePrimaryPlugin —
 * every serve that is not the registered native serve — and replaces the interim
 * directory-keyed fence: writhelm_* tools exist and execute only for chats with an active
 * registration binding, the planner role instructions reach exactly those chats, and ordinary
 * chats keep their ordinary tools and rights (goodwill, owner decisions 3/6). Session
 * permissions are never mutated by anyone. The scoped key is only the AGENT token of the
 * registration profile — never the owner `active` credential, never the global enrollment
 * proof — and the service still independently re-authenticates every request at current H. */
const sessionIdentity = (binding: RegisteredSessionBinding) =>
  contextJSON([binding.storeId, binding.projectId, binding.controllerId, binding.sessionId, "registered-satellite-v1"])

/** Per-execute scoped-key resolver: the binding is re-read from enrollment custody on EVERY
 * resolve, never cached per session, so a registration removed between calls refuses the next
 * call (the double gate behind the context hook). Any reader or channel-construction failure is
 * an unbound call, never a broken tool surface. */
export function registeredWorkResolver(root: string, requests: WorkRequestCustody): NativeWorkCredentialResolver {
  return { async resolve(actual: Pick<ToolContext, "sessionID" | "messageID" | "id" | "signal">) {
    try {
      if (actual.signal.aborted || !actual.messageID || !actual.id) return undefined
      const binding = await registeredSessionBinding(root, actual.sessionID)
      if (binding === undefined) return undefined
      return { ...boundedWorkChannel(binding.projectId, "controller", binding.origin, binding.agentToken,
          4 * 1024 * 1024, requests, sessionIdentity(binding)),
        readBinding: contextJSON({ storeId: binding.storeId, projectId: binding.projectId,
          controllerId: binding.controllerId, sessionID: binding.sessionId, principalId: binding.principalId,
          scope: "controller", delegationId: null, assignmentId: null, executionGeneration: null, bindingJSON: null }) }
    } catch { return undefined }
  } }
}

export interface RegisteredSessionsRuntime { dispose(): Promise<void> }

/** Promise-context core of the satellite layer: the session-keyed context gate plus the work
 * tools it exposes. Every fallible step degrades honestly — an unreadable custody leaves the
 * event untouched for that request (the per-execute resolver still refuses execution), and a
 * failed read-reference store leaves work reads in canonical mode — never a broken chat. */
export async function registerRegisteredSessionsRuntime(ctx: Plugin.Context, root: string): Promise<RegisteredSessionsRuntime> {
  if (typeof root !== "string" || !path.isAbsolute(root)) throw new Error("registered-session runtime requires an absolute primary root")
  const registrations: Array<{ dispose(): Promise<void> }> = []
  const serveDirectory = await fs.realpath(ctx.location.directory)
  // Satellite-owned operational custody inside the trusted primary root — the placement the
  // desktop main process already uses for import-owner — kept outside this serve's coding tree.
  // Two serves sharing one primary root serialize through the custody's own exclusive lock;
  // a lost race refuses that one command honestly (the model retries the same retained bytes).
  const requests = new LinuxWorkRequestCustody(path.join(root, "satellite-requests"), [serveDirectory])
  let reads: ModelReads | undefined
  try {
    const references = new LinuxNativeCustody(path.join(root, "satellite-read-references"), [serveDirectory])
    const candidate = new ModelReads(references)
    await candidate.initialize()
    reads = candidate
  } catch { process.stderr.write("Writhelm registered-session reads: reference custody unavailable\n") }
  const resolver = registeredWorkResolver(root, requests)
  try {
    registrations.push(await ctx.session.hook("context", async event => {
      let binding: RegisteredSessionBinding | undefined
      try { binding = await registeredSessionBinding(root, event.sessionID) }
      catch {
        // Custody transport failure degrades open for this request, exactly like the fence it
        // replaces; the per-execute resolver still refuses writhelm_* execution (double gate).
        process.stderr.write("Writhelm registered-session gate: enrollment custody unavailable\n")
        return
      }
      if (binding === undefined) {
        // Unregistered chats keep every ordinary tool and right; only the registered planner
        // surface is cut from them.
        for (const name of Object.keys(event.tools)) if (name.startsWith("writhelm_")) delete event.tools[name]
        return
      }
      // The binding names the exact registered chat. A live session that diverged from it —
      // another directory, a fork or a revert — is not that chat and gets the unregistered cut;
      // an unavailable lookup never gates a registered chat (fence-style open degradation).
      let diverged = false
      try {
        const info = await ctx.session.get({ sessionID: event.sessionID })
        diverged = info.location.directory !== binding.directory || !!info.parentID || !!info.fork || !!info.revert
      } catch { /* lookup failure never gates a registered chat */ }
      if (diverged) {
        for (const name of Object.keys(event.tools)) if (name.startsWith("writhelm_")) delete event.tools[name]
        return
      }
      event.system.push({ type: "text", text: primaryInstructions + "\nCanonical projectId: " + binding.projectId })
    }))
    // Tools NOT registered on the satellite in A2, each with the concrete channel/object it
    // still lacks (full re-pointing is A4/B work with its own gates):
    // - writhelm_knowledge_read, writhelm_propose_document, writhelm_request_review: their
    //   handlers live in the governed governor (native-primary.ts) and dispatch through
    //   NativeCredentialRegistry.planningKnowledgeChannel — a service-verified controller
    //   credential plus controller-connection epoch custody under the governed serve's native
    //   root — and ModelKnowledge/review-display custody; the registration records carry
    //   neither a native custody root nor host/epoch identity, so no honest knowledge channel
    //   exists on this serve yet.
    // - writhelm_open_approval: approval panel delivery requires the ApprovalDelivery custody
    //   the governed activation owns (re-pointed by binding in A4).
    // - writhelm_schema: the installation-selected contract schemas are wired into the governed
    //   governor's configuration, not into the registration records.
    // - writhelm_request_launch_order: the native owner-order/launch-admission lane
    //   (owner-orders custody plus NativeLaunchAdmission of the governed runtime).
    // - writhelm_prepare_project, writhelm_prepare_task, writhelm_prepare_staged_task,
    //   writhelm_prepare_checks, writhelm_prepare_dispatch, writhelm_prepare_worker,
    //   writhelm_start_worker, writhelm_activate_dispatch, writhelm_activate_candidate,
    //   writhelm_prepare_review_inputs, writhelm_resume_review_inputs,
    //   writhelm_start_candidate_review, writhelm_candidate_review_report,
    //   writhelm_project_checks, writhelm_resume_task, writhelm_recovery_status: registered
    //   only inside startProtectedNativeRuntime; every handler closes over the protected
    //   native runtime — the transportOrigin+transportProof channel, the native custody root,
    //   the NativeCredentialRegistry, project preparation, launch admission and recovery
    //   state — none of which the registration records can name.
    // - writhelm_import_command, writhelm_import_read: importer-role tools gated by the
    //   governed import-mode machinery.
    registrations.push(await registerConnectedWorkTools(ctx, resolver, undefined, reads))
    return { async dispose() { for (const registration of registrations.reverse()) await registration.dispose() } }
  } catch (error) {
    for (const registration of registrations.reverse()) await registration.dispose().catch(() => { /* partial teardown */ })
    throw error
  }
}

/** Effect-context registration of the session-keyed registered-chat runtime for the satellite
 * branch of nativePrimaryPlugin. The tool/context registration runs through the SDK's own
 * Promise adapter — the same bridge nativePrimaryPlugin uses for the whole promise server — so
 * no second runtime or hand-written domain shim exists. Worker hosts never load it, and a
 * missing primary root leaves it absent. Every load-time failure degrades to "no gating and no
 * writhelm_* tools on this serve", never to a failed plugin load: breaking this serve's plugin
 * load would break the app's GUI bundle delivery through it. */
export function registerSatelliteRegisteredRuntime(ctx: EffectPlugin.Context): Effect.Effect<unknown, never, Scope.Scope> {
  const root = process.env.WRITHELM_PRIMARY_ROOT
  if (process.platform !== "linux") {
    process.stderr.write("Writhelm registered-session runtime requires the Linux custody adapter\n")
    return Effect.void
  }
  if (root === undefined || !path.isAbsolute(root) || process.env.WRITHELM_WORKER_ROOT !== undefined) return Effect.void
  const bridge = fromPromise(Plugin.define({ id: "writhelm-registered-satellite", async setup(boundary) {
    try {
      const runtime = await registerRegisteredSessionsRuntime(boundary, root)
      return async () => { await runtime.dispose() }
    } catch {
      process.stderr.write("Writhelm registered-session runtime unavailable on this serve\n")
      return undefined
    }
  } }))
  return bridge.effect(ctx).pipe(Effect.catchDefect(() => Effect.sync(() => {
    process.stderr.write("Writhelm registered-session runtime degraded on this serve\n")
  })))
}
