// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import type { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { isLosslessNumber } from "lossless-json"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { boundedPlanningKnowledgeChannel, planningKnowledgeCommands, planningKnowledgeReads,
  type BoundWorkChannel, type WorkRequestCustody } from "./connected-tools.js"
import { registeredSessionBinding, type RegisteredSessionBinding } from "./registered-sessions.js"
import { ModelReads, ModelReadFault } from "./model-read.js"
import { ModelKnowledge, ReviewPreparationHold } from "./model-knowledge.js"
import { operationSchema, typedKnowledgeReadInput, typedReadInput, modelContractHelp } from "./model-contracts.js"
import { selectedContractSchemas } from "./contract-release.js"
import { ReviewDisplayCustody } from "./review-display-custody.js"
import { ApprovalDelivery } from "./approval-delivery.js"
import { OrderOpenDelivery, openOrderPanelByTarget, formatOrderOpenContent, ORDER_OPEN_UNKNOWN_TARGET_MESSAGE } from "./order-open-delivery.js"
import { selectReviewDisplay } from "./review-display.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import type { NativePlannerActivity } from "./native-planner-progress.js"

/** Planner request-lane on the registered satellite (H1-PLANNER-REQUEST-LANE-001): the
 * knowledge-read / propose / review / open-approval / schema tools a registered chat's
 * instructions already promise, dispatched through a per-binding planning-knowledge channel
 * built from the SAME registration records the work tools use — the scoped agent key, the
 * service origin it was minted for, and satellite custody roots inside the trusted primary
 * root. The service independently re-authenticates every request at current H (the agent
 * credential's {READ, PLAN, PROPOSE} grants cover exactly this operation family), so this
 * layer adds surfaces, never authority. Every dependency resolves from the primary root the
 * satellite already trusts; any failure degrades to "no planning tools on this serve",
 * never to a broken plugin load. */

/** The trusted automatic bootstrap's closed key set — the same eight keys the register RPC's
 * service channel and automaticSatelliteServe read. */
const bootstrapKeys = ["formatVersion", "storeId", "serviceOrigin", "nativeOrigin", "nativeRegistrationFile",
  "enrollmentProof", "clientPolicyFile", "schemas"] as const

/** The trusted automatic bootstrap's custody and current raw record, validated against the
 * closed eight-key shape and formatVersion 1. This is the single trust criterion shared by the
 * request lane and the cycle tool surface: absent record returns undefined, while a corrupt or
 * unreadable bootstrap throws to the caller's own catch. */
export async function readSatelliteTrustedBootstrap(root: string, serveDirectory: string): Promise<{ bootstrap: LinuxNativeCustody; raw: string } | undefined> {
  const bootstrap = new LinuxNativeCustody(path.join(root, "bootstrap"), [serveDirectory])
  await bootstrap.initialize()
  const raw = await bootstrap.read("automatic-bootstrap", "current")
  if (raw === undefined) return undefined
  const cfg = closedObject(exactJSON(raw, () => { throw new Error("bootstrap integrity") }), bootstrapKeys)
  if (!isLosslessNumber(cfg.formatVersion) || cfg.formatVersion.value !== "1") throw new Error("bootstrap integrity")
  return { bootstrap, raw }
}

/** Quiet boolean view of the trusted bootstrap criterion for registration gating. */
export async function hasSatelliteTrustedBootstrap(root: string, serveDirectory: string): Promise<boolean> {
  try { return (await readSatelliteTrustedBootstrap(root, serveDirectory)) !== undefined } catch { return false }
}

/** Custody identity of this chat's planning-knowledge lane: the registration's exact
 * store/project/controller/session, in the same JSON shape the work channel's identity uses,
 * under its own lane name so retained knowledge commands never collide with work requests. */
const planningIdentity = (binding: RegisteredSessionBinding) =>
  contextJSON([binding.storeId, binding.projectId, binding.controllerId, binding.sessionId, "registered-satellite-knowledge-v1"])

