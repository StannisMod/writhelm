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
import { nativeUnavailable } from "./native-runtime-client.js"
import {
  ensureRegisteredWorkerContext, recoverRegisteredWorkerContexts, registeredAssignmentPreflight,
  registeredAssignmentResolver, registeredAssignmentRole, registeredStatus, satelliteRegisteredAssignment,
  waitForSatelliteWorkerContext, type RegisteredAssignment, type RegisteredWorkerContext
} from "./registered-workers.js"
import { projectStatusPlanner, beginSessionRedemption, awaitSessionRedemption } from "./planner-registration-server.js"

/** Task E3 (E-d): the planner gate's bounded wait for a pending redemption. A healthy
 * redemption (main event hop, redeem RPC, service call and binding write) settles within a
 * few hundred milliseconds; the cap covers a slow service lane while never holding a first
 * message hostage to a main boundary that never calls. */
const redemptionWaitCapMillis = 2500

/** Task E4 planner tool surface (owner decision 2026-12-16): a registered chat's model sees
 * the read-only ordinary tools plus every writhelm_*; the write-capable ordinary tools
 * (edit/write/patch/bash/…) and the subagent spawner are cut from the model-visible list and
 * double-gated at execution. Project files are created only through the Writhelm workflow.
 * The set follows the canonical governor pattern (primary-policy's allow statements:
 * question/read/glob/grep + writhelm_*; the E4 decision names read/grep/glob explicitly and
 * question by the planner's dialogue role). Session permissions are never mutated by any of
 * this — it is hook-level filtering, exactly like the governed primary's own planner. */
