// SPDX-License-Identifier: AGPL-3.0-only
// Satellite worker runtime (H1-PLANNER-REGISTRATION-001 B2): the registered-controller locator
// reader (closed shape, binding cross-check, foreign/malformed = absence), the assignment role
// gate over retained custody (executor keeps work tools, reviewer keeps the read/report surface,
// ordinary chats untouched), the per-location admission delegation (held for retained
// assignments without a reconstructable context, untouched for everyone else), the per-execute
// double gate of the planner worker tools, and the read-only status shape. No serve, no service
// dispatch and no model call happens here: construction paths are exercised only up to their
// honest refusals, exactly like the A2 layer tests.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { registerRegisteredSessionsRuntime } from "../src/registered-runtime.js"
import { registeredSessionBinding, registeredSessionDirectory, type RegisteredSessionBinding } from "../src/registered-sessions.js"
import { registeredControllerLocator, registeredControllerLocatorFile } from "../src/registered-controllers.js"
import { controllerNativeCustodyDir, migrateLegacySatelliteCustody, recoverRegisteredWorkerContexts,
  registeredAssignmentPreflight, registeredAssignmentResolver, registeredPlannerActivityFor,
  registeredStatus, satelliteRegisteredAssignment, waitForSatelliteWorkerContext } from "../src/registered-workers.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { boundedWorkChannel, LinuxWorkRequestCustody, type NativeWorkCredentialResolver } from "../src/connected-tools.js"
import {nativeTestRoot} from "./native-test-root.js"

const base =nativeTestRoot()

const id = (n: number) => `00000000-0000-4000-a000-${n.toString(16).padStart(12, "0")}`
const token = (storeId: string, credentialId: string) => `wh1.${storeId}.${credentialId}.${randomBytes(32).toString("base64url")}`
const proof = () => randomBytes(32).toString("base64url")
const epoch = () => "a".repeat(64)

interface Fixture {
  root: string; serve: string; directory: string; sessionId: string; target: string
  storeId: string; projectId: string; controllerId: string; agentToken: string
}

const prepare = async (prefix: string, origin: string, controller: string): Promise<Fixture> => {
  const area = await fs.mkdtemp(path.join(base, prefix + "-"))
  const root = path.join(area, "primary")
  const serve = path.join(area, "serve")
  await fs.mkdir(serve, { mode: 0o700 })
  await fs.mkdir(root, { mode: 0o700 })
  const directory = await fs.realpath(serve)
  const storeId = id(1), projectId = id(2), agentCredentialId = id(4)
  const agentToken = token(storeId, agentCredentialId)
  const target = registeredSessionDirectory(root, "ses_b2_worker_unit")
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
  await fs.mkdir(target, { mode: 0o700 })
  await fs.writeFile(path.join(target, "binding.json"), JSON.stringify({ controllerId: controller, directory,
    formatVersion: 1, projectId, projectRoot: directory, sessionId: "ses_b2_worker_unit", storeId }))
  await fs.writeFile(path.join(target, "profile.json"), JSON.stringify({ active: { credentialId: id(5), token: token(storeId, id(5)) },
    agent: { credentialId: agentCredentialId, principalId: id(6), token: agentToken },
    formatVersion: 1, origin, pending: null, principalId: id(7), projectId, storeId }))
  return { root, serve, directory, sessionId: "ses_b2_worker_unit", target, storeId, projectId, controllerId: controller, agentToken }
}

const bindingOf = async (fixture: Fixture): Promise<RegisteredSessionBinding> => {
  const binding = await registeredSessionBinding(fixture.root, fixture.sessionId)
  assert.ok(binding !== undefined, "fixture registration binding must verify")
  return binding
}

const writeLocator = async (fixture: Fixture, override: Record<string, unknown> = {}) => {
  const file = registeredControllerLocatorFile(fixture.root, fixture.controllerId)
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const record = { formatVersion: 1, kind: "registered-controller-locator-v1", storeId: fixture.storeId,
    projectId: fixture.projectId, controllerId: fixture.controllerId, hostId: id(0x20),
    serviceOrigin: "http://127.0.0.1:18690", transportOrigin: "http://127.0.0.1:18691",
    serviceProof: proof(), transportProof: proof(), ...override }
  await fs.writeFile(file, JSON.stringify(record), { mode: 0o600 })
  return { record, file }
}

