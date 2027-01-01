// SPDX-License-Identifier: AGPL-3.0-only
// Session-keyed satellite runtime layer (H1-PLANNER-REGISTRATION-001 A2/E4): the context gate
// cuts exactly writhelm_* from unregistered chats while leaving ordinary tools, rights and the
// system prompt untouched, delivers the planner instructions plus projectId to registered
// chats with the E4 planner tool surface (read-only ordinary tools plus every writhelm_*,
// double-gated at execution), and exposes work tools whose scoped-key dispatch re-verifies the
// binding on every call. The service is a loopback fake this test owns; every credential is
// synthetic and minted here.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import * as http from "node:http"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { Effect } from "effect"
import type { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { registerRegisteredSessionsRuntime, registerSatelliteRegisteredRuntime, inlineModelInputSchema } from "../src/registered-runtime.js"
import { registeredSessionBinding, registeredSessionDirectory, type RegisteredSessionBinding } from "../src/registered-sessions.js"
import { primaryInstructions, primaryTools } from "../src/native-primary.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { boundedWorkChannel, LinuxWorkRequestCustody, type BoundWorkChannel } from "../src/connected-tools.js"
import { contextJSON } from "../src/native-context-codec.js"
import { NativeOwnerOrder, OwnerOrderHold } from "../src/native-owner-order.js"
import { NativeLaunchAdmission } from "../src/native-launch-admission.js"
import { NativePlannerActivity } from "../src/native-planner-progress.js"
import { ClientAdmission, OwnerOrderRpc } from "../src/primary-rpc.js"
import type { NativeCredentialRegistry } from "../src/native-credentials.js"
import type { RegisteredWorkerContext } from "../src/registered-workers.js"
import {nativeTestRoot} from "./native-test-root.js"

const base =nativeTestRoot()

const id = (n: number) => `00000000-0000-4000-a000-${n.toString(16).padStart(12, "0")}`
const token = (storeId: string, credentialId: string) => `wh1.${storeId}.${credentialId}.${randomBytes(32).toString("base64url")}`
const session = "ses_layer_unit"

interface ServiceCall { url: string; authorization: string | undefined; raw: string }
const firstHeader = (value: string | string[] | undefined): string | undefined => Array.isArray(value) ? value[0] : value

const startService = (respond: (call: ServiceCall) => { status: number; body: string }) => {
  const seen: ServiceCall[] = []
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      const call: ServiceCall = { url: request.url ?? "", authorization: firstHeader(request.headers["authorization"]),
        raw: Buffer.concat(chunks).toString("utf8") }
      seen.push(call)
      const reply = respond(call)
      response.writeHead(reply.status, { "Content-Type": "application/json" })
      response.end(reply.body)
    })
  })
  return new Promise<{ server: http.Server; origin: string; seen: ServiceCall[] }>(resolve => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      assert.ok(address && typeof address === "object")
      resolve({ server, origin: `http://127.0.0.1:${address.port}`, seen })
    })
  })
}

interface Fixture {
  root: string; serve: string; directory: string; sessionId: string; target: string; controllerId: string; origin: string
  storeId: string; projectId: string; agentToken: string; ownerToken: string
}

const schemaBundle = (namespace: string) => JSON.stringify({ formatVersion: 1, kind: "canonical-codec-source-v1",
  namespace, notice: "unit fixture", files: [] })

const prepare = async (prefix: string, origin: string, withBootstrap = false, controllerId = id(3)): Promise<Fixture> => {
  const area = await fs.mkdtemp(path.join(base, prefix + "-"))
  const root = path.join(area, "primary")
  const serve = path.join(area, "serve")
  await fs.mkdir(serve, { mode: 0o700 })
  await fs.mkdir(root, { mode: 0o700 })
  const directory = await fs.realpath(serve)
  const storeId = id(1), projectId = id(2), agentCredentialId = id(4)
  const agentToken = token(storeId, agentCredentialId), ownerToken = token(storeId, id(5))
  const target = registeredSessionDirectory(root, session)
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
  await fs.mkdir(target, { mode: 0o700 })
  // Keys sorted exactly as the service's enrollment broker writes them.
  await fs.writeFile(path.join(target, "binding.json"), JSON.stringify({ controllerId, directory,
    formatVersion: 1, projectId, projectRoot: directory, sessionId: session, storeId }))
  await fs.writeFile(path.join(target, "profile.json"), JSON.stringify({ active: { credentialId: id(5), token: ownerToken },
    agent: { credentialId: agentCredentialId, principalId: id(6), token: agentToken },
    formatVersion: 1, origin, pending: null, principalId: id(7), projectId, storeId }))
  if (withBootstrap) {
    const bootstrap = new LinuxNativeCustody(path.join(root, "bootstrap"), [directory])
    await bootstrap.initialize()
    await bootstrap.retain("automatic-bootstrap", "current", JSON.stringify({
      formatVersion: 1, storeId, serviceOrigin: origin, nativeOrigin: "http://127.0.0.1:18691",
      nativeRegistrationFile: path.join(area, "registration.json"),
      enrollmentProof: randomBytes(32).toString("base64url"), clientPolicyFile: path.join(area, "policy.json"),
      schemas: { "knowledge-command1": schemaBundle("knowledge-command1"), "knowledge-read1": schemaBundle("knowledge-read1") } }))
    // A full installation, not control-plane-only (P1): the service has registered its native
    // serve, so the bootstrap's named registration file exists — existence is exactly what
    // controlPlaneOnlyInstallation reads, content is irrelevant to the marker.
    await fs.writeFile(path.join(area, "registration.json"), JSON.stringify({ formatVersion: 1 }))
  }
  return { root, serve, directory, sessionId: session, target, controllerId, origin, storeId, projectId, agentToken, ownerToken }
}

/** A second registered planner chat in the SAME project/serve (H1-10): own sessionId and
 * controllerId under the shared primary root, with its own scoped agent credential. */
const addSecondChat = async (fixture: Fixture, sessionB: string, controllerB: string) => {
  const target = registeredSessionDirectory(fixture.root, sessionB)
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
  await fs.mkdir(target, { mode: 0o700 })
  const agentCredentialId = randomUUID(), agentToken = token(fixture.storeId, agentCredentialId)
  await fs.writeFile(path.join(target, "binding.json"), JSON.stringify({ controllerId: controllerB, directory: fixture.directory,
    formatVersion: 1, projectId: fixture.projectId, projectRoot: fixture.directory, sessionId: sessionB, storeId: fixture.storeId }))
  await fs.writeFile(path.join(target, "profile.json"), JSON.stringify({ active: { credentialId: id(5), token: fixture.ownerToken },
    agent: { credentialId: agentCredentialId, principalId: randomUUID(), token: agentToken },
    formatVersion: 1, origin: fixture.origin, pending: null, principalId: randomUUID(), projectId: fixture.projectId, storeId: fixture.storeId }))
  const binding = await registeredSessionBinding(fixture.root, sessionB)
  assert.ok(binding !== undefined, "second chat binding verifies under shared root")
  return binding
}

/** Promise-plugin context double: captures every context hook in registration order, the tools
 * added through the transform, the sessions the layer looks up, and the E4 execution-gate hooks
 * (execute.before, permission.evaluate). The remaining B2 per-event hook kinds (prompt,
 * model.request, title, generate, compaction) are accepted and disposed like the real context
 * surface accepts them. */
const harness = async (prefix: string) => {
  const serve = await fs.mkdtemp(path.join(base, prefix + "-"))
  const tools = new Map<string, { name: string; execute(input: unknown, actual: ToolContext): Promise<{ content?: unknown }> }>()
  const contextHooks: Array<(event: unknown) => Promise<void>> = []
  const idleHooks: Array<(event: { sessionID: string; background: readonly { sessionID: string }[] }) => Promise<void>> = []
  const executeHooks: Array<(event: unknown) => Promise<void>> = []
  const permissionHooks: Array<(event: unknown) => Promise<void>> = []
  const rpcRegistrations: Array<{ spec: unknown; handlers: Record<string, (input: unknown) => Promise<unknown>> }> = []
  const sessionUpdates = { count: 0 }
  const sessions = new Map<string, { location: { directory: string }; parentID?: string; fork?: boolean; revert?: boolean }>()
  const ctx = {
    location: { directory: serve },
    session: {
      hook: async (name: string, callback: (event: never) => Promise<void>) => {
        if (name === "context") contextHooks.push(callback as (event: unknown) => Promise<void>)
        else if (name === "experimental.idle") idleHooks.push(callback as unknown as (event: { sessionID: string; background: readonly { sessionID: string }[] }) => Promise<void>)
        return { dispose: async () => { } }
      },
      get: async ({ sessionID }: { sessionID: string }) => {
        const found = sessions.get(sessionID)
        if (!found) throw Error("session not found on this serve")
        return found
      },
      update: async () => { sessionUpdates.count++ },
    },
    tool: {
      reload: async () => { },
      hook: async (name: string, callback: (event: unknown) => Promise<void>) => {
        if (name === "execute.before") executeHooks.push(callback)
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
        if (name === "evaluate") permissionHooks.push(callback)
        return { dispose: async () => { } }
      },
    },
    rpc: {
      register: async (spec: unknown, handlers: Record<string, (input: unknown) => Promise<unknown>>) => {
        rpcRegistrations.push({ spec, handlers })
        return { dispose: async () => { } }
      },
    },
  } as unknown as Plugin.Context
  return { serve, tools, contextHooks, idleHooks, executeHooks, permissionHooks, rpcRegistrations, sessionUpdates, sessions, ctx }
}

const event = (sessionID: string, extraTools: string[] = []) => ({
  sessionID, agent: "build", system: [{ type: "text", text: "base prompt" }], messages: [], options: {},
  tools: Object.fromEntries(["bash", "edit", ...extraTools].map(name => [name, { description: name, input: {} }])),
})
const writhelm = ["writhelm_work_command", "writhelm_work_contract", "writhelm_work_read"]
const workSurface6 = [...writhelm, "writhelm_prepare_worker", "writhelm_start_worker", "writhelm_status"]
const planningSurface5 = ["writhelm_knowledge_read", "writhelm_propose_document", "writhelm_request_review",
  "writhelm_open_approval", "writhelm_schema"]
const cycleSurface15 = ["writhelm_prepare_project", "writhelm_prepare_task", "writhelm_prepare_staged_task",
  "writhelm_resume_task", "writhelm_prepare_checks", "writhelm_project_checks", "writhelm_prepare_dispatch",
  "writhelm_activate_dispatch", "writhelm_activate_candidate", "writhelm_prepare_review_inputs",
  "writhelm_resume_review_inputs", "writhelm_start_candidate_review", "writhelm_candidate_review_report",
  "writhelm_recovery_status", "writhelm_request_launch_order"]
const fullSurface26 = [...workSurface6, ...planningSurface5, ...cycleSurface15]
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")
const settledForCommand = (raw: string) => {
  const c = JSON.parse(raw) as { projectId: string; operation: string; requestKey: string }
  return JSON.stringify({ formatVersion: 3, kind: "settled",
    identity: { projectId: c.projectId, operation: c.operation, requestKey: c.requestKey, principalId: id(6) },
    outcome: { kind: "success" } })
}
const actualFor = (sessionID: string, tag = "default") => ({ sessionID, messageID: "msg_layer_" + tag, id: "call_layer_" + tag,
  signal: new AbortController().signal }) as unknown as ToolContext
