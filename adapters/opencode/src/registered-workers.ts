// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import { constants } from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { setTimeout as wait } from "node:timers/promises"
import type { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { OpenCode, type OpenCodeClient } from "@opencode/client"
import { Service } from "@opencode/client/service"
import { isLosslessNumber } from "lossless-json"
import { ConnectedNativeAdapter } from "./connected-native.js"
import { LinuxWorkRequestCustody, type NativeWorkCredentialResolver, type WorkRequestCustody } from "./connected-tools.js"
import { LinuxGitWitness } from "./linux-git-witness.js"
import { createNativeCredentialRegistry } from "./native-host-identity.js"
import { NativeCredentialRegistry } from "./native-credentials.js"
import { ProtectedNativeBridge } from "./native-bridge.js"
import { NativeContextPolicy, reviewerToolAllowed } from "./native-context-policy.js"
import { NativeContextSources, NativeContextProvenanceHold } from "./native-context-source.js"
import { NativeInitialAdapter } from "./native-initial.js"
import { NativeInitialStart } from "./native-initial-start.js"
import { NativePassiveWorkers } from "./native-passive-worker.js"
import { NativeResultRetention } from "./native-result-retention.js"
import { NativeRuntimeClient, closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { resultSubmissionPreflight } from "./native-runtime.js"
import { NativeWorkerPreparation } from "./native-worker-preparation.js"
import { listenNativeTransport } from "./native-transport.js"
import { provisionHarnessExecutionDeployment } from "./primary-bootstrap.js"
import { registeredControllerLocator, type RegisteredControllerLocator } from "./registered-controllers.js"
import { registeredSessionBinding, type RegisteredSessionBinding } from "./registered-sessions.js"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"

/** Satellite worker runtime (H1-PLANNER-REGISTRATION-001 B2): the adapter half of worker
 * execution on the user's own serve. A registered planner chat drives the SAME governed
 * preparation/start machinery the paired native serve hosts — reserve, passive receiver
 * creation, scoped enrollment, bind, initial start — through a per-controller runtime context
 * whose credentials come from the registration binding (the AGENT scoped key) plus the
 * service-retained registered-controller locator (the dispatch host identity and the
 * service/transport proofs). Worker sessions are created on THIS serve (own-serve discovery,
 * the B0-measured channel) with the create-time permission invariant, never mutated after
 * start, and their tool surface resolves per execute by re-reading retained assignment custody.
 * Machinery is process-global per controller: plugin instances load per location and worker
 * sessions live in worktree locations, so every instance reaches the same context through the
 * Symbol.for registry and registers its own hooks (the bound-worker/attachTools discipline).
 * Nothing here registers a worker (registration is the human interface only), mutates a session
 * permission set post-start, or falls back to another credential source. */

const parse = (raw: string) => exactJSON(raw, nativeUnavailable)
const sessionIDPattern = /^ses_[A-Za-z0-9_-]{1,128}$/
const workTools = new Set(["writhelm_work_contract", "writhelm_work_read", "writhelm_work_command"])

export type SatelliteServe = Readonly<{ client: OpenCodeClient; origin: string }>

/** Own-serve discovery (B0 Q1, the TUI pattern): Service.discover of the serve's own state zone
 * probes the serve before naming it, so a dead, foreign or unregistered serve is never named.
 * One client per confirmed origin is shared process-wide; the SDK client is the same
 * authenticated host client the governed runtimes receive from trusted bootstrap. */
export function satelliteOwnServe(ctx: Plugin.Context): Promise<SatelliteServe> {
  if (!["2.2.5", "2.4.2"].includes(ctx.app.version)) nativeUnavailable()
  const global = globalThis as unknown as Record<symbol, Map<string, Promise<SatelliteServe>> | undefined>
  const key = Symbol.for("dev.writhelm.registered-satellite-serve-v1")
  if (global[key] === undefined) Object.defineProperty(globalThis, key, { value: new Map<string, Promise<SatelliteServe>>() })
  const serves = global[key]!
  let pending = serves.get(ctx.app.version)
  if (pending === undefined) {
    pending = (async () => {
      const endpoint = await Service.discover({ version: ctx.app.version })
      if (!endpoint || endpoint.auth?.type !== "basic" || typeof endpoint.auth.password !== "string" || !endpoint.auth.password.length)
        nativeUnavailable()
      const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) })
      return Object.freeze({ client, origin: endpoint.url })
    })()
    serves.set(ctx.app.version, pending)
    void pending.catch(() => { if (serves.get(ctx.app.version) === pending) serves.delete(ctx.app.version) })
  }
  return pending
}

/** One retained satellite assignment: the custody record of an assignment session this serve
 * hosts, with the owning context when it is constructed. Custody read only — never a service
 * call, never authority. `template` is the role the binding record names (executor/reviewer). */
export interface RegisteredAssignment {
  readonly controllerId: string
  readonly workRoot: string
  readonly template: "executor-v1" | "reviewer-v1" | undefined
  readonly context: RegisteredWorkerContext | undefined
}