/** The nonsecret read scope ModelReads and ModelKnowledge derive intent identities and read
 * references from — the exact closed shape the governed registry hands its channels. */
const planningReadBinding = (binding: RegisteredSessionBinding) =>
  contextJSON({ storeId: binding.storeId, projectId: binding.projectId, controllerId: binding.controllerId,
    sessionID: binding.sessionId, principalId: binding.principalId, scope: "controller", delegationId: null,
    assignmentId: null, executionGeneration: null, bindingJSON: null })

/** The per-binding planning channel: the bounded knowledge channel (commands+reads custody
 * discipline, ready-review retention) plus the registration binding it was resolved from. */
export interface RegisteredPlanningChannel extends BoundWorkChannel {
  readonly binding: RegisteredSessionBinding
}

/** Per-execute planning resolver: the registration binding is re-read from enrollment custody
 * on EVERY resolve — never cached per session — so a registration removed between calls
 * refuses the next call (the double gate behind the context hook). A reader failure is an
 * unbound call, never a broken tool surface. */
export function registeredPlanningResolver(root: string, requests: WorkRequestCustody) {
  return { async resolve(actual: Pick<ToolContext, "sessionID" | "messageID" | "id" | "signal">):
      Promise<RegisteredPlanningChannel | undefined> {
    try {
      if (actual.signal.aborted || !actual.messageID || !actual.id) return undefined
      const binding = await registeredSessionBinding(root, actual.sessionID)
      if (binding === undefined) return undefined
      return { ...boundedPlanningKnowledgeChannel(binding.projectId, binding.origin, binding.agentToken,
          requests, planningIdentity(binding)),
        readBinding: planningReadBinding(binding), binding }
    } catch { return undefined }
  } }
}

/** The satellite's per-binding approval-panel opener: the governed openApproval mapped onto
 * the registration binding. Exact digests come from read_request, readiness from the review
 * bundle plus the shared review-display custody, and delivery is the session-keyed
 * approval-delivery journal the interface surfaces already read by binding (A4) — the same
 * primary-root records the governed serve writes, so the existing panel machinery needs no
 * change. A failed read-only inspection is not a command rollback. */
const openApproval = async (requestId: string, actual: ToolContext, channel: RegisteredPlanningChannel,
  reads: ModelReads, reviewDisplay: ReviewDisplayCustody | undefined, approvalDelivery: ApprovalDelivery | undefined) => {
  if (!uuidPattern.test(requestId)) nativeUnavailable()
  const binding = channel.binding
  const raw = await channel.send("reads", contextJSON({ formatVersion: 1, projectId: binding.projectId,
    operation: "read_request", subject: { id: requestId } }), actual.signal)
  const value = exactJSON(raw, nativeUnavailable), record = value.data?.record
  if (value.kind !== "read" || value.operation !== "read_request" || record?.family !== "requests" ||
    record.key !== requestId || record.payload?.projectId !== binding.projectId) nativeUnavailable()
  const ref = { project: binding.projectId, requestId, requestDigest: record.payload.requestDigest, packetDigest: record.payload.packetDigest }
  let readiness: { state: string; blockers: string[]; languages?: string[]; displayReady?: boolean } = { state: "unknown", blockers: ["READINESS_UNAVAILABLE"] }
  let resolved = false
  try {
    // Server-safe read boundary over the same per-binding channel; the read tool validates the
    // exact subject/closure under current access.
    const observed = await reads.read("knowledge", channel, actual.sessionID, { json: contextJSON({
      formatVersion: 1, projectId: binding.projectId, operation: "read_review_bundle",
      subject: { id: requestId, requestDigest: ref.requestDigest, packetDigest: ref.packetDigest } }), format: "canonical" },
      planningKnowledgeReads, actual.signal)
    const bundle = exactJSON(observed.content, nativeUnavailable)
    if (bundle.kind !== "read" || bundle.operation !== "read_review_bundle") nativeUnavailable()
    const packet = bundle.data.request.payload.packet
    resolved = !!bundle.data.resolution
    const languages = (packet.presentations ?? []).map((p: any) => p.language as string)
    let displayReady = false
    if (reviewDisplay) {
      const language = await reviewDisplay.interfaceLanguage(binding.storeId, binding.projectId, actual.sessionID)
      const source = await reviewDisplay.sourceLanguage({ storeId: binding.storeId, projectId: binding.projectId,
        sessionID: actual.sessionID, requestId, requestDigest: ref.requestDigest, packetDigest: ref.packetDigest })
      if (language) {
        try { selectReviewDisplay(packet, language, source ? JSON.parse(source).language : undefined); displayReady = true }
        catch { /* internal preparation hold, never fallback source delivery */ }
      }
    }
    if (Array.isArray(bundle.data.approvalBlockers)) {
      const blockers = [...bundle.data.approvalBlockers,
        ...(reviewDisplay ? !displayReady ? ["DISPLAY_PREPARATION_REQUIRED"] : [] : languages.length ? [] : ["MISSING_PRESENTATION"])]
      readiness = { state: blockers.length ? "held" : "ready", blockers, languages, displayReady }
    }
  } catch { /* Creation is already settled; failed read-only inspection is not a command rollback. */ }
  if (resolved) return { state: "resolved" as const,
    reference: `writhelm-review/v1/${ref.project}/${ref.requestId}/${ref.requestDigest}/${ref.packetDigest}`, readiness }
  if (readiness.state !== "ready")
    return { state: "preparation-error" as const, code: "APPROVAL_PREPARATION_FAILED",
      reference: `writhelm-review/v1/${ref.project}/${ref.requestId}/${ref.requestDigest}/${ref.packetDigest}`, readiness }
  if (approvalDelivery === undefined) nativeUnavailable()
  return { ...await approvalDelivery.request(actual.sessionID, ref), readiness }
}