const actual = (sessionID: string) => actualFor(sessionID)

test("unregistered chats keep ordinary tools, rights and system; only writhelm_* is cut", async () => {
  const fixture = await prepare("layer-unregistered", "http://127.0.0.1:18682")
  const double = await harness("layer-serve-unregistered")
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    assert.equal(double.contextHooks.length, 3, "gate hook, assignment admission hook plus tool specialization hook")
    const unknown = event("ses_ordinary_chat", ["writhelm_work_command", "writhelm_prepare_task"])
    for (const hook of double.contextHooks) await hook(unknown)
    assert.deepEqual(Object.keys(unknown.tools).sort(), ["bash", "edit"])
    assert.equal(unknown.system.length, 1)
    assert.equal(unknown.system[0].text, "base prompt")
    // A garbage session id is simply unregistered, never an error.
    const garbage = event("not_a_session", ["writhelm_work_read"])
    for (const hook of double.contextHooks) await hook(garbage)
    assert.deepEqual(Object.keys(garbage.tools).sort(), ["bash", "edit"])
  } finally { await runtime.dispose() }
})

test("registered chats receive the planner instructions, projectId and the E4 planner tool surface", async () => {
  const fixture = await prepare("layer-registered", "http://127.0.0.1:18683", true)
  const double = await harness("layer-serve-registered")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    // Task E4: the model-visible surface of a registered planner chat on a trusted bootstrap is
    // the read-only ordinary tools plus all 26 registered writhelm_* tools; write-capable
    // ordinary tools and the subagent spawner are cut from the list the model can name.
    assert.equal(double.contextHooks.length, 3)
    const registered = event(fixture.sessionId,
      [...fullSurface26, "read", "glob", "grep", "question", "write", "patch", "shell", "subagent", "webfetch"])
    for (const hook of double.contextHooks) await hook(registered)
    assert.deepEqual(Object.keys(registered.tools).sort(), [...fullSurface26, "read", "glob", "grep", "question"].sort())
    assert.equal(registered.system.length, 2)
    assert.equal(registered.system[0].text, "base prompt")
    assert.equal(registered.system[1].text, primaryInstructions + "\nCanonical projectId: " + fixture.projectId,
      "exact verbatim planner instructions are delivered on the complete surface")
    assert.deepEqual([...double.tools.keys()].sort(), [...fullSurface26].sort(),
      "all 26 planner tools (6 work/worker + 5 request-lane + 15 cycle) are registered")
    assert.equal(double.tools.size, 26)
    for (const name of [...primaryTools].filter(n => n.startsWith("writhelm_")))
      assert.ok(double.tools.has(name), name + " from primaryTools is registered on the satellite")
  } finally { await runtime.dispose() }
})

test("a no-bootstrap serve withholds primaryInstructions while keeping workSurface for a live bound chat", async () => {
  const fixture = await prepare("layer-no-bootstrap-surface", "http://127.0.0.1:18690", false)
  const double = await harness("layer-serve-no-bootstrap-surface")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    assert.deepEqual([...double.tools.keys()].sort(), [...workSurface6].sort())
    assert.equal(double.contextHooks.length, 3, "context hook count is still 3 without bootstrap")
    const registered = event(fixture.sessionId, [...workSurface6, "read", "glob"])
    for (const hook of double.contextHooks) await hook(registered)
    assert.deepEqual(Object.keys(registered.tools).sort(), [...workSurface6, "read", "glob"].sort())
    assert.equal(registered.system.length, 1)
    assert.ok(!registered.system.some(item => item.text.startsWith(primaryInstructions)),
      "primaryInstructions are withheld on a degraded no-bootstrap surface even for a bound chat")
  } finally { await runtime.dispose() }
})

test("smuggled executions of cut tools are refused at both E4 execution gates for registered planner chats", async () => {
  const fixture = await prepare("layer-e4-gates", "http://127.0.0.1:18687")
  const double = await harness("layer-serve-e4-gates")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    const fireExecute = async (event: { sessionID: string; tool?: string }) => {
      for (const hook of double.executeHooks) await hook(event)
    }
    const firePermission = async (event: { sessionID: string; action?: string; effect?: string; message?: string }) => {
      for (const hook of double.permissionHooks) await hook(event)
    }
    // The context hook's cut bounds what the model can name; a smuggled call of a cut tool on
    // the tool lane is the canonical planner refusal.
    await assert.rejects(fireExecute({ sessionID: fixture.sessionId, tool: "shell" }),
      (error: unknown) => error instanceof Error &&
        error.message === "Writhelm planner cannot execute shell; use the governed task/worker workflow")
    await assert.rejects(fireExecute({ sessionID: fixture.sessionId, tool: "edit" }), /governed task\/worker workflow/)
    // The planner's own surface passes both gates untouched.
    for (const tool of ["read", "glob", "grep", "question", ...writhelm])
      await fireExecute({ sessionID: fixture.sessionId, tool })
    // The permission lane carries the builtin action name: non-planner actions are denied with
    // the canonical message, the planner's read-only surface keeps the native policies.
    const denied: { sessionID: string; action?: string; effect?: string; message?: string } =
      { sessionID: fixture.sessionId, action: "shell", effect: "allow" }
    await firePermission(denied)
    assert.equal(denied.effect, "deny")
    assert.equal(denied.message, "Writhelm planner cannot execute project/OS actions; use the governed task/worker workflow")
    for (const action of ["read", "glob", "grep", "question"]) {
      const kept: { sessionID: string; action?: string; effect?: string; message?: string } =
        { sessionID: fixture.sessionId, action, effect: "allow" }
      await firePermission(kept)
      assert.equal(kept.effect, "allow", action + " keeps the native policies")
      assert.equal(kept.message, undefined)
    }
    // Ordinary chats and diverged registrations keep every ordinary right: the gates are the
    // planner's, not the serve's.
    await fireExecute({ sessionID: "ses_ordinary_e4", tool: "shell" })
    const untouched: { sessionID: string; action?: string; effect?: string; message?: string } =
      { sessionID: "ses_ordinary_e4", action: "shell", effect: "allow" }
    await firePermission(untouched)
    assert.equal(untouched.effect, "allow"); assert.equal(untouched.message, undefined)
    double.sessions.set(fixture.sessionId, { location: { directory: "/somewhere/else/entirely" }, parentID: undefined, fork: false, revert: false })
    await fireExecute({ sessionID: fixture.sessionId, tool: "shell" })
    const diverged: { sessionID: string; action?: string; effect?: string; message?: string } =
      { sessionID: fixture.sessionId, action: "shell", effect: "allow" }
    await firePermission(diverged)
    assert.equal(diverged.effect, "allow"); assert.equal(diverged.message, undefined)
  } finally { await runtime.dispose() }
})

test("the satellite registers ClientAdmission and answers it for exactly registered live chats", async () => {
  // H1-SATELLITE-CLIENT-ADMISSION-001: the import-owner surface calls ClientAdmission on its
  // own serve; a satellite previously never registered it, so the surface retried an
  // admission that could never appear (measured on import-001-live: 175k+ rpc.unavailable
  // answers, zero successes). The satellite answers the governed branch's closed contract for
  // exactly the chats its own machinery governs, and refuses every other caller honestly —
  // never as a retryable absence.
  const fixture = await prepare("layer-admission", "http://127.0.0.1:18696", true)
  const double = await harness("layer-serve-admission")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const ensured: Array<{ root: string; binding: RegisteredSessionBinding }> = []
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root, {
    ensureWorkerContext: async (_ctx, root, binding) => {
      ensured.push({ root, binding })
      return {} as RegisteredWorkerContext
    },
  })
  try {
    const rpc = double.rpcRegistrations.find(r => r.spec === ClientAdmission)
    assert.ok(rpc, "ClientAdmission handlers registered on the satellite serve")
    const admitted = await rpc.handlers.admitController!({ sessionID: fixture.sessionId })
    assert.deepEqual(admitted, { kind: "governed-planning", role: "controller",
      sessionID: fixture.sessionId, projectId: fixture.projectId },
      "the exact closed output contract the governed branch returns")
    assert.equal(ensured.length, 1, "exactly one worker-context construction for the admitted chat")
    assert.equal(ensured[0]!.root, fixture.root)
    assert.equal(ensured[0]!.binding.sessionId, fixture.sessionId)
    // An unregistered chat is an honest refusal, never a retryable absence.
    await assert.rejects(rpc.handlers.admitController!({ sessionID: "ses_never_registered_1" }),
      (error: unknown) => error instanceof Error &&
        error.message === "Writhelm admission refused: this chat is not a registered planner")
    // A live session that diverged from its registration — moved or forked — is refused.
    double.sessions.set(fixture.sessionId, { location: { directory: "/somewhere/else/entirely" }, parentID: undefined, fork: false, revert: false })
    await assert.rejects(rpc.handlers.admitController!({ sessionID: fixture.sessionId }),
      (error: unknown) => error instanceof Error &&
        error.message === "Writhelm admission refused: this chat diverged from its registration")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: "ses_parent", fork: false, revert: false })
    await assert.rejects(rpc.handlers.admitController!({ sessionID: fixture.sessionId }),
      (error: unknown) => error instanceof Error &&
        error.message === "Writhelm admission refused: this chat diverged from its registration")
    // Bounded input shape, the same discipline the governed branch enforces.
    await assert.rejects(rpc.handlers.admitController!({}), /native runtime unavailable or forbidden/)
    await assert.rejects(rpc.handlers.admitController!({ sessionID: "not_a_session" }), /native runtime unavailable or forbidden/)
    await assert.rejects(rpc.handlers.admitController!({ sessionID: fixture.sessionId, extra: 1 }), /native runtime unavailable or forbidden/)
    assert.equal(ensured.length, 1, "refused calls never construct a worker context")
  } finally { await runtime.dispose() }
})

test("the satellite withholds ClientAdmission on a control-plane-only installation", async () => {
  // P1 (owner approval 2026-12-20): no serve of a control-plane-only installation may host
  // the governed admission RPC — its bootstrap names a native registration file that never
  // exists, and the import-owner surface settles honestly instead of retrying. The plugin-load
  // contract is measured in native-primary.test.ts ("the control-plane-only plugin load…").
  const fixture = await prepare("layer-admission-cpo", "http://127.0.0.1:18697", true)
  await fs.rm(path.join(path.dirname(fixture.root), "registration.json"))
  const double = await harness("layer-serve-admission-cpo")
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root, {
    ensureWorkerContext: async () => { throw new Error("no worker context may be constructed on a control-plane-only serve") },
  })
  try {
    assert.equal(double.rpcRegistrations.find(r => r.spec === ClientAdmission), undefined,
      "the governed admission surface is not hosted on a control-plane-only serve")
    assert.ok(double.rpcRegistrations.find(r => r.spec === OwnerOrderRpc),
      "the owner-order UI RPC stays: P1 withholds admission only")
  } finally { await runtime.dispose() }
})