export interface RegisteredWorkerContext {
  readonly controllerId: string
  readonly storeId: string
  readonly projectId: string
  readonly hostId: string
  readonly sourceRoot: string
  readonly registry: NativeCredentialRegistry
  readonly custody: LinuxNativeCustody
  readonly passive: NativePassiveWorkers | undefined
  readonly witness: LinuxGitWitness | undefined
  readonly preparations: NativeWorkerPreparation | undefined
  readonly preparationHeldReason: string | undefined
  readonly initialStart: NativeInitialStart
  readonly initial: NativeInitialAdapter
  readonly connected: ConnectedNativeAdapter
  /** Locations whose plugin instance carries the direct adapter/initial hook sets. Other
   * locations route the same sessions through the per-instance delegation hooks instead. */
  readonly directTargets: ReadonlySet<Plugin.Context>
  /** Source observations captured from actual assignment context events (the bound-worker
   * discipline); read by the nativeContext work-read lane of exactly that session. */
  observeAssignmentContext(event: SessionContext): Promise<void>
  /** Closed native context-observation descriptor for one assignment session's source-cut
   * work read; refuses any session this context does not own. */
  assignmentDescriptor(actual: ToolContext): Promise<unknown>
  close(): Promise<void>
}

type ContextEntry = Readonly<{ context: RegisteredWorkerContext; binding: RegisteredSessionBinding }>

function processMap<T>(key: symbol): Map<string, T> {
  const global = globalThis as unknown as Record<symbol, unknown>
  const existing = global[key]
  if (existing !== undefined && !(existing instanceof Map)) nativeUnavailable()
  const map = (existing ?? new Map<string, T>()) as Map<string, T>
  if (existing === undefined) Object.defineProperty(globalThis, key, { value: map })
  return map
}

const workerContextsKey = Symbol.for("dev.writhelm.registered-worker-contexts-v1")
const workerPendingKey = Symbol.for("dev.writhelm.registered-worker-pending-v1")
const recoveryFlightsKey = Symbol.for("dev.writhelm.registered-worker-recovery-v1")
const listingCacheKey = Symbol.for("dev.writhelm.registered-worker-listing-v1")

const workerContexts = () => processMap<ContextEntry>(workerContextsKey)
const workerPending = () => processMap<Promise<ContextEntry>>(workerPendingKey)
const recoveryFlights = () => processMap<Promise<void>>(recoveryFlightsKey)

/** Retained satellite controller directories, listed with a short cache: assignment admission
 * runs on ordinary session events too, so the common case (no worker machinery) costs one
 * cached readdir instead of one per hook. The cache can never hide a controller — a new
 * controller's context enters the in-memory map before its custody directory exists, and the
 * disk path exists only for controllers retained before this process started. */
async function satelliteControllerDirs(root: string): Promise<string[]> {
  const cache = processMap<{ at: number; names: string[] }>(listingCacheKey).get(root)
  if (cache !== undefined && Date.now() - cache.at < 1000) return cache.names
  const names = await fs.readdir(path.join(root, "satellite-workers")).catch(() => [] as string[])
  if (names.length > 128) nativeUnavailable()
  processMap<{ at: number; names: string[] }>(listingCacheKey).set(root, { at: Date.now(), names })
  return names
}

const satelliteWorkerDirectory = (root: string, controllerId: string) => path.join(root, "satellite-workers", controllerId)

/** Bounded protected read of one retained satellite custody record (the custody readName
 * discipline: no-follow open, owner/mode/nlink/size checks, stat identity around the read). */
async function readCustodyRecord(file: string, limit: number): Promise<string | undefined> {
  let handle: fs.FileHandle
  try { handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw new Error("registered worker custody read refused")
  }
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.uid !== process.getuid!() || before.mode & 0o077 || before.nlink !== 1 || before.size > limit)
      throw new Error("registered worker custody read refused")
    const bytes = await handle.readFile()
    const after = await handle.stat()
    if (bytes.length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs)
      throw new Error("registered worker custody read refused")
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes) }
    catch { return undefined } // undecodable bytes are a malformed record, not transport evidence
  } finally { await handle.close() }
}

/** Closed-shape validation of one retained native-session custody record. Mirrors the registry's
 * own metadata discipline: exactly the fields the registry retains, assignment scope required. */
