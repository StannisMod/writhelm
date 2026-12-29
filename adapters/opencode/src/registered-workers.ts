// SPDX-License-Identifier: AGPL-3.0-only
import * as fs from "node:fs/promises"
import { constants } from "node:fs"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { setTimeout as wait } from "node:timers/promises"
import type { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { OpenCode, type OpenCodeClient } from "@opencode/client"
import { Service } from "@opencode/client/service"
import { isLosslessNumber } from "lossless-json"
import { ConnectedNativeAdapter } from "./connected-native.js"
import { LinuxWorkRequestCustody, type NativeWorkCredentialResolver, type WorkRequestCustody } from "./connected-tools.js"
import { LinuxGitWitness, resolveSatelliteGitExecutable } from "./linux-git-witness.js"
import { createNativeCredentialRegistry } from "./native-host-identity.js"
import { NativeCredentialRegistry } from "./native-credentials.js"
import { ProtectedNativeBridge } from "./native-bridge.js"
import { NativeContextPolicy, reviewerToolAllowed } from "./native-context-policy.js"
import { NativeContextSources, NativeContextProvenanceHold } from "./native-context-source.js"
import { NativeInitialAdapter, decodeNativeExecutionDeployment } from "./native-initial.js"
import { NativeInitialStart } from "./native-initial-start.js"
import { NativePassiveWorkers } from "./native-passive-worker.js"
import { NativeResultRetention } from "./native-result-retention.js"
import { NativeRuntimeClient, closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
// Both symbols are pre-existing exports of native-runtime.js on base HEAD (the satellite worker
// context already imports resultSubmissionPreflight); no I2-added export is referenced.
import { resultSubmissionPreflight, startCandidateDeliveryLoop } from "./native-runtime.js"
import { NativeDispatchFrontier, NativeWorkerPreparation } from "./native-worker-preparation.js"
import { NativeOwnerOrder, OwnerOrderHold } from "./native-owner-order.js"
import { NativeLaunchAdmission } from "./native-launch-admission.js"
import { NativeContinuationNotSent, NativeRoleContinuation, observeNativeContinuationAdmission } from "./native-role-continuation.js"
import { PlannerIncidents } from "./planner-incidents.js"
import { NativePlannerActivity, NativePlannerProgress } from "./native-planner-progress.js"
import { NativePlannerWait } from "./native-planner-wait.js"
import { CanonicalDispatchActivation } from "./native-plan-activation.js"
import { CanonicalCandidateActivation } from "./native-candidate-activation.js"
import { NativeCandidateReviewLifecycle } from "./native-candidate-review.js"
import { NativeAutomaticCandidateReview } from "./native-automatic-review.js"
import { NativeProjectChecks, bindProjectCheckTemplate, decodeProjectCheckProfile, type ProjectCheckProfile } from "./native-project-checks.js"
import { ProjectPreparation, type PreparationScope } from "./project-preparation.js"
import { prepareProjectChecks } from "./project-check-preparation.js"
import type { CandidateDeliveryProfile } from "./native-result-retention.js"
import type { WorkerRecoveryReport } from "./native-worker-coordinator.js"
import { exactLink } from "./link.js"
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
  /** Unified controller native custody at <CR>/native (also the registry and cycle custody). */
  readonly custody: LinuxNativeCustody
  readonly deployment: LinuxNativeCustody
  readonly orderCustody: LinuxNativeCustody
  readonly launchAdmission: NativeLaunchAdmission
  readonly order: NativeOwnerOrder
  readonly plannerStore: LinuxNativeCustody
  readonly plannerActivity: NativePlannerActivity
  readonly incidents: PlannerIncidents
  readonly roles: NativeRoleContinuation
  readonly plannerWait: NativePlannerWait
  readonly candidateReview: NativeCandidateReviewLifecycle
  /** Accessor view of workersState.passive (live view, not a frozen snapshot). Callers that
   * must trigger lazy qualification should use resolvePreparationView(). */
  readonly passive: NativePassiveWorkers | undefined
  readonly witness: LinuxGitWitness | undefined
  /** Accessor view of workersState.preparations: populated after resolvePreparationView()
   * confirms configured agents exist. Prefer resolvePreparationView() to trigger the check. */
  readonly preparations: NativeWorkerPreparation | undefined
  readonly preparationHeldReason: string | undefined
  readonly projectPreparation: ProjectPreparation | undefined
  readonly preparationScope: PreparationScope | undefined
  readonly canonicalDispatch: CanonicalDispatchActivation | undefined
  readonly canonicalCandidate: CanonicalCandidateActivation | undefined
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
  refreshProjectChecks(): Promise<void>
  getProjectChecks(): { profile: ProjectCheckProfile | undefined; digest: string | null }
  resolveNativeProjectId(): Promise<string>
  resolvePreparationView(): Promise<{ preparations: NativeWorkerPreparation | undefined; preparationHeldReason: string | undefined }>
  getRecoveryObservation(): { selectedWorkerObservation: "unobserved" | "not-selected" | "observed" | "held"; plannerWaitHold: string | null; workerRecoveryStage: string; lastWorkerReconstruction: WorkerRecoveryReport | null }
  readonly cycleReady: Promise<void>
  wakeOrder(): void
  readonly orderStatus: string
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

// --- Hot-swap module delegate box (H1-WORKER-LAUNCH-ENV-001 AC6) ---
// RegisteredWorkerContext, workersState.passive, canonicalDispatch (and its active frontiers/timers)
// are process-global singletons per controller that survive plugin hot-swap in globalThis. Domain-logic
// calls made through their long-lived closures route through ONE immutable delegate object stored on
// globalThis. A new plugin module generation swaps `box.current` by reference and installs (once per
// context) thin call-time indirection seams on the already-existing instances. It never deletes
// workerContexts entries, never creates contexts/frontiers/timers/subscriptions, never touches custody
// or session permissions, and performs no I/O during delegate refresh.

export interface RegisteredWorkerDelegates {
  readonly generation: string
  provisionHarnessExecutionDeployment: typeof provisionHarnessExecutionDeployment
  decodeNativeExecutionDeployment: typeof decodeNativeExecutionDeployment
  createProjectChecks: (...args: ConstructorParameters<typeof NativeProjectChecks>) => NativeProjectChecks
  prepareProjectChecks: typeof prepareProjectChecks
  createInitialStart: (...args: ConstructorParameters<typeof NativeInitialStart>) => NativeInitialStart
  startCandidateDeliveryLoop: typeof startCandidateDeliveryLoop
}

type RegisteredDelegateBox = { current: RegisteredWorkerDelegates; moduleGeneration: symbol }
const registeredDelegateBoxKey = Symbol.for("dev.writhelm.registered-worker-delegate-box-v1")
const moduleGenerationToken = Symbol("writhelm.registered-workers.module-generation")
const registeredContextDelegateStatesKey = Symbol.for("dev.writhelm.registered-worker-context-delegate-states-v1")

const localRegisteredWorkerDelegates = (): RegisteredWorkerDelegates => Object.freeze({
  generation: randomUUID(),
  provisionHarnessExecutionDeployment,
  decodeNativeExecutionDeployment,
  createProjectChecks: (...args: ConstructorParameters<typeof NativeProjectChecks>) => new NativeProjectChecks(...args),
  prepareProjectChecks,
  createInitialStart: (...args: ConstructorParameters<typeof NativeInitialStart>) => new NativeInitialStart(...args),
  startCandidateDeliveryLoop,
})

function registeredDelegateBox(): RegisteredDelegateBox {
  const global = globalThis as unknown as Record<symbol, RegisteredDelegateBox | undefined>
  if (global[registeredDelegateBoxKey] === undefined) {
    Object.defineProperty(globalThis, registeredDelegateBoxKey, {
      value: { current: localRegisteredWorkerDelegates(), moduleGeneration: moduleGenerationToken },
    })
  }
  return global[registeredDelegateBoxKey]!
}

export function currentRegisteredWorkerDelegates(): RegisteredWorkerDelegates {
  return registeredDelegateBox().current
}

type CandidateDeliveryDelegateDeps = Readonly<{
  client: OpenCodeClient
  custody: LinuxNativeCustody
  deployment: LinuxNativeCustody
  witness: LinuxGitWitness
  registry: NativeCredentialRegistry
  candidateReview: NativeCandidateReviewLifecycle
  controllerSessionID: string
  sourceRoot: string
  getProjectChecks: () => { profile: ProjectCheckProfile | undefined; digest: string | null }
}>

type ContextDelegateState = {
  context: RegisteredWorkerContext
  root: string
  controllerSessionID: string
  native: OpenCodeClient | undefined
  forbiddenAreas: string[]
  candidateDeps: CandidateDeliveryDelegateDeps | undefined
  seamsBound: boolean
}

const contextDelegateStates = () => processMap<ContextDelegateState>(registeredContextDelegateStatesKey)

function candidateDeliveryViaDelegates(deps: CandidateDeliveryDelegateDeps, profile: CandidateDeliveryProfile) {
  const { profile: selectedChecks, digest: selectedDigest } = deps.getProjectChecks()
  const projectPolicyCurrent = async () => {
    const explicit = await deps.deployment.read("project-check-profile", "current"), template = await deps.deployment.read("project-check-template", "current")
    if (explicit !== undefined && template !== undefined) return false
    const raw = template ?? explicit
    return (raw === undefined ? null : createHash("sha256").update(raw).digest("hex")) === selectedDigest
  }
  const delegates = currentRegisteredWorkerDelegates()
  const projectChecks = selectedChecks ? delegates.createProjectChecks(deps.client, deps.custody, deps.witness, selectedChecks, async (job, signal) => {
    if (!await projectPolicyCurrent()) nativeUnavailable()
    const original = await deps.custody.read("candidate-operation", profile.operationId)
    if (original === undefined) nativeUnavailable()
    return deps.registry.candidateTestPermit(deps.controllerSessionID, original, profile.planRefJSON, JSON.stringify(job), signal)
  }) : undefined
  return delegates.startCandidateDeliveryLoop(deps.sourceRoot, deps.custody, deps.witness, deps.registry, deps.controllerSessionID,
    { profile, pollMillis: 5000, canonicalReview: (selected, candidate, selection, signal) => deps.candidateReview.advance(selected, candidate, selection, signal),
      checkAdmission: async (job) => job.command[0] !== "project-check-v1" || Boolean(projectChecks &&
        await projectPolicyCurrent() && await projectChecks.current(job, profile.head)),
      execute: async (job, signal) => {
        if (job.command[0] === "project-check-v1") return projectChecks ? projectChecks.run(job, profile.head, signal) :
          { outcome: "unavailable", output: "Protected project-check execution profile unavailable" }
        if (job.command[0] !== "immutable-git-file-sha256-v1" || job.command.length !== 3) return { outcome: "unavailable", output: "Selected executor does not support this planned check" }
        try { return await deps.witness.checkCandidateFile(deps.sourceRoot, { ...profile.head, ...job.candidate }, job.command[1]!, job.command[2]!, signal) }
        catch { return { outcome: signal.aborted ? "cancelled" : "unavailable", output: "Immutable candidate/check observation unavailable" } }
      } })
}

function contextDelegateStateFor(context: RegisteredWorkerContext, binding?: RegisteredSessionBinding,
  known?: { root?: string; controllerSessionID?: string; native?: OpenCodeClient; forbiddenAreas?: readonly string[] }): ContextDelegateState {
  const states = contextDelegateStates()
  const existing = states.get(context.controllerId)
  if (existing !== undefined) return existing
  const passive = context.passive as unknown as { controllerSessionID?: string; native?: OpenCodeClient; config?: { worktreeParent?: string } } | undefined
  const deploymentForbidden = (context.deployment as unknown as { forbiddenAreas?: readonly string[] }).forbiddenAreas
  const forbiddenAreas = [...(known?.forbiddenAreas ?? (Array.isArray(deploymentForbidden) ? deploymentForbidden : [context.sourceRoot]))]
  const worktreeParent = context.preparationScope?.worktreeParent ?? passive?.config?.worktreeParent
  if (worktreeParent !== undefined && !forbiddenAreas.includes(worktreeParent)) forbiddenAreas.push(worktreeParent)
  const native = known?.native ?? passive?.native
  const root = known?.root ?? path.dirname(context.deployment.root)
  const controllerSessionID = known?.controllerSessionID ?? binding?.sessionId ?? passive?.controllerSessionID ?? ""
  const candidateDeps: CandidateDeliveryDelegateDeps | undefined = native !== undefined && context.witness !== undefined &&
    context.preparationScope !== undefined && controllerSessionID.length > 0 ? {
      client: native, custody: context.custody, deployment: context.deployment, witness: context.witness,
      registry: context.registry, candidateReview: context.candidateReview, controllerSessionID,
      sourceRoot: context.sourceRoot, getProjectChecks: () => context.getProjectChecks(),
    } : undefined
  const state: ContextDelegateState = {
    context, root, controllerSessionID, native, forbiddenAreas, candidateDeps,
    seamsBound: false,
  }
  states.set(context.controllerId, state)
  return state
}

/** Pure synchronous installation of dynamic-dispatch seams on an existing context's instances.
 * Dynamic properties (`provisionExecution`, `deploymentModel`, `create`) are plain own/prototype
 * properties in every published generation; rebinding them reaches already-running frontiers that
 * hold the old NativeWorkerPreparation/NativeInitialStart/CanonicalCandidateActivation closures. */
function bindContextDelegateSeams(state: ContextDelegateState): void {
  if (state.seamsBound) return
  const context = state.context
  const passive = context.passive as unknown as { provisionExecution?: (profileRecordJSON: string) => Promise<unknown> } | undefined
  if (passive !== undefined && state.native !== undefined && state.controllerSessionID.length > 0) {
    passive.provisionExecution = async (profileRecordJSON: string) => {
      await currentRegisteredWorkerDelegates().provisionHarnessExecutionDeployment({
        root: state.root, projectId: context.projectId, forbiddenAreas: [...state.forbiddenAreas],
        sessionID: state.controllerSessionID, workRoot: context.sourceRoot, profileRecordJSON,
      }, state.native!)
    }
  }
  const initial = context.initial as unknown as { deploymentModel?: (profileJSON: string, deploymentJSON: string) => unknown }
  if (typeof initial.deploymentModel === "function") {
    initial.deploymentModel = (profileJSON, deploymentJSON) =>
      currentRegisteredWorkerDelegates().decodeNativeExecutionDeployment(profileJSON, deploymentJSON)
  }
  if (context.canonicalCandidate !== undefined && state.candidateDeps !== undefined) {
    const deps = state.candidateDeps
    ;(context.canonicalCandidate as unknown as { create?: (profile: CandidateDeliveryProfile) => unknown }).create =
      (profile) => candidateDeliveryViaDelegates(deps, profile)
  }
  state.seamsBound = true
}

function registerContextDelegateState(context: RegisteredWorkerContext, binding?: RegisteredSessionBinding,
  known?: { root?: string; controllerSessionID?: string; native?: OpenCodeClient; forbiddenAreas?: readonly string[] }): ContextDelegateState {
  const state = contextDelegateStateFor(context, binding, known)
  bindContextDelegateSeams(state)
  return state
}

/** Explicitly publish/refresh the process-wide current delegate object and bind all already-cached
 * controller contexts (including contexts created by an older module generation). Synchronous,
 * in-memory only: zero custody retain/replace, zero permission calls, zero timers/frontiers. */
export function refreshRegisteredWorkerDelegates(overrides?: Partial<RegisteredWorkerDelegates>): RegisteredWorkerDelegates {
  const next = overrides === undefined ? localRegisteredWorkerDelegates() :
    Object.freeze({ ...localRegisteredWorkerDelegates(), ...overrides })
  const box = registeredDelegateBox()
  box.current = next
  box.moduleGeneration = moduleGenerationToken
  for (const entry of workerContexts().values()) {
    try { registerContextDelegateState(entry.context, entry.binding) } catch { /* one malformed context never blocks others */ }
  }
  for (const state of contextDelegateStates().values()) {
    try { bindContextDelegateSeams(state) } catch { /* best-effort seam installation, call-time box still current */ }
  }
  return next
}

/** Idempotent guard used on hot paths (getContext / ensureRegisteredWorkerContext): refreshes the box
 * only when THIS module generation is not the generation currently published in the box (e.g. after
 * hot-swap to this module), or when a pre-existing context has not yet had its seams bound. */
export function ensureRegisteredWorkerDelegatesCurrent(): void {
  const box = registeredDelegateBox()
  if (box.moduleGeneration !== moduleGenerationToken) {
    refreshRegisteredWorkerDelegates()
    return
  }
  for (const entry of workerContexts().values()) {
    const state = contextDelegateStates().get(entry.context.controllerId)
    if (state === undefined || !state.seamsBound) registerContextDelegateState(entry.context, entry.binding)
  }
}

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
const controllerDirPattern = /^controller-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
const custodyFilePattern = /^[a-z][a-z-]{0,31}-[0-9a-f]{64}\.json$/

/** Per-controller operational root <CR> and unified native custody <CR>/native. */
export function controllerRootDir(root: string, controllerId: string): string {
  return path.join(root, "controllers", "controller-" + controllerId)
}
export function controllerNativeCustodyDir(root: string, controllerId: string): string {
  return path.join(controllerRootDir(root, controllerId), "native")
}

/** Union of retained legacy satellite-worker controller IDs and <CR> controller-<uuid>
 * directories (the only directories under <P>/controllers that name a controller). */
async function controllerCandidates(root: string): Promise<string[]> {
  const legacy = await satelliteControllerDirs(root)
  const names = await fs.readdir(path.join(root, "controllers")).catch(() => [] as string[])
  if (names.length > 512) nativeUnavailable()
  const found = new Set<string>()
  for (const name of legacy) if (uuidPattern.test(name)) found.add(name)
  for (const name of names) {
    const match = controllerDirPattern.exec(name)
    if (match === null) continue
    const stat = await fs.lstat(path.join(root, "controllers", name)).catch(() => undefined)
    if (stat !== undefined && stat.isDirectory() && !stat.isSymbolicLink()) found.add(match[1]!)
  }
  if (found.size > 256) nativeUnavailable()
  return [...found].sort()
}

/** Raw-byte counterpart of readCustodyRecord: O_NOFOLLOW open, owner/mode/nlink/size and
 * stat identity around the read, so a symlink window can never substitute bytes. */
async function readCustodyBytes(file: string, limit: number): Promise<Buffer | undefined> {
  let handle: fs.FileHandle
  try { handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    return nativeUnavailable()
  }
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.uid !== process.getuid!() || (before.mode & 0o077) !== 0 || before.nlink !== 1 || before.size > limit)
      nativeUnavailable()
    const bytes = await handle.readFile()
    const after = await handle.stat()
    if (after.ino !== before.ino || after.dev !== before.dev ||
      bytes.length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs)
      nativeUnavailable()
    return bytes
  } finally { await handle.close() }
}