/** One retained satellite custody session record in unified <CR>/native, written with the
 * custody writer's file discipline (0o600, nlink 1) so the protected reader accepts it. */
const retainSession = async (root: string, controllerId: string, record: Record<string, unknown>) => {
  const native = controllerNativeCustodyDir(root, controllerId)
  await fs.mkdir(native, { recursive: true, mode: 0o700 })
  const file = path.join(native, `session-${createHash("sha256").update(record.sessionID as string).digest("hex")}.json`)
  await fs.writeFile(file, JSON.stringify(record), { mode: 0o600 })
  return file
}

const assignmentRecord = (sessionID: string, controllerId: string, workRoot: string, template?: string) => ({
  formatVersion: 1, kind: "native-session-v1", sessionID, hostId: id(0x21), epoch: epoch(),
  workRoot, principalId: id(0x22), credentialId: id(0x23), scope: "assignment",
  delegationId: id(0x24), assignmentId: id(0x25), executionGeneration: "0",
  bindingJSON: JSON.stringify({ family: "assignment-bindings", key: { assignmentId: id(0x25), generation: 0 },
    payload: { intendedExecution: { template, controllerId, nativeHostId: id(0x21) } } })
})

const controllerRecord = (sessionID: string, workRoot: string) => ({
  formatVersion: 1, kind: "native-session-v1", sessionID, hostId: id(0x21), epoch: epoch(),
  workRoot, principalId: id(0x22), credentialId: id(0x23), scope: "controller",
  delegationId: null, assignmentId: null, executionGeneration: null, bindingJSON: null
})

/** Promise-plugin context double capturing every hook kind the satellite layer registers. */
const harness = async (prefix: string) => {
  const serve = await fs.mkdtemp(path.join(base, prefix + "-"))
  const tools = new Map<string, { name: string; execute(input: unknown, actual: ToolContext): Promise<{ content?: unknown }> }>()
  const hooks = new Map<string, Array<(event: unknown) => Promise<void>>>()
  const sessions = new Map<string, { location: { directory: string }; parentID?: string; fork?: boolean; revert?: boolean }>()
  const ctx = {
    app: { version: "2.2.5" },
    location: { directory: serve },
    session: {
      hook: async (name: string, callback: (event: unknown) => Promise<void>) => {
        const list = hooks.get(name) ?? []; list.push(callback); hooks.set(name, list)
        return { dispose: async () => { } }
      },
      get: async ({ sessionID }: { sessionID: string }) => {
        const found = sessions.get(sessionID)
        if (!found) throw Error("session not found on this serve")
        return found
      },
    },
    tool: {
      reload: async () => { },
      hook: async (name: string, callback: (event: unknown) => Promise<void>) => {
        const list = hooks.get(name) ?? []; list.push(callback); hooks.set(name, list)
        return { dispose: async () => { } }
      },
      transform: async (callback: (editor: unknown) => void) => {
        callback({ add: (tool: { name: string; execute: (input: unknown, actual: ToolContext) => Promise<{ content?: unknown }> }) =>
          tools.set(tool.name, tool) })
        return { dispose: async () => { } }
      },
    },
    permission: {
      hook: async (name: string, callback: (event: unknown) => Promise<void>) => {
        const list = hooks.get(name) ?? []; list.push(callback); hooks.set(name, list)
        return { dispose: async () => { } }
      },
    },
  } as unknown as Plugin.Context
  const fire = async (name: string, event: unknown) => {
    for (const callback of hooks.get(name) ?? []) await callback(event)
  }
  return { serve, tools, hooks, sessions, ctx, fire }
}

const contextEvent = (sessionID: string, extraTools: string[] = []) => ({
  sessionID, agent: "build", system: [{ type: "text", text: "base prompt" }], messages: [], options: {},
  tools: Object.fromEntries(["bash", "edit", "read", ...extraTools].map(name => [name, { description: name, input: {} }])),
})
const plannerTools = ["writhelm_prepare_worker", "writhelm_start_worker", "writhelm_status", "writhelm_prepare_task"]
const workTools = ["writhelm_work_command", "writhelm_work_contract", "writhelm_work_read"]
const actual = (sessionID: string) => ({ sessionID, messageID: "msg_b2", id: "call_b2",
  signal: new AbortController().signal }) as unknown as ToolContext