function assignmentRecord(raw: string, sessionID: string): { workRoot: string; template: "executor-v1" | "reviewer-v1" | undefined } | undefined {
  try {
    const value = closedObject(parse(raw), ["formatVersion", "kind", "sessionID", "hostId", "epoch", "workRoot", "principalId", "credentialId",
      "scope", "delegationId", "assignmentId", "executionGeneration", "bindingJSON"])
    if (!isLosslessNumber(value.formatVersion) || value.formatVersion.value !== "1" || value.kind !== "native-session-v1" ||
      value.sessionID !== sessionID || !sessionIDPattern.test(value.sessionID) || typeof value.hostId !== "string" || !uuidPattern.test(value.hostId) ||
      typeof value.epoch !== "string" || !/^[0-9a-f]{64}$/.test(value.epoch) || !uuidPattern.test(value.principalId) || !uuidPattern.test(value.credentialId) ||
      typeof value.workRoot !== "string" || !path.isAbsolute(value.workRoot) || value.scope !== "assignment" ||
      !uuidPattern.test(value.delegationId) || !uuidPattern.test(value.assignmentId) || typeof value.executionGeneration !== "string" ||
      typeof value.bindingJSON !== "string") return undefined
    let template: "executor-v1" | "reviewer-v1" | undefined
    try {
      const intended = parse(value.bindingJSON).payload?.intendedExecution?.template
      template = intended === "reviewer-v1" || intended === "executor-v1" ? intended : undefined
    } catch { template = undefined } // a malformed binding payload keeps the executor cut, never an inferred role
    return { workRoot: value.workRoot, template }
  } catch { return undefined }
}

/** Construct one controller's satellite worker context. Every credential comes from the verified
 * registration binding and the locator record; the controller session is enrolled into the
 * registry by ADOPTING the registration's AGENT key (the service independently re-authenticates
 * it), and the transport listener is listening before any service-facing call so the service's
 * native command processing can call back into this host. */