test("a live session diverging from its registration is cut like an unregistered chat", async () => {
  // Trusted bootstrap gives a complete serve surface, so open degradation below can still
  // deliver truthful primaryInstructions while diverged sessions remain cut without them.
  const fixture = await prepare("layer-diverged", "http://127.0.0.1:18684", true)
  const double = await harness("layer-serve-diverged")
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    for (const diverged of [
      { location: { directory: "/somewhere/else/entirely" }, parentID: undefined, fork: false, revert: false },
      { location: { directory: fixture.directory }, parentID: "ses_parent", fork: false, revert: false },
      { location: { directory: fixture.directory }, parentID: undefined, fork: true, revert: false },
      { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: true },
    ]) {
      double.sessions.set(fixture.sessionId, diverged)
      const registered = event(fixture.sessionId, writhelm)
      for (const hook of double.contextHooks) await hook(registered)
      assert.deepEqual(Object.keys(registered.tools).sort(), ["bash", "edit"], "diverged session is cut")
      assert.equal(registered.system.length, 1, "no planner instructions for a diverged session")
    }
    // An unavailable live lookup never gates a registered chat (open degradation): the chat
    // keeps its planner treatment — instructions plus the E4 planner surface — because an
    // unreadable live state must never widen the chat's tool rights.
    double.sessions.clear()
    const registered = event(fixture.sessionId, writhelm)
    for (const hook of double.contextHooks) await hook(registered)
    assert.deepEqual(Object.keys(registered.tools).sort(), [...writhelm].sort())
    assert.equal(registered.system.length, 2)
    assert.equal(registered.system[1].text, primaryInstructions + "\nCanonical projectId: " + fixture.projectId)
  } finally { await runtime.dispose() }
})

test("custody transport failure degrades open in the context gate and stays refused at execution", async () => {
  const fixture = await prepare("layer-degraded", "http://127.0.0.1:18685")
  // A file where the record directory belongs makes every read of this session's custody a
  // plain transport error.
  await fs.rm(fixture.target, { recursive: true, force: true })
  await fs.writeFile(fixture.target, "not a directory")
  const double = await harness("layer-serve-degraded")
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    const degraded = event(fixture.sessionId, writhelm)
    for (const hook of double.contextHooks) await hook(degraded)
    assert.deepEqual(Object.keys(degraded.tools).sort(), [...writhelm, "bash", "edit"].sort(),
      "reader failure leaves the event untouched (no gating), like the fence it replaces")
    assert.equal(degraded.system.length, 1)
    // The per-execute double gate still refuses: no channel, no dispatch.
    const refused = await double.tools.get("writhelm_work_command")!.execute({ json: "{}" }, actual(fixture.sessionId))
    assert.equal(JSON.parse(String(refused.content)).code, "WORK_UNAVAILABLE_OR_FORBIDDEN")
    assert.ok(!String(refused.content).includes(fixture.agentToken), "refusals never carry credential material")
  } finally { await runtime.dispose() }
})