/** One-time no-clobber move of legacy <P>/satellite-workers/<id>/native custody files into
 * <CR>/native before any registry adopt/bind/restoreAll or scan runs on the new root.
 * Only regular, single-link, owner-only <kind>-<64hex>.json files are linked then unlinked
 * (nlink returns to 1 before any reader runs); foreign names, directories and symlinks stay
 * in legacy and only produce a path-only stderr note. Existing identical dst bytes drop the
 * legacy copy; differing bytes are never overwritten and refuse with nativeUnavailable(). */
export async function migrateLegacySatelliteCustody(root: string, controllerId: string,
  forbidden: readonly string[]): Promise<void> {
  if (typeof root !== "string" || !path.isAbsolute(root) || !uuidPattern.test(controllerId) || !forbidden.length) nativeUnavailable()
  const legacyDir = path.join(satelliteWorkerDirectory(root, controllerId), "native")
  let legacyStat
  try { legacyStat = await fs.lstat(legacyDir) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error }
  if (legacyStat.isSymbolicLink() || !legacyStat.isDirectory()) nativeUnavailable()
  const destination = new LinuxNativeCustody(controllerNativeCustodyDir(root, controllerId), forbidden)
  await destination.initialize()
  const names = await fs.readdir(legacyDir)
  let matched = 0
  for (const name of names) {
    if (!custodyFilePattern.test(name)) {
      process.stderr.write("Writhelm legacy satellite custody non-custody entry retained (not migrated) in " + legacyDir + "\n")
      continue
    }
    if (++matched > 1024) nativeUnavailable()
    const srcPath = path.join(legacyDir, name), dstPath = path.join(destination.root, name)
    let stat
    try { stat = await fs.lstat(srcPath) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid!() || (stat.mode & 0o077) !== 0) {
      process.stderr.write("Writhelm legacy satellite custody unsafe entry skipped (not migrated) in " + legacyDir + "\n")
      continue
    }
    const srcBytes = await readCustodyBytes(srcPath, 2 * 1024 * 1024)
    if (srcBytes === undefined) continue
    let linked = false
    try { await fs.link(srcPath, dstPath); linked = true }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
    if (linked) {
      await fs.unlink(srcPath)
      const moved = await fs.lstat(dstPath)
      if (!moved.isFile() || moved.isSymbolicLink() || moved.nlink !== 1 || moved.size !== srcBytes.length) nativeUnavailable()
    } else {
      const dstBytes = await readCustodyBytes(dstPath, 2 * 1024 * 1024)
      if (dstBytes === undefined || !dstBytes.equals(srcBytes)) nativeUnavailable()
      await fs.unlink(srcPath)
    }
  }
  const dirHandle = await fs.open(destination.root, "r")
  try { await dirHandle.sync() } finally { await dirHandle.close() }
  // Best-effort: rmdir removes only an empty directory and never touches requests/ or area.
  await fs.rmdir(legacyDir).catch(() => undefined)
}