const plannerOrdinaryTools = new Set(["question", "read", "glob", "grep"])
const plannerToolAllowed = (name: string): boolean =>
  name.startsWith("writhelm_") || plannerOrdinaryTools.has(name)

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
  /** Shared registration-liveness discipline (E3/E4): the binding names the exact registered
   * chat, and a live session that diverged from it — another directory, a parent, a fork or a
   * revert — is not that chat. An unavailable live lookup never gates a registered chat
   * (fence-style open degradation). */
  const plannerLiveBinding = async (sessionID: string, binding: RegisteredSessionBinding):
    Promise<RegisteredSessionBinding | undefined> => {
    try {
      const info = await ctx.session.get({ sessionID })
      if (info.location.directory !== binding.directory || !!info.parentID || !!info.fork || !!info.revert) return undefined
    } catch { /* an unavailable lookup never gates a registered chat */ }
    return binding
  }
  /** The execution-gate lookup: the binding re-read from custody (a read failure is absence,
   * the same open degradation the context gate documents) plus the shared liveness check. */
  const plannerBoundSession = async (sessionID: string): Promise<RegisteredSessionBinding | undefined> => {
    let bound: RegisteredSessionBinding | undefined
    try { bound = await registeredSessionBinding(root, sessionID) } catch { return undefined }
    if (bound === undefined) return undefined
    return plannerLiveBinding(sessionID, bound)
  }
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
        // B2: an assignment session of a satellite worker context keeps exactly its role's
        // tool surface (the governed reviewer/executor split). The lookup is custody-only; a
        // read failure degrades closed (the writhelm_* cut below) because an unverifiable
        // session must never keep a role surface it cannot prove.
        let assignment: RegisteredAssignment | undefined
        try { assignment = await satelliteRegisteredAssignment(root, event.sessionID) }
        catch { assignment = undefined }
        if (assignment !== undefined) {
          registeredAssignmentRole(event, assignment)
          return
        }
        // Task E3 redemption (E-d): a pending redemption for exactly this session means the
        // app's main boundary is binding it right now — the interface already registered this
        // project, and this serve watched the session start in it. Wait bounded for the
        // redemption so the FIRST message assembles against the binding. The entry is one per
        // session and removed when the redemption settles or expires, so every later message,
        // and every session without a pending redemption, keeps today's immediate cut.
        if (await awaitSessionRedemption(event.sessionID, redemptionWaitCapMillis)) {
          try { binding = await registeredSessionBinding(root, event.sessionID) }
          catch { /* a custody transport failure keeps the honest cut below */ }
        }
        if (binding === undefined) {
          // Unregistered chats keep every ordinary tool and right; only the registered planner
          // surface is cut from them.
          for (const name of Object.keys(event.tools)) if (name.startsWith("writhelm_")) delete event.tools[name]
          return
        }
      }
      // The binding names the exact registered chat. A live session that diverged from it —
      // another directory, a parent, a fork or a revert — is not that chat and gets the
      // unregistered cut; an unavailable lookup never gates a registered chat.
      if (await plannerLiveBinding(event.sessionID, binding) === undefined) {
        for (const name of Object.keys(event.tools)) if (name.startsWith("writhelm_")) delete event.tools[name]
        return
      }
      // Task E4: the planner's model-visible surface is cut here (read-only ordinary tools
      // plus every writhelm_*); the execute.before and permission.evaluate hooks below
      // double-gate the execution of anything that still reaches them. A cut tool the model
      // cannot name is the first gate; the execution gates are the second.
      for (const name of Object.keys(event.tools)) if (!plannerToolAllowed(name)) delete event.tools[name]
      event.system.push({ type: "text", text: primaryInstructions + "\nCanonical projectId: " + binding.projectId })
    }))
    // Assignment admission (B2): every location instance routes its own events for sessions a
    // satellite worker context owns through that context's governed admission machinery — the
    // same per-location delegation the governed serve's worker locations use. Every other
    // session (ordinary user chats, unregistered worktrees) is untouched; a retained assignment
    // whose context is not reconstructed yet waits bounded for recovery and then holds. The
    // constructing location keeps exactly one admission path: its instance carries the direct
    // adapter/initial hook sets, so the delegation below skips sessions it already covers.
    const routedAssignment = async (sessionID: string): Promise<RegisteredAssignment & { context: RegisteredWorkerContext } | undefined> => {
      const found = await satelliteRegisteredAssignment(root, sessionID)
      if (found === undefined) return undefined
      if (found.context !== undefined) {
        const context = found.context
        return { ...found, context }
      }
      const context = await waitForSatelliteWorkerContext(root, ctx, found.controllerId)
      const recovered = context === undefined ? undefined : await satelliteRegisteredAssignment(root, sessionID)
      if (recovered === undefined) throw new Error("Writhelm registered worker admission held")
      const recoveredContext = recovered.context
      if (recoveredContext === undefined) throw new Error("Writhelm registered worker admission held")
      return { ...recovered, context: recoveredContext }
    }
    const admit = async (sessionID: string, route: (context: RegisteredWorkerContext) => Promise<void>) => {
      const found = await routedAssignment(sessionID)
      if (found === undefined) return
      if (found.context.directTargets.has(ctx)) return // the direct hook set on this target covers it
      await route(found.context)
    }
    registrations.push(await ctx.session.hook("prompt", async event =>
      await admit(event.sessionID, async context => {
        if (context.connected.owns(event.sessionID)) await context.connected.admitTool(event.sessionID)
        else if (context.initial.managed(event.sessionID)) await context.initial.admitPrompt(event)
        else throw new Error("Writhelm registered worker admission held")
      })))
    registrations.push(await ctx.session.hook("context", async event =>
      await admit(event.sessionID, async context => {
        if (context.connected.owns(event.sessionID)) await context.connected.admitContext(event.sessionID)
        else if (context.initial.managed(event.sessionID)) {
          await context.initial.admitContext(event.sessionID, event)
          await context.observeAssignmentContext(event)
        } else throw new Error("Writhelm registered worker admission held")
      })))
    registrations.push(await ctx.session.hook("model.request", async event =>
      await admit(event.sessionID, async context => {
        if (event.kind !== "primary") nativeUnavailable() // no context-extraction machinery exists on the satellite
        if (context.connected.owns(event.sessionID)) await context.connected.admitTool(event.sessionID)
        else if (context.initial.managed(event.sessionID)) await context.initial.admitModel(event)
        else throw new Error("Writhelm registered worker admission held")
      })))
    registrations.push(await ctx.session.hook("title", async event => {
      if (await satelliteRegisteredAssignment(root, event.sessionID) !== undefined)
        event.result = "Writhelm — registered worker" // no model-driven titles for assignment sessions
    }))
    // Unsupported context extraction stays explicitly held for assignment sessions, exactly like
    // the governed worker hosts; ordinary sessions are untouched by the guard above.
    for (const hook of ["generate", "compaction"] as const)
      registrations.push(await ctx.session.hook(hook, async event => {
        if (await satelliteRegisteredAssignment(root, event.sessionID) !== undefined) nativeUnavailable()
      }))
    registrations.push(await ctx.tool.hook("execute.before", async event =>
      await admit(event.sessionID, async context => {
        if (context.connected.owns(event.sessionID)) await context.connected.admitTool(event.sessionID, event.tool)
        else if (context.initial.managed(event.sessionID)) await context.initial.admitTool(event.sessionID, event.tool)
        else throw new Error("Writhelm registered worker admission held")
      })))
    // B0 measured permission.evaluate gates builtin actions only (plugin tools stay gated by
    // the handler checks, execute.before and the context hook above); this is the builtin lane.
    registrations.push(await ctx.permission.hook("evaluate", async event => {
      try {
        await admit(event.sessionID, async context => {
          if (context.connected.owns(event.sessionID)) await context.connected.admitTool(event.sessionID)
          else if (context.initial.managed(event.sessionID)) await context.initial.admitTool(event.sessionID)
          else throw new Error("Writhelm registered worker admission held")
        })
      } catch (error) {
        event.effect = "deny"
        event.message = error instanceof Error ? error.message : "Writhelm registered worker admission held"
      }
    }))
    // Task E4 double gate, planner side: the context hook above already cut the model-visible
    // list; these two gates refuse the execution of anything else that still reaches the
    // machinery for a chat that is registered and still lives where it was registered (the
    // shared plannerBoundSession lookup). The cheap surface check runs first, so allowed tools
    // and ordinary chats never pay a custody read, and lookup failures degrade to no extra
    // gating exactly like the context hook's own fence discipline. The permission lane carries
    // the builtin action name (measured, B0 receipts; the canonical governed primary's hook
    // reads the same field), so the surface check is the same set. Session permissions are
    // never mutated by any of this.
    registrations.push(await ctx.tool.hook("execute.before", async event => {
      if (typeof event.tool !== "string" || plannerToolAllowed(event.tool)) return
      if (await plannerBoundSession(event.sessionID) === undefined) return
      throw new Error("Writhelm planner cannot execute " + event.tool +
        "; use the governed task/worker workflow")
    }))
    registrations.push(await ctx.permission.hook("evaluate", async event => {
      if (typeof event.action !== "string" || plannerToolAllowed(event.action)) return
      if (await plannerBoundSession(event.sessionID) === undefined) return
      event.effect = "deny"
      event.message = "Writhelm planner cannot execute project/OS actions; use the governed task/worker workflow"
    }))
    // Tools still NOT registered on the satellite, each with the concrete channel/object it
    // lacks (full re-pointing is A4/B work with its own gates):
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
    //   (owner-orders custody plus NativeLaunchAdmission of the governed runtime); the
    //   satellite's worker chain relies on the service's own admission plus the registration
    //   gate (owner decision noted as an open question for B).
    // - writhelm_prepare_project, writhelm_prepare_task, writhelm_prepare_staged_task,
    //   writhelm_prepare_checks, writhelm_prepare_dispatch, writhelm_activate_dispatch,
    //   writhelm_activate_candidate, writhelm_prepare_review_inputs,
    //   writhelm_resume_review_inputs, writhelm_start_candidate_review,
    //   writhelm_candidate_review_report, writhelm_project_checks, writhelm_resume_task,
    //   writhelm_recovery_status: registered only inside startProtectedNativeRuntime; their
    //   handlers close over governed-serve machinery the registration records cannot name.
    //   writhelm_prepare_worker and writhelm_start_worker ARE delivered here (B2) through the
    //   satellite worker contexts; writhelm_status is the read-only planner view.
    // - writhelm_import_command, writhelm_import_read: importer-role tools gated by the
    //   governed import-mode machinery.
    const assignmentResolver = registeredAssignmentResolver(root, requests, resolver)
    registrations.push(await registerConnectedWorkTools(ctx, assignmentResolver, registeredAssignmentPreflight(), reads,
      undefined, undefined, async (actual: ToolContext) => {
        const found = await satelliteRegisteredAssignment(root, actual.sessionID)
        if (found?.context === undefined) throw new Error("Unbound native context observation")
        return await found.context.assignmentDescriptor(actual)
      }))
    // Planner worker surface (B2): prepare/start run the governed machinery of this chat's own
    // satellite worker context; status is read-only over retained custody. Every handler
    // re-verifies the registration binding per execute (the double gate behind the context
    // hook), and plugin tools carry options:{codemode:false} (the B0 production shape).
    registrations.push(await ctx.tool.transform(editor => {
      editor.add({
        name: "writhelm_prepare_worker",
        description: "Reserve an exact ready task, create a passive native receiver on this serve, enroll its bounded credential and bind. No model wake/start. Input JSON: task key, manifest reference, profile key, resources, reviewSubjects. Retry original preparationId after uncertain reply; never create a new identity to bypass a refusal.",
        input: { type: "object", additionalProperties: false, required: ["json"], properties: { json: { type: "string", maxLength: 16384 }, preparationId: { type: "string", maxLength: 36 } } },
        execute: async (input, actual: ToolContext) => {
          if (!input || typeof input !== "object" || Object.keys(input).some(k => !["json", "preparationId"].includes(k))) nativeUnavailable()
          const i = input as { json?: unknown; preparationId?: unknown }
          if (typeof i.json !== "string" || Buffer.byteLength(i.json) > 16384 ||
            i.preparationId !== undefined && typeof i.preparationId !== "string") nativeUnavailable()
          const binding = await registeredSessionBinding(root, actual.sessionID)
          if (binding === undefined) throw new Error("Unregistered chat")
          const context = await ensureRegisteredWorkerContext(ctx, root, binding)
          const caller = await context.registry.resolve(actual)
          if (caller?.scope !== "controller" || actual.sessionID !== binding.sessionId) nativeUnavailable()
          await context.registry.sourceIdentity(actual.sessionID, actual.signal)
          if (context.preparations === undefined)
            return { content: contextJSON({ phase: "preparation-held", reason: context.preparationHeldReason ?? "No passive deployment profile is configured; service/native qualification is not inferred" }) }
          return { content: contextJSON(await context.preparations.run(i.json, actual, i.preparationId)) }
        },
        options: { codemode: false }
      })
      editor.add({
        name: "writhelm_start_worker",
        description: "Prepare an exact bound assignment without waking it, confirm canonical ACTIVE and final permissions, then send its single initial normal prompt. Does not assert completion/fencing. JSON: assignment selector and exact binding reference. Retry original startId after uncertainty, never new native IDs.",
        input: { type: "object", additionalProperties: false, required: ["json"], properties: { json: { type: "string", maxLength: 16384 }, startId: { type: "string", maxLength: 36 } } },
        execute: async (input, actual: ToolContext) => {
          if (!input || typeof input !== "object" || Object.keys(input).some(k => !["json", "startId"].includes(k))) nativeUnavailable()
          const i = input as { json?: unknown; startId?: unknown }
          if (typeof i.json !== "string" || Buffer.byteLength(i.json) > 16384 ||
            i.startId !== undefined && typeof i.startId !== "string") nativeUnavailable()
          const binding = await registeredSessionBinding(root, actual.sessionID)
          if (binding === undefined) throw new Error("Unregistered chat")
          const context = await ensureRegisteredWorkerContext(ctx, root, binding)
          return { content: contextJSON(await context.initialStart.run(i.json, actual, i.startId)) }
        },
        options: { codemode: false }
      })
      editor.add({
        name: "writhelm_status",
        description: "Read-only Writhelm registration status on this serve: satellite worker contexts, retained assignments and recovery holds. Counts and identities only; no tokens, proofs, paths or transcripts.",
        input: { type: "object", additionalProperties: false, properties: {} },
        execute: async (_input, actual: ToolContext) => {
          const binding = await registeredSessionBinding(root, actual.sessionID)
          if (binding === undefined) throw new Error("Unregistered chat")
          return { content: contextJSON(await registeredStatus(root)) }
        },
        options: { codemode: false }
      })
    }))
    // Load-time recovery (D5): reconstruct retained worker contexts in the background so a
    // restarted serve re-attaches its assignments before they are needed. Failures stay holds.
    void recoverRegisteredWorkerContexts(ctx, root).catch(() => { /* held recovery never breaks the chat */ })
    // Task E3 redemption sensor (E-d): this serve learns a primary session through
    // session.created 25-72ms before that session's first context assembly (measured on a
    // scratch 2.4.2 serve; receipts e-c-sensor-probe/*-ordering.json). When the new session
    // starts in this location's directory and the service already retains that directory as
    // a project, begin the one-per-session pending redemption: the app's main boundary — the
    // only credentialed caller — completes it through the redeem RPC, and the planner gate's
    // context hook above waits bounded for exactly that entry. Sessions with a parent
    // (workers, subagents) and unregistered projects never begin one, so ordinary chats keep
    // the zero-cost unregistered cut.
    const redemptionWatch = new AbortController()
    registrations.push({ dispose: async () => redemptionWatch.abort() })
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe<"session.created">({ types: ["session.created"], signal: redemptionWatch.signal })) {
          if (event.type !== "session.created") continue
          const sessionID = event.data.sessionID
          const directory = event.data.location?.directory
          if (event.data.parentID !== undefined || typeof sessionID !== "string" || typeof directory !== "string") continue
          let own = false
          try { own = await fs.realpath(directory) === serveDirectory } catch { continue }
          if (!own) continue
          try {
            const status = await projectStatusPlanner(root, serveDirectory, { directory })
            if (status.registered) beginSessionRedemption(sessionID)
          } catch { /* no trusted project answer: no pending redemption, the gate keeps the honest cut */ }
        }
      } catch { /* the watch never breaks the runtime */ }
    })()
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