async function createRegisteredWorkerContext(ctx: Plugin.Context, root: string, binding: RegisteredSessionBinding,
  serve: SatelliteServe, locator: RegisteredControllerLocator): Promise<RegisteredWorkerContext> {
  if (await fs.realpath(root) !== root) nativeUnavailable()
  const sourceRoot = await fs.realpath(binding.directory)
  const serveDirectory = await fs.realpath(ctx.location.directory)
  const area = satelliteWorkerDirectory(root, binding.controllerId)
  const forbidden = [serveDirectory, sourceRoot]
  const custody = new LinuxNativeCustody(path.join(area, "native"), forbidden)
  const requests = new LinuxWorkRequestCustody(path.join(area, "requests"), forbidden)
  const deployment = new LinuxNativeCustody(path.join(root, "controllers", `controller-${binding.controllerId}`, "bootstrap"), forbidden)
  const service = new NativeRuntimeClient(locator.serviceOrigin, locator.serviceProof, locator.storeId,
    locator.projectId, locator.controllerId, locator.hostId)
  const registry = await createNativeCredentialRegistry({ app: ctx.app, session: serve.client.session }, serve.client, serve.origin,
    custody, service, locator.serviceOrigin, requests)
  // Controller enrollment from the registration record only: adopt the AGENT key the service
  // minted for exactly this chat, then bind the chat as this host's controller session. Both
  // steps re-verify current service identity; neither creates a new credential.
  await registry.adopt(binding.principalId, binding.agentCredentialId, binding.agentToken)
  await registry.bind(binding.sessionId, binding.agentCredentialId, sourceRoot)
  // Restore every retained session binding of this host's custody (the governed runtime's
  // discipline: primary-server restoreAll before any runtime construction). Without it a
  // reconstructed context knows only the controller session — the initial adapter's restore
  // then silently skips every retained receiver (registry.inspect finds no assignment binding),
  // their gates are never rebuilt, and each resumed worker round fails closed.
  await registry.restoreAll()
  const bridge = new ProtectedNativeBridge(registry, custody, binding.sessionId, locator.hostId)
  const sources = new NativeContextSources(registry, custody)
  const connected = new ConnectedNativeAdapter(ctx, serve.client.session, bridge, locator.hostId)
  await deployment.initialize()
  const contextPolicy = new NativeContextPolicy(serve.client, deployment)
  const checkContextPolicy = async (sessionID: string, profileRecordJSON: string) => {
    const bound = await registry.inspect(sessionID); if (!bound) nativeUnavailable()
    await registry.sourceIdentity(sessionID)
    await contextPolicy.check(sessionID, bound.workRoot, profileRecordJSON)
    await registry.sourceIdentity(sessionID)
  }
  const initial: NativeInitialAdapter = new NativeInitialAdapter(ctx, serve.client, registry, custody, deployment, binding.sessionId,
    sid => connected.owns(sid), undefined, checkContextPolicy,
    (sessionID, bindingJSON) => connected.sameBindingCooperativelyPaused(sessionID, bindingJSON),
    (sessionID, bindingJSON) => connected.continuedPacketMatches(sessionID, bindingJSON), undefined,
    // One bounded per-session reconciliation for a follow-up on a still-closed gate: the
    // load-time recovery may have restored against the pre-restart serve record (the chat's
    // re-registration refreshes it only afterwards), so a legitimately-active receiver can
    // sit held until its next prompt re-runs exactly its own restore row.
    async sessionID => { await initial.restore(sessionID) }, true)
  // The service provisioned the controller's passive deployment at configure time (B1); the
  // satellite reads it from the shared controller bootstrap exactly like the paired runtime.
  // Absent or unusable deployments keep preparation honestly held, never inferred.
  let passive: NativePassiveWorkers | undefined, witness: LinuxGitWitness | undefined, preparations: NativeWorkerPreparation | undefined
  let preparationHeldReason: string | undefined = "No passive deployment profile is configured; service/native qualification is not inferred"
  const passiveRaw = await deployment.read("passive-profile", "current")
  if (passiveRaw !== undefined) {
    const p = closedObject(parse(passiveRaw), ["formatVersion", "repositoryId", "worktreeParent", "git", "agents"])
    const git = closedObject(p.git, ["path", "sha256"]), agents = closedObject(p.agents, ["executor-v1", "reviewer-v1"])
    if (!isLosslessNumber(p.formatVersion) || p.formatVersion.value !== "1" || typeof p.repositoryId !== "string" || !uuidPattern.test(p.repositoryId) ||
      typeof p.worktreeParent !== "string" || !path.isAbsolute(p.worktreeParent) || typeof git.path !== "string" || typeof git.sha256 !== "string" ||
      [agents["executor-v1"], agents["reviewer-v1"]].some(s => typeof s !== "string" || !s.length)) nativeUnavailable()
    // B0 gap (5): a session created with a non-existent agent is accepted but never executes.
    // Validate the configured worker agents on this serve before any create; a missing agent
    // keeps preparation held instead of hanging the receiver.
    const inventory = await serve.client.agent.list({ location: { directory: sourceRoot } })
    const known = new Set((inventory.data ?? []).map(agent => agent?.id))
    const missing = Object.values(agents as Record<"executor-v1" | "reviewer-v1", string>).filter(agent => !known.has(agent))
    if (missing.length === 0) {
      witness = new LinuxGitWitness({ path: git.path, sha256: git.sha256 })
      await custody.requireOutside(p.worktreeParent)
      await requests.requireOutside(p.worktreeParent)
      const info = await serve.client.session.get({ sessionID: binding.sessionId })
      if (info.id !== binding.sessionId || info.revert || info.location.directory !== sourceRoot) nativeUnavailable()
      passive = new NativePassiveWorkers(serve.client, registry, custody, binding.sessionId, { sourceRoot,
        worktreeParent: p.worktreeParent, nativeProjectId: info.projectID, repositoryId: p.repositoryId,
        controllerId: binding.controllerId, hostId: locator.hostId,
        agents: agents as Record<"executor-v1" | "reviewer-v1", string> }, witness,
        async profileRecordJSON => {
          const profileKeyJSON = contextJSON(parse(profileRecordJSON).key)
          if (await deployment.read("execution-profile", profileKeyJSON) !== undefined) return
          await provisionHarnessExecutionDeployment({ root: path.join(root, "controllers", `controller-${binding.controllerId}`),
            projectId: locator.projectId, forbiddenAreas: [...forbidden, p.worktreeParent], sessionID: binding.sessionId,
            workRoot: sourceRoot, profileRecordJSON }, serve.client)
        })
      preparations = new NativeWorkerPreparation(registry, passive, custody, binding.sessionId,
        { projectId: locator.projectId, controllerId: binding.controllerId, hostId: locator.hostId, worktreeParent: p.worktreeParent })
      preparationHeldReason = undefined
    } else preparationHeldReason = `Configured worker agent(s) do not exist on this serve: ${missing.join(", ")}`
  }
  const initialStart = new NativeInitialStart(registry, initial, custody, deployment, binding.sessionId, locator.projectId)
  const retention = witness !== undefined ? new NativeResultRetention(sourceRoot, custody, witness, async () => false, async () => false) : undefined
  // The dispatch transport this host must answer (the locator's retained origin/proof): the
  // service's reservation/bind/start/result processing calls back into exactly these lanes.
  // Absent satellite machinery (imports, candidate review, launch orders) stays an honest
  // per-operation refusal inside the listener.
  const transport = await listenNativeTransport(locator.transportOrigin, Buffer.from(locator.transportProof, "base64url"),
    bridge, connected, sources, passive, initial, undefined, retention, undefined, undefined, undefined, undefined, ctx.app.version)
  // Failure cleanup (measured on the B3 stand, run 8ecf3196d9c6): a construction that fails
  // AFTER binding this transport listener and registering its hook sets poisons the whole
  // serve incarnation — every retry died on the leaked listener's EADDRINUSE (7 consecutive
  // recovery holds while the post-boot service throttle made the first attempt fail at the
  // connect), and the stale hook sets kept failing every later admission through the dead
  // adapters' empty gates. Both are disposed here before the failure propagates, so the
  // background recovery and the planner's own tool lane retry from a clean slate. The SDK's
  // hook dispatch is push-with-any-fails and dispose removes exactly one registration
  // (measured with the hook-semantics probe on the same CLI), so the location's setup-time
  // delegation hooks keep holding retained receiver prompts bounded in the window between a
  // failed attempt and a successful retry.
  try {
  // Direct hook registration on the constructing location only (the paired primary's
  // discipline). Every other location routes the same sessions through its own delegation
  // hooks, so exactly one admission path exists per location. Registration must precede the
  // service connect below: the service's runtime-status safety probes this host's
  // execution-admission lane (transport execution-admission -> initial.admission), and that
  // probe fails closed while the adapter is unregistered. The context is not yet published
  // process-globally (single-flight construction), so no second admission path exists for
  // these sessions during the window before directTargets marks this location.
  await connected.register(sid => connected.owns(sid) || !initial.managed(sid))
  await initial.register(ctx)
  // The service-connected handshake the paired primary issues at activation: the native-endpoint
  // connect installs the controller's verifier facts service-side, so work commands reduce
  // against this host's transport instead of UnavailableH1RuntimeFacts. It must ALSO precede any
  // retained-session recovery: the service's runtime-status safety resolves the registered
  // execution peer (LocalH1Runtime.safeAccess -> executionPeer), so an initial.restore() that
  // runs before the connect measures active=false for every retained receiver and leaves each
  // gate closed — resumed rounds then fail closed (measured on the B3 stand: the restore row
  // matched and prepared, frame.active stayed false until both the adapters were registered and
  // the peer installed; the governed primary runs its worker recovery only after the same
  // connect handshake). Issued exactly once per constructed context — the service-side handshake
  // is idempotent and a serve restart reconstructs contexts through recovery — and a "held"
  // verdict stays an honest per-context hold, never an inferred connection. Measured on the B3
  // stand: the identical reserve is rejected BLOCKED_INPUT before the connect and settles
  // after it.
  if (!(await registry.connectRuntime(binding.sessionId)))
    process.stderr.write("Writhelm registered worker service connection held\n")
  // Recovery (D5, the restoreRetainedWorkerSessions order): re-attach retained assignment
  // sessions by their retained IDs — restore current binding, then manage through the bridge —
  // holding each failed assignment individually instead of failing the whole context.
  // preparation-driver/initial-driver/work-request originals stay retained and are re-entered
  // by the planner's same-ID retries (the retained-ID discipline never invents new IDs).
  const restored: string[] = []
  for (const row of await custody.scan("session")) {
    const record = parse(row.raw)
    if (typeof record.sessionID !== "string" || createHash("sha256").update(record.sessionID).digest("hex") !== row.keyDigest) nativeUnavailable()
    if (record.scope !== "assignment") continue
    try {
      await bridge.manage(record.sessionID)
      restored.push(record.sessionID)
    } catch {
      await custody.retain("worker-recovery-hold", `${record.sessionID}:current-binding-attachment`,
        JSON.stringify({ sessionID: record.sessionID, stage: "current-binding-attachment", state: "held" }))
    }
  }
  try { await initial.restore() } catch { process.stderr.write("Writhelm registered worker initial restoration held\n") }
  const directTargets = new Set<Plugin.Context>()
  type AssignmentFrame = Awaited<ReturnType<NativeCredentialRegistry["assignmentContext"]>>
  const observations = new Map<string, Awaited<ReturnType<NativeContextSources["observeContext"]>> & { frame: AssignmentFrame }>()
  let closed = false
  const context: RegisteredWorkerContext = Object.freeze({
    controllerId: binding.controllerId, storeId: locator.storeId, projectId: locator.projectId, hostId: locator.hostId,
    sourceRoot, registry, custody, passive, witness, preparations, preparationHeldReason, initialStart, initial, connected,
    directTargets,
    async observeAssignmentContext(event: SessionContext) {
      if (!initial.managed(event.sessionID) || connected.owns(event.sessionID)) return
      // A failed fresh observation must never leave an older positive source proof current.
      observations.delete(event.sessionID)
      const frame = await registry.assignmentContext(event.sessionID)
      const observed = await sources.observeContext(serve.client, event, contextJSON(parse(frame.profileRecordJSON).key), frame.packet)
      if (observed) observations.set(event.sessionID, { ...observed, frame })
    },
    async assignmentDescriptor(actual: ToolContext) {
      if (closed || actual.sessionID === binding.sessionId) nativeUnavailable()
      const bound = await registry.retainedBinding(actual.sessionID)
      if (bound?.scope !== "assignment") nativeUnavailable()
      await initial.admitTool(actual.sessionID)
      const observed = observations.get(actual.sessionID)
      if (!observed) throw new NativeContextProvenanceHold("current-source-observation-unavailable")
      if (observed.artifact.pendingNativeMessages.length) throw new NativeContextProvenanceHold("pending-ledger-messages")
      await sources.read(actual.sessionID, observed.artifact.locatorId, observed.digest)
      const bindingRef = parse(observed.artifact.scope.bindingJSON!)
      const rows = parse(observed.frame.packet).filter((entry: { key?: string }) => typeof entry.key === "string" && entry.key.startsWith("writhelm-record-"))
        .map((entry: { value: string }) => parse(entry.value)).filter((record: { family?: string; key?: unknown }) => record.family === "assignment-bindings" &&
          contextJSON(record.key) === contextJSON(bindingRef.key))
      if (rows.length !== 1) nativeUnavailable()
      const record = (rows[0] as { payload: { task: unknown; manifest: unknown } }).payload
      let current = await registry.assignmentContext(actual.sessionID)
      if (current.recordGeneration === undefined && (rows[0] as { payload: { intendedExecution?: { template?: string } } }).payload.intendedExecution?.template !== "reviewer-v1")
        current = await registry.workerContext(actual.sessionID)
      return { kind: "native-context-observation", task: record.task, manifest: record.manifest,
        ...(current.recordGeneration !== undefined ? { recordGeneration: current.recordGeneration } : {}),
        handoffDeliveries: current.handoffDeliveries ?? [],
        sourceCutData: { task: record.task, assignment: { assignmentId: observed.artifact.scope.assignmentId,
          generation: observed.artifact.scope.executionGeneration }, nativeHostId: locator.hostId, nativeSessionId: actual.sessionID,
          profile: parse(observed.artifact.profileJSON), sourceFormatVersion: 1,
          renderedRequestDigest: observed.proof.renderedRequestDigest, packetDigest: observed.proof.packetDigest,
          retainedLocatorId: observed.artifact.locatorId, nativeMessages: observed.proof.nativeMessages,
          retainedFragments: [], pending: [] } }
    },
    async close() {
      if (closed) return
      closed = true
      await transport.close()
      await initial.close()
      await connected.close(true)
      await bridge.close()
    }
  })
  // Direct hook registration on the constructing location only (the paired primary's
  // discipline). Every other location routes the same sessions through its own delegation
  // hooks, so exactly one admission path exists per location.
  // Direct hook registration happened before the service connect above; this mark only tells
  // the constructing location's delegation hooks that its own direct set already covers these
  // sessions (exactly one admission path per location).
  directTargets.add(ctx)
  return context
  } catch (error) {
    await initial.close().catch(() => undefined)
    await connected.close(true).catch(() => undefined)
    await transport.close().catch(() => undefined)
    throw error
  }
}