type RegisteredPlannerActivity = Readonly<{ store: LinuxNativeCustody; activity: NativePlannerActivity }>
const registeredPlannerActivityKey = Symbol.for("dev.writhelm.registered-planner-activity-v1")
const registeredPlannerActivityMap = () => processMap<Promise<RegisteredPlannerActivity>>(registeredPlannerActivityKey)

/** One shared per-controller planner custody and NativePlannerActivity instance per process.
 * ProjectPreparation, roles/plannerProgress and later planning/knowledge lanes share this exact
 * instance so NativePlannerProgress observes every command's before/after pair (H1-10). */
export async function registeredPlannerActivityFor(root: string,
  binding: RegisteredSessionBinding): Promise<{ store: LinuxNativeCustody; activity: NativePlannerActivity }> {
  if (typeof root !== "string" || !path.isAbsolute(root) || !uuidPattern.test(binding.controllerId)) nativeUnavailable()
  const map = registeredPlannerActivityMap(), key = binding.controllerId
  let pending = map.get(key)
  if (pending === undefined) {
    pending = (async () => {
      const workRoot = await fs.realpath(binding.directory)
      const store = new LinuxNativeCustody(path.join(controllerRootDir(root, binding.controllerId), "planner-state"), [workRoot])
      await store.initialize()
      await store.requireOutside(workRoot)
      const activity = new NativePlannerActivity(store, { storeId: binding.storeId, projectId: binding.projectId,
        controllerId: binding.controllerId, sessionID: binding.sessionId })
      return Object.freeze({ store, activity })
    })()
    map.set(key, pending)
    const selected = pending
    void selected.catch(() => { if (map.get(key) === selected) map.delete(key) })
  }
  const entry = await pending
  if (entry.activity.scope.storeId !== binding.storeId || entry.activity.scope.projectId !== binding.projectId ||
    entry.activity.scope.sessionID !== binding.sessionId || entry.activity.scope.controllerId !== binding.controllerId)
    nativeUnavailable()
  return entry
}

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
  if (locator.storeId !== binding.storeId || locator.projectId !== binding.projectId || locator.controllerId !== binding.controllerId)
    nativeUnavailable()
  const area = satelliteWorkerDirectory(root, binding.controllerId)
  const forbidden = [serveDirectory, sourceRoot]
  const custody = new LinuxNativeCustody(controllerNativeCustodyDir(root, binding.controllerId), forbidden)
  const requests = new LinuxWorkRequestCustody(path.join(area, "requests"), forbidden)
  const deployment = new LinuxNativeCustody(path.join(controllerRootDir(root, binding.controllerId), "bootstrap"), forbidden)
  // Migrate legacy satellite custody into <CR>/native BEFORE the registry scans/restores it.
  await migrateLegacySatelliteCustody(root, binding.controllerId, forbidden)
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
  const orderCustody = new LinuxNativeCustody(path.join(root, "owner-orders"), forbidden)
  await orderCustody.initialize()
  const order = new NativeOwnerOrder(orderCustody, { storeId: binding.storeId, projectId: binding.projectId,
    controllerId: binding.controllerId, sessionID: binding.sessionId })
  const launchAdmission = new NativeLaunchAdmission(order, registry, binding.sessionId, binding.projectId, custody)
  const bridge = new ProtectedNativeBridge(registry, custody, binding.sessionId, locator.hostId, async sessionID => {
    const frame = await registry.workerContext(sessionID)
    await launchAdmission.assignment({ projectId: binding.projectId, id: frame.assignmentId }, BigInt(frame.recordGeneration),
      new AbortController().signal)
  })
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
    (sessionID, bindingJSON) => connected.continuedPacketMatches(sessionID, bindingJSON),
    assignment => { const a = assignment as { key: unknown; generation: unknown }
      return launchAdmission.assignment(a.key, a.generation, new AbortController().signal) },
    // One bounded per-session reconciliation for a follow-up on a still-closed gate: the
    // load-time recovery may have restored against the pre-restart serve record (the chat's
    // re-registration refreshes it only afterwards), so a legitimately-active receiver can
    // sit held until its next prompt re-runs exactly its own restore row.
    async sessionID => { await initial.restore(sessionID) }, true)
  // Stateless NativeInitialStart instances are issued per current delegate generation and cached by
  // delegate identity; existing frontiers hold this stable proxy and always enter the current one.
  const initialStartsByDelegate = new WeakMap<RegisteredWorkerDelegates, NativeInitialStart>()
  const freshInitialStart = (): NativeInitialStart => {
    const delegates = currentRegisteredWorkerDelegates()
    let start = initialStartsByDelegate.get(delegates)
    if (start === undefined) {
      start = delegates.createInitialStart(registry, initial, custody, deployment, binding.sessionId, binding.projectId,
        launchAdmission, undefined)
      initialStartsByDelegate.set(delegates, start)
    }
    return start
  }
  const initialStart = {
    run: (selectionJSON: string, actual: Parameters<NativeInitialStart["run"]>[1], startId?: string) =>
      freshInitialStart().run(selectionJSON, actual, startId),
    runController: (selectionJSON: string, startId: string, signal: AbortSignal) =>
      freshInitialStart().runController(selectionJSON, startId, signal),
    restoreController: (startId: string, signal: AbortSignal) => freshInitialStart().restoreController(startId, signal),
  } as unknown as NativeInitialStart
  const plannerBundle = await registeredPlannerActivityFor(root, binding)
  const plannerStore = plannerBundle.store, plannerActivity = plannerBundle.activity
  const plannerProgress = new NativePlannerProgress(plannerActivity, registry, launchAdmission.order)
  const incidentCustody = new LinuxNativeCustody(path.join(root, "planner-incidents"), forbidden)
  await incidentCustody.initialize()
  const incidents = new PlannerIncidents(incidentCustody)
  const incidentScope = { storeId: binding.storeId, projectId: binding.projectId, controllerId: binding.controllerId,
    sessionID: binding.sessionId }
  const cycleBox: {
    witness: LinuxGitWitness | undefined
    preparationScope: PreparationScope | undefined
    projectPreparation: ProjectPreparation | undefined
    canonicalDispatch: CanonicalDispatchActivation | undefined
    canonicalCandidate: CanonicalCandidateActivation | undefined
    automaticReview: NativeAutomaticCandidateReview | undefined
    nativeProjectId: string | undefined
    checkState: { profile: ProjectCheckProfile | undefined; digest: string | null }
    checkLoadError: boolean
    workerRecoveryState: "unobserved" | "not-selected" | "observed" | "held"
    workerRecoveryStage: string
    workerReconstruction: WorkerRecoveryReport | undefined
    plannerStarted: boolean
    orderClosed: boolean
    orderTimer: ReturnType<typeof setInterval> | undefined
    orderWork: Promise<void> | undefined
    orderAbort: AbortController
    orderStatus: string
    legacyDispatchPresent: boolean
  } = {
    witness: undefined, preparationScope: undefined, projectPreparation: undefined,
    canonicalDispatch: undefined, canonicalCandidate: undefined, automaticReview: undefined,
    nativeProjectId: undefined, checkState: { profile: undefined, digest: null }, checkLoadError: false,
    workerRecoveryState: "unobserved", workerRecoveryStage: "unobserved", workerReconstruction: undefined,
    plannerStarted: false, orderClosed: false, orderTimer: undefined, orderWork: undefined,
    orderAbort: new AbortController(), orderStatus: "waiting-owner-order", legacyDispatchPresent: false,
  }
  let plannerWaitRef: NativePlannerWait | undefined
  const roles = new NativeRoleContinuation(custody, async sessionID => {
    if (sessionID === binding.sessionId) {
      if (plannerWaitRef && !await plannerWaitRef.permitted()) nativeUnavailable()
      const frame = await plannerProgress.observe(new AbortController().signal)
      if (!frame) return
      const pending = await incidents.pending(incidentScope), visible = []
      for (const incident of pending) {
        let subject = ""
        if (incident.subject) {
          const ref = exactLink(incident.subject); if (!ref || ref.project !== binding.projectId) nativeUnavailable()
          const signal = new AbortController().signal
          const channel = await registry.planningKnowledgeContextChannel(sessionID, signal)
          const response = exactJSON(await channel.send("reads", contextJSON({ formatVersion: 1, projectId: binding.projectId,
            operation: "read_request", subject: { id: ref.requestId } }), signal), nativeUnavailable)
          const record = response.data?.record
          if (response.kind === "read" && record?.payload?.requestDigest === ref.requestDigest &&
            record?.payload?.packetDigest === ref.packetDigest) subject = incident.subject
          else if (response.kind !== "error") nativeUnavailable()
        }
        visible.push({ ...incident, subject })
      }
      return { ...frame, incidents: visible, candidateProgress: cycleBox.canonicalCandidate?.plannerProgress() ?? [] }
    }
    if ((await registry.inspect(sessionID))?.scope !== "assignment") return
    const frame = await registry.workerContext(sessionID)
    if (frame.nativeReady && !frame.finishedHandoff)
      await launchAdmission.assignment({ projectId: binding.projectId, id: frame.assignmentId }, BigInt(frame.recordGeneration),
        new AbortController().signal)
    return { assignmentId: frame.assignmentId, executionGeneration: frame.executionGeneration, bindingJSON: frame.bindingJSON,
      nativeReady: frame.nativeReady, finishedHandoff: frame.finishedHandoff, planJSON: frame.planJSON, checkpointJSON: frame.checkpointJSON }
  }, async (input, signal) => {
    try {
      if (input.sessionID === binding.sessionId) {
        if (plannerWaitRef && !await plannerWaitRef.permitted()) nativeUnavailable()
        if (!await registry.controllerPlanningAdmission(input.sessionID, signal)) nativeUnavailable()
      }
      if (signal.aborted) nativeUnavailable()
    } catch {
      // Only the read-only preflight is inside this catch. The native API below is deliberately
      // outside: transport failure after dispatch must remain UNKNOWN.
      throw new NativeContinuationNotSent()
    }
    // serve.client.session.synthetic has the exact SessionApi signature of ctx.session.synthetic
    // and returns SessionInboxSynthetic ({id,sessionID,type,payload:{text,metadata}}) which roles
    // inspects via value?.payload ?? value. Addressed by input.sessionID on our own serve.
    return serve.client.session.synthetic(input, { signal })
  }, async (sessionID, ids) => {
    if (sessionID !== binding.sessionId ||
      !await registry.controllerPlanningAdmission(sessionID, new AbortController().signal)) nativeUnavailable()
    await incidents.acknowledge(incidentScope, ids)
  }, input => observeNativeContinuationAdmission(serve.client.session, input))
  const plannerWait = new NativePlannerWait(plannerStore, plannerActivity.scope, sourceRoot, async () => {
    const bound = await registry.inspect(binding.sessionId)
    if (bound?.scope !== "controller") nativeUnavailable()
    const actual = await serve.client.session.get({ sessionID: binding.sessionId })
    return { id: actual.id, directory: actual.location.directory, busy: actual.time.busy, idle: actual.time.idle, outcome: actual.outcome,
      archived: actual.time.archived !== undefined, reverted: actual.revert !== undefined,
      binding: contextJSON({ hostId: bound.hostId, epoch: bound.epoch, sessionID: bound.sessionID, controllerId: binding.controllerId }) }
  }, roles, async () => (await incidents.pending(incidentScope)).length > 0)
  plannerWaitRef = plannerWait

  type PreparationView = { preparations: NativeWorkerPreparation | undefined; preparationHeldReason: string | undefined }
  const workersState: {
    passive: NativePassiveWorkers | undefined
    preparations: NativeWorkerPreparation | undefined
    preparationHeldReason: string | undefined
    inflight: Promise<PreparationView> | undefined
  } = {
    passive: undefined, preparations: undefined,
    preparationHeldReason: "No passive deployment profile is configured; service/native qualification is not inferred",
    inflight: undefined,
  }

  // The service provisioned the controller's passive deployment at configure time (B1); the
  // satellite reads it from the shared controller bootstrap exactly like the paired runtime.
  // witness and ProjectPreparation depend ONLY on passive-profile, never on agent.list.
  let passiveWorktreeParent: string | undefined
  let passiveAgents: Record<"executor-v1" | "reviewer-v1", string> | undefined
  const requireNativeProjectId = async (): Promise<string> => {
    const cached = cycleBox.nativeProjectId
    if (cached !== undefined) return cached
    const info = await serve.client.session.get({ sessionID: binding.sessionId })
    if (info.id !== binding.sessionId || info.revert || info.location.directory !== sourceRoot ||
      typeof info.projectID !== "string" || !info.projectID.length) nativeUnavailable()
    cycleBox.nativeProjectId = info.projectID
    return info.projectID
  }
  const passiveRaw = await deployment.read("passive-profile", "current")
  if (passiveRaw !== undefined) {
    const p = closedObject(parse(passiveRaw), ["formatVersion", "repositoryId", "worktreeParent", "git", "agents"])
    const git = closedObject(p.git, ["path", "sha256"]), agents = closedObject(p.agents, ["executor-v1", "reviewer-v1"])
    if (!isLosslessNumber(p.formatVersion) || p.formatVersion.value !== "1" || typeof p.repositoryId !== "string" || !uuidPattern.test(p.repositoryId) ||
      typeof p.worktreeParent !== "string" || !path.isAbsolute(p.worktreeParent) || typeof git.path !== "string" || typeof git.sha256 !== "string" ||
      [agents["executor-v1"], agents["reviewer-v1"]].some(s => typeof s !== "string" || !s.length)) nativeUnavailable()
    const witness = new LinuxGitWitness(await resolveSatelliteGitExecutable({ path: git.path, sha256: git.sha256 }, AbortSignal.timeout(15000)))
    await custody.requireOutside(p.worktreeParent)
    await requests.requireOutside(p.worktreeParent)
    const preparationScope: PreparationScope = { storeId: binding.storeId, projectId: binding.projectId,
      controllerId: binding.controllerId, sessionID: binding.sessionId, root: controllerRootDir(root, binding.controllerId),
      workRoot: sourceRoot, worktreeParent: p.worktreeParent, repositoryId: p.repositoryId }
    passiveWorktreeParent = p.worktreeParent
    passiveAgents = agents as Record<"executor-v1" | "reviewer-v1", string>
    cycleBox.witness = witness
    cycleBox.preparationScope = preparationScope
    cycleBox.projectPreparation = new ProjectPreparation(preparationScope, custody, witness, serve.client, plannerActivity)
    const nativeProjectId = await requireNativeProjectId()
    // Pure configuration holder (native-passive-worker.ts constructor only freezes config):
    // transport pos. 6 uses this instance for read-only proof/boundary lanes without an
    // agent.list block, while preparations/run and resolvePreparationView gate on agent.list.
    workersState.passive = new NativePassiveWorkers(serve.client, registry, custody, binding.sessionId, { sourceRoot,
      worktreeParent: p.worktreeParent, nativeProjectId, repositoryId: p.repositoryId,
      controllerId: binding.controllerId, hostId: locator.hostId, agents: passiveAgents }, witness,
      async profileRecordJSON => {
        await currentRegisteredWorkerDelegates().provisionHarnessExecutionDeployment({ root: controllerRootDir(root, binding.controllerId),
          projectId: binding.projectId, forbiddenAreas: [...forbidden, p.worktreeParent], sessionID: binding.sessionId,
          workRoot: sourceRoot, profileRecordJSON }, serve.client)
      }, (selection, signal, assignmentId) => launchAdmission.preparation(selection, signal, assignmentId))
    workersState.preparationHeldReason = "Worker preparation qualification has not completed yet on this serve"
  }

  const requirePreparations = (): NativeWorkerPreparation => {
    const current = workersState.preparations
    if (current === undefined) nativeUnavailable()
    return current
  }
  // Retryable single-flight builder: success is cached permanently, negative qualification is
  // never cached (inflight clears in finally) so late agent/profile provisioning is picked up.
  const buildWorkersStack = async (): Promise<PreparationView> => {
    const passiveObj = workersState.passive
    const worktreeParent = passiveWorktreeParent, agents = passiveAgents
    if (passiveObj === undefined || worktreeParent === undefined || agents === undefined)
      return { preparations: undefined, preparationHeldReason: "No passive deployment profile is configured; service/native qualification is not inferred" }
    // B0 gap (5): a session created with a non-existent agent is accepted but never executes.
    const inventory = await serve.client.agent.list({ location: { directory: sourceRoot } })
    const known = new Set((inventory.data ?? []).map(agent => agent?.id))
    const missing = Object.values(agents).filter(agent => !known.has(agent))
    if (missing.length > 0)
      return { preparations: undefined, preparationHeldReason: `Configured worker agent(s) do not exist on this serve: ${missing.join(", ")}` }
    const existing = workersState.preparations
    const preparations = existing ?? new NativeWorkerPreparation(registry, passiveObj, custody, binding.sessionId,
      { projectId: binding.projectId, controllerId: binding.controllerId, hostId: locator.hostId, worktreeParent },
      launchAdmission, undefined)
    return { preparations, preparationHeldReason: undefined }
  }
  const resolvePreparationView = (): Promise<PreparationView> => {
    if (workersState.preparations !== undefined)
      return Promise.resolve({ preparations: workersState.preparations, preparationHeldReason: undefined })
    if (workersState.inflight === undefined) {
      const flight = (async (): Promise<PreparationView> => {
        try {
          const view = await buildWorkersStack()
          workersState.preparationHeldReason = view.preparationHeldReason
          if (view.preparations !== undefined) workersState.preparations = view.preparations
          return view
        } catch {
          const preparationHeldReason = "Worker preparation qualification is held on this serve; retry is permitted"
          workersState.preparationHeldReason = preparationHeldReason
          return { preparations: undefined, preparationHeldReason }
        } finally { workersState.inflight = undefined }
      })()
      workersState.inflight = flight
    }
    return workersState.inflight
  }

  const requireProjectScope = (): string => {
    const worktreeParent = passiveWorktreeParent
    if (worktreeParent === undefined) nativeUnavailable()
    return worktreeParent
  }
  const loadProjectChecks = async (): Promise<void> => {
    const worktreeParent = requireProjectScope()
    const explicit = await deployment.read("project-check-profile", "current"), template = await deployment.read("project-check-template", "current")
    if (explicit !== undefined && template !== undefined) nativeUnavailable()
    const raw = template ?? explicit, nativeProjectId = await requireNativeProjectId()
    const selected = template !== undefined ? bindProjectCheckTemplate(template, nativeProjectId) :
      explicit === undefined ? undefined : decodeProjectCheckProfile(explicit)
    if (selected && (selected.sourceRoot !== sourceRoot || selected.worktreeParent !== worktreeParent ||
      selected.nativeProjectId !== nativeProjectId)) nativeUnavailable()
    cycleBox.checkState.profile = selected
    cycleBox.checkState.digest = raw === undefined ? null : createHash("sha256").update(raw).digest("hex")
    cycleBox.checkLoadError = false
  }
  // Satellite failure isolation (deliberate difference from governed fail-fast startup):
  // a project-check policy conflict holds project checks (getProjectChecks/refresh throw),
  // never the whole worker context and never silently as "no checks configured".
  if (passiveWorktreeParent !== undefined) {
    try { await loadProjectChecks() }
    catch { cycleBox.checkLoadError = true; cycleBox.checkState = { profile: undefined, digest: null } }
  }

  let candidateReviewRef: NativeCandidateReviewLifecycle | undefined
  const candidateReview = new NativeCandidateReviewLifecycle(registry, initialStart, custody, binding.sessionId, binding.projectId,
    async (profile, candidate, selection, signal) => {
      const view = await resolvePreparationView()
      if (view.preparations === undefined || candidateReviewRef === undefined) nativeUnavailable()
      cycleBox.automaticReview ??= new NativeAutomaticCandidateReview(registry, view.preparations, candidateReviewRef, custody,
        binding.sessionId, binding.projectId)
      return cycleBox.automaticReview.prepare(profile, candidate, selection, signal)
    })
  candidateReviewRef = candidateReview

  const getProjectChecks = (): { profile: ProjectCheckProfile | undefined; digest: string | null } => {
    // A failed initial policy load is never reported as "no checks configured".
    if (cycleBox.checkLoadError) nativeUnavailable()
    return { profile: cycleBox.checkState.profile, digest: cycleBox.checkState.digest }
  }
  if (cycleBox.preparationScope !== undefined && cycleBox.witness !== undefined && passiveWorktreeParent !== undefined) {
    cycleBox.canonicalDispatch = new CanonicalDispatchActivation(custody, binding.projectId, binding.sessionId,
      async (planId, signal) => {
        const frame = await registry.dispatchContext(binding.sessionId, planId, signal)
        if (typeof frame.planJSON !== "string") nativeUnavailable()
        return { planJSON: frame.planJSON }
      },
      planId => new NativeDispatchFrontier(registry, requirePreparations(), initialStart, custody, binding.sessionId, planId,
        4, 5000, launchAdmission), launchAdmission)
    const witness = cycleBox.witness
    cycleBox.canonicalCandidate = new CanonicalCandidateActivation(custody, binding.projectId, binding.sessionId,
      (reference, signal) => registry.candidateDelivery(binding.sessionId, reference, signal),
      (reference, signal) => registry.candidateTestPlan(binding.sessionId, reference, signal),
      profile => candidateDeliveryViaDelegates({ client: serve.client, custody, deployment, witness, registry,
        candidateReview, controllerSessionID: binding.sessionId, sourceRoot, getProjectChecks }, profile))
  }
  const refreshProjectChecks = async (): Promise<void> => { await loadProjectChecks() }

  const retentionWitness = cycleBox.witness
  const retention = retentionWitness !== undefined
    ? new NativeResultRetention(sourceRoot, custody, retentionWitness, async () => false, async () => false) : undefined

  let closed = false
  let transport: Awaited<ReturnType<typeof listenNativeTransport>> | undefined
  let closePromise: Promise<void> | undefined
  const closeOrder = async () => {
    cycleBox.orderClosed = true
    if (cycleBox.orderTimer !== undefined) { clearInterval(cycleBox.orderTimer); cycleBox.orderTimer = undefined }
    cycleBox.orderAbort.abort()
    await cycleBox.orderWork?.catch(() => undefined)
  }
  // Memoized, full-order teardown: every group settles via allSettled so one failing close
  // never strands another listener/timer; first rejection is rethrown on the first call.
  const closeContext = (): Promise<void> => {
    if (closePromise !== undefined) return closePromise
    closePromise = (async () => {
      closed = true
      await closeOrder()
      const loops = await Promise.allSettled([
        ...(cycleBox.canonicalDispatch !== undefined ? [cycleBox.canonicalDispatch.close()] : []),
        ...(cycleBox.canonicalCandidate !== undefined ? [cycleBox.canonicalCandidate.close()] : []),
        plannerWait.close(),
      ])
      try { roles.close() } catch { /* closing continuation never blocks adapter teardown */ }
      const adapters = await Promise.allSettled([
        ...(transport !== undefined ? [transport.close()] : []),
        initial.close(),
        connected.close(true),
        bridge.close(),
      ])
      for (const result of [...loops, ...adapters]) if (result.status === "rejected") throw result.reason
    })()
    return closePromise
  }
  // The dispatch transport this host must answer (the locator's retained origin/proof): the
  // service's reservation/bind/start/result processing calls back into exactly these lanes.
  // Legacy bootstrap candidate loop and legacy dispatch frontier are never created here.
  try {
  transport = await listenNativeTransport(locator.transportOrigin, Buffer.from(locator.transportProof, "base64url"),
    bridge, connected, sources, workersState.passive, initial, undefined, retention, undefined, undefined, undefined, undefined, ctx.app.version,
    async (requestJSON, signal) => {
      const projectPreparation = cycleBox.projectPreparation
      if (!projectPreparation) nativeUnavailable()
      const request = closedObject(parse(requestJSON), ["formatVersion", "storeId", "projectId",
        "controllerId", "hostId", "sessionID", "epoch", "basis", "commandDigest", "taskJSON", "snapshotJSON"])
      const current = registry.scopeForPrivateProof(binding.sessionId) // no SDK/service reentry
      if (!current || current.scope !== "controller" || current.hostId !== locator.hostId ||
        request.formatVersion?.value !== "1" || request.storeId !== binding.storeId || request.projectId !== binding.projectId ||
        request.controllerId !== binding.controllerId || request.hostId !== locator.hostId || request.sessionID !== binding.sessionId ||
        request.epoch !== current.epoch || typeof request.snapshotJSON !== "string" || typeof request.taskJSON !== "string" ||
        !/^[0-9a-f]{64}$/.test(request.commandDigest)) nativeUnavailable()
      const task = closedObject(parse(request.taskJSON), ["projectId", "taskId", "revision"])
      const basis = closedObject(request.basis, ["algorithm", "hex"])
      if (task.projectId !== binding.projectId || !uuidPattern.test(task.taskId) ||
        !/^(0|[1-9][0-9]{0,18})$/.test(task.revision?.value ?? "") ||
        BigInt(task.revision.value) > 9223372036854775807n || !["sha1", "sha256"].includes(basis.algorithm) ||
        !new RegExp(`^[0-9a-f]{${basis.algorithm === "sha1" ? 40 : 64}}$`).test(basis.hex)) nativeUnavailable()
      const snapshotJSON = await projectPreparation.preparedSourceProof(request.snapshotJSON, signal)
      return { formatVersion: 1, requestJSON, snapshotJSON }
    })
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
  const wakeOrderLoop = (): void => {
    if (cycleBox.orderClosed || cycleBox.orderWork !== undefined || cycleBox.canonicalDispatch === undefined || cycleBox.legacyDispatchPresent) return
    const dispatch = cycleBox.canonicalDispatch
    cycleBox.orderWork = (async () => {
      try {
        await resolvePreparationView()
        requirePreparations()
        // P72 owner dispatch hold: while the owner holds dispatch, this loop stops activating
        // the plan (already running workers are untouched); release re-nudges via the
        // owner-order wake. A hold read failure never blocks activation (open degradation).
        try {
          const holdRaw = await custody.read("dispatch-hold", contextJSON({ sessionID: binding.sessionId }))
          if (typeof holdRaw === "string" && parse(holdRaw)?.held === true) { cycleBox.orderStatus = "owner-dispatch-held"; return }
        } catch { /* an unavailable hold read never gates the loop */ }
        const current = await launchAdmission.order.current()
        if (cycleBox.orderClosed) return
        const plan = parse(current.selection.planRefJSON)
        await dispatch.activate(plan.key.id, cycleBox.orderAbort.signal)
        cycleBox.orderStatus = "selected-plan-activated"
      } catch (error) { cycleBox.orderStatus = error instanceof OwnerOrderHold ? error.code : "owner-order-admission-held" }
    })().finally(() => { cycleBox.orderWork = undefined })
  }
  // Started after connectRuntime + retained assignment restore, never awaited before returning
  // context. Outer catch guarantees cycleReady itself never rejects.
  const cycleReady: Promise<void> = (async () => {
    try {
      try {
        const selection = await deployment.read("worker-host-selection", "current")
        // Single-host satellite never constructs a split host or infers "observed" from it.
        if (selection === undefined) { cycleBox.workerRecoveryState = "not-selected"; cycleBox.workerRecoveryStage = "unobserved" }
        else { cycleBox.workerRecoveryState = "held"; cycleBox.workerRecoveryStage = "retained-worker-selection" }
      } catch { cycleBox.workerRecoveryState = "held" }
      if (!cycleBox.plannerStarted) { plannerWait.start(); cycleBox.plannerStarted = true }
      await resolvePreparationView().catch(() => undefined)
      try {
        const dispatchRaw = await deployment.read("dispatch-profile", "current")
        // Legacy dispatch-profile and canonical dispatch-activation never compete silently.
        if (dispatchRaw !== undefined && (await custody.scan("dispatch-activation")).length) nativeUnavailable()
        cycleBox.legacyDispatchPresent = dispatchRaw !== undefined
        await cycleBox.canonicalDispatch?.restore()
      } catch (error) {
        cycleBox.orderStatus = error instanceof OwnerOrderHold ? error.code : "dispatch-restore-held"
      }
      try {
        await cycleBox.canonicalCandidate?.restore()
      } catch {
        await custody.retain("candidate-recovery-hold", binding.sessionId, JSON.stringify({
          sessionID: binding.sessionId, stage: "retained-candidate-reconciliation", state: "held" }))
      }
      if (cycleBox.canonicalDispatch !== undefined && !cycleBox.legacyDispatchPresent) {
        cycleBox.orderTimer = setInterval(wakeOrderLoop, 5000)
        cycleBox.orderTimer.unref()
        wakeOrderLoop()
      }
    } catch { /* post-connect cycle holds stay observable on context fields, never reject cycleReady */ }
  })()
  const context: RegisteredWorkerContext = Object.freeze({
    controllerId: binding.controllerId, storeId: locator.storeId, projectId: locator.projectId, hostId: locator.hostId,
    sourceRoot, registry, custody, deployment, orderCustody, launchAdmission, order,
    plannerStore, plannerActivity, incidents, roles, plannerWait, candidateReview,
    get passive() { return workersState.passive },
    get witness() { return cycleBox.witness },
    get preparations() { return workersState.preparations },
    get preparationHeldReason() { return workersState.preparationHeldReason },
    get projectPreparation() { return cycleBox.projectPreparation },
    get preparationScope() { return cycleBox.preparationScope },
    get canonicalDispatch() { return cycleBox.canonicalDispatch },
    get canonicalCandidate() { return cycleBox.canonicalCandidate },
    get initialStart() { return freshInitialStart() },
    initial, connected, directTargets, cycleReady,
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
    async refreshProjectChecks() { await refreshProjectChecks() },
    getProjectChecks,
    async resolveNativeProjectId() { return requireNativeProjectId() },
    async resolvePreparationView() { return resolvePreparationView() },
    getRecoveryObservation() {
      return { selectedWorkerObservation: cycleBox.workerRecoveryState, plannerWaitHold: plannerWait.lastFailure ?? null,
        workerRecoveryStage: cycleBox.workerRecoveryStage, lastWorkerReconstruction: cycleBox.workerReconstruction ?? null }
    },
    wakeOrder() { if (cycleBox.orderTimer !== undefined && !cycleBox.orderClosed) wakeOrderLoop() },
    get orderStatus() { return cycleBox.orderStatus },
    async close() { await closeContext() },
  })
  // Direct hook registration on the constructing location only (the paired primary's
  // discipline). Every other location routes the same sessions through its own delegation
  // hooks, so exactly one admission path exists per location.
  // Direct hook registration happened before the service connect above; this mark only tells
  // the constructing location's delegation hooks that its own direct set already covers these
  // sessions (exactly one admission path per location).
  registerContextDelegateState(context, binding, { root: controllerRootDir(root, binding.controllerId),
    controllerSessionID: binding.sessionId, native: serve.client, forbiddenAreas: [...forbidden] })
  directTargets.add(ctx)
  return context
  } catch (error) {
    await closeContext().catch(() => undefined)
    throw error
  }
}