test("locator reader returns the retained dispatch identity only for the exact binding", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-locator", "http://127.0.0.1:18690", controller)
  const binding = await bindingOf(fixture)
  const { record } = await writeLocator(fixture)
  const locator = await registeredControllerLocator(fixture.root, binding)
  assert.ok(locator !== undefined)
  assert.equal(locator.storeId, fixture.storeId); assert.equal(locator.projectId, fixture.projectId)
  assert.equal(locator.controllerId, fixture.controllerId); assert.equal(locator.hostId, record.hostId)
  assert.equal(locator.serviceOrigin, record.serviceOrigin); assert.equal(locator.transportOrigin, record.transportOrigin)
  assert.equal(locator.serviceProof, record.serviceProof); assert.equal(locator.transportProof, record.transportProof)
})

test("locator reader treats foreign, malformed and incomplete records as absence", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-locator-foreign", "http://127.0.0.1:18690", controller)
  const binding = await bindingOf(fixture)
  assert.equal(await registeredControllerLocator(fixture.root, binding), undefined, "no retained record is absence")
  for (const override of [
    { storeId: id(0x30) }, { projectId: id(0x31) }, { controllerId: id(0x32) },
    { serviceOrigin: "http://127.0.0.1:18699" }, { serviceProof: "short" }, { transportProof: "n/a-proof-not-base64url-value-xx" },
    { transportProof: undefined }, { hostId: "not-a-uuid" }, { kind: "other-locator-v1" }, { formatVersion: 2 },
    { serviceProof: undefined, extra: 1 },
  ]) {
    await writeLocator(fixture, override)
    assert.equal(await registeredControllerLocator(fixture.root, binding), undefined,
      "foreign or malformed record is absence: " + JSON.stringify(override))
  }
  // Identical proofs are a foreign record too.
  const shared = proof()
  await writeLocator(fixture, { serviceProof: shared, transportProof: shared })
  assert.equal(await registeredControllerLocator(fixture.root, binding), undefined)
  // A non-loopback origin never validates.
  await writeLocator(fixture, { serviceOrigin: "http://10.0.0.5:1" })
  assert.equal(await registeredControllerLocator(fixture.root, binding), undefined)
  // Undecodable bytes are a malformed record, not transport evidence.
  const file = registeredControllerLocatorFile(fixture.root, fixture.controllerId)
  await fs.writeFile(file, Buffer.from([0xff, 0xfe, 0x00]))
  assert.equal(await registeredControllerLocator(fixture.root, binding), undefined)
})

