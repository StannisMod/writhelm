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
import { randomBytes } from "node:crypto"
import { Effect } from "effect"
import type { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { registerRegisteredSessionsRuntime, registerSatelliteRegisteredRuntime } from "../src/registered-runtime.js"
import { registeredSessionBinding, registeredSessionDirectory } from "../src/registered-sessions.js"
import { primaryInstructions } from "../src/native-primary.js"

const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)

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
  root: string; serve: string; directory: string; sessionId: string; target: string
  storeId: string; projectId: string; agentToken: string; ownerToken: string
}

const prepare = async (prefix: string, origin: string): Promise<Fixture> => {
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
  await fs.writeFile(path.join(target, "binding.json"), JSON.stringify({ controllerId: id(3), directory,
    formatVersion: 1, projectId, projectRoot: directory, sessionId: session, storeId }))
  await fs.writeFile(path.join(target, "profile.json"), JSON.stringify({ active: { credentialId: id(5), token: ownerToken },
    agent: { credentialId: agentCredentialId, principalId: id(6), token: agentToken },
    formatVersion: 1, origin, pending: null, principalId: id(7), projectId, storeId }))
  return { root, serve, directory, sessionId: session, target, storeId, projectId, agentToken, ownerToken }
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
  const executeHooks: Array<(event: unknown) => Promise<void>> = []
  const permissionHooks: Array<(event: unknown) => Promise<void>> = []
  const sessions = new Map<string, { location: { directory: string }; parentID?: string; fork?: boolean; revert?: boolean }>()
  const ctx = {
    location: { directory: serve },
    session: {
      hook: async (name: string, callback: (event: unknown) => Promise<void>) => {
        if (name === "context") contextHooks.push(callback)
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
  } as unknown as Plugin.Context
  return { serve, tools, contextHooks, executeHooks, permissionHooks, sessions, ctx }
}

const event = (sessionID: string, extraTools: string[] = []) => ({
  sessionID, agent: "build", system: [{ type: "text", text: "base prompt" }], messages: [], options: {},
  tools: Object.fromEntries(["bash", "edit", ...extraTools].map(name => [name, { description: name, input: {} }])),
})
const writhelm = ["writhelm_work_command", "writhelm_work_contract", "writhelm_work_read"]
const actual = (sessionID: string) => ({ sessionID, messageID: "msg_layer", id: "call_layer",
  signal: new AbortController().signal }) as unknown as ToolContext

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
  const fixture = await prepare("layer-registered", "http://127.0.0.1:18683")
  const double = await harness("layer-serve-registered")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    // Task E4: the model-visible surface of a registered planner chat is exactly the read-only
    // ordinary tools plus every writhelm_*; the write-capable ordinary tools and the subagent
    // spawner are cut from the list the model can name.
    const registered = event(fixture.sessionId,
      [...writhelm, "read", "glob", "grep", "question", "write", "patch", "shell", "subagent", "webfetch"])
    for (const hook of double.contextHooks) await hook(registered)
    assert.deepEqual(Object.keys(registered.tools).sort(), [...writhelm, "read", "glob", "grep", "question"].sort())
    assert.equal(registered.system.length, 2)
    assert.equal(registered.system[0].text, "base prompt")
    assert.ok(registered.system[1].text.startsWith(primaryInstructions), "exact planner instructions are delivered")
    assert.ok(registered.system[1].text.endsWith("Canonical projectId: " + fixture.projectId))
    // The delivered surface is the three scoped-key work tools plus the B2 planner worker
    // surface (prepare/start run the satellite machinery, status is read-only custody).
    assert.deepEqual([...double.tools.keys()].sort(), [...writhelm, "writhelm_prepare_worker",
      "writhelm_start_worker", "writhelm_status"].sort())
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

test("a live session diverging from its registration is cut like an unregistered chat", async () => {
  const fixture = await prepare("layer-diverged", "http://127.0.0.1:18684")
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
    call.url === "/api/v1/reads" ? { status: 200, body: listEnvelope } : { status: 200, body: '{"kind":"settled"}' })
  try {
    const fixture = await prepare("layer-dispatch", origin)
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
  const fixture = await prepare("layer-shell", "http://127.0.0.1:18686")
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
    assert.deepEqual([...tools.keys()].sort(), [...writhelm, "writhelm_prepare_worker",
      "writhelm_start_worker", "writhelm_status"].sort())
    assert.equal(hooks.length, 3, "gate hook, assignment admission hook plus tool specialization hook through the bridge")
    const fire = async (event: { sessionID: string; tools: Record<string, unknown> }) => {
      for (const hook of hooks) await Effect.runPromise(hook(event))
    }
    const registered = event(fixture.sessionId, [...writhelm, "read", "glob", "grep", "question", "write", "shell"])
    await fire(registered)
    assert.ok(registered.system.at(-1)!.text.startsWith(primaryInstructions))
    assert.ok(registered.system.at(-1)!.text.includes("Canonical projectId: " + fixture.projectId))
    assert.deepEqual(Object.keys(registered.tools).sort(), [...writhelm, "read", "glob", "grep", "question"].sort())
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