/** Context selection for one registered chat: single-flight construction, reuse of an existing
 * process-global context, and an honest refusal when the retained binding diverges. */
export async function ensureRegisteredWorkerContext(ctx: Plugin.Context, root: string,
  binding: RegisteredSessionBinding): Promise<RegisteredWorkerContext> {
  if (process.platform !== "linux" || !["2.2.5", "2.4.2"].includes(ctx.app.version) || !path.isAbsolute(root)) nativeUnavailable()
  const contexts = workerContexts()
  const existing = contexts.get(binding.controllerId)
  if (existing) {
    const held = existing.binding
    if (held.sessionId !== binding.sessionId || held.agentCredentialId !== binding.agentCredentialId || held.origin !== binding.origin ||
      held.storeId !== binding.storeId || held.projectId !== binding.projectId || held.directory !== binding.directory) nativeUnavailable()
    return existing.context
  }
  // The locator refusal precedes any serve discovery: a controller the service has not
  // re-registered since its B2 update retains no locator, and naming a serve for it would
  // pretend a dispatch identity that does not exist.
  const locator = await registeredControllerLocator(root, binding)
  if (locator === undefined) throw new Error("Registered controller locator unavailable; re-register the planner chat after the service update")
  const pending = workerPending()
  let flight = pending.get(binding.controllerId)
  if (flight === undefined) {
    flight = (async () => {
      const serve = await satelliteOwnServe(ctx)
      const constructed = await createRegisteredWorkerContext(ctx, root, binding, serve, locator)
      const entry: ContextEntry = { context: constructed, binding }
      contexts.set(binding.controllerId, entry)
      return entry
    })()
    pending.set(binding.controllerId, flight)
    const selected = flight
    void flight.catch(() => { if (pending.get(binding.controllerId) === selected) pending.delete(binding.controllerId) })
  }
  const entry = await flight
  if (entry.binding.sessionId !== binding.sessionId) nativeUnavailable()
  return entry.context
}