test("assignment role gate: executors keep work tools, reviewers keep the read/report surface", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-role", "http://127.0.0.1:18692", controller)
  const executor = "ses_b2_executor_1", reviewer = "ses_b2_reviewer_1", malformed = "ses_b2_malformed_1"
  await retainSession(fixture.root, controller, assignmentRecord(executor, controller, fixture.directory, "executor-v1"))
  await retainSession(fixture.root, controller, assignmentRecord(reviewer, controller, fixture.directory, "reviewer-v1"))
  await retainSession(fixture.root, controller, { ...assignmentRecord(malformed, controller, fixture.directory),
    bindingJSON: "{not json" })
  const double = await harness("b2-role-serve")
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    // Three context hooks now: the A2 gate, the B2 assignment admission, the work-tool
    // specialization. The planner surface grew by prepare/start/status.
    assert.equal(double.hooks.get("context")!.length, 3)
    assert.deepEqual([...double.tools.keys()].sort(), [...workTools, ...plannerTools.slice(0, 3)].sort())
    // The admission hook honestly holds retained assignments whose controller context cannot
    // be reconstructed (no controller session record exists here); the role cut the A2 gate
    // already applied stays in force, exactly the degradation real serves see.
    const fireHeld = async (target: { sessionID: string; tools: Record<string, unknown> }) => {
      const held: unknown[] = []
      for (const hook of double.hooks.get("context")!) {
        try { await hook(target) } catch (error) { held.push(error) }
      }
      return held
    }
    const executorEvent = contextEvent(executor, [...workTools, ...plannerTools])
    const executorHeld = await fireHeld(executorEvent)
    assert.equal(executorHeld.length, 1, "admission holds the unrecoverable assignment")
    assert.match((executorHeld[0] as Error).message, /held/)
    assert.deepEqual(Object.keys(executorEvent.tools).sort(), ["bash", "edit", "read", ...workTools].sort(),
      "executor keeps its builtin surface plus exactly the work tools")
    const reviewerEvent = contextEvent(reviewer, [...workTools, ...plannerTools, "write"])
    const reviewerHeld = await fireHeld(reviewerEvent)
    assert.equal(reviewerHeld.length, 1)
    assert.deepEqual(Object.keys(reviewerEvent.tools).sort(), ["read", ...workTools].sort(),
      "reviewer keeps exactly the read/report surface")
    assert.equal(reviewerEvent.system.length, 1, "no planner instructions reach a worker")
    const malformedEvent = contextEvent(malformed, [...workTools, ...plannerTools])
    const malformedHeld = await fireHeld(malformedEvent)
    assert.equal(malformedHeld.length, 1)
    assert.deepEqual(Object.keys(malformedEvent.tools).sort(), ["bash", "edit", "read", ...workTools].sort(),
      "an unverifiable role keeps the executor cut, never an inferred role")
    // Ordinary chats and registered chats keep their A2 behavior with no holds.
    const ordinary = contextEvent("ses_ordinary_b2", [...workTools, ...plannerTools])
    assert.equal((await fireHeld(ordinary)).length, 0)
    assert.deepEqual(Object.keys(ordinary.tools).sort(), ["bash", "edit", "read"])
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    // Anti-lying gate on this no-bootstrap fixture: the registered chat keeps its allowed
    // E4 tools (the context hook never adds tools), but primaryInstructions promising the
    // unregistered planner/cycle tools are withheld. Verbatim delivery on a complete 26-tool
    // bootstrap surface is asserted in registered-planning.test.ts and registered-runtime.test.ts.
    const registered = contextEvent(fixture.sessionId, [...workTools, ...plannerTools.slice(0, 3)])
    assert.equal((await fireHeld(registered)).length, 0)
    assert.deepEqual(Object.keys(registered.tools).sort(), ["read", ...workTools, ...plannerTools.slice(0, 3)].sort())
    assert.equal(registered.system.length, 1, "no primaryInstructions on an incomplete no-bootstrap surface")
    assert.ok(!registered.system.some(part => part.text.includes("Canonical projectId")))
  } finally { await runtime.dispose() }
})

test("assignment admission delegation holds retained assignments and leaves everyone else untouched", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-admission", "http://127.0.0.1:18693", controller)
  const executor = "ses_b2_admission_1"
  // A retained assignment whose controller session record is absent: recovery is permanently
  // impossible, so every admission path holds immediately and honestly.
  await retainSession(fixture.root, controller, assignmentRecord(executor, controller, fixture.directory, "executor-v1"))
  const double = await harness("b2-admission-serve")
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    const owner = await satelliteRegisteredAssignment(fixture.root, executor)
    assert.ok(owner !== undefined && owner.controllerId === controller && owner.context === undefined && owner.template === "executor-v1")
    await assert.rejects(double.fire("prompt", { sessionID: executor }), /admission held/)
    await assert.rejects(double.fire("execute.before", { sessionID: executor, tool: "bash" }), /admission held/)
    await assert.rejects(double.fire("model.request", { sessionID: executor, kind: "title" }), /unavailable|held/)
    await assert.rejects(double.fire("generate", { sessionID: executor }), /unavailable|held/)
    await assert.rejects(double.fire("compaction", { sessionID: executor }), /unavailable|held/)
    const title: { sessionID?: string; result?: string } = { sessionID: executor }
    await double.fire("title", title)
    assert.equal(title.result, "Writhelm — registered worker")
    const permission: { sessionID?: string; effect?: string; message?: string } = { sessionID: executor, effect: "allow" }
    await double.fire("evaluate", permission)
    assert.equal(permission.effect, "deny"); assert.match(permission.message ?? "", /held/)
    // Ordinary sessions pass through every hook untouched.
    const ordinary = "ses_ordinary_admission_b2"
    await double.fire("prompt", { sessionID: ordinary })
    await double.fire("context", contextEvent(ordinary))
    await double.fire("model.request", { sessionID: ordinary, kind: "primary" })
    await double.fire("generate", { sessionID: ordinary })
    await double.fire("compaction", { sessionID: ordinary })
    const ordinaryTitle: { sessionID?: string; result?: string } = { sessionID: ordinary }
    await double.fire("title", ordinaryTitle)
    assert.equal(ordinaryTitle.result, undefined)
    await double.fire("execute.before", { sessionID: ordinary, tool: "bash" })
    const untouched: { sessionID?: string; effect?: string; message?: string } = { sessionID: ordinary, effect: "allow" }
    await double.fire("evaluate", untouched)
    assert.equal(untouched.effect, "allow"); assert.equal(untouched.message, undefined)
  } finally { await runtime.dispose() }
})