test("work tools dispatch through the scoped agent key and refuse once the binding disappears", async () => {
  const listEnvelope = JSON.stringify({ formatVersion: 2, kind: "read", operation: "list_work_records",
    basis: { algorithm: "sha1", hex: "a".repeat(40) },
    data: { snapshotId: id(12), nextCursor: null, complete: true, items: [] } })
  const { server, origin, seen } = await startService(call =>
    call.url === "/api/v1/reads" ? { status: 200, body: listEnvelope } : { status: 200, body: settledForCommand(call.raw) })
  try {
    const fixture = await prepare("layer-dispatch", origin, false, randomUUID())
    const double = await harness("layer-serve-dispatch")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
    try {
      const contract = await double.tools.get("writhelm_work_contract")!.execute(
        { kind: "commands", operation: "record_memory" }, actual(fixture.sessionId))
      assert.match(String(contract.content), /record_memory/)
      const command = JSON.stringify({ formatVersion: 3, projectId: fixture.projectId, requestKey: id(11),
        operation: "record_memory", payload: { note: "registered satellite dispatch" } })
      const reply = await double.tools.get("writhelm_work_command")!.execute({ json: command }, actual(fixture.sessionId))
      assert.equal(JSON.parse(String(reply.content)).kind, "settled")
      assert.equal(seen.at(-1)!.url, "/api/v1/commands")
      assert.equal(seen.at(-1)!.authorization, "Bearer " + fixture.agentToken)
      assert.equal(seen.at(-1)!.raw, command)
      const read = await double.tools.get("writhelm_work_read")!.execute(
        { operation: "list_work_records", subject: { family: "task-heads", taskId: null, cursor: null, pageSize: 8 } },
        actual(fixture.sessionId))
      assert.match(String(read.content), /Page completeness: complete/)
      assert.equal(seen.at(-1)!.url, "/api/v1/reads")
      assert.equal(seen.at(-1)!.authorization, "Bearer " + fixture.agentToken)
      assert.equal(JSON.parse(seen.at(-1)!.raw).projectId, fixture.projectId)
      // Registration removed between calls: the next execute re-reads custody and refuses.
      await fs.rm(fixture.target, { recursive: true, force: true })
      assert.equal(await registeredSessionBinding(fixture.root, fixture.sessionId), undefined)
      for (const tool of ["writhelm_work_command", "writhelm_work_read"]) {
        const input = tool === "writhelm_work_read"
          ? { operation: "list_work_records", subject: { family: "task-heads", taskId: null, cursor: null, pageSize: 8 } }
          : { json: command }
        const refused = await double.tools.get(tool)!.execute(input, actual(fixture.sessionId))
        assert.equal(JSON.parse(String(refused.content)).code, "WORK_UNAVAILABLE_OR_FORBIDDEN", tool + " refuses without a binding")
        assert.ok(!String(refused.content).includes(fixture.agentToken))
        assert.ok(!String(refused.content).includes(fixture.ownerToken))
      }
      // The contract tool reports its unbound refusal as a plain refusal (no error-content
      // mapping exists for it); it still never carries credential material.
      await assert.rejects(double.tools.get("writhelm_work_contract")!.execute(
        { kind: "commands", operation: "record_memory" }, actual(fixture.sessionId)),
        (error: unknown) => error instanceof Error && error.message === "Unbound work contract request")
      assert.equal(seen.length, 2, "no further dispatch after the binding disappeared")
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("the Effect shell loads the layer through the SDK promise bridge and degrades closed without a deployment", async () => {
  // Effect-context double: the session and tool domains capture what the layer registers; every
  // other domain is an auto-stub, because the SDK's own promise adapter only reads them while
  // building its bridge context. A context whose every access throws proves the guard paths
  // never touch it.
  const untouched = new Proxy({}, { get: () => { throw new Error("guard must not touch the context") } })
  const previousRoot = process.env.WRITHELM_PRIMARY_ROOT
  const previousWorker = process.env.WRITHELM_WORKER_ROOT
  const fixture = await prepare("layer-shell", "http://127.0.0.1:18686", true)
  try {
    delete process.env.WRITHELM_PRIMARY_ROOT
    await Effect.runPromise(Effect.scoped(registerSatelliteRegisteredRuntime(untouched as never)))
    process.env.WRITHELM_PRIMARY_ROOT = fixture.root
    process.env.WRITHELM_WORKER_ROOT = path.join(fixture.root, "worker")
    await Effect.runPromise(Effect.scoped(registerSatelliteRegisteredRuntime(untouched as never)))
    delete process.env.WRITHELM_WORKER_ROOT
    const hooks: Array<(event: unknown) => Effect.Effect<void, unknown, never>> = []
    const tools = new Map<string, unknown>()
    const sessions = new Map<string, { location: { directory: string }; parentID?: string; fork?: boolean; revert?: boolean }>()
    sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const registration = { dispose: Effect.void }
    const autoStub = new Proxy(function () { }, {
      get: (_target: unknown, property: string | symbol) => {
        if (property === Symbol.toPrimitive) return () => "stub"
        return autoStub
      },
      apply: () => Effect.succeed(registration),
    })
    const sessionDomain = new Proxy({
      hook: (name: string, callback: (event: unknown) => Effect.Effect<void, unknown, never>) => {
        if (name === "context") hooks.push(callback)
        return Effect.succeed(registration)
      },
      get: ({ sessionID }: { sessionID: string }) => Effect.tryPromise({
        try: async () => { const found = sessions.get(sessionID); if (!found) throw Error("session not found"); return found },
        catch: () => new Error("session not found"),
      }),
    }, { get: (target: object, property: string | symbol) => property in target ? Reflect.get(target, property) : autoStub })
    const toolDomain = new Proxy({
      transform: (callback: (editor: unknown) => void) => {
        callback({ add: (tool: { name: string }) => tools.set(tool.name, tool) })
        return Effect.succeed(registration)
      },
      reload: () => Effect.succeed(undefined),
    }, { get: (target: object, property: string | symbol) => property in target ? Reflect.get(target, property) : autoStub })
    const ctx = new Proxy({ app: { version: "2.2.5" }, location: { directory: fixture.serve }, options: {},
      session: sessionDomain, tool: toolDomain },
      { get: (target: object, property: string | symbol) => property in target ? Reflect.get(target, property) : autoStub })
    const exit = await Effect.runPromise(Effect.exit(Effect.scoped(
      Effect.gen(function* () { yield* registerSatelliteRegisteredRuntime(ctx as never) }))))
    assert.equal(exit._tag, "Success", "the bridge loads the whole layer without dying")
    assert.deepEqual([...tools.keys()].sort(), [...fullSurface26].sort(),
      "all 26 planner tools register through the SDK promise bridge on a trusted bootstrap")
    assert.equal(hooks.length, 3, "gate hook, assignment admission hook plus tool specialization hook through the bridge (idle hook is not context)")
    const fire = async (event: { sessionID: string; tools: Record<string, unknown> }) => {
      for (const hook of hooks) await Effect.runPromise(hook(event))
    }
    const registered = event(fixture.sessionId, [...fullSurface26, "read", "glob", "grep", "question", "write", "shell"])
    await fire(registered)
    assert.ok(registered.system.at(-1)!.text.startsWith(primaryInstructions))
    assert.ok(registered.system.at(-1)!.text.includes("Canonical projectId: " + fixture.projectId))
    assert.equal(registered.system.at(-1)!.text, primaryInstructions + "\nCanonical projectId: " + fixture.projectId)
    assert.deepEqual(Object.keys(registered.tools).sort(), [...fullSurface26, "read", "glob", "grep", "question"].sort())
    const ordinary = event("ses_ordinary_shell", writhelm)
    await fire(ordinary)
    assert.deepEqual(Object.keys(ordinary.tools).sort(), ["bash", "edit"])
    assert.equal(ordinary.system.length, 1)
  } finally {
    if (previousRoot === undefined) delete process.env.WRITHELM_PRIMARY_ROOT
    else process.env.WRITHELM_PRIMARY_ROOT = previousRoot
    if (previousWorker === undefined) delete process.env.WRITHELM_WORKER_ROOT
    else process.env.WRITHELM_WORKER_ROOT = previousWorker
  }
})

interface CycleFakeContext {
  context: RegisteredWorkerContext
  order: NativeOwnerOrder
  launchAdmission: NativeLaunchAdmission
  plannerStore: LinuxNativeCustody
  workChannel: BoundWorkChannel
  knowledgeChannel: BoundWorkChannel
  taskCalls: Array<{ input: unknown; work: BoundWorkChannel; knowledge: BoundWorkChannel }>
  idleCalls: string[]
  afterIdleCalls: string[]
  counters: { wake: number; contextClose: number; rolesClose: number }
  setPlan(planJSON: string, entries: Array<{ taskJSON: string; selectionJSON: string }>): void
  setRpcChannel(channel: BoundWorkChannel): void
  setPlanningAdmission(value: boolean): void
  setPreparationView(preparations: { run(json: string): Promise<unknown> } | undefined, reason: string | undefined): void
}

/** DI RegisteredWorkerContext with REAL custody, NativeOwnerOrder, NativeLaunchAdmission and
 * NativePlannerActivity — no Service.discover, no serve process, no model call. Only project
 * preparation / roles / registry edges are scripted test doubles. */
const makeCycleFakeContext = async (fixture: Fixture, sessionID: string, controllerId: string,
  orderCustody: LinuxNativeCustody): Promise<CycleFakeContext> => {
  const forbidden = [fixture.directory]
  const custody = new LinuxNativeCustody(path.join(fixture.root, "test-native", controllerId), forbidden)
  const deployment = new LinuxNativeCustody(path.join(fixture.root, "test-deployment", controllerId), forbidden)
  const plannerStore = new LinuxNativeCustody(path.join(fixture.root, "test-planner-store", controllerId), forbidden)
  await custody.initialize()
  await deployment.initialize()
  await plannerStore.initialize()
  const scope = { storeId: fixture.storeId, projectId: fixture.projectId, controllerId, sessionID }
  const order = new NativeOwnerOrder(orderCustody, scope)
  const plannerActivity = new NativePlannerActivity(plannerStore, scope)
  const workChannel: BoundWorkChannel = { scope: "controller", projectID: fixture.projectId,
    send: async () => JSON.stringify({ kind: "settled", outcome: { kind: "success" } }) }
  const knowledgeChannel: BoundWorkChannel = { scope: "controller", projectID: fixture.projectId,
    send: async () => JSON.stringify({ kind: "settled", outcome: { kind: "success" } }) }
  let rpcChannel: BoundWorkChannel | undefined
  let planningAdmission = true
  const planData: { planJSON: string; entries: Array<{ taskJSON: string; selectionJSON: string }> } = { planJSON: "", entries: [] }
  const registry = {
    controllerPlanningAdmission: async () => planningAdmission,
    resolve: async () => workChannel,
    sourceIdentity: async () => ({}),
    planningKnowledgeChannel: async () => knowledgeChannel,
    contextChannel: async () => rpcChannel ?? knowledgeChannel,
    dispatchContext: async () => ({ planJSON: planData.planJSON, entries: planData.entries }),
  }
  const launchAdmission = new NativeLaunchAdmission(order, registry as unknown as NativeCredentialRegistry,
    sessionID, fixture.projectId, custody)
  const taskCalls: Array<{ input: unknown; work: BoundWorkChannel; knowledge: BoundWorkChannel }> = []
  const projectPreparation = {
    prepare: async (intentId: string) => ({ phase: "project-prepared", intentId }),
    task: async (input: unknown, work: BoundWorkChannel, knowledge: BoundWorkChannel) => {
      taskCalls.push({ input, work, knowledge })
      return { phase: "task-prepared", input }
    },
    resumeTask: async (intentId: string) => ({ phase: "task-resumed", intentId }),
    plan: async (intentId: string) => ({ phase: "plan-prepared", intentId }),
  }
  const preparationScope = { storeId: fixture.storeId, projectId: fixture.projectId, controllerId, sessionID,
    root: fixture.root, workRoot: fixture.directory, worktreeParent: path.join(fixture.root, "worktrees"), repositoryId: randomUUID() }
  let preparationView: { preparations: { run(json: string): Promise<unknown> } | undefined; preparationHeldReason: string | undefined } =
    { preparations: undefined, preparationHeldReason: "No passive deployment profile is configured; service/native qualification is not inferred" }
  const counters = { wake: 0, contextClose: 0, rolesClose: 0 }
  const idleCalls: string[] = [], afterIdleCalls: string[] = []
  const roles = {
    recoveryStatus: (sid: string) => ({ sessionID: sid, state: "unobserved", marker: "role-marker-" + sid }),
    onIdle: async (ev: { sessionID: string }, after?: (sid: string) => Promise<void>) => {
      idleCalls.push(ev.sessionID)
      await after?.(ev.sessionID)
    },
    close: () => { counters.rolesClose++ },
  }
  const plannerWait = { lastFailure: null as string | null, afterIdle: async (sid: string) => { afterIdleCalls.push(sid) } }
  // Static preparations is deliberately a DIFFERENT non-undefined stub: prepare_worker reading
  // stale context.preparations instead of resolvePreparationView() would wrongly call it.
  const staleStaticPreparations = { run: async () => ({ phase: "stale-static-stack-wrongly-used" }) }
  const context = {
    controllerId, storeId: fixture.storeId, projectId: fixture.projectId, sessionId: sessionID,
    custody, deployment, plannerStore, registry, order, launchAdmission, plannerActivity, roles, plannerWait,
    projectPreparation, preparationScope, preparations: staleStaticPreparations,
    candidateReview: { start: async () => ({}), report: async () => ({}) },
    canonicalDispatch: undefined, canonicalCandidate: undefined,
    initialStart: { run: async () => ({}) },
    initial: {}, connected: {},
    directTargets: new Set<Plugin.Context>(),
    cycleReady: Promise.resolve(),
    refreshProjectChecks: async () => { },
    getProjectChecks: () => ({ profile: undefined, digest: null as string | null }),
    resolveNativeProjectId: async () => fixture.projectId,
    resolvePreparationView: async () => preparationView,
    getRecoveryObservation: () => ({ selectedWorkerObservation: "not-selected", plannerWaitHold: null,
      workerRecoveryStage: "unobserved", lastWorkerReconstruction: null }),
    wakeOrder: () => { counters.wake++ },
    close: async () => { counters.contextClose++ },
  } as unknown as RegisteredWorkerContext
  return {
    context, order, launchAdmission, plannerStore, workChannel, knowledgeChannel, taskCalls,
    idleCalls, afterIdleCalls, counters,
    setPlan(planJSON, entries) { planData.planJSON = planJSON; planData.entries = entries },
    setRpcChannel(channel) { rpcChannel = channel },
    setPlanningAdmission(value) { planningAdmission = value },
    setPreparationView(preparations, reason) { preparationView = { preparations, preparationHeldReason: reason } },
  }
}

const initOrderCustody = async (root: string, directory: string) => {
  const custody = new LinuxNativeCustody(path.join(root, "owner-orders"), [directory])
  await custody.initialize()
  return custody
}

const taskFixture = (projectId: string, taskId: string, objective: string) => {
  const record = { family: "task-revisions", key: { projectId, taskId, revision: 0 }, payload: { objective, scope: "unit scope" } }
  const raw = contextJSON(record)
  const ref = { family: "task-revisions", key: record.key, digest: sha256(contextJSON(record)) }
  return { record, raw, taskJSON: contextJSON(ref), key: record.key }
}

test("satellite beforeLaunch holds reserve_assignment before HTTP until owner select and journals pairs", async () => {
  const { server, origin, seen } = await startService(call =>
    call.url === "/api/v1/commands" ? { status: 200, body: settledForCommand(call.raw) }
      : { status: 200, body: contextJSON({ formatVersion: 2, kind: "read", operation: "list_work_records",
          data: { items: [], complete: true, nextCursor: null } }) })
  const controllerId = randomUUID()
  try {
    const fixture = await prepare("layer-launch-admission", origin, true, controllerId)
    const double = await harness("layer-serve-launch-admission")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const orderCustody = await initOrderCustody(fixture.root, fixture.directory)
    const fake = await makeCycleFakeContext(fixture, fixture.sessionId, fixture.controllerId, orderCustody)

    const planId = id(801), task1Id = id(802), task2Id = id(803)
    const task1 = taskFixture(fixture.projectId, task1Id, "Selected launch task")
    const task2 = taskFixture(fixture.projectId, task2Id, "Unselected launch task")
    const planRecord = { family: "dispatch-plans", key: { projectId: fixture.projectId, id: planId }, payload: { controllerId: fixture.controllerId } }
    const planJSON = contextJSON(planRecord)
    const planRefJSON = contextJSON({ family: "dispatch-plans", key: planRecord.key, digest: sha256(contextJSON(planRecord)) })
    const selection1 = { task: task1.key, manifest: { ref: "manifest-1" }, profile: { ref: "profile-1" }, resources: [], reviewSubjects: [] }
    const selection2 = { task: task2.key, manifest: { ref: "manifest-2" }, profile: { ref: "profile-2" }, resources: [], reviewSubjects: [] }
    fake.setPlan(planJSON, [
      { taskJSON: task1.raw, selectionJSON: contextJSON(selection1) },
      { taskJSON: task2.raw, selectionJSON: contextJSON(selection2) },
    ])
    const proposal = await fake.order.propose({ proposalId: id(804), planRefJSON, tasks: [{ taskJSON: task1.taskJSON, after: [] }] })

    const ensureCalls: string[] = []
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root, {
      ensureWorkerContext: async (_ctx, root, binding) => {
        assert.equal(root, fixture.root)
        ensureCalls.push(binding.sessionId)
        assert.equal(binding.sessionId, fixture.sessionId, "DI context resolved strictly by caller binding.sessionId")
        return fake.context
      },
    })
    const commandCalls = () => seen.filter(c => c.url === "/api/v1/commands")
    const reserveJson = (selection: unknown, keyNum: number) => JSON.stringify({ formatVersion: 3,
      projectId: fixture.projectId, requestKey: id(keyNum), operation: "reserve_assignment", payload: selection })
    try {
      assert.deepEqual([...double.tools.keys()].sort(), [...fullSurface26].sort())
      assert.ok(![...double.tools.keys()].some(n => n.includes("owner_order")),
        "no model tool can select an owner launch order")
      const workCommand = double.tools.get("writhelm_work_command")!

      // 1. Before owner select: OWNER_ORDER_REQUIRED before HTTP and before plannerActivity.before.
      const blocked = await workCommand.execute({ json: reserveJson(selection1, 811) }, actualFor(fixture.sessionId, "pre-select"))
      const blockedJson = JSON.parse(String(blocked.content))
      assert.equal(blockedJson.kind, "error")
      assert.equal(blockedJson.code, "OWNER_ORDER_REQUIRED")
      assert.equal(commandCalls().length, 0, "launchAdmission refused reserve_assignment BEFORE any HTTP POST")
      assert.equal((await fake.plannerStore.scan("planner-intent")).length, 0, "refused admission writes no orphan planner-intent")
      assert.equal((await fake.plannerStore.scan("planner-settled")).length, 0)

      // 2. Owner records selection outside model tools (native-main order.select equivalent).
      await fake.order.select(proposal.proposalId, proposal.proposalDigest, null)
      const allowed = await workCommand.execute({ json: reserveJson(selection1, 812) }, actualFor(fixture.sessionId, "post-select"))
      assert.equal(JSON.parse(String(allowed.content)).kind, "settled")
      assert.equal(commandCalls().length, 1, "selected task reserve_assignment dispatched once over HTTP")
      assert.equal(commandCalls()[0]!.authorization, "Bearer " + fixture.agentToken, "dispatch uses scoped agent token")
      assert.notEqual(commandCalls()[0]!.authorization, "Bearer " + fixture.ownerToken, "owner active token never used")
      assert.equal(ensureCalls.length, 3, "launch path resolved worker context for pre-select admission and post-select before+after pair")

      // Real planner journal custody records paired intent/settled for the dispatched command.
      const intents = await fake.plannerStore.scan("planner-intent")
      const settled = await fake.plannerStore.scan("planner-settled")
      assert.equal(intents.length, 1)
      assert.equal(settled.length, 1, "planner-intent and planner-settled are paired 1:1")
      assert.equal(JSON.parse(settled[0]!.raw).success, true)

      // 3. Task outside owner selection is refused before HTTP and before journaling.
      const outside = await workCommand.execute({ json: reserveJson(selection2, 813) }, actualFor(fixture.sessionId, "outside"))
      const outsideJson = JSON.parse(String(outside.content))
      assert.equal(outsideJson.kind, "error")
      assert.equal(outsideJson.code, "OWNER_ORDER_TASK_NOT_SELECTED")
      assert.equal(commandCalls().length, 1, "unselected task never reached HTTP")
      assert.equal((await fake.plannerStore.scan("planner-intent")).length, 1, "unselected task did not journal planner-intent")

      // 4. Non-launch planner command (record_memory) still runs and journals via singleton planner store.
      const ensureBeforeNonLaunch = ensureCalls.length
      const memory = await workCommand.execute({ json: JSON.stringify({ formatVersion: 3, projectId: fixture.projectId,
        requestKey: id(814), operation: "record_memory", payload: { note: "paired non-launch note" } }) },
      actualFor(fixture.sessionId, "non-launch"))
      assert.equal(JSON.parse(String(memory.content)).kind, "settled")
      assert.equal(commandCalls().length, 2)
      assert.equal(ensureCalls.length, ensureBeforeNonLaunch, "non-launch journal uses lightweight singleton without worker-context construction")
      const singletonPlannerStore = new LinuxNativeCustody(
        path.join(fixture.root, "controllers", "controller-" + fixture.controllerId, "planner-state"), [fixture.directory])
      await singletonPlannerStore.initialize()
      const nonLaunchIntents = await singletonPlannerStore.scan("planner-intent")
      const nonLaunchSettled = await singletonPlannerStore.scan("planner-settled")
      assert.equal(nonLaunchIntents.length, 1)
      assert.equal(nonLaunchSettled.length, nonLaunchIntents.length, "non-launch plannerActivity before/after pair also matches")
      assert.equal(double.sessionUpdates.count, 0, "session.permission/session.update never called")
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("work_command keeps TASK_PREPARATION_REQUIRED while prepare_task uses preparationCaller and prepare_worker fresh view", async () => {
  const { server, origin, seen } = await startService(() => ({ status: 500, body: "{}" }))
  const controllerId = randomUUID()
  try {
    const fixture = await prepare("layer-cycle-preparation", origin, true, controllerId)
    const double = await harness("layer-serve-cycle-preparation")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const orderCustody = await initOrderCustody(fixture.root, fixture.directory)
    const fake = await makeCycleFakeContext(fixture, fixture.sessionId, fixture.controllerId, orderCustody)
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root, {
      ensureWorkerContext: async (_ctx, root, binding) => {
        assert.equal(root, fixture.root)
        assert.equal(binding.sessionId, fixture.sessionId)
        return fake.context
      },
    })
    try {
      // create_task_revision executable via raw work_command is still held for writhelm_prepare_task.
      const rawTask = await double.tools.get("writhelm_work_command")!.execute({
        json: JSON.stringify({ formatVersion: 3, projectId: fixture.projectId, requestKey: id(821),
          operation: "create_task_revision", payload: { key: { projectId: fixture.projectId, taskId: id(822), revision: 0 }, data: { state: "executable" } } }),
      }, actualFor(fixture.sessionId, "raw-task"))
      assert.equal(JSON.parse(String(rawTask.content)).code, "TASK_PREPARATION_REQUIRED")
      assert.equal(seen.length, 0, "TASK_PREPARATION_REQUIRED refusal never reaches HTTP")

      // writhelm_prepare_task reaches context.projectPreparation.task with preparation work and knowledge channels.
      const prepareTask = double.tools.get("writhelm_prepare_task")!
      const prepared = await prepareTask.execute({ intentId: "intent-task-1" }, actualFor(fixture.sessionId, "prep-task-1"))
      assert.equal(JSON.parse(String(prepared.content)).phase, "task-prepared")
      assert.equal(fake.taskCalls.length, 1)
      assert.equal(fake.taskCalls[0]!.work, fake.workChannel, "preparationCaller work came from context.registry.resolve(actual)")
      assert.equal(fake.taskCalls[0]!.knowledge, fake.knowledgeChannel, "knowledge came from registry.planningKnowledgeChannel(actual)")

      // controllerPlanningAdmission=false refuses before ProjectPreparation.task runs.
      fake.setPlanningAdmission(false)
      await assert.rejects(prepareTask.execute({ intentId: "intent-task-2" }, actualFor(fixture.sessionId, "prep-task-2")),
        /native runtime unavailable or forbidden/)
      assert.equal(fake.taskCalls.length, 1, "refused planning admission never called ProjectPreparation.task")
      fake.setPlanningAdmission(true)

      // prepare_worker reads resolvePreparationView() freshly, never stale static context.preparations.
      const prepareWorker = double.tools.get("writhelm_prepare_worker")!
      fake.setPreparationView(undefined, "Fresh passive view hold reason")
      const held = await prepareWorker.execute({ json: "{}" }, actualFor(fixture.sessionId, "worker-held"))
      assert.deepEqual(JSON.parse(String(held.content)), { phase: "preparation-held", reason: "Fresh passive view hold reason" })
      fake.setPreparationView({ run: async (json: string) => ({ phase: "ran-fresh-stack", json }) }, undefined)
      const ran = await prepareWorker.execute({ json: "{\"task\":1}" }, actualFor(fixture.sessionId, "worker-run"))
      assert.deepEqual(JSON.parse(String(ran.content)), { phase: "ran-fresh-stack", json: "{\"task\":1}" })
      assert.equal(seen.length, 0, "no HTTP reached service for preparation caller/worker stubs")
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("OwnerOrderRpc view/select/wake verify digests, agent key and CAS without model tools or session updates", async () => {
  let tamper = false
  const controllerId = randomUUID()
  const taskId = id(831), planId = id(832), projectId = id(2)
  const record = { family: "task-revisions", key: { projectId, taskId, revision: 0 },
    payload: { objective: "Exact canonical objective for owner order" } }
  const recordDigest = sha256(contextJSON(record))
  const { server, origin, seen } = await startService(call => {
    if (call.url === "/api/v1/commands") return { status: 200, body: settledForCommand(call.raw) }
    const body = JSON.parse(call.raw)
    assert.equal(body.operation, "read_task_revisions")
    assert.equal(body.subject.digest, recordDigest)
    const data = tamper ? { ...record, payload: { ...record.payload, objective: "Tampered objective" } } : record
    return { status: 200, body: contextJSON({ formatVersion: 2, kind: "read", operation: "read_task_revisions",
      basis: { algorithm: "sha1", hex: "a".repeat(40) }, data }) }
  })
  try {
    const fixture = await prepare("layer-owner-order-rpc", origin, true, controllerId)
    assert.equal(fixture.projectId, projectId)
    const planRecord = { family: "dispatch-plans", key: { projectId: fixture.projectId, id: planId }, payload: { controllerId: fixture.controllerId } }
    const selection1 = { task: record.key, manifest: { ref: "m" }, profile: { ref: "p" }, resources: [], reviewSubjects: [] }

    const orderCustody = await initOrderCustody(fixture.root, fixture.directory)
    const fake = await makeCycleFakeContext(fixture, fixture.sessionId, fixture.controllerId, orderCustody)
    fake.setPlan(contextJSON(planRecord), [{ taskJSON: contextJSON(record), selectionJSON: contextJSON(selection1) }])
    fake.setRpcChannel(boundedWorkChannel(fixture.projectId, "controller", origin, fixture.agentToken, 4 * 1024 * 1024,
      new LinuxWorkRequestCustody(path.join(fixture.root, "test-rpc-requests"), [fixture.directory]), "rpc-test-channel"))

    const double = await harness("layer-serve-owner-order-rpc")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root, {
      ensureWorkerContext: async (_ctx, root, binding) => {
        assert.equal(root, fixture.root)
        assert.equal(binding.sessionId, fixture.sessionId)
        return fake.context
      },
    })
    const asReply = (value: unknown) => value as { ok: boolean; code: string; pageJSON?: string }
    try {
      // Propose via the actual cycle model tool writhelm_request_launch_order.
      const toolReply = await double.tools.get("writhelm_request_launch_order")!.execute(
        { planId, edges: [{ taskId, after: [] }] }, actualFor(fixture.sessionId, "request-order"))
      assert.match(String(toolReply.content), /awaits explicit native owner selection\. No launch authorized\./)
      const pending = await fake.order.pending()
      assert.ok(pending)
      const proposalId = pending.selection.proposalId, proposalDigest = pending.proposalDigest

      const rpc = double.rpcRegistrations.find(r => r.spec === OwnerOrderRpc)
      assert.ok(rpc, "OwnerOrderRpc handlers registered once on ctx.rpc")
      assert.equal(double.rpcRegistrations.length, 2,
        "the satellite serve registers exactly the owner-order UI and client-admission RPCs")

      // view returns verified selection + records and used the AGENT bearer token on HTTP.
      const view = asReply(await rpc.handlers.view!({ sessionID: fixture.sessionId }))
      assert.equal(view.ok, true)
      assert.equal(view.code, "OK")
      const page = JSON.parse(view.pageJSON!)
      assert.equal(page.selection.proposalId, proposalId)
      assert.equal(page.proposalDigest, proposalDigest)
      assert.equal(page.records.length, 1)
      assert.equal(JSON.parse(page.records[0]).data.payload.objective, record.payload.objective)
      const readCalls = seen.filter(c => c.url === "/api/v1/reads")
      assert.ok(readCalls.length >= 1)
      for (const call of readCalls) {
        assert.equal(call.authorization, "Bearer " + fixture.agentToken, "task reads use scoped agent token")
        assert.notEqual(call.authorization, "Bearer " + fixture.ownerToken, "owner active token is never sent")
      }

      // Tampered record body under the same requested digest is refused with STALE_VIEW, never shown.
      tamper = true
      const tampered = asReply(await rpc.handlers.view!({ sessionID: fixture.sessionId }))
      assert.deepEqual(tampered, { ok: false, code: "STALE_VIEW", pageJSON: "" })
      tamper = false

      // Strict closed input shapes.
      assert.deepEqual(asReply(await rpc.handlers.view!({ sessionID: fixture.sessionId, extra: 1 })),
        { ok: false, code: "INVALID_INPUT", pageJSON: "" })
      assert.deepEqual(asReply(await rpc.handlers.select!({ sessionID: fixture.sessionId, proposalId,
        proposalDigest, expectedDecision: "", extra: true })), { ok: false, code: "INVALID_INPUT" })
      assert.deepEqual(asReply(await rpc.handlers.view!({ sessionID: "not-a-session" })),
        { ok: false, code: "INVALID_INPUT", pageJSON: "" })

      // Before select there is no current decision; wrong expectedDecision is STALE_VIEW and changes nothing.
      await assert.rejects(fake.order.current(), (e: unknown) => e instanceof OwnerOrderHold && e.code === "OWNER_ORDER_REQUIRED")
      const stale = asReply(await rpc.handlers.select!({ sessionID: fixture.sessionId, proposalId,
        proposalDigest, expectedDecision: "b".repeat(64) }))
      assert.deepEqual(stale, { ok: false, code: "STALE_VIEW" })
      await assert.rejects(fake.order.current(), (e: unknown) => e instanceof OwnerOrderHold && e.code === "OWNER_ORDER_REQUIRED")
      assert.equal(fake.counters.wake, 0)

      // Exact CAS select succeeds and nudges wakeOrder; model tool surface has no order-selection tool.
      const selected = asReply(await rpc.handlers.select!({ sessionID: fixture.sessionId, proposalId,
        proposalDigest, expectedDecision: "" }))
      assert.deepEqual(selected, { ok: true, code: "OK" })
      const current = await fake.order.current()
      assert.equal(current.selection.proposalId, proposalId)
      assert.ok(fake.counters.wake >= 1)
      assert.ok(![...double.tools.keys()].some(n => n.includes("owner_order")))
      assert.equal(double.sessionUpdates.count, 0, "OwnerOrderRpc never mutates session.permission or session.update")

      // P71 wake: the owner service-launch nudge. Exact-session and closed-shape only, a best-
      // effort loop nudge (never a worker start or admission bypass), and no session mutation.
      const woken = asReply(await rpc.handlers.wake!({ sessionID: fixture.sessionId }))
      assert.deepEqual(woken, { ok: true, code: "OK" })
      assert.ok(fake.counters.wake >= 2, "wake nudges the controller's order loop")
      assert.deepEqual(asReply(await rpc.handlers.wake!({ sessionID: "not-a-session" })),
        { ok: false, code: "INVALID_INPUT" })
      assert.deepEqual(asReply(await rpc.handlers.wake!({ sessionID: fixture.sessionId, extra: 1 })),
        { ok: false, code: "INVALID_INPUT" })
      assert.equal(double.sessionUpdates.count, 0, "wake never mutates session.permission or session.update")
      assert.ok(![...double.tools.keys()].some(n => n.includes("wake")),
        "no model tool exposes the service wake path (launch-order proposal stays the only order tool)")
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("OwnerOrderRpc status projects per-task implementation state from canonical assignments (P72)", async () => {
  const controllerId = randomUUID()
  const projectId = id(2), planId = id(872)
  const taskA = id(873), taskB = id(874), taskC = id(875), taskD = id(876)
  const workerSession = "ses_layer_status_worker_a"
  const record = (taskId: string) => ({ family: "task-revisions", key: { projectId, taskId, revision: 0 },
    payload: { objective: "Objective for task " + taskId } })
  const records = [record(taskA), record(taskB), record(taskC), record(taskD)]
  const digests = records.map(r => sha256(contextJSON(r)))
  const assignment = (taskId: string, suffix: number, payload: Record<string, unknown>) =>
    ({ family: "assignments", key: { projectId, id: id(suffix) }, payload: { currentIntent: null, ...payload } })
  const assignments: Record<string, ReturnType<typeof assignment> | undefined> = {
    [taskA]: assignment(taskA, 501, { state: "active", task: { projectId, taskId: taskA, revision: 0 },
      execution: { nativeSessionId: workerSession } }),
    [taskB]: assignment(taskB, 502, { state: "paused", task: { projectId, taskId: taskB, revision: 0 }, execution: null }),
    [taskC]: assignment(taskC, 503, { state: "bound", currentIntent: "intent-key-c", task: { projectId, taskId: taskC, revision: 0 }, execution: null }),
  }
  const allAssignments = Object.values(assignments).filter((r): r is ReturnType<typeof assignment> => r !== undefined)
  const { server, origin, seen } = await startService(call => {
    if (call.url === "/api/v1/commands") return { status: 200, body: settledForCommand(call.raw) }
    const body = JSON.parse(call.raw)
    const read = (operation: string, data: unknown) => ({ status: 200, body: contextJSON({ formatVersion: 2, kind: "read",
      operation, basis: { algorithm: "sha1", hex: "a".repeat(40) }, data }) })
    if (body.operation === "read_task_revisions") {
      const data = records.find((r, i) => digests[i] === body.subject.digest)
      assert.ok(data, "task revision reads address a digest this fixture issued")
      return read("read_task_revisions", data)
    }
    if (body.operation === "list_work_records" && body.subject?.family === "assignments") {
      const found = assignments[String(body.subject.taskId)]
      const rows = found !== undefined ? [found] : []
      return read("list_work_records", { items: rows.map(r => ({ family: "assignments", key: r.key, generation: 3 })),
        complete: true, nextCursor: null })
    }
    if (body.operation === "read_assignments") {
      const row = allAssignments.find(r => contextJSON(r.key) === contextJSON(body.subject.key))
      assert.ok(row, "assignment reads address a key this fixture listed")
      return read("read_assignments", row)
    }
    return read(String(body.operation ?? "unknown"), { items: [], complete: true, nextCursor: null })
  })
  try {
    const fixture = await prepare("layer-owner-order-status", origin, true, controllerId)
    const planRecord = { family: "dispatch-plans", key: { projectId: fixture.projectId, id: planId },
      payload: { controllerId: fixture.controllerId } }
    const selectionFor = (r: { key: { projectId: string; taskId: string; revision: number } }) =>
      ({ task: r.key, manifest: { ref: "m" }, profile: { ref: "p" }, resources: [], reviewSubjects: [] })
    const orderCustody = await initOrderCustody(fixture.root, fixture.directory)
    const fake = await makeCycleFakeContext(fixture, fixture.sessionId, fixture.controllerId, orderCustody)
    fake.setPlan(contextJSON(planRecord), records.map(r => ({ taskJSON: contextJSON(r), selectionJSON: contextJSON(selectionFor(r)) })))
    fake.setRpcChannel(boundedWorkChannel(fixture.projectId, "controller", origin, fixture.agentToken, 4 * 1024 * 1024,
      new LinuxWorkRequestCustody(path.join(fixture.root, "test-rpc-requests-status"), [fixture.directory]), "rpc-status-channel"))
    const double = await harness("layer-serve-owner-order-status")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    double.sessions.set(workerSession, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false,
      time: { updated: 1769000000000 } } as never)
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root, {
      ensureWorkerContext: async () => fake.context,
    })
    try {
      const toolReply = await double.tools.get("writhelm_request_launch_order")!.execute(
        { planId, edges: [{ taskId: taskA, after: [] }, { taskId: taskB, after: [] },
          { taskId: taskC, after: [] }, { taskId: taskD, after: [] }] },
        actualFor(fixture.sessionId, "request-order-status"))
      assert.match(String(toolReply.content), /awaits explicit native owner selection\. No launch authorized\./)
      const pending = await fake.order.pending()
      assert.ok(pending)
      const proposalId = pending.selection.proposalId, proposalDigest = pending.proposalDigest
      const rpc = double.rpcRegistrations.find(r => r.spec === OwnerOrderRpc)
      assert.ok(rpc, "OwnerOrderRpc handlers registered once on ctx.rpc")
      const asStatus = async (input: unknown) =>
        await rpc.handlers.status!(input) as { ok: boolean; code: string; statusJSON: string }

      // Before the owner decision: a closed empty projection, never an error and never tasks.
      const before = await asStatus({ sessionID: fixture.sessionId })
      assert.equal(before.ok, true)
      assert.equal(before.code, "OK")
      const st0 = JSON.parse(before.statusJSON)
      assert.equal(st0.selected, false)
      assert.deepEqual(st0.tasks, [])
      assert.deepEqual(st0.summary, { total: 0, started: 0, paused: 0, stopped: 0, unknown: 0, notStarted: 0 })

      const selected = await rpc.handlers.select!({ sessionID: fixture.sessionId, proposalId,
        proposalDigest, expectedDecision: "" })
      assert.equal((selected as { ok: boolean }).ok, true)

      // After the owner decision: per-task canonical states in selection order, worker identity
      // and its session event time, plus hold counts — the D10 projection the panel renders.
      const after = await asStatus({ sessionID: fixture.sessionId })
      assert.equal(after.ok, true)
      assert.equal(after.code, "OK")
      const st = JSON.parse(after.statusJSON)
      assert.equal(st.selected, true)
      assert.equal(st.proposalId, proposalId)
      assert.equal(st.dispatchHeld, false)
      assert.equal(st.recoveryHolds, 0)
      assert.equal(st.transportListening, true)
      assert.deepEqual(st.tasks.map((t: { state: string }) => t.state), ["started", "paused", "unknown", "not-started"])
      assert.deepEqual(st.tasks[0].workers, [workerSession])
      assert.equal(st.tasks[0].lastEventAt, 1769000000000)
      assert.deepEqual(st.tasks[1].workers, [])
      assert.equal(st.tasks[1].lastEventAt, null)
      assert.deepEqual(st.tasks[3].workers, [])
      assert.deepEqual(st.summary, { total: 3, started: 1, paused: 1, stopped: 0, unknown: 1, notStarted: 1 })

      // D10: counts, identities and times only — no tokens, paths or transcripts cross.
      assert.ok(!after.statusJSON.includes(fixture.agentToken))
      assert.ok(!after.statusJSON.includes(fixture.ownerToken))
      assert.ok(!after.statusJSON.includes(fixture.directory))
      assert.ok(!after.statusJSON.includes("wh1."))
      // All status reads used the scoped agent bearer token, never the owner token.
      const readCalls = seen.filter(c => c.url === "/api/v1/reads")
      assert.ok(readCalls.length >= 8, "status and select reads reached the service")
      for (const call of readCalls) assert.equal(call.authorization, "Bearer " + fixture.agentToken)

      // Strict closed input shapes and refusal mapping.
      assert.deepEqual(await asStatus({ sessionID: fixture.sessionId, extra: 1 }),
        { ok: false, code: "INVALID_INPUT", statusJSON: "" })
      assert.deepEqual(await asStatus({ sessionID: "not-a-session" }),
        { ok: false, code: "INVALID_INPUT", statusJSON: "" })

      // The projection stays UI-only: no session mutation and no owner-order model tool.
      assert.equal(double.sessionUpdates.count, 0, "status never mutates session.permission or session.update")
      assert.ok(![...double.tools.keys()].some(n => n.includes("owner_order") || n.includes("owner-order")))
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("OwnerOrderRpc hold/release and per-task control gate on CAS, canonical priors and one transition per assignment (P72)", async () => {
  const controllerId = randomUUID()
  const projectId = id(2), planId = id(882)
  const taskA = id(883), taskB = id(884), taskC = id(885), taskD = id(886)
  const workerSession = "ses_layer_control_worker_a"
  const record = (taskId: string) => ({ family: "task-revisions", key: { projectId, taskId, revision: 0 },
    payload: { objective: "Control objective for task " + taskId } })
  const records = [record(taskA), record(taskB), record(taskC), record(taskD)]
  const digests = records.map(r => sha256(contextJSON(r)))
  const assignment = (taskId: string, suffix: number, payload: Record<string, unknown>) =>
    ({ family: "assignments", key: { projectId, id: id(suffix) },
      payload: { currentIntent: null, generation: 7, ...payload } })
  const assignmentA = assignment(taskA, 601, { state: "active", task: { projectId, taskId: taskA, revision: 0 },
    execution: { nativeSessionId: workerSession } })
  const assignmentB = assignment(taskB, 602, { state: "paused", task: { projectId, taskId: taskB, revision: 0 }, execution: null })
  const assignmentC = assignment(taskC, 603, { state: "bound", currentIntent: "intent-key-c",
    task: { projectId, taskId: taskC, revision: 0 }, execution: null })
  const allAssignments = [assignmentA, assignmentB, assignmentC]
  const byTask = new Map([[taskA, assignmentA], [taskB, assignmentB], [taskC, assignmentC]] as const)
  const { server, origin, seen } = await startService(call => {
    if (call.url === "/api/v1/commands") return { status: 200, body: settledForCommand(call.raw) }
    const body = JSON.parse(call.raw)
    const read = (operation: string, data: unknown) => ({ status: 200, body: contextJSON({ formatVersion: 2, kind: "read",
      operation, basis: { algorithm: "sha1", hex: "a".repeat(40) }, data }) })
    if (body.operation === "read_task_revisions") {
      const data = records.find((r, i) => digests[i] === body.subject.digest)
      assert.ok(data, "task revision reads address a digest this fixture issued")
      return read("read_task_revisions", data)
    }
    if (body.operation === "list_work_records" && body.subject?.family === "assignments") {
      const found = byTask.get(String(body.subject.taskId))
      return read("list_work_records", { items: found ? [{ family: "assignments", key: found.key, generation: 3 }] : [],
        complete: true, nextCursor: null })
    }
    if (body.operation === "read_assignments") {
      const row = allAssignments.find(r => contextJSON(r.key) === contextJSON(body.subject.key))
      assert.ok(row, "assignment reads address a key this fixture listed")
      return read("read_assignments", row)
    }
    return read(String(body.operation ?? "unknown"), { items: [], complete: true, nextCursor: null })
  })
  try {
    const fixture = await prepare("layer-owner-order-control", origin, true, controllerId)
    const planRecord = { family: "dispatch-plans", key: { projectId: fixture.projectId, id: planId },
      payload: { controllerId: fixture.controllerId } }
    const selectionFor = (r: { key: { projectId: string; taskId: string; revision: number } }) =>
      ({ task: r.key, manifest: { ref: "m" }, profile: { ref: "p" }, resources: [], reviewSubjects: [] })
    const orderCustody = await initOrderCustody(fixture.root, fixture.directory)
    const fake = await makeCycleFakeContext(fixture, fixture.sessionId, fixture.controllerId, orderCustody)
    fake.setPlan(contextJSON(planRecord), records.map(r => ({ taskJSON: contextJSON(r), selectionJSON: contextJSON(selectionFor(r)) })))
    fake.setRpcChannel(boundedWorkChannel(fixture.projectId, "controller", origin, fixture.agentToken, 4 * 1024 * 1024,
      new LinuxWorkRequestCustody(path.join(fixture.root, "test-rpc-requests-control"), [fixture.directory]), "rpc-control-channel"))
    const double = await harness("layer-serve-owner-order-control")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    double.sessions.set(workerSession, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false,
      time: { updated: 1769000000000 } } as never)
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root, {
      ensureWorkerContext: async () => fake.context,
    })
    try {
      const toolReply = await double.tools.get("writhelm_request_launch_order")!.execute(
        { planId, edges: [{ taskId: taskA, after: [] }, { taskId: taskB, after: [] },
          { taskId: taskC, after: [] }, { taskId: taskD, after: [] }] },
        actualFor(fixture.sessionId, "request-order-control"))
      assert.match(String(toolReply.content), /awaits explicit native owner selection\. No launch authorized\./)
      const pending = await fake.order.pending()
      assert.ok(pending)
      const proposalId = pending.selection.proposalId, proposalDigest = pending.proposalDigest
      const rpc = double.rpcRegistrations.find(r => r.spec === OwnerOrderRpc)
      assert.ok(rpc, "OwnerOrderRpc handlers registered once on ctx.rpc")
      const selected = await rpc.handlers.select!({ sessionID: fixture.sessionId, proposalId,
        proposalDigest, expectedDecision: "" })
      assert.equal((selected as { ok: boolean }).ok, true)
      // The decision digest the window would have rendered for this selected order.
      const digest = (await fake.order.pending())!.expectedDecision
      assert.ok(typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest), "selected order exposes a decision digest")
      const asControl = async (input: unknown) =>
        await rpc.handlers.control!(input) as { ok: boolean; code: string }
      const asHold = async (input: unknown) =>
        await rpc.handlers.hold!(input) as { ok: boolean; code: string }
      const asRelease = async (input: unknown) =>
        await rpc.handlers.release!(input) as { ok: boolean; code: string }
      const transitionCommands = () => seen.filter(c => c.url === "/api/v1/commands")
        .map(c => JSON.parse(c.raw) as { formatVersion?: number; projectId?: string; operation?: string;
          payload?: Record<string, unknown> })
        .filter(c => c.operation === "request_native_transition")
      const workCustody = (fake.context as unknown as { custody: LinuxNativeCustody }).custody
      const holdKey = contextJSON({ sessionID: fixture.sessionId })

      // Closed shape and CAS refusals issue no command and write nothing.
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: digest, taskId: taskA, transition: "pause", extra: 1 }),
        { ok: false, code: "INVALID_INPUT" })
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: digest, taskId: taskA, transition: "restart" }),
        { ok: false, code: "INVALID_INPUT" })
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: "0".repeat(64), taskId: taskA, transition: "pause" }),
        { ok: false, code: "STALE_VIEW" })
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: digest, taskId: randomUUID(), transition: "pause" }),
        { ok: false, code: "STALE_VIEW" })
      assert.equal(transitionCommands().length, 0, "refused control never issues a canonical command")

      // Canonical prior states are the service's own machine: pause needs active, resume needs
      // paused, a pending intent or a task without assignments is never a target.
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: digest, taskId: taskB, transition: "pause" }),
        { ok: false, code: "INVALID_TRANSITION" })
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: digest, taskId: taskA, transition: "resume" }),
        { ok: false, code: "INVALID_TRANSITION" })
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: digest, taskId: taskD, transition: "stop" }),
        { ok: false, code: "INVALID_TRANSITION" })
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: digest, taskId: taskC, transition: "stop" }),
        { ok: false, code: "INVALID_TRANSITION" })
      assert.equal(transitionCommands().length, 0, "prior-state refusals never issue a canonical command")

      // Accepted pause on the active assignment: exactly one request_native_transition with the
      // closed v3 command shape, the assignment's own generation, and the scoped agent token.
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: digest, taskId: taskA, transition: "pause" }),
        { ok: true, code: "OK" })
      const paused = transitionCommands()
      assert.equal(paused.length, 1)
      assert.equal(paused[0]!.formatVersion, 3)
      assert.equal(paused[0]!.projectId, fixture.projectId)
      assert.equal(paused[0]!.payload!.assignmentId, assignmentA.key.id)
      assert.equal(paused[0]!.payload!.expectedGeneration, 7)
      assert.equal(paused[0]!.payload!.transition, "pause")
      assert.equal(paused[0]!.payload!.checkpoint, null)
      assert.deepEqual(paused[0]!.payload!.bodies, [])
      assert.match(String(paused[0]!.payload!.intentId), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
      assert.match(String(paused[0]!.payload!.correlationId), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
      for (const call of seen.filter(c => c.url === "/api/v1/commands"))
        assert.equal(call.authorization, "Bearer " + fixture.agentToken)

      // Resume of the paused assignment and stop of the active one issue one command each.
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: digest, taskId: taskB, transition: "resume" }),
        { ok: true, code: "OK" })
      assert.deepEqual(await asControl({ sessionID: fixture.sessionId, expectedDecision: digest, taskId: taskA, transition: "stop" }),
        { ok: true, code: "OK" })
      assert.deepEqual(transitionCommands().map(c => c.payload!.transition), ["pause", "resume", "stop"])
      assert.deepEqual(transitionCommands().map(c => c.payload!.assignmentId), [assignmentA.key.id, assignmentB.key.id, assignmentA.key.id])

      // Dispatch hold: closed shape and stale CAS never write; a hold writes the deterministic
      // custody record without nudging the loop; release lifts it and nudges exactly once.
      assert.deepEqual(await asHold({ sessionID: fixture.sessionId, expectedDecision: digest, extra: 1 }),
        { ok: false, code: "INVALID_INPUT" })
      assert.deepEqual(await asHold({ sessionID: fixture.sessionId, expectedDecision: "0".repeat(64) }),
        { ok: false, code: "STALE_VIEW" })
      assert.equal(await workCustody.read("dispatch-hold", holdKey), undefined, "refused hold writes nothing")
      const wakeBeforeHold = fake.counters.wake
      assert.deepEqual(await asHold({ sessionID: fixture.sessionId, expectedDecision: digest }), { ok: true, code: "OK" })
      const heldRecord = JSON.parse((await workCustody.read("dispatch-hold", holdKey))!) as Record<string, unknown>
      assert.equal(heldRecord.kind, "dispatch-hold-v1")
      assert.equal(heldRecord.sessionID, fixture.sessionId)
      assert.equal(heldRecord.proposalId, proposalId)
      assert.equal(heldRecord.held, true)
      assert.equal(fake.counters.wake, wakeBeforeHold, "a hold never nudges the dispatch loop")
      // The read-only projection reports the hold to the owner.
      const statusHeld = JSON.parse((await rpc.handlers.status!({ sessionID: fixture.sessionId }) as { statusJSON: string }).statusJSON)
      assert.equal(statusHeld.dispatchHeld, true)
      // An idempotent repeat is byte-identical and stays a no-op.
      assert.deepEqual(await asHold({ sessionID: fixture.sessionId, expectedDecision: digest }), { ok: true, code: "OK" })
      assert.equal(fake.counters.wake, wakeBeforeHold, "an idempotent hold repeat never nudges")
      assert.deepEqual(await asRelease({ sessionID: fixture.sessionId, expectedDecision: digest }), { ok: true, code: "OK" })
      const releasedRecord = JSON.parse((await workCustody.read("dispatch-hold", holdKey))!) as Record<string, unknown>
      assert.equal(releasedRecord.held, false)
      assert.equal(fake.counters.wake, wakeBeforeHold + 1, "release nudges the dispatch loop exactly once")
      const statusReleased = JSON.parse((await rpc.handlers.status!({ sessionID: fixture.sessionId }) as { statusJSON: string }).statusJSON)
      assert.equal(statusReleased.dispatchHeld, false)

      // D10: control and hold exchanges never leak tokens, paths or transcripts.
      for (const call of seen) {
        assert.ok(!call.raw.includes(fixture.agentToken) && !call.raw.includes(fixture.ownerToken))
        assert.ok(!call.raw.includes(fixture.directory))
      }
      assert.equal(double.sessionUpdates.count, 0, "control never mutates session.permission or session.update")
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("OwnerOrderRpc and experimental.idle isolate two planner chats of one project by sessionID (H1-10)", async () => {
  const projectId = id(2), taskId = id(841), planId = id(842)
  const record = { family: "task-revisions", key: { projectId, taskId, revision: 0 },
    payload: { objective: "Shared project task objective" } }
  const digest = sha256(contextJSON(record))
  const { server, origin, seen } = await startService(call =>
    call.url === "/api/v1/reads"
      ? { status: 200, body: contextJSON({ formatVersion: 2, kind: "read", operation: "read_task_revisions",
          basis: { algorithm: "sha1", hex: "a".repeat(40) }, data: record }) }
      : { status: 200, body: settledForCommand(call.raw) })
  try {
    const controllerA = randomUUID(), controllerB = randomUUID(), sessionB = "ses_layer_chat_b"
    const fixture = await prepare("layer-h110-isolation", origin, true, controllerA)
    assert.equal(fixture.projectId, projectId)
    const planRecord = { family: "dispatch-plans", key: { projectId: fixture.projectId, id: planId }, payload: { controllerId: controllerA } }
    const selection1 = { task: record.key, manifest: { ref: "m1" }, profile: { ref: "p1" }, resources: [], reviewSubjects: [] }

    const orderCustody = await initOrderCustody(fixture.root, fixture.directory)
    const fakeA = await makeCycleFakeContext(fixture, fixture.sessionId, fixture.controllerId, orderCustody)
    const fakeB = await makeCycleFakeContext(fixture, sessionB, controllerB, orderCustody)
    const channelA = boundedWorkChannel(fixture.projectId, "controller", origin, fixture.agentToken, 4 * 1024 * 1024,
      new LinuxWorkRequestCustody(path.join(fixture.root, "test-rpc-a"), [fixture.directory]), "rpc-a")
    fakeA.setRpcChannel(channelA)
    fakeA.setPlan(contextJSON(planRecord), [{ taskJSON: contextJSON(record), selectionJSON: contextJSON(selection1) }])
    fakeB.setPlan(contextJSON(planRecord), [{ taskJSON: contextJSON(record), selectionJSON: contextJSON(selection1) }])

    const bindingB = await addSecondChat(fixture, sessionB, controllerB)
    assert.equal(bindingB.sessionId, sessionB)
    assert.notEqual(bindingB.controllerId, fixture.controllerId)

    const double = await harness("layer-serve-h110-isolation")
    for (const sid of [fixture.sessionId, sessionB])
      double.sessions.set(sid, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })

    // Custom server responder for A's read_task_revisions via a fresh loopback channel on this server.
    const ensureCalls: string[] = []
    const ensureWorkerContext = async (_ctx: Plugin.Context, root: string, binding: RegisteredSessionBinding) => {
      assert.equal(root, fixture.root)
      ensureCalls.push(binding.sessionId)
      if (binding.sessionId === fixture.sessionId) return fakeA.context
      if (binding.sessionId === sessionB) return fakeB.context
      throw new Error("DI received an unexpected binding session")
    }
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root, { ensureWorkerContext })
    const asReply = (value: unknown) => value as { ok: boolean; code: string; pageJSON?: string }
    try {
      assert.equal(double.contextHooks.length, 3)
      assert.equal(double.idleHooks.length, 1)
      const rpc = double.rpcRegistrations.find(r => r.spec === OwnerOrderRpc)!
      assert.ok(rpc)

      // Proposal only in chat A through the cycle tool.
      await double.tools.get("writhelm_request_launch_order")!.execute({ planId, edges: [{ taskId, after: [] }] },
        actualFor(fixture.sessionId, "chat-a-order"))
      const pendingA = await fakeA.order.pending()
      assert.ok(pendingA)
      const proposalA = pendingA.selection.proposalId, digestA = pendingA.proposalDigest

      // B sees NO pending from A even though both use the SAME owner-orders custody directory.
      const viewB0 = asReply(await rpc.handlers.view!({ sessionID: sessionB }))
      assert.deepEqual(viewB0, { ok: true, code: "OK", pageJSON: "" })
      const viewA0 = asReply(await rpc.handlers.view!({ sessionID: fixture.sessionId }))
      assert.equal(viewA0.ok, true)
      assert.equal(JSON.parse(viewA0.pageJSON!).selection.proposalId, proposalA)

      // B cannot select A's proposal; A remains unselected and unwoken.
      const selectB = asReply(await rpc.handlers.select!({ sessionID: sessionB, proposalId: proposalA,
        proposalDigest: digestA, expectedDecision: "" }))
      assert.equal(selectB.ok, false)
      await assert.rejects(fakeA.order.current(), (e: unknown) => e instanceof OwnerOrderHold && e.code === "OWNER_ORDER_REQUIRED")
      assert.equal(fakeA.counters.wake, 0)

      // wake targets only the requested chat's context.
      assert.deepEqual(asReply(await rpc.handlers.wake!({ sessionID: sessionB })), { ok: true, code: "OK" })
      assert.equal(fakeB.counters.wake, 1)
      assert.equal(fakeA.counters.wake, 0)
      assert.deepEqual(asReply(await rpc.handlers.wake!({ sessionID: fixture.sessionId })), { ok: true, code: "OK" })
      assert.equal(fakeA.counters.wake, 1)
      assert.equal(fakeB.counters.wake, 1)

      // experimental.idle routes only to the idle session's context and its plannerWait.afterIdle.
      for (const hook of double.idleHooks) await hook({ sessionID: sessionB, background: [] })
      assert.deepEqual(fakeB.idleCalls, [sessionB])
      assert.deepEqual(fakeA.idleCalls, [])
      assert.deepEqual(fakeB.afterIdleCalls, [sessionB])
      assert.deepEqual(fakeA.afterIdleCalls, [])
      for (const hook of double.idleHooks) await hook({ sessionID: fixture.sessionId, background: [] })
      assert.deepEqual(fakeA.idleCalls, [fixture.sessionId])
      assert.deepEqual(fakeB.idleCalls, [sessionB])

      assert.ok(ensureCalls.includes(sessionB) && ensureCalls.includes(fixture.sessionId))
      assert.ok(ensureCalls.every(sid => sid === sessionB || sid === fixture.sessionId))
      assert.ok(seen.filter(c => c.url === "/api/v1/reads").every(c => c.authorization === "Bearer " + fixture.agentToken),
        "only chat A's agent key was used for A's task reads; B never read A's records")
      assert.equal(double.sessionUpdates.count, 0)
    } finally { await runtime.dispose() }
    // Location dispose removed hooks/RPC handles but NEVER closed singleton contexts or roles.
    assert.equal(fakeA.counters.contextClose, 0)
    assert.equal(fakeB.counters.contextClose, 0)
    assert.equal(fakeA.counters.rolesClose, 0)
    assert.equal(fakeB.counters.rolesClose, 0)
  } finally { server.close() }
})