/** Reconstruct one controller's context from retained satellite custody alone (the serve-death
 * recovery path): the retained controller session record names the chat, the enrollment custody
 * re-verifies its registration binding, and the locator supplies the dispatch identity. Returns
 * the recovery outcome: "constructed" once the context exists, "absent" when retained custody
 * names no recoverable controller (recovery is permanently impossible — only the planner's own
 * tool path could construct it), "held" for a failed attempt (retryable after backoff). The
 * planner's own tool path is never backoff-gated — only background recovery scans are. */
const controllerStateKey = Symbol.for("dev.writhelm.registered-worker-state-v1")
type ControllerVerdict = Readonly<{ outcome: "constructed" | "absent" | "held"; at: number }>
const controllerState = () => processMap<ControllerVerdict>(controllerStateKey)

async function ensureSatelliteControllerContext(ctx: Plugin.Context, root: string, controllerId: string): Promise<"constructed" | "absent" | "held"> {
  if (workerContexts().has(controllerId)) return "constructed"
  const attempts = controllerAttempts()
  const last = attempts.get(controllerId) ?? 0
  if (Date.now() - last < 5000) return controllerState().get(controllerId)?.outcome ?? "held"
  attempts.set(controllerId, Date.now())
  const native = path.join(satelliteWorkerDirectory(root, controllerId), "native")
  const names = await fs.readdir(native).catch(() => [] as string[])
  const records = names.filter(name => /^session-[0-9a-f]{64}\.json$/.test(name))
  if (records.length > 257) nativeUnavailable()
  for (const name of records) {
    const raw = await readCustodyRecord(path.join(native, name), 2 * 1024 * 1024)
    if (raw === undefined) continue
    const record = parse(raw)
    if (record.scope !== "controller" || typeof record.sessionID !== "string" || !sessionIDPattern.test(record.sessionID)) continue
    const binding = await registeredSessionBinding(root, record.sessionID)
    if (binding === undefined || binding.controllerId !== controllerId) continue
    try {
      await ensureRegisteredWorkerContext(ctx, root, binding)
      attempts.delete(controllerId)
      controllerState().set(controllerId, { outcome: "constructed", at: Date.now() })
      return "constructed"
    } catch {
      controllerState().set(controllerId, { outcome: "held", at: Date.now() })
      return "held"
    }
  }
  controllerState().set(controllerId, { outcome: "absent", at: Date.now() })
  return "absent"
}

