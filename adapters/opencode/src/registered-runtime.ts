// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomUUID } from "node:crypto"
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
import { nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import { exactJSON } from "./strict-json.js"
import {
  ensureRegisteredWorkerContext, recoverRegisteredWorkerContexts, registeredAssignmentPreflight,
  registeredAssignmentResolver, registeredAssignmentRole, registeredPlannerActivityFor, registeredStatus,
  satelliteOwnServe, satelliteRegisteredAssignment,
  refreshRegisteredWorkerDelegates, ensureRegisteredWorkerDelegatesCurrent, currentRegisteredWorkerDelegates,
  waitForSatelliteWorkerContext, type RegisteredAssignment, type RegisteredWorkerContext
} from "./registered-workers.js"
import { controlPlaneOnlyInstallation, projectStatusPlanner, beginSessionRedemption, awaitSessionRedemption } from "./planner-registration-server.js"
import { hasSatelliteTrustedBootstrap, registerRegisteredPlanningTools } from "./registered-planning.js"
import { addPlannerCycleTools, type PlannerCycleCallContext } from "./native-runtime.js"
import { ProjectPreparation, ProjectPreparationHold } from "./project-preparation.js"
import { retainAndPublishReviewInputs, originalReviewInputJudgment } from "./native-review-inputs.js"
import { sendContext } from "./native-context-protocol.js"
import { ClientAdmission, OwnerOrderRpc } from "./primary-rpc.js"
import { OwnerOrderHold, NativeOwnerOrder } from "./native-owner-order.js"
import { listWorkRecords } from "./native-launch-admission.js"
import { readLaunchOrderSummary } from "./order-open-delivery.js"
import { userSessionID } from "./native-session-creation.js"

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

const ASSIGNMENT_GATE_OPS = new Set(["bind_assignment", "rebind_assignment", "replace_isolated_assignment"])
const isLaunchAdmissionOp = (op: unknown, payload: any): boolean =>
  op === "reserve_assignment" || (typeof op === "string" && ASSIGNMENT_GATE_OPS.has(op)) ||
  (op === "request_native_transition" && ["start", "resume"].includes(payload?.transition))

/** The 15 planner-cycle tools supplied by the shared addPlannerCycleTools factory. */
export const SATELLITE_CYCLE_TOOL_NAMES = [
  "writhelm_prepare_project", "writhelm_prepare_task", "writhelm_prepare_staged_task", "writhelm_resume_task",
  "writhelm_prepare_checks", "writhelm_project_checks", "writhelm_prepare_dispatch", "writhelm_activate_dispatch",
  "writhelm_activate_candidate", "writhelm_prepare_review_inputs", "writhelm_resume_review_inputs",
  "writhelm_start_candidate_review", "writhelm_candidate_review_report", "writhelm_recovery_status",
  "writhelm_request_launch_order",
] as const

/** Model-provider input schemas must not carry `$ref` indirection chains into `oneOf`/`anyOf`:
 * Moonshot's flavored-schema validator rejects non-recursive `$ref` DAGs (e.g. `#/$defs/core-codec-v1--reference`
 * -> `oneOf` of `$ref`s, or `work-model2--source`) as `detected infinite recursion without termination condition`
 * (measured 2026-12-23 on stand k3.2-flash HTTP 400, first on `stages.items.inputs.items`, also on
 * `inheritedDecisionReferences.items` and previously on work `payload.data`). Macro-expanding an acyclic local
 * `$ref` graph into plain tree JSON Schema is validation-identical (measured 52,000 generated inputs across all
 * 26 satellite schemas: 0 mismatches in both Ajv and validateModelContract; max depth 10, max nodes 305) and is
 * accepted by Moonshot (`k3.2-flash` HTTP 200 for all 26 together). Domain validators still use their original
 * `$defs` schemas; only the `tool.input` descriptor handed to the model-facing tool registry is expanded. */
export function inlineModelInputSchema(schema: unknown): Record<string, unknown> {
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
  function resolveLocal(doc: Record<string, unknown>, ref: string): unknown {
    if (!ref.startsWith("#/")) throw new Error("model input $ref must be a local JSON pointer: " + ref)
    let cur: unknown = doc
    for (const raw of ref.slice(2).split("/")) {
      const key = raw.replaceAll("~1", "/").replaceAll("~0", "~")
      if (!isObj(cur) || !Object.hasOwn(cur, key)) throw new Error("model input $ref cannot be resolved: " + ref)
      cur = cur[key]
    }
    return cur
  }
  function expandKeyword(k: string, v: unknown, doc: Record<string, unknown>, stack: readonly string[]): unknown {
    if (k === "properties" || k === "patternProperties" || k === "dependentSchemas") {
      if (!isObj(v)) return v
      const mapped: Record<string, unknown> = {}
      // Property names are data: "$ref" or "$defs" inside a property map is never treated as a keyword.
      for (const [prop, sub] of Object.entries(v)) mapped[prop] = expand(sub, doc, stack)
      return mapped
    }
    if (k === "oneOf" || k === "anyOf" || k === "allOf" || k === "prefixItems")
      return Array.isArray(v) ? v.map(item => expand(item, doc, stack)) : v
    if (k === "items" || k === "additionalProperties" || k === "unevaluatedProperties" || k === "unevaluatedItems" ||
      k === "not" || k === "if" || k === "then" || k === "else")
      return isObj(v) ? expand(v, doc, stack) : v
    return v
  }
  function expand(node: unknown, doc: Record<string, unknown>, stack: readonly string[]): unknown {
    if (!isObj(node)) return node
    if (typeof node.$ref === "string") {
      const ref = node.$ref
      if (stack.includes(ref)) throw new Error("model input $ref cycle is not supported on the model surface: " + ref)
      const target = expand(resolveLocal(doc, ref), doc, [...stack, ref])
      const siblings: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(node)) if (k !== "$ref") siblings[k] = expandKeyword(k, v, doc, stack)
      if (Object.keys(siblings).length === 0) return target
      return { allOf: [target], ...siblings }
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(node)) {
      if (k === "$defs" || k === "definitions") continue
      out[k] = expandKeyword(k, v, doc, stack)
    }
    return out
  }
  if (!isObj(schema)) throw new Error("model input schema must be an object")
  return expand(schema, schema, []) as Record<string, unknown>
}