test("inlineModelInputSchema expands local acyclic $ref DAGs losslessly and refuses cycles/non-local refs", async () => {
  const { Ajv } = await import("ajv")
  const ajv = new Ajv({ strict: false })
  const source = {
    type: "object", additionalProperties: false, required: ["items", "$defs"],
    properties: {
      items: { type: "array", items: { $ref: "#/$defs/entry" } },
      "$defs": { type: "string", minLength: 1 },
      refNamedProp: { $ref: "#/$defs/entry" },
      nested: { $ref: "#/$defs/uuid" },
    },
    $defs: {
      uuid: { type: "string", pattern: "^[0-9a-f-]{36}$" },
      entry: {
        type: "object", additionalProperties: false, required: ["id", "kind"],
        properties: {
          id: { $ref: "#/$defs/uuid" },
          kind: { oneOf: [{ const: "a" }, { const: "b" }] },
          extra: { anyOf: [{ type: "null" }, { type: "string" }] },
        },
      },
    },
  }
  // Property names are data: literal "$defs"/"$ref" keys inside `properties` are preserved, and JSON
  // pointer escapes (~1 for '/', ~0 for '~') resolve from the original root document.
  const propNames = {
    type: "object",
    properties: {
      "$defs": { type: "string", minLength: 1 },
      "$ref": { $ref: "#/$defs/str" },
      slash: { $ref: "#/$defs/a~1b" },
    },
    $defs: { str: { type: "string", minLength: 2 }, "a/b": { type: "integer" } },
  }
  const beforeProps = JSON.stringify(propNames)
  const inlProps = inlineModelInputSchema(propNames) as Record<string, any>
  assert.equal(JSON.stringify(propNames), beforeProps, "input schema is never mutated")
  assert.deepEqual(inlProps.properties.$defs, { type: "string", minLength: 1 })
  assert.deepEqual(inlProps.properties.$ref, { type: "string", minLength: 2 })
  assert.deepEqual(inlProps.properties.slash, { type: "integer" })
  assert.equal(inlProps.$defs, undefined, "root $defs container removed")
  // $ref with sibling keywords uses allOf composition and validates equivalently under draft2020
  const siblingSrc = { $defs: { s: { type: "string", minLength: 2 } }, type: "object", properties: { a: { $ref: "#/$defs/s", maxLength: 4 } } }
  const siblingOut = inlineModelInputSchema(siblingSrc) as Record<string, any>
  assert.deepEqual(siblingOut.properties.a, { allOf: [{ type: "string", minLength: 2 }], maxLength: 4 })

  // Full Ajv behavioral equivalence over edge values on the DAG schema (without $ref siblings)
  const ajvOrig = ajv.compile(source)
  const ajvInl = ajv.compile(inlineModelInputSchema(source))
  const corpus: unknown[] = [
    { items: [], $defs: "x", nested: "ab" },
    { items: [{ id: "01234567-89ab-cdef-0123-456789abcdef", kind: "a" }], $defs: "x" },
    { items: [{ id: "bad", kind: "a" }], $defs: "x" },
    { items: [{ id: "01234567-89ab-cdef-0123-456789abcdef", kind: "c" }], $defs: "x" },
    { items: [{ id: "01234567-89ab-cdef-0123-456789abcdef", kind: "b", extra: null }], $defs: "x" },
    { items: [{ id: "01234567-89ab-cdef-0123-456789abcdef", kind: "b", extra: 7 }], $defs: "x" },
    { items: [], $defs: "" },
    { items: [], $defs: "x", extraUnknown: true },
    null, "not-an-object", [],
  ]
  for (const value of corpus) assert.equal(ajvInl(value), ajvOrig(value), "equivalent validation for " + JSON.stringify(value))

  assert.throws(() => inlineModelInputSchema({ $ref: "#/$defs/a", $defs: { a: { $ref: "#/$defs/b" }, b: { $ref: "#/$defs/a" } } }), /\$ref cycle/)
  assert.throws(() => inlineModelInputSchema({ $ref: "#/$defs/a", $defs: { a: { $ref: "#/$defs/a" } } }), /\$ref cycle/)
  assert.throws(() => inlineModelInputSchema({ $ref: "https://example.com/s.json" }), /local JSON pointer/)
  assert.throws(() => inlineModelInputSchema({ $ref: "#/$defs/missing" }), /cannot be resolved/)
  for (const bad of [null, undefined, [], "string", 42]) assert.throws(() => inlineModelInputSchema(bad), /must be an object/)
})