/** Load-time recovery: scan the retained satellite worker areas and reconstruct every
 * controller context their retained records name. Single-flight per root (the flight exists
 * only while a scan runs, so a later kick rescans); every failure stays a hold (the retained
 * records survive; a later load or tool call retries), never a failed plugin load and never a
 * broken chat. Per-controller backoff keeps a failing construction from becoming a hot retry
 * loop against the service. */
const controllerAttemptsKey = Symbol.for("dev.writhelm.registered-worker-attempts-v1")
const controllerAttempts = () => processMap<number>(controllerAttemptsKey)

export function recoverRegisteredWorkerContexts(ctx: Plugin.Context, root: string): Promise<void> {
  const flights = recoveryFlights()
  const existing = flights.get(root)
  if (existing !== undefined) return existing
  const flight = (async () => {
    const controllers = await satelliteControllerDirs(root)
    for (const controllerId of controllers) {
      if (!uuidPattern.test(controllerId)) continue
      try {
        const outcome = await ensureSatelliteControllerContext(ctx, root, controllerId)
        if (outcome === "held") process.stderr.write(`Writhelm registered worker recovery held for controller ${controllerId}\n`)
      } catch { process.stderr.write(`Writhelm registered worker recovery held for controller ${controllerId}\n`) }
    }
  })()
  flights.set(root, flight)
  const selected = flight
  const cleanup = () => { if (flights.get(root) === selected) flights.delete(root) }
  void flight.then(cleanup, cleanup)
  return flight
}

/** Bounded wait for one controller's context to exist (the unassigned-host readiness pattern):
 * kicks the single-flight recovery at most once a second and waits. A fresh "absent" verdict
 * (retained custody names no recoverable controller) returns immediately — an honest hold,
 * never an ungated session — while a stale verdict is re-scanned once before holding, so a
 * controller record retained after the verdict is still picked up. */
export async function waitForSatelliteWorkerContext(root: string, ctx: Plugin.Context,
  controllerId: string, deadlineMs = 60000): Promise<RegisteredWorkerContext | undefined> {
  const deadline = Date.now() + deadlineMs
  let nextKick = 0
  for (;;) {
    const entry = workerContexts().get(controllerId)
    if (entry !== undefined) return entry.context
    const verdict = controllerState().get(controllerId)
    if (verdict?.outcome === "absent" && Date.now() - verdict.at < 5000) return undefined
    if (Date.now() >= nextKick) {
      nextKick = Date.now() + 1000
      try { await recoverRegisteredWorkerContexts(ctx, root) } catch { /* held recovery stays held */ }
    } else await wait(100)
    if (Date.now() >= deadline) return undefined
  }
}

/** Owner lookup for one assignment session: constructed contexts first (their registries read
 * the retained binding from custody), then the retained satellite custody on disk for a
 * controller whose context is not constructed yet. Custody reads only; absence for unknown
 * sessions; malformed records are absence. */