test("planner worker tools re-verify the registration per execute and refuse honestly without a locator", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-tools", "http://127.0.0.1:18694", controller)
  const double = await harness("b2-tools-serve")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    for (const name of plannerTools.slice(0, 3)) {
      await assert.rejects(double.tools.get(name)!.execute(name === "writhelm_status" ? {} : { json: "{}" }, actual("ses_unregistered_b2")),
        (error: unknown) => error instanceof Error && error.message === "Unregistered chat", name + " refuses unregistered chats")
    }
    // A registered chat without a retained locator refuses construction honestly: the locator
    // check precedes any serve discovery, so no serve is ever named or contacted.
    await assert.rejects(double.tools.get("writhelm_prepare_worker")!.execute({ json: "{}" }, actual(fixture.sessionId)),
      /Registered controller locator unavailable/)
    await assert.rejects(double.tools.get("writhelm_start_worker")!.execute({ json: "{}" }, actual(fixture.sessionId)),
      /Registered controller locator unavailable/)
    // Closed input shapes: foreign keys and oversized payloads are refused before any lookup.
    for (const input of [{ json: "{}", extra: 1 }, { json: 5 }, { json: "x".repeat(16385) }, { json: "{}", preparationId: 5 }])
      await assert.rejects(double.tools.get("writhelm_prepare_worker")!.execute(input, actual(fixture.sessionId)),
        (error: unknown) => error instanceof Error && error.message.includes("unavailable"), "input shape refused")
    // Status stays read-only over retained custody and reports the closed shape.
    const status = await double.tools.get("writhelm_status")!.execute({}, actual(fixture.sessionId))
    const shape = JSON.parse(String(status.content))
    assert.equal(shape.kind, "registered-status-v1"); assert.equal(shape.formatVersion, 1)
    assert.deepEqual(Object.keys(shape).sort(), ["formatVersion", "heldAssignments", "kind", "retainedControllers", "workerContexts"])
    assert.ok(!String(status.content).includes(fixture.agentToken), "status never carries credential material")
  } finally { await runtime.dispose() }
})

test("recovery holds unrecoverable controllers, waits bounded and status counts retained holds", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-recovery", "http://127.0.0.1:18695", controller)
  const double = await harness("b2-recovery-serve")
  // A retained controller session record whose locator is absent: recovery fails before any
  // serve discovery (the locator refusal precedes it), the retained custody survives, and a
  // later planner call can still construct the context once the service re-registers.
  await retainSession(fixture.root, controller, controllerRecord(fixture.sessionId, fixture.directory))
  await recoverRegisteredWorkerContexts(double.ctx, fixture.root)
  assert.equal(await satelliteRegisteredAssignment(fixture.root, fixture.sessionId), undefined,
    "a controller session record is not an assignment")
  const started = Date.now()
  assert.equal(await waitForSatelliteWorkerContext(fixture.root, double.ctx, controller, 250), undefined,
    "a held reconstruction holds only until the deadline")
  assert.ok(Date.now() - started < 5000, "the bounded wait returns promptly")
  assert.equal(await waitForSatelliteWorkerContext(fixture.root, double.ctx, randomUUID(), 250), undefined,
    "a controller with no retained area holds the same way")
  // Status reports the retained controller without constructing it and counts recovery holds
  // from the retained custody layout.
  const holds = controllerNativeCustodyDir(fixture.root, controller)
  await fs.writeFile(path.join(holds, "worker-recovery-hold-abc.json"), "{}", { mode: 0o600 })
  const status = await registeredStatus(fixture.root)
  const row = (status as { retainedControllers: Array<Record<string, unknown>> }).retainedControllers.find(r => r.controllerId === controller)
  assert.ok(row !== undefined, "retained controller is reported without constructing it")
  assert.equal((status as { workerContexts: unknown[] }).workerContexts.length, 0)
  assert.equal((status as { heldAssignments: number }).heldAssignments, 1)
})