/** Context selection for one registered chat: single-flight construction, reuse of an existing
 * process-global context, and an honest refusal when the retained binding diverges. */
export async function ensureRegisteredWorkerContext(ctx: Plugin.Context, root: string,
  binding: RegisteredSessionBinding): Promise<RegisteredWorkerContext> {
  if (process.platform !== "linux" || !["2.2.5", "2.4.2"].includes(ctx.app.version) || !path.isAbsolute(root)) nativeUnavailable()
  ensureRegisteredWorkerDelegatesCurrent()
  const contexts = workerContexts()
  const existing = contexts.get(binding.controllerId)
  if (existing) {
    const held = existing.binding
    if (held.sessionId !== binding.sessionId || held.agentCredentialId !== binding.agentCredentialId || held.origin !== binding.origin ||
      held.storeId !== binding.storeId || held.projectId !== binding.projectId || held.directory !== binding.directory) nativeUnavailable()
    registerContextDelegateState(existing.context, existing.binding)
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
  registerContextDelegateState(entry.context, entry.binding)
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
  ensureRegisteredWorkerDelegatesCurrent()
  if (workerContexts().has(controllerId)) return "constructed"
  const attempts = controllerAttempts()
  const last = attempts.get(controllerId) ?? 0
  if (Date.now() - last < 5000) return controllerState().get(controllerId)?.outcome ?? "held"
  attempts.set(controllerId, Date.now())
  const dirs = [controllerNativeCustodyDir(root, controllerId), path.join(satelliteWorkerDirectory(root, controllerId), "native")]
  const seen = new Set<string>(), files: string[] = []
  for (const dir of dirs) {
    const names = await fs.readdir(dir).catch(() => [] as string[])
    for (const name of names) {
      if (!/^session-[0-9a-f]{64}\.json$/.test(name) || seen.has(name)) continue
      seen.add(name)
      files.push(path.join(dir, name))
    }
  }
  if (files.length > 257) nativeUnavailable()
  for (const file of files) {
    const raw = await readCustodyRecord(file, 2 * 1024 * 1024)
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
    const controllers = await controllerCandidates(root)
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
  const controllers = await controllerCandidates(root)
  for (const controllerId of controllers) {
    if (!uuidPattern.test(controllerId)) continue
    const name = `session-${createHash("sha256").update(sessionID).digest("hex")}.json`
    // Prefer unified <CR>/native; read legacy only as a pre-migration read-only fallback.
    const raw = await readCustodyRecord(path.join(controllerNativeCustodyDir(root, controllerId), name), 2 * 1024 * 1024) ??
      await readCustodyRecord(path.join(satelliteWorkerDirectory(root, controllerId), "native", name), 2 * 1024 * 1024)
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
      await entry.context.resolvePreparationView().catch(() => undefined)
      const passive = entry.context.passive, witness = entry.context.witness
      if (!passive || !witness) nativeUnavailable()
      await resultSubmissionPreflight(entry.context.registry, entry.context.custody, entry.context.sourceRoot,
        () => passive, () => witness)(raw, fresh, actual)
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
  const controllers = await controllerCandidates(root)
  const contexts: Array<Readonly<Record<string, unknown>>> = []
  const disk: Array<Readonly<Record<string, unknown>>> = []
  let heldAssignments = 0
  for (const controllerId of controllers) {
    if (!uuidPattern.test(controllerId)) continue
    const holdNames = new Set<string>()
    for (const dir of [controllerNativeCustodyDir(root, controllerId),
      path.join(satelliteWorkerDirectory(root, controllerId), "native")]) {
      for (const name of await fs.readdir(dir).catch(() => [] as string[]))
        if (name.startsWith("worker-recovery-hold-")) holdNames.add(name)
    }
    const holds = holdNames.size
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