export async function satelliteRegisteredAssignment(root: string, sessionID: string): Promise<RegisteredAssignment | undefined> {
  if (typeof root !== "string" || !path.isAbsolute(root) || !sessionIDPattern.test(sessionID)) return undefined
  for (const entry of workerContexts().values()) {
    const record = await entry.context.registry.retainedBinding(sessionID).catch(() => undefined)
    if (record === undefined || record.scope !== "assignment") continue
    let template: "executor-v1" | "reviewer-v1" | undefined
    try {
      const intended = record.bindingJSON === null ? undefined : parse(record.bindingJSON).payload?.intendedExecution?.template
      template = intended === "reviewer-v1" || intended === "executor-v1" ? intended : undefined
    } catch { template = undefined } // a malformed binding payload keeps the executor cut, never an inferred role
    return { controllerId: entry.context.controllerId, workRoot: record.workRoot, template, context: entry.context }
  }
  const controllers = await satelliteControllerDirs(root)
  for (const controllerId of controllers) {
    if (!uuidPattern.test(controllerId)) continue
    const file = path.join(satelliteWorkerDirectory(root, controllerId), "native",
      `session-${createHash("sha256").update(sessionID).digest("hex")}.json`)
    const raw = await readCustodyRecord(file, 2 * 1024 * 1024)
    if (raw === undefined) continue
    const record = assignmentRecord(raw, sessionID)
    if (record === undefined) continue
    return { controllerId, workRoot: record.workRoot, template: record.template, context: undefined }
  }
  return undefined
}

/** Per-execute assignment-aware resolution (D2): a registered chat resolves through its
 * controller binding exactly as in A2; an assignment session resolves through the retained
 * binding of the satellite worker context that owns it — re-read from custody on every resolve,
 * never cached per session, with current service identity re-checked by the registry itself. */
export function registeredAssignmentResolver(root: string, requests: WorkRequestCustody,
  base: NativeWorkCredentialResolver): NativeWorkCredentialResolver {
  return {
    async resolve(actual: Pick<ToolContext, "sessionID" | "messageID" | "id" | "signal">) {
      const controller = await base.resolve(actual)
      if (controller !== undefined) return controller
      if (actual.signal.aborted || !actual.messageID || !actual.id) return undefined
      for (const entry of workerContexts().values()) {
        try {
          const channel = await entry.context.registry.resolve(actual)
          if (channel !== undefined) return channel
        } catch { /* an unbound or unrestored assignment is an unbound call, never a broken surface */ }
      }
      return undefined
    }
  }
}

/** Result-submission preflight routed to the context that owns the executing session: the same
 * governed original-receipt/diff/retention discipline, with the per-controller custody and the
 * passive worker observation of exactly that assignment. */
export function registeredAssignmentPreflight(): (raw: string, fresh: boolean, actual: ToolContext) => Promise<void> {
  return async (raw: string, fresh: boolean, actual: ToolContext) => {
    for (const entry of workerContexts().values()) {
      const record = await entry.context.registry.retainedBinding(actual.sessionID).catch(() => undefined)
      if (record === undefined || record.scope !== "assignment") continue
      if (!entry.context.passive || !entry.context.witness) nativeUnavailable()
      await resultSubmissionPreflight(entry.context.registry, entry.context.custody, entry.context.sourceRoot,
        () => entry.context.passive, () => entry.context.witness)(raw, fresh, actual)
      return
    }
    nativeUnavailable()
  }
}

/** Role gate for one assignment session's context event (the governed reviewer/executor split):
 * reviewers keep exactly the read/report surface; executors keep their create-time builtin
 * surface plus the canonical work tools. Planner-only writhelm_* tools never reach a worker. */
export function registeredAssignmentRole(event: { sessionID: string; tools: Record<string, unknown> }, assignment: RegisteredAssignment): void {
  for (const name of Object.keys(event.tools)) {
    if (assignment.template === "reviewer-v1") { if (!reviewerToolAllowed(name)) delete event.tools[name] }
    else if (name.startsWith("writhelm_") && !workTools.has(name)) delete event.tools[name]
  }
}

/** Read-only status over retained custody only (D10, the WrithelmStatus.kt discipline): counts
 * and identities, never tokens, proofs, paths or transcripts. Closed shape. */
export async function registeredStatus(root: string): Promise<Readonly<unknown>> {
  const controllers = await satelliteControllerDirs(root)
  const contexts: Array<Readonly<Record<string, unknown>>> = []
  const disk: Array<Readonly<Record<string, unknown>>> = []
  let heldAssignments = 0
  for (const controllerId of controllers) {
    if (!uuidPattern.test(controllerId)) continue
    const native = path.join(satelliteWorkerDirectory(root, controllerId), "native")
    const holds = (await fs.readdir(native).catch(() => [] as string[])).filter(name => name.startsWith("worker-recovery-hold-")).length
    heldAssignments += holds
    const entry = workerContexts().get(controllerId)
    if (entry !== undefined) {
      const sessionRows: ReadonlyArray<Readonly<{ raw: string }>> =
        await entry.context.custody.scan("session").catch(() => [] as ReadonlyArray<Readonly<{ raw: string }>>)
      const assignments = sessionRows
        .filter(row => { try { return parse(row.raw).scope === "assignment" } catch { return false } }).length
      contexts.push({ controllerId, projectId: entry.context.projectId, hostId: entry.context.hostId,
        assignments, recoveryHolds: holds, transportListening: true })
    } else disk.push({ controllerId, assignments: "retained", recoveryHolds: holds })
  }
  return Object.freeze({ formatVersion: 1, kind: "registered-status-v1", workerContexts: contexts,
    retainedControllers: disk, heldAssignments })
}