test("assignment-aware resolver keeps the controller channel first and the preflight refuses strangers", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-resolver", "http://127.0.0.1:18696", controller)
  const requests = new LinuxWorkRequestCustody(path.join(fixture.root, "satellite-requests"), [fixture.serve])
  const baseResolver: NativeWorkCredentialResolver = { async resolve() { return undefined } }
  const resolver = registeredAssignmentResolver(fixture.root, requests, baseResolver)
  assert.equal(await resolver.resolve({ sessionID: "ses_b2_resolver_1", messageID: "m", id: "c",
    signal: new AbortController().signal } as never), undefined,
    "no constructed context and no controller binding resolves nothing")
  await assert.rejects(registeredAssignmentPreflight()("{}", true, actual("ses_b2_resolver_1")),
    (error: unknown) => error instanceof Error, "the preflight refuses sessions no context owns")
  // The controller-first order is structural: the base resolver's answer wins before any
  // context is consulted (no context exists here, so absence proves the order is not inverted).
  const channel = boundedWorkChannel(fixture.projectId, "controller", "http://127.0.0.1:18696", fixture.agentToken,
    4096, requests, "identity")
  const controllerFirst: NativeWorkCredentialResolver = { async resolve() { return channel as never } }
  const withBase = registeredAssignmentResolver(fixture.root, requests, controllerFirst)
  const resolved = await withBase.resolve({ sessionID: "ses_b2_resolver_2", messageID: "m", id: "c",
    signal: new AbortController().signal } as never)
  assert.equal(resolved, channel, "the base controller channel is returned unchanged")
})

const legacyCustodyDir = (root: string, controllerId: string) =>
  // Intentional legacy path: only tests seeding or asserting pre-migration leftovers use it.
  path.join(root, "satellite-workers", controllerId, "native")
const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex")

test("unified <CR>/native path and disk readers prefer it over legacy fallback", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-native-paths", "http://127.0.0.1:18697", controller)
  const expectedDir = path.join(fixture.root, "controllers", "controller-" + controller, "native")
  assert.equal(controllerNativeCustodyDir(fixture.root, controller), expectedDir)
  const primaryExec = "ses_b2_paths_primary", legacyOnly = "ses_b2_paths_legacy"
  const written = await retainSession(fixture.root, controller, assignmentRecord(primaryExec, controller, fixture.directory, "executor-v1"))
  assert.equal(path.dirname(written), expectedDir)
  // Legacy pre-migration fallback record for a different session (no migration run yet).
  const legacyDir = legacyCustodyDir(fixture.root, controller)
  await fs.mkdir(legacyDir, { recursive: true, mode: 0o700 })
  await fs.writeFile(path.join(legacyDir, `session-${sha256Hex(legacyOnly)}.json`),
    JSON.stringify(assignmentRecord(legacyOnly, controller, fixture.directory, "reviewer-v1")), { mode: 0o600 })
  // Conflicting legacy copy of primaryExec names reviewer; <CR>/native executor must win.
  await fs.writeFile(path.join(legacyDir, `session-${sha256Hex(primaryExec)}.json`),
    JSON.stringify(assignmentRecord(primaryExec, controller, fixture.directory, "reviewer-v1")), { mode: 0o600 })

  const primary = await satelliteRegisteredAssignment(fixture.root, primaryExec)
  assert.ok(primary !== undefined && primary.template === "executor-v1" && primary.controllerId === controller && primary.context === undefined)
  const fallback = await satelliteRegisteredAssignment(fixture.root, legacyOnly)
  assert.ok(fallback !== undefined && fallback.template === "reviewer-v1" && fallback.controllerId === controller)
})