/** The satellite's sendKnowledge: the governed command admission mapped onto the per-binding
 * channel. Original-command retention is the channel's own custody discipline (the retained
 * bytes are the resume path after an uncertain reply), the ready-review gate keeps raw legacy
 * review commands recovery-only, and a settled review request asks for the native panel
 * exactly like the governed lane. When plannerActivityFor resolves an activity journal for this
 * caller, each command is journaled before dispatch and after the original service reply (exact
 * governed pairing); without it the channel retention and service receipt remain the record. */
const sendKnowledge = async (raw: string, actual: ToolContext, channel: RegisteredPlanningChannel,
  reads: ModelReads, reviewDisplay: ReviewDisplayCustody | undefined, approvalDelivery: ApprovalDelivery | undefined,
  typedAuthoring: boolean,
  plannerActivityFor?: (actual: ToolContext) => Promise<Pick<NativePlannerActivity, "before" | "after"> | undefined>) => {
  const command = exactJSON(raw, nativeUnavailable)
  if (!planningKnowledgeCommands.has(command.operation) || command.projectId !== channel.binding.projectId) nativeUnavailable()
  if (["request_approval", "submit_review"].includes(command.operation)) {
    const retained = await channel.originalReview?.(command.requestKey)
    if (retained === undefined && (!typedAuthoring || command.operation !== "submit_review" || command.payload.requireReady !== true))
      throw new ReviewPreparationHold("READY_REVIEW_REQUIRED",
        "New reviews must use writhelm_request_review with complete exact targets, normative context and interface-language presentation. Raw legacy commands are recovery-only.")
  }
  let original = raw
  const activity = plannerActivityFor ? await plannerActivityFor(actual) : undefined
  const result = await channel.send("commands", raw, actual.signal, activity ? async retained => {
    original = retained
    await activity.before(retained)
  } : undefined)
  if (activity) await activity.after(original, result)
  if (["request_approval", "submit_review"].includes(command.operation) && approvalDelivery) {
    const outcome = exactJSON(result, nativeUnavailable)
    if (outcome.kind === "settled" && outcome.outcome?.kind === "success") {
      try {
        const presentation = await openApproval(command.payload.requestId, actual, channel, reads, reviewDisplay, approvalDelivery)
        return result + "\n\nNative approval panel: " + presentation.state + ". This is not an owner decision." +
          "\nReview readiness (not approval authority or semantic certification): " + JSON.stringify(presentation.readiness) +
          (presentation.state === "preparation-error" ? " ERROR: approval preparation failed. No approval panel was requested. Repair the exact request/dependency/display problem; do not ask the owner to repair it or claim it was shown. Preserve the settled original and its outcome." : "")
      } catch { return result + "\n\nNative approval delivery held. The canonical command is not rolled back. Use writhelm_open_approval with the SAME requestId; do not create another request." }
    }
  }
  return result
}