const closedRpcInput = (value: unknown, keys: string): Record<string, unknown> | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return Object.keys(value).sort().join(",") === keys ? value as Record<string, unknown> : undefined
}

export interface RegisteredSessionsRuntime { dispose(): Promise<void> }

export interface RegisteredSatelliteRuntimeDeps {
  ensureWorkerContext?: (ctx: Plugin.Context, root: string, binding: RegisteredSessionBinding) => Promise<RegisteredWorkerContext>
}

/** Promise-context core of the satellite layer: the session-keyed context gate plus the work
 * tools it exposes. Every fallible step degrades honestly — an unreadable custody leaves the
 * event untouched for that request (the per-execute resolver still refuses execution), and a
 * failed read-reference store leaves work reads in canonical mode — never a broken chat. */
export async function registerRegisteredSessionsRuntime(ctx: Plugin.Context, root: string,
  deps: RegisteredSatelliteRuntimeDeps = {}): Promise<RegisteredSessionsRuntime> {
  if (typeof root !== "string" || !path.isAbsolute(root)) throw new Error("registered-session runtime requires an absolute primary root")
  // New plugin scope activation publishes this module generation's domain functions/classes into the
  // process-global delegate box so long-lived contexts/frontiers survive hot-swap with fresh logic.
  refreshRegisteredWorkerDelegates()
  const registrations: Array<{ dispose(): Promise<void> }> = []
  const ensureContext = deps.ensureWorkerContext ?? ensureRegisteredWorkerContext
  const serveDirectory = await fs.realpath(ctx.location.directory)
  // Satellite-owned operational custody inside the trusted primary root — the placement the
  // desktop main process already uses for import-owner — kept outside this serve's coding tree.
  // Two serves sharing one primary root serialize through the custody's own exclusive lock;
  // a lost race refuses that one command honestly (the model retries the same retained bytes).
  const requests = new LinuxWorkRequestCustody(path.join(root, "satellite-requests"), [serveDirectory])
  const orderReadStorage = new LinuxNativeCustody(path.join(root, "owner-orders"), [serveDirectory])
  const orderOpenStorage = new LinuxNativeCustody(path.join(root, "order-open-delivery"), [serveDirectory])
  let orderReadStorageInit: Promise<void> | undefined
  const initOrderReadStorage = () => orderReadStorageInit ??= orderReadStorage.initialize()
    .catch(error => { orderReadStorageInit = undefined; throw error })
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
    const registeredToolNames = new Set<string>()
    let instructionSurfaceComplete = false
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
      if (instructionSurfaceComplete) {
        event.system.push({ type: "text", text: primaryInstructions + "\nCanonical projectId: " + binding.projectId })
        try {
          await initOrderReadStorage()
          const summary = await readLaunchOrderSummary(new NativeOwnerOrder(orderReadStorage, {
            storeId: binding.storeId, projectId: binding.projectId,
            controllerId: binding.controllerId, sessionID: binding.sessionId,
          }))
          if (summary.proposalId !== null || summary.selectedProposalId !== null) {
            const stateLabel = summary.selected ? "OWNER_ORDER_ALREADY_SELECTED" : "AWAITING_OWNER_LAUNCH_ORDER_CHOICE"
            const text = stateLabel === "OWNER_ORDER_ALREADY_SELECTED"
              ? `Live launch-order state for this exact chat (read this turn from retained owner-order custody; overrides generic prompt or continuation boilerplate about obtaining a launch-order choice): ${contextJSON({ state: stateLabel, ...summary })}. ` +
                "The owner ALREADY chose this launch order. Treat any step telling you to obtain the owner's native launch-order choice as ALREADY SATISFIED. " +
                "Do NOT ask the owner to choose again, do NOT say the choice is missing, and do NOT create a new proposal to get a panel. " +
                `If the owner asks to open or show the launch-order panel, call writhelm_open_approval with requestId "${summary.proposalId}" (opens the existing panel without creating a proposal or submitting a choice). ` +
                "Workers starting is a separate canonical dispatch/deployment matter: check writhelm_recovery_status dispatchFrontiers for actual execution holds and report them honestly."
              : `Live launch-order state for this exact chat (read this turn from retained owner-order custody): ${contextJSON({ state: stateLabel, ...summary })}. ` +
                `No owner launch-order choice is recorded for the current proposal yet. Never submit one yourself; if the owner asks to open the panel, call writhelm_open_approval with requestId "${summary.proposalId}".`
            event.system.push({ type: "text", text })
          }
        } catch { /* operational custody read failure never blocks chat context assembly */ }
      }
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
    // On a trusted bootstrap the satellite surface carries the full planner family: the three
    // work tools plus prepare_worker/start_worker/status, the request lane (when its own schema
    // and delivery dependencies resolve) and the 15 cycle tools from addPlannerCycleTools.
    // writhelm_import_command/import_read stay importer-mode only and are not part of planner
    // instructions. primaryInstructions are delivered verbatim ONLY when every writhelm_* tool
    // they name was actually registered on this serve (instructionSurfaceComplete below).
    const plannerActivityFor = async (actual: ToolContext) => {
      let b: RegisteredSessionBinding | undefined
      try { b = await registeredSessionBinding(root, actual.sessionID) } catch { return undefined }
      if (!b || b.sessionId !== actual.sessionID) return undefined
      if (await plannerLiveBinding(actual.sessionID, b) === undefined) return undefined
      const { activity } = await registeredPlannerActivityFor(root, b)
      return activity
    }
    // Model-input `$ref` expansion at the satellite model-tool boundary only: every editor.add
    // from the planning, work, workSurface and cycle registrations gets a `$ref`-free equivalent
    // `input` descriptor so Moonshot's schema validator accepts the request. Hooks, execution
    // closures and ctx.tool.reload() keep their original ctx identity and `this` receiver.
    const modelInputToolContext = new Proxy(ctx, {
      get(target, prop) {
        if (prop === "tool") return new Proxy(target.tool, {
          get(toolTarget, toolProp) {
            if (toolProp === "transform") {
              return (callback: (editor: unknown) => unknown) => toolTarget.transform(editor => callback(new Proxy(editor as object, {
                get(editorTarget, editorProp) {
                  if (editorProp === "add") return (tool: any) => (editorTarget as { add: (t: unknown) => void }).add(
                    tool && typeof tool === "object" && "input" in tool
                      ? { ...tool, input: inlineModelInputSchema((tool as { input: unknown }).input) } : tool)
                  return Reflect.get(editorTarget, editorProp, editorTarget)
                },
              })))
            }
            return Reflect.get(toolTarget, toolProp, toolTarget)
          },
        })
        return Reflect.get(target, prop, target)
      },
    }) as Plugin.Context
    const planningRegistration = await registerRegisteredPlanningTools(modelInputToolContext, root, serveDirectory, requests, reads, plannerActivityFor)
    registrations.push(planningRegistration)
    for (const name of planningRegistration.addedTools) registeredToolNames.add(name)
    const assignmentResolver = registeredAssignmentResolver(root, requests, resolver)
    registrations.push(await registerConnectedWorkTools(modelInputToolContext, assignmentResolver, registeredAssignmentPreflight(), reads,
      async (raw: string, actual: ToolContext) => {
        let command: any
        try { command = exactJSON(raw, nativeUnavailable) } catch { return }
        const op = command?.operation, p = command?.payload ?? {}
        let binding: RegisteredSessionBinding | undefined
        try { binding = await registeredSessionBinding(root, actual.sessionID) }
        catch (error) {
          if (isLaunchAdmissionOp(op, p)) throw error
          return
        }
        if (!binding || binding.sessionId !== actual.sessionID) return
        if (await plannerLiveBinding(actual.sessionID, binding) === undefined) nativeUnavailable()
        if (isLaunchAdmissionOp(op, p)) {
          const context = await ensureContext(ctx, root, binding)
          if (op === "reserve_assignment") {
            await context.launchAdmission.preparation({ task: p.task, manifest: p.manifest, profile: p.profile, resources: p.resources,
              reviewSubjects: p.reviewSubjects }, actual.signal)
          } else if ((typeof op === "string" && ASSIGNMENT_GATE_OPS.has(op)) ||
            (op === "request_native_transition" && ["start", "resume"].includes(p.transition))) {
            await context.launchAdmission.assignment({ projectId: binding.projectId, id: p.assignmentId }, p.expectedGeneration, actual.signal)
          }
          await context.plannerActivity.before(raw)
        } else {
          // Non-launch commands use the same per-controller planner-activity singleton
          // (registeredPlannerActivityFor is the exact instance context.plannerActivity wraps
          // in I1) without forcing full worker-context construction for a journal write.
          const { activity } = await registeredPlannerActivityFor(root, binding)
          await activity.before(raw)
        }
      },
      async (raw: string, reply: string, actual: ToolContext) => {
        // Only a bound planner wrote planner-intent in beforeLaunch above; non-planner and
        // worker commands never entered NativePlannerActivity and must not be settled into it.
        const binding = await registeredSessionBinding(root, actual.sessionID).catch(() => undefined)
        if (!binding || binding.sessionId !== actual.sessionID) return
        let command: any
        try { command = exactJSON(raw, nativeUnavailable) } catch { return }
        if (isLaunchAdmissionOp(command?.operation, command?.payload)) {
          const context = await ensureContext(ctx, root, binding)
          await context.plannerActivity.after(raw, reply)
        } else {
          const { activity } = await registeredPlannerActivityFor(root, binding)
          await activity.after(raw, reply)
        }
      },
      async (actual: ToolContext) => {
        const found = await satelliteRegisteredAssignment(root, actual.sessionID)
        if (found?.context === undefined) throw new Error("Unbound native context observation")
        return await found.context.assignmentDescriptor(actual)
      }))
    for (const name of ["writhelm_work_command", "writhelm_work_read", "writhelm_work_contract"]) registeredToolNames.add(name)
    // Planner worker surface (B2): prepare/start run the governed machinery of this chat's own
    // satellite worker context; status is read-only over retained custody. Every handler
    // re-verifies the registration binding per execute (the double gate behind the context
    // hook), and plugin tools carry options:{codemode:false} (the B0 production shape).
    registrations.push(await modelInputToolContext.tool.transform(editor => {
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
          const context = await ensureContext(ctx, root, binding)
          const caller = await context.registry.resolve(actual)
          if (caller?.scope !== "controller" || actual.sessionID !== binding.sessionId) nativeUnavailable()
          await context.registry.sourceIdentity(actual.sessionID, actual.signal)
          const view = await context.resolvePreparationView()
          if (view.preparations === undefined)
            return { content: contextJSON({ phase: "preparation-held", reason: view.preparationHeldReason ?? "No passive deployment profile is configured; service/native qualification is not inferred" }) }
          return { content: contextJSON(await view.preparations.run(i.json, actual, i.preparationId)) }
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
          const context = await ensureContext(ctx, root, binding)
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
    for (const name of ["writhelm_prepare_worker", "writhelm_start_worker", "writhelm_status"]) registeredToolNames.add(name)
    // Planner cycle surface (15 tools through the shared governed factory): per-execute binding
    // and live-session resolution by actual.sessionID (H1-10, never captured per location).
    if (await hasSatelliteTrustedBootstrap(root, serveDirectory)) {
      try {
        const resolveBoundCycle = async (actual: ToolContext): Promise<{ binding: RegisteredSessionBinding; context: RegisteredWorkerContext }> => {
          let b: RegisteredSessionBinding | undefined
          try { b = await registeredSessionBinding(root, actual.sessionID) } catch { nativeUnavailable() }
          if (!b || b.sessionId !== actual.sessionID || await plannerLiveBinding(actual.sessionID, b) === undefined) nativeUnavailable()
          const context = await ensureContext(ctx, root, b)
          await context.cycleReady.catch(() => {})
          return { binding: b, context }
        }
        const preparationCallerFor = async (context: RegisteredWorkerContext, b: RegisteredSessionBinding, actual: ToolContext) => {
          if (!await context.registry.controllerPlanningAdmission(actual.sessionID, actual.signal)) nativeUnavailable()
          const work = await context.registry.resolve(actual)
          if (work?.scope !== "controller" || work.projectID !== b.projectId) nativeUnavailable()
          const preparationScope = context.preparationScope
          if (!preparationScope) throw new ProjectPreparationHold("PROJECT_REPOSITORY_ADAPTER_UNAVAILABLE")
          if (context.witness) {
            const serve = await satelliteOwnServe(ctx)
            return { work, scope: preparationScope,
              preparation: new ProjectPreparation(preparationScope, context.custody, context.witness, serve.client, context.plannerActivity) }
          }
          const preparation = context.projectPreparation
          if (!preparation) throw new ProjectPreparationHold("PROJECT_REPOSITORY_ADAPTER_UNAVAILABLE")
          return { work, preparation, scope: preparationScope }
        }
        const cyclePreparationCaller = async (actual: ToolContext) => {
          const { binding: b, context } = await resolveBoundCycle(actual)
          return preparationCallerFor(context, b, actual)
        }
        const satelliteRecordReviewInputs = async (value: any, actual: ToolContext, resume: boolean) => {
          const { binding: b, context } = await resolveBoundCycle(actual)
          const { work } = await preparationCallerFor(context, b, actual)
          const knowledge = await context.registry.planningKnowledgeChannel(actual)
          const scope = { projectId: b.projectId, sessionID: actual.sessionID, planRefJSON: value.planRefJSON, assemblyId: value.assemblyId, checkPlanId: value.checkPlanId }
          const rationale = resume ? await originalReviewInputJudgment(scope, context.custody) : value.rationale
          const proposal = await context.registry.candidateReviewInputPreparation(actual.sessionID, value.planRefJSON, value.assemblyId, value.checkPlanId, rationale, actual.signal)
          return { content: contextJSON(await retainAndPublishReviewInputs(scope, rationale, proposal, context.custody, work, knowledge, actual.signal)) }
        }
        const getContext = async (actual: ToolContext): Promise<PlannerCycleCallContext> => {
          ensureRegisteredWorkerDelegatesCurrent()
          const { binding: b, context } = await resolveBoundCycle(actual)
          await context.resolvePreparationView().catch(() => undefined)
          return {
            controllerSessionID: b.sessionId,
            nativeProjectId: await context.resolveNativeProjectId(),
            candidateDelivery: undefined,
            dispatch: undefined,
            registry: context.registry,
            custody: context.custody,
            deployment: context.deployment,
            launchAdmission: context.launchAdmission,
            canonicalDispatch: context.canonicalDispatch,
            canonicalCandidate: context.canonicalCandidate,
            candidateReview: context.candidateReview,
            roles: context.roles,
            plannerWait: context.plannerWait,
            refreshProjectChecks: () => context.refreshProjectChecks(),
            get projectCheckProfile() { try { return context.getProjectChecks().profile } catch { return undefined } },
            get projectCheckProfileDigest() { try { return context.getProjectChecks().digest } catch { return null } },
            get workerRecoveryState() { return context.getRecoveryObservation().selectedWorkerObservation },
            get workerRecoveryStage() { return context.getRecoveryObservation().workerRecoveryStage },
            get workerReconstruction() { return context.getRecoveryObservation().lastWorkerReconstruction },
            orderCustody: context.orderCustody,
            orderOpenCustody: orderOpenStorage,
            orderScope: { storeId: b.storeId, projectId: b.projectId, controllerId: b.controllerId, sessionID: b.sessionId },
            get orderStatus() { return context.orderStatus },
            get preparationHeldReason() { return context.preparationHeldReason },
          }
        }
        const cycleRegistration = await modelInputToolContext.tool.transform(editor => {
          addPlannerCycleTools(editor, { preparationCaller: cyclePreparationCaller, recordReviewInputs: satelliteRecordReviewInputs, getContext,
            prepareProjectChecks: (scope, deployment, custody, intentId, recipes, nativeProjectId, options) =>
              currentRegisteredWorkerDelegates().prepareProjectChecks(scope, deployment, custody, intentId, recipes, nativeProjectId, options) })
        })
        try { await ctx.tool.reload() } catch (error) {
          await cycleRegistration.dispose().catch(() => { /* best-effort cleanup of unconfirmed transform */ })
          throw error
        }
        registrations.push(cycleRegistration)
        for (const name of SATELLITE_CYCLE_TOOL_NAMES) registeredToolNames.add(name)
      } catch {
        process.stderr.write("Writhelm satellite cycle tools unavailable on this serve\n")
      }
    }
    // Per-location experimental.idle delegation to the singleton roles/plannerWait of the
    // owning controller context. Location dispose only removes this hook — never close()es
    // the singleton context or roles shared with other locations (and never context hooks).
    registrations.push(await ctx.session.hook("experimental.idle", async event => {
      try {
        let b: RegisteredSessionBinding | undefined
        try { b = await registeredSessionBinding(root, event.sessionID) } catch { return }
        if (b && b.sessionId === event.sessionID && await plannerLiveBinding(event.sessionID, b) !== undefined) {
          const context = await ensureContext(ctx, root, b)
          await context.cycleReady.catch(() => {})
          await context.roles.onIdle(event, sid => context.plannerWait.afterIdle(sid))
          return
        }
        const found = await satelliteRegisteredAssignment(root, event.sessionID).catch(() => undefined)
        if (found?.context !== undefined) {
          const context = found.context
          await context.roles.onIdle(event, sid => context.plannerWait.afterIdle(sid))
        }
      } catch { /* idle continuation never throws into the host loop */ }
    }))
    // Native owner-order RPC for the native UI surfaces (never a model tool). Session and
    // binding resolve per call; task reads use the controller's agent-token contextChannel and
    // are digest-verified before being rendered, exactly like the desktop main order view.
    try {
      if (ctx.rpc && typeof ctx.rpc.register === "function") {
        const sessionIdPattern = /^ses_[A-Za-z0-9_-]{1,128}$/, hex64 = /^[0-9a-f]{64}$/
        const resolveOrderBindingAndContext = async (sessionID: unknown, _signal: AbortSignal):
          Promise<{ b: RegisteredSessionBinding; context: RegisteredWorkerContext } | { code: string }> => {
          if (typeof sessionID !== "string" || !sessionIdPattern.test(sessionID)) return { code: "INVALID_INPUT" }
          let b: RegisteredSessionBinding | undefined
          try { b = await registeredSessionBinding(root, sessionID) } catch { return { code: "UNAVAILABLE" } }
          if (!b || b.sessionId !== sessionID) return { code: "FORBIDDEN" }
          if (await plannerLiveBinding(sessionID, b) === undefined) return { code: "STALE_SESSION" }
          const context = await ensureContext(ctx, root, b)
          await context.cycleReady.catch(() => {})
          return { b, context }
        }
        type PendingOrder = NonNullable<Awaited<ReturnType<NativeOwnerOrder["pending"]>>>
        const loadFreshOrderView = async (b: RegisteredSessionBinding, context: RegisteredWorkerContext, signal: AbortSignal):
          Promise<{ pending?: PendingOrder; pageJSON: string } | { code: string }> => {
          const pending = await context.order.pending()
          if (pending === undefined) return { pageJSON: "" }
          try {
            const channel = await context.registry.contextChannel(b.sessionId, signal)
            if (channel.scope !== "controller" || channel.projectID !== b.projectId) return { code: "STALE_VIEW" }
            const records: string[] = []
            for (const task of pending.selection.tasks) {
              const ref = exactJSON(task.taskJSON, nativeUnavailable)
              if (ref?.family !== "task-revisions" || ref.key?.projectId !== b.projectId ||
                typeof ref.key?.taskId !== "string" || typeof ref.digest !== "string" || !hex64.test(ref.digest)) return { code: "STALE_VIEW" }
              const reply = await sendContext(channel, "reads", contextJSON({ formatVersion: 2, projectId: b.projectId,
                operation: "read_task_revisions", subject: { key: ref.key, digest: ref.digest } }), signal)
              if (reply?.kind !== "read" || reply.data?.family !== "task-revisions" ||
                contextJSON(reply.data.key) !== contextJSON(ref.key) ||
                createHash("sha256").update(contextJSON(reply.data)).digest("hex") !== ref.digest) return { code: "STALE_VIEW" }
              records.push(contextJSON(reply))
            }
            return { pending, pageJSON: contextJSON({ ...pending, records }) }
          } catch { return { code: "STALE_VIEW" } }
        }
        /** Shared P72 control core: resolve the binding, re-read the CURRENT owner decision and
         * CAS it against the digest the window rendered, then write/lift the dispatch hold.
         * The window never pins a worker, credential or admission claim — only its own last
         * rendered decision. */
        const setDispatchHold = async (input: unknown, held: boolean): Promise<{ ok: boolean; code: string }> => {
          const obj = closedRpcInput(input, "expectedDecision,sessionID")
          if (!obj || typeof obj.sessionID !== "string" || typeof obj.expectedDecision !== "string" ||
            !(obj.expectedDecision === "" || hex64.test(obj.expectedDecision))) return { ok: false, code: "INVALID_INPUT" }
          try {
            const signal = AbortSignal.timeout(30000)
            const r = await resolveOrderBindingAndContext(obj.sessionID, signal)
            if ("code" in r) return { ok: false, code: r.code }
            const current = await r.context.order.current()
            if (obj.expectedDecision !== current.decisionDigest) return { ok: false, code: "STALE_VIEW" }
            // Deterministic body per state: an idempotent repeat is byte-identical (retain is a
            // no-op), a flip goes through replace pinned to the digest of the record we just
            // read — never a blind overwrite of a hold another writer changed.
            const holdKey = contextJSON({ sessionID: r.b.sessionId })
            const holdBody = contextJSON({ formatVersion: 1, kind: "dispatch-hold-v1", sessionID: r.b.sessionId,
              proposalId: current.selection.proposalId, held })
            const previous = await r.context.custody.read("dispatch-hold", holdKey)
            if (previous === undefined) await r.context.custody.retain("dispatch-hold", holdKey, holdBody)
            else if (previous !== holdBody) await r.context.custody.replace("dispatch-hold", holdKey,
              createHash("sha256").update(previous).digest("hex"), holdBody)
            if (!held) try { r.context.wakeOrder() } catch { /* best-effort nudge; the timer also reconciles */ }
            return { ok: true, code: "OK" }
          } catch (error) {
            if (error instanceof OwnerOrderHold && error.code === "OWNER_ORDER_REQUIRED") return { ok: false, code: "STALE_VIEW" }
            return { ok: false, code: error instanceof OwnerOrderHold && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "UNAVAILABLE" }
          }
        }
        const rpcHandle = await ctx.rpc.register(OwnerOrderRpc, {
          view: async (input) => {
            const obj = closedRpcInput(input, "sessionID")
            if (!obj) return { ok: false, code: "INVALID_INPUT", pageJSON: "" }
            const signal = AbortSignal.timeout(30000)
            try {
              const r = await resolveOrderBindingAndContext(obj.sessionID, signal)
              if ("code" in r) return { ok: false, code: r.code, pageJSON: "" }
              const v = await loadFreshOrderView(r.b, r.context, signal)
              if ("code" in v) return { ok: false, code: v.code, pageJSON: "" }
              return { ok: true, code: "OK", pageJSON: v.pageJSON }
            } catch (error) {
              try {
                // Bounded module line:col frames only — never paths, messages or tokens.
                const frames = String((error as { stack?: unknown })?.stack ?? "").split("\n")
                  .map(l => l.match(/\/build\/src\/([a-z0-9-]+\.js:\d+:\d+)/)?.[1] ?? "").filter(Boolean).slice(0, 8)
                if (frames.length) process.stderr.write("Writhelm owner-order view held at: " + frames.join(" ") + "\n")
              } catch { /* diagnostics never mask a refusal */ }
              return { ok: false, code: "UNAVAILABLE", pageJSON: "" }
            }
          },
          select: async (input) => {
            const obj = closedRpcInput(input, "expectedDecision,proposalDigest,proposalId,sessionID")
            if (!obj || typeof obj.proposalId !== "string" || !uuidPattern.test(obj.proposalId) ||
              typeof obj.proposalDigest !== "string" || !hex64.test(obj.proposalDigest) ||
              typeof obj.expectedDecision !== "string" || !(obj.expectedDecision === "" || hex64.test(obj.expectedDecision)) ||
              typeof obj.sessionID !== "string") return { ok: false, code: "INVALID_INPUT" }
            const proposalId = obj.proposalId, proposalDigest = obj.proposalDigest, expectedDecision = obj.expectedDecision
            const signal = AbortSignal.timeout(30000)
            try {
              const r = await resolveOrderBindingAndContext(obj.sessionID, signal)
              if ("code" in r) return { ok: false, code: r.code }
              const v = await loadFreshOrderView(r.b, r.context, signal)
              if ("code" in v) return { ok: false, code: v.code }
              if (!v.pending) return { ok: false, code: "STALE_VIEW" }
              if (v.pending.selection.proposalId !== proposalId || v.pending.proposalDigest !== proposalDigest ||
                (v.pending.expectedDecision ?? "") !== expectedDecision) return { ok: false, code: "STALE_VIEW" }
              await r.context.order.select(proposalId, proposalDigest, expectedDecision || null)
              try { r.context.wakeOrder() } catch { /* best-effort nudge; timer also reconciles */ }
              return { ok: true, code: "OK" }
            } catch (error) {
              return { ok: false, code: error instanceof OwnerOrderHold && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "UNAVAILABLE" }
            }
          },
          wake: async (input) => {
            const obj = closedRpcInput(input, "sessionID")
            if (!obj || typeof obj.sessionID !== "string") return { ok: false, code: "INVALID_INPUT" }
            try {
              const r = await resolveOrderBindingAndContext(obj.sessionID, AbortSignal.timeout(30000))
              if ("code" in r) return { ok: false, code: r.code }
              r.context.wakeOrder()
              return { ok: true, code: "OK" }
            } catch { return { ok: false, code: "UNAVAILABLE" } }
          },
          /** P72 implementation status: a read-only D10 projection of the CURRENT selected order.
           * Per-task state comes from the exact canonical assignment records launch admission
           * reads (active/paused/stopped plus pending-transition unknown); worker identities and
           * their session event times are counts/identities/times only — no transcripts, tokens,
           * paths or proofs ever cross this boundary, and no state is inferred that the service
           * did not record. */
          status: async (input) => {
            const obj = closedRpcInput(input, "sessionID")
            if (!obj || typeof obj.sessionID !== "string") return { ok: false, code: "INVALID_INPUT", statusJSON: "" }
            try {
              const signal = AbortSignal.timeout(30000)
              const r = await resolveOrderBindingAndContext(obj.sessionID, signal)
              if ("code" in r) return { ok: false, code: r.code, statusJSON: "" }
              let current: Awaited<ReturnType<NativeOwnerOrder["current"]>> | undefined
              try { current = await r.context.order.current() }
              catch (error) {
                if (!(error instanceof OwnerOrderHold) || error.code !== "OWNER_ORDER_REQUIRED") throw error
              }
              let dispatchHeld = false
              try {
                const holdRaw = await r.context.custody.read("dispatch-hold", contextJSON({ sessionID: r.b.sessionId }))
                if (typeof holdRaw === "string") dispatchHeld = exactJSON(holdRaw, nativeUnavailable)?.held === true
              } catch { /* a hold read failure or malformed record never reports held */ }
              const holds = await r.context.custody.scan("worker-recovery-hold")
                .then(rows => rows.length).catch(() => 0)
              // Frontier holds (2026-12-29 incident: the owner-facing status showed a clean
              // "unknown" while the prepare loop was failing invisibly). Bounded custody-derived
              // counts and task ids; never a completion or authority claim.
              const frontierHolds = await (async () => {
                try {
                  const taskHolds = await r.context.custody.scan("frontier-task-hold")
                  const preparationHeld = await r.context.custody.scan("preparation-held")
                  const restoreHolds = await r.context.custody.scan("dispatch-restore-hold")
                  const taskHoldTasks = [...new Set(taskHolds.map(row => {
                    try { return String(exactJSON(row.raw, nativeUnavailable).taskId) } catch { return "" }
                  }).filter(Boolean))].slice(0, 8)
                  return { taskHolds: taskHolds.length, preparationHeld: preparationHeld.length,
                    restoreHolds: restoreHolds.length, taskHoldTasks }
                } catch { return { taskHolds: 0, preparationHeld: 0, restoreHolds: 0, taskHoldTasks: [] } }
              })()
              if (current === undefined) return { ok: true, code: "OK", statusJSON: contextJSON({
                formatVersion: 1, kind: "owner-order-status-v1", selected: false, proposalId: "",
                dispatchHeld, recoveryHolds: holds, transportListening: true, tasks: [],
                frontierHolds, summary: { total: 0, started: 0, paused: 0, stopped: 0, unknown: 0, notStarted: 0 } }) }
              const channel = await r.context.registry.contextChannel(r.b.sessionId, signal)
              if (channel.scope !== "controller" || channel.projectID !== r.b.projectId) return { ok: false, code: "STALE_VIEW", statusJSON: "" }
              const tasks: Array<Record<string, unknown>> = []
              const summary = { total: 0, started: 0, paused: 0, stopped: 0, unknown: 0, notStarted: 0 }
              let timeLookups = 0
              for (const task of current.selection.tasks) {
                const ref = exactJSON(task.taskJSON, nativeUnavailable)
                if (ref?.family !== "task-revisions" || ref.key?.projectId !== r.b.projectId ||
                  typeof ref.key?.taskId !== "string") nativeUnavailable()
                const rows = await listWorkRecords(channel, r.b.projectId, "assignments", ref.key.taskId, signal)
                const matching = rows.filter(row => contextJSON(row?.payload?.task) === contextJSON(ref.key))
                const states = matching.map(row => String(row?.payload?.state ?? ""))
                const state = states.includes("active") ? "started"
                  : states.includes("paused") ? "paused"
                  : states.includes("stopped") ? "stopped"
                  : matching.some(row => row?.payload?.currentIntent != null) ||
                      states.some(s => s === "pausing" || s === "stopping" || s === "unknown") ? "unknown"
                  : "not-started"
                const workers: string[] = []
                for (const row of matching) {
                  const sid = row?.payload?.execution?.nativeSessionId
                  if (typeof sid === "string" && sid.length > 0 && !workers.includes(sid) && workers.length < 8) workers.push(sid)
                }
                let lastEventAt: number | null = null
                if (timeLookups < 32 && workers.length > 0) {
                  timeLookups++
                  try {
                    const info = await ctx.session.get({ sessionID: workers[0]! })
                    const updated = (info as { time?: { updated?: unknown } })?.time?.updated
                    if (typeof updated === "number" && Number.isFinite(updated)) lastEventAt = updated
                  } catch { /* an unavailable session lookup leaves the time absent, never fails status */ }
                }
                summary.total += matching.length
                if (state === "started") summary.started++
                else if (state === "paused") summary.paused++
                else if (state === "stopped") summary.stopped++
                else if (state === "unknown") summary.unknown++
                else summary.notStarted++
                tasks.push({ taskId: ref.key.taskId, state, workers, lastEventAt })
              }
              return { ok: true, code: "OK", statusJSON: contextJSON({ formatVersion: 1,
                kind: "owner-order-status-v1", selected: true,
                proposalId: current.selection.proposalId, dispatchHeld, recoveryHolds: holds,
                frontierHolds, transportListening: true, tasks, summary }) }
            } catch (error) {
              try {
                // Bounded module line:col frames only — never paths, messages or tokens.
                const frames = String((error as { stack?: unknown })?.stack ?? "").split("\n")
                  .map(l => l.match(/\/build\/src\/([a-z0-9-]+\.js:\d+:\d+)/)?.[1] ?? "").filter(Boolean).slice(0, 8)
                if (frames.length) process.stderr.write("Writhelm owner-order status held at: " + frames.join(" ") + "\n")
              } catch { /* diagnostics never mask a refusal */ }
              return { ok: false, code: "UNAVAILABLE", statusJSON: "" }
            }
          },
          hold: async (input) => await setDispatchHold(input, true),
          release: async (input) => await setDispatchHold(input, false),
          control: async (input) => {
            const obj = closedRpcInput(input, "expectedDecision,sessionID,taskId,transition")
            if (!obj || typeof obj.sessionID !== "string" || typeof obj.expectedDecision !== "string" ||
              !(obj.expectedDecision === "" || hex64.test(obj.expectedDecision)) ||
              typeof obj.taskId !== "string" || !uuidPattern.test(obj.taskId) ||
              obj.transition !== "pause" && obj.transition !== "resume" && obj.transition !== "stop")
              return { ok: false, code: "INVALID_INPUT" }
            const transition = obj.transition as "pause" | "resume" | "stop"
            try {
              const signal = AbortSignal.timeout(30000)
              const r = await resolveOrderBindingAndContext(obj.sessionID, signal)
              if ("code" in r) return { ok: false, code: r.code }
              const current = await r.context.order.current()
              if (obj.expectedDecision !== current.decisionDigest) return { ok: false, code: "STALE_VIEW" }
              const task = current.selection.tasks.find(row => exactJSON(row.taskJSON, nativeUnavailable)?.key?.taskId === obj.taskId)
              if (task === undefined) return { ok: false, code: "STALE_VIEW" }
              const channel = await r.context.registry.contextChannel(r.b.sessionId, signal)
              if (channel.scope !== "controller" || channel.projectID !== r.b.projectId) return { ok: false, code: "STALE_VIEW" }
              const rows = await listWorkRecords(channel, r.b.projectId, "assignments", obj.taskId, signal)
              const ref = exactJSON(task.taskJSON, nativeUnavailable)
              const matching = rows.filter(row => contextJSON(row?.payload?.task) === contextJSON(ref.key))
              // Prior states come from the canonical machine itself (H1BoundaryValidator):
              // pause requires active, resume requires paused, stop allows bound/active/paused.
              // A pending transition on the same assignment refuses as INVALID_TRANSITION — the
              // owner can see the in-flight state in the status projection and retry later.
              const priors: Record<"pause" | "resume" | "stop", readonly string[]> = {
                pause: ["active"], resume: ["paused"], stop: ["bound", "active", "paused"],
              }
              const targets = matching.filter(row => priors[transition].includes(String(row?.payload?.state ?? "")) &&
                row?.payload?.currentIntent == null)
              if (targets.length === 0 || targets.length > 8) return { ok: false, code: "INVALID_TRANSITION" }
              for (const row of targets) {
                const request = contextJSON({ formatVersion: 3, projectId: r.b.projectId, requestKey: randomUUID(),
                  operation: "request_native_transition", payload: { assignmentId: row.key?.id,
                    expectedGeneration: row.payload?.generation, intentId: randomUUID(), correlationId: randomUUID(),
                    transition, checkpoint: null, bodies: [] } })
                const reply = await sendContext(channel, "commands", request, signal)
                if (reply?.kind !== "settled" || reply.outcome?.kind !== "success")
                  return { ok: false, code: reply?.kind === "error" && typeof reply.code === "string" &&
                    /^[A-Z0-9_]{1,64}$/.test(reply.code) ? reply.code : "UNAVAILABLE" }
              }
              return { ok: true, code: "OK" }
            } catch (error) {
              if (error instanceof OwnerOrderHold && error.code === "OWNER_ORDER_REQUIRED") return { ok: false, code: "STALE_VIEW" }
              return { ok: false, code: error instanceof OwnerOrderHold && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "UNAVAILABLE" }
            }
          },
        })
        registrations.push({ async dispose() { try { if (rpcHandle && typeof rpcHandle.dispose === "function") await rpcHandle.dispose() } catch { /* best-effort RPC teardown */ } } })
      }
    } catch { process.stderr.write("Writhelm owner-order UI RPC unavailable on this serve\n") }
    // Native-authenticated UI/server admission on the satellite (H1-SATELLITE-CLIENT-ADMISSION-001,
    // owner approval 2027-01-01: fix both surfaces at once, GUI and TUI). The interface surfaces
    // call ClientAdmission on their OWN serve, but the governed branch that was its only
    // registration point runs exclusively on the serve the trusted bootstrap names — a satellite
    // answered every call with rpc.unavailable, so the import-owner surface retried an admission
    // that could never appear (measured on import-001-live: 175k+ refused calls, zero successes;
    // the native serve cannot take them over either — its only cross-serve attempt failed
    // Session.NotFound because the session lives on the satellite). The satellite answers the
    // same closed contract for exactly the chats its own machinery governs: a registration
    // binding that still matches the live session — the same plannerLiveBinding discipline the
    // E4 gates check per event, with the same open degradation for an unavailable lookup (the
    // calling surface verified the session through its own caller port before this RPC) — plus
    // this chat's own satellite worker context. Nothing is activated or issued here:
    // registration already wrote the binding. Refusals are honestly-labeled thrown errors the
    // caller treats as hard failures, never retryable absences; a load-time failure degrades to
    // an absent RPC, never to a failed plugin load.
    try {
      // P1 (H1-PLANNER-REGISTRATION-001, owner approval 2026-12-20): a control-plane-only
      // installation (A5) never hosts the governed admission RPC on any serve — its bootstrap
      // names a native registration file that never exists, and the import-owner surface
      // settles honestly there. Only a full installation hosts the satellite admission.
      if (ctx.rpc && typeof ctx.rpc.register === "function"
        && !await controlPlaneOnlyInstallation(root, ctx.location.directory)) {
        const admissionHandle = await ctx.rpc.register(ClientAdmission, {
          admitController: async (input: unknown) => {
            if (!input || typeof input !== "object" || Object.keys(input).join(",") !== "sessionID") nativeUnavailable()
            const sessionID = (input as { sessionID: unknown }).sessionID
            if (typeof sessionID !== "string" || !userSessionID(sessionID)) nativeUnavailable()
            let bound: RegisteredSessionBinding | undefined
            try { bound = await registeredSessionBinding(root, sessionID) }
            catch { throw new Error("Writhelm admission held: enrollment custody unavailable") }
            if (bound === undefined) throw new Error("Writhelm admission refused: this chat is not a registered planner")
            if (await plannerLiveBinding(sessionID, bound) === undefined)
              throw new Error("Writhelm admission refused: this chat diverged from its registration")
            await ensureContext(ctx, root, bound)
            return { kind: "governed-planning", role: "controller", sessionID, projectId: bound.projectId }
          },
        })
        registrations.push({ async dispose() {
          try { if (admissionHandle && typeof admissionHandle.dispose === "function") await admissionHandle.dispose() }
          catch { /* best-effort RPC teardown */ }
        } })
      }
    } catch { process.stderr.write("Writhelm client-admission RPC unavailable on this serve\n") }
    // Anti-lying instruction gate: instructions are delivered verbatim if and only if every
    // writhelm_* tool they name was actually registered on this serve.
    const instructionNamedTools = [...new Set([...primaryInstructions.matchAll(/writhelm_[a-z_]+/g)].map(match => match[0]))]
    instructionSurfaceComplete = instructionNamedTools.every(name => registeredToolNames.has(name))
    if (!instructionSurfaceComplete) process.stderr.write("Writhelm satellite planner surface incomplete on this serve; planner instructions withheld\n")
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
      refreshRegisteredWorkerDelegates()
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