test("migrateLegacySatelliteCustody moves valid files with nlink 1, cleans legacy and is idempotent", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-migrate-valid", "http://127.0.0.1:18697", controller)
  const legacyDir = legacyCustodyDir(fixture.root, controller), dstDir = controllerNativeCustodyDir(fixture.root, controller)
  await fs.mkdir(legacyDir, { recursive: true, mode: 0o700 })
  const sessionKey = "b2-migrate-session", credentialKey = "b2-migrate-credential"
  const sessionRaw = JSON.stringify({ kind: "native-session-v1", sessionID: fixture.sessionId })
  const credentialRaw = JSON.stringify({ kind: "credential-v1", id: id(0x40) })
  for (const [name, raw] of [[`session-${sha256Hex(sessionKey)}.json`, sessionRaw],
    [`credential-${sha256Hex(credentialKey)}.json`, credentialRaw]] as const) {
    await fs.writeFile(path.join(legacyDir, name), raw, { mode: 0o600 })
  }

  await migrateLegacySatelliteCustody(fixture.root, controller, [fixture.directory])
  for (const [name, raw] of [[`session-${sha256Hex(sessionKey)}.json`, sessionRaw],
    [`credential-${sha256Hex(credentialKey)}.json`, credentialRaw]] as const) {
    assert.equal(await fs.readFile(path.join(dstDir, name), "utf8"), raw)
    const stat = await fs.lstat(path.join(dstDir, name))
    assert.equal(stat.nlink, 1); assert.equal(stat.mode & 0o077, 0)
    await assert.rejects(fs.lstat(path.join(legacyDir, name)), { code: "ENOENT" })
  }
  await assert.rejects(fs.lstat(legacyDir), { code: "ENOENT" }, "emptied legacy native dir removed")

  const dstCustody = new LinuxNativeCustody(dstDir, [fixture.directory])
  await dstCustody.initialize()
  const rows = await dstCustody.scan("session")
  assert.equal(rows.length, 1); assert.equal(rows[0]!.keyDigest, sha256Hex(sessionKey)); assert.equal(rows[0]!.raw, sessionRaw)

  // Repeat on already-migrated/absent legacy directory is a no-op.
  await migrateLegacySatelliteCustody(fixture.root, controller, [fixture.directory])
  assert.equal((await dstCustody.scan("session"))[0]!.raw, sessionRaw)
})

test("migrateLegacySatelliteCustody is no-clobber: identical dst dedupes, different bytes refuse untouched", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-migrate-noclobber", "http://127.0.0.1:18697", controller)
  const legacyDir = legacyCustodyDir(fixture.root, controller), dstDir = controllerNativeCustodyDir(fixture.root, controller)
  await fs.mkdir(legacyDir, { recursive: true, mode: 0o700 })
  const dstCustody = new LinuxNativeCustody(dstDir, [fixture.directory])
  await dstCustody.initialize()

  const sameKey = "same-key", sameRaw = JSON.stringify({ value: "identical" })
  await dstCustody.retain("session", sameKey, sameRaw)
  const sameLegacy = path.join(legacyDir, `session-${sha256Hex(sameKey)}.json`)
  await fs.writeFile(sameLegacy, sameRaw, { mode: 0o600 })
  await migrateLegacySatelliteCustody(fixture.root, controller, [fixture.directory])
  await assert.rejects(fs.lstat(sameLegacy), { code: "ENOENT" }, "identical legacy duplicate removed")
  assert.equal(await dstCustody.read("session", sameKey), sameRaw)
  assert.equal((await fs.lstat(path.join(dstDir, path.basename(sameLegacy)))).nlink, 1)

  const diffKey = "diff-key", dstRaw = JSON.stringify({ value: "dst-original" }), srcRaw = JSON.stringify({ value: "legacy-other" })
  await dstCustody.retain("session", diffKey, dstRaw)
  await fs.mkdir(legacyDir, { recursive: true, mode: 0o700 })
  const diffLegacy = path.join(legacyDir, `session-${sha256Hex(diffKey)}.json`)
  await fs.writeFile(diffLegacy, srcRaw, { mode: 0o600 })
  await assert.rejects(migrateLegacySatelliteCustody(fixture.root, controller, [fixture.directory]))
  assert.equal(await fs.readFile(diffLegacy, "utf8"), srcRaw, "conflicting legacy file left untouched")
  assert.equal(await fs.readFile(path.join(dstDir, path.basename(diffLegacy)), "utf8"), dstRaw, "existing dst bytes never overwritten")
  assert.equal((await fs.lstat(path.join(dstDir, path.basename(diffLegacy)))).nlink, 1)
})