/** Registration of the planner request-lane tools on one satellite serve. Dependencies all
 * resolve from the trusted primary root: the selected contract schemas come from the same
 * bootstrap contract-release selection the governed serve uses, the review-display and
 * approval-delivery custodies are the primary-root records the interface surfaces already
 * read by binding, and command/read custody is the satellite-requests store the work tools
 * share (retained keys are namespaced per lane identity). Any unresolved dependency degrades
 * to an absent surface — the serve's plugin load and every other tool stay intact. */
export async function registerRegisteredPlanningTools(ctx: Plugin.Context, root: string, serveDirectory: string,
  requests: WorkRequestCustody, reads: ModelReads | undefined,
  plannerActivityFor?: (actual: ToolContext) => Promise<Pick<NativePlannerActivity, "before" | "after"> | undefined>):
  Promise<{ dispose(): Promise<void>; addedTools: readonly string[] }> {
  try {
    if (typeof root !== "string" || !path.isAbsolute(root) || reads === undefined) throw new Error("planning lane dependencies unavailable")
    // The schema source is the installation's own selection, never an invented bundle and
    // never a governed-config path: the trusted bootstrap plus its contract-release records,
    // resolved by the same function the governed primary server uses.
    const loaded = await readSatelliteTrustedBootstrap(root, serveDirectory)
    if (!loaded) throw new Error("planning lane schema source unavailable")
    const { bootstrap, raw } = loaded
    const schemas = await selectedContractSchemas(bootstrap, raw)
    if (!Object.keys(schemas).length) throw new Error("planning lane schema source empty")
    // Shared per-binding display and delivery custody: the same primary-root records the
    // governed serve writes and the desktop main process reads by binding. A construction
    // failure degrades exactly like the governed configuration's absence of that surface.
    let reviewDisplay: ReviewDisplayCustody | undefined
    try {
      const displayStorage = new LinuxNativeCustody(path.join(root, "review-display"), [serveDirectory])
      await displayStorage.initialize()
      reviewDisplay = new ReviewDisplayCustody(displayStorage)
    } catch { reviewDisplay = undefined }
    let approvalDelivery: ApprovalDelivery | undefined
    try {
      const deliveryStorage = new LinuxNativeCustody(path.join(root, "approval-delivery"), [serveDirectory])
      await deliveryStorage.initialize()
      approvalDelivery = new ApprovalDelivery(deliveryStorage)
    } catch { approvalDelivery = undefined }
    let orderCustody: LinuxNativeCustody | undefined, orderOpenDelivery: OrderOpenDelivery | undefined
    try {
      const orderStorage = new LinuxNativeCustody(path.join(root, "owner-orders"), [serveDirectory])
      await orderStorage.initialize()
      const openStorage = new LinuxNativeCustody(path.join(root, "order-open-delivery"), [serveDirectory])
      await openStorage.initialize()
      orderCustody = orderStorage
      orderOpenDelivery = new OrderOpenDelivery(openStorage)
    } catch { orderCustody = undefined; orderOpenDelivery = undefined }
    const resolver = registeredPlanningResolver(root, requests)
    const modelKnowledge = new ModelKnowledge(reads)
    // OpenCode's ctx.tool.transform may defer invoking its editor callback until after this
    // function returns (measured on satellite OpenCode 2.4.2: tools became live in event.tools
    // while addedTools stayed [] and instructionSurfaceComplete wrongly withheld instructions).
    // Build descriptors and names synchronously BEFORE transform so addedTools is exact under
    // both synchronous and deferred transform execution, then hand the prebuilt list to the editor.
    type ToolEditor = Parameters<Parameters<typeof ctx.tool.transform>[0]>[0]
    type ToolDef = Parameters<ToolEditor["add"]>[0]
    const buildDescriptors = (): ToolDef[] => {
      const list: ToolDef[] = []
      const add = (tool: ToolDef) => { list.push(tool) }
      add({ name: "writhelm_knowledge_read",
        description: "Typed current-authorized knowledge read with FLAT parameters: operation plus its named parameters (cursor, pageSize, pendingOnly, documentId, revisionId, clauseId, id, exact digests), or an exact wr1_ reference. Never nest or JSON-encode parameters; the adapter composes the exact subject and injects project/version. Readable output by default; no manual hashes or latest fallback. Operation help uses writhelm_schema(name='knowledge-read1').",
        input: typedKnowledgeReadInput,
        execute: async (input, actual: ToolContext) => {
          const channel = await resolver.resolve(actual)
          if (channel === undefined)
            throw new Error("Writhelm knowledge read held: this chat is not the registered planning controller for this project. No read was sent.")
          try {
            return await reads.read("knowledge", channel, actual.sessionID, typedReadInput(input, channel.projectID), planningKnowledgeReads, actual.signal)
          } catch (error) {
            if (error instanceof ModelReadFault) return { content: `Writhelm knowledge read held: ${error.code}\nNo source content returned. Use flat operation parameters or an exact reference; references are never refreshed automatically.` }
            throw error
          }
        }, options: { codemode: false } })
      for (const [name, operation] of [["writhelm_propose_document", "propose_document"], ["writhelm_request_review", "request_review"]] as const)
        add({ name, description: operation === "propose_document"
           ? "Propose English contract clauses: one independently discussable norm per permanent ID, not one topic section. context is a normative dependency, NOT introductory prose. Adapter prepares exact bytes/spans/digests. Stable intentId retries the SAME proposal; not approval."
           : "Request review of exact sources. New requests need reviewLanguage + complete presentations with sourceLanguage=en. Initial unapproved normative context must be both a context reference and a decision item. Substantive alternatives/consequences may be empty; no answer-button or workflow filler. Stable intentId; never approves.",
           input: operationSchema("authoring", operation), execute: async (input, actual: ToolContext) => {
             let phase = "controller-selection"
             try {
               const channel = await resolver.resolve(actual)
               if (channel === undefined) nativeUnavailable()
               phase = "knowledge-channel"
               const send = async (raw: string) => { phase = "command-admission"; return sendKnowledge(raw, actual, channel, reads, reviewDisplay, approvalDelivery, true, plannerActivityFor) }
               return await (operation === "propose_document"
                 ? modelKnowledge.propose(input, channel, actual.sessionID, actual.signal, send)
                 : modelKnowledge.review(input, channel, actual.sessionID, actual.signal, send,
                   reviewDisplay ? await reviewDisplay.interfaceLanguage(channel.binding.storeId, channel.binding.projectId, actual.sessionID) ?? null : undefined))
             } catch (error) {
               // Do not dump authored input, source material, credentials or raw requests; bounded
               // own-code locations only, exactly like the governed lane's hold.
               if (error && typeof error === "object" && "message" in error && error.message === "native runtime unavailable or forbidden") {
                 const stack = "stack" in error && typeof error.stack === "string" ? error.stack : ""
                 const locations = [...stack.matchAll(/\/(model-knowledge|knowledge-preparation|model-read|native-context-codec)\.js:(\d+):\d+/g)]
                   .slice(0, 4).map(match => match[1] + ":" + match[2]).join(",") || "native-admission"
                 const state = phase === "command-admission" ? "Command outcome requires original-operation reconciliation." : "Preparation refused before canonical command submission."
                 throw new Error(`Writhelm ${operation} held at ${phase} [${locations}]. ${state} Original intent preserved; do not create a replacement identity.`, { cause: error })
               }
               throw error
             }
           }, options: { codemode: false } })
      if (approvalDelivery) add({ name: "writhelm_open_approval",
        description: "Open an existing approval (by exact requestId) or this chat's native launch-order panel (by exact launch-order proposalId or literal 'launch-order') in this chat's native panel. Supply only requestId. No owner decision is submitted. For launch order, the response states whether the owner choice is ALREADY_SELECTED — if so, never ask the owner to choose again.",
        input: { type: "object", additionalProperties: false, required: ["requestId"], properties: { requestId: { type: "string", maxLength: 36 } } },
        execute: async (input, actual: ToolContext) => {
          if (!input || typeof input !== "object" || Object.keys(input).join(",") !== "requestId") nativeUnavailable()
          const channel = await resolver.resolve(actual)
          if (channel === undefined) nativeUnavailable()
          const requestId = (input as { requestId: string }).requestId
          try {
            const value = await openApproval(requestId, actual, channel, reads, reviewDisplay, approvalDelivery)
            return { content: `Native approval panel: ${value.state} for request ${requestId}.\nReview readiness: ${JSON.stringify(value.readiness)}.\n` +
              (value.state === "preparation-error" ? "ERROR: APPROVAL_PREPARATION_FAILED. No panel was requested. Fix the request/dependency/display error before asking the owner; do not wait for an impossible owner decision." :
                value.state === "resolved" ? "The exact request is already resolved. No new decision or panel was requested." :
                "Await the canonical owner resolution; panel delivery is not approval."),
              metadata: { writhelmReviewReference: value.reference } }
          } catch (error) {
            if (orderCustody && orderOpenDelivery && channel.binding.sessionId === actual.sessionID) {
              const orderResult = await openOrderPanelByTarget(orderCustody, orderOpenDelivery, {
                storeId: channel.binding.storeId, projectId: channel.binding.projectId,
                controllerId: channel.binding.controllerId, sessionID: channel.binding.sessionId,
              }, requestId)
              if (orderResult) return { content: formatOrderOpenContent(orderResult) }
            }
            if (error instanceof Error && error.message === "native runtime unavailable or forbidden")
              throw new Error(ORDER_OPEN_UNKNOWN_TARGET_MESSAGE)
            throw error
          }
        }, options: { codemode: false } })
      add({ name: "writhelm_schema", description: "Compact operation/definition help. Default is an index, never a source dump. Optional diagnostic source pages use file and offset. No external filesystem read or source-code knowledge required for typed authoring.",
        input: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", enum: Object.keys(schemas) },
          operation: { type: "string", maxLength: 128 }, definition: { type: "string", maxLength: 128 }, file: { type: "string", maxLength: 256 }, offset: { type: "integer", minimum: 0 } } },
        execute: async (input, actual: ToolContext) => {
          const channel = await resolver.resolve(actual)
          if (channel === undefined)
            throw new Error("Writhelm schema help held: this chat is not the registered planning controller for this project. No help was returned.")
          return { content: modelContractHelp(schemas, input) }
        }, options: { codemode: false } })
      return list
    }
    const descriptors = buildDescriptors()
    const addedTools = descriptors.map(tool => tool.name)
    let registration: Awaited<ReturnType<typeof ctx.tool.transform>> | undefined
    try {
      registration = await ctx.tool.transform(editor => {
        for (const tool of descriptors) editor.add(tool)
      })
      await ctx.tool.reload()
    } catch (error) {
      if (registration) {
        try { await registration.dispose() } catch { /* best-effort disposal before honest empty report */ }
        try { await ctx.tool.reload() } catch { /* best-effort registry restore after disposal */ }
      }
      throw error
    }
    return { async dispose() { if (registration) await registration.dispose() }, addedTools }
  } catch {
    process.stderr.write("Writhelm registered-session planning tools unavailable on this serve\n")
    return { async dispose() { /* nothing was registered */ }, addedTools: [] }
  }
}