test("migrateLegacySatelliteCustody skips foreign names, dirs, symlinks and unsafe modes; scan stays clean", async () => {
  const controller = randomUUID()
  const fixture = await prepare("b2-migrate-foreign", "http://127.0.0.1:18697", controller)
  const legacyDir = legacyCustodyDir(fixture.root, controller), dstDir = controllerNativeCustodyDir(fixture.root, controller)
  await fs.mkdir(legacyDir, { recursive: true, mode: 0o700 })

  const okRaw = JSON.stringify({ sessionID: "ses_b2_migrate_ok", ok: true })
  const okName = `session-${sha256Hex("mig-ok")}.json`
  await fs.writeFile(path.join(legacyDir, okName), okRaw, { mode: 0o600 })
  await fs.mkdir(path.join(legacyDir, ".native-write-lock"), { mode: 0o700 })
  await fs.writeFile(path.join(legacyDir, "foo.txt"), "not a custody record", { mode: 0o600 })
  await fs.mkdir(path.join(legacyDir, `bar-${"c".repeat(64)}.json`), { mode: 0o700 })
  const outsideFile = path.join(fixture.directory, "outside-secret.txt")
  await fs.writeFile(outsideFile, "outside-secret", { mode: 0o600 })
  const linkName = `session-${sha256Hex("mig-symlink")}.json`
  await fs.symlink(outsideFile, path.join(legacyDir, linkName))
  const unsafeName = `credential-${sha256Hex("mig-unsafe")}.json`
  const unsafeFile = path.join(legacyDir, unsafeName)
  await fs.writeFile(unsafeFile, "unsafe-mode", { mode: 0o600 })
  await fs.chmod(unsafeFile, 0o644)

  await migrateLegacySatelliteCustody(fixture.root, controller, [fixture.directory])
  assert.deepEqual(await fs.readdir(dstDir), [okName], "only the valid custody file reached <CR>/native")
  assert.equal(await fs.readFile(outsideFile, "utf8"), "outside-secret", "symlink target never unlinked or altered")
  assert.equal((await fs.lstat(path.join(legacyDir, linkName))).isSymbolicLink(), true, "legacy symlink left untouched")
  for (const left of ["foo.txt", ".native-write-lock", `bar-${"c".repeat(64)}.json`, unsafeName])
    assert.ok(await fs.lstat(path.join(legacyDir, left)), "skipped entry stays in legacy: " + left)

  const dstCustody = new LinuxNativeCustody(dstDir, [fixture.directory])
  await dstCustody.initialize()
  const scanned = await dstCustody.scan("session")
  assert.equal(scanned.length, 1); assert.equal(scanned[0]!.raw, okRaw)
  assert.deepEqual(await dstCustody.scan("credential"), [])

  // A symlink at the legacy native root itself refuses instead of traversing the link.
  const linkedController = randomUUID(), linkedLegacy = legacyCustodyDir(fixture.root, linkedController)
  const realTarget = path.join(fixture.directory, "real-target")
  await fs.mkdir(realTarget, { mode: 0o700 })
  await fs.writeFile(path.join(realTarget, okName), okRaw, { mode: 0o600 })
  await fs.mkdir(path.dirname(linkedLegacy), { recursive: true, mode: 0o700 })
  await fs.symlink(realTarget, linkedLegacy)
  await assert.rejects(migrateLegacySatelliteCustody(fixture.root, linkedController, [fixture.directory]))
  assert.equal(await fs.readFile(path.join(realTarget, okName), "utf8"), okRaw)
})

test("registeredPlannerActivityFor shares one instance per controller and isolates controllers", async () => {
  const controller = randomUUID(), otherController = randomUUID()
  const fixture = await prepare("b2-planner-activity", "http://127.0.0.1:18697", controller)
  const binding = await bindingOf(fixture)
  const first = await registeredPlannerActivityFor(fixture.root, binding)
  const again = await registeredPlannerActivityFor(fixture.root, binding)
  assert.equal(first.store, again.store, "one plannerStore instance per controllerId")
  assert.equal(first.activity, again.activity, "one NativePlannerActivity instance per controllerId")
  assert.equal(first.store.root, path.join(fixture.root, "controllers", "controller-" + controller, "planner-state"))
  assert.deepEqual({ ...first.activity.scope }, { storeId: binding.storeId, projectId: binding.projectId,
    controllerId: controller, sessionID: binding.sessionId })

  const otherBinding: RegisteredSessionBinding = { ...binding, controllerId: otherController, sessionId: "ses_b2_other_chat" }
  const other = await registeredPlannerActivityFor(fixture.root, otherBinding)
  assert.notEqual(other.activity, first.activity)
  assert.equal(other.store.root, path.join(fixture.root, "controllers", "controller-" + otherController, "planner-state"))
})
