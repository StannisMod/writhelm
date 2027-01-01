// SPDX-License-Identifier: AGPL-3.0-only
// Session-keyed registration reader and scoped-key work resolver (H1-PLANNER-REGISTRATION-001
// A2): exact-session custody reads, malformed/foreign record absence, plain transport errors,
// per-call binding re-verification and dispatch identity over a loopback fake service this test
// owns. All credentials are synthetic values minted here; no model is called.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import * as http from "node:http"
import { randomBytes } from "node:crypto"
import { registeredSessionBinding, registeredSessionDirectory } from "../src/registered-sessions.js"
import { registeredWorkResolver } from "../src/registered-runtime.js"
import { LinuxWorkRequestCustody } from "../src/connected-tools.js"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import {nativeTestRoot} from "./native-test-root.js"

const base =nativeTestRoot()

const id = (n: number) => `00000000-0000-4000-a000-${n.toString(16).padStart(12, "0")}`
const token = (storeId: string, credentialId: string) => `wh1.${storeId}.${credentialId}.${randomBytes(32).toString("base64url")}`
const session = "ses_registered_unit"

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
  storeId: string; projectId: string; controllerId: string; agentCredentialId: string
  agentToken: string; ownerToken: string; origin: string
}

/** Writes one registration exactly as the service's enrollment broker does: sha256(sessionId)
 * keyed approval-client records with sorted keys and JSON-number formatVersion. */
const prepare = async (prefix: string, options: PrepareOptions = {}): Promise<Fixture> => {
  const area = await fs.mkdtemp(path.join(base, prefix + "-"))
  const root = path.join(area, "primary")
  const serve = path.join(area, "serve")
  await fs.mkdir(serve, { mode: 0o700 })
  await fs.mkdir(root, { mode: 0o700 })
  const directory = await fs.realpath(serve)
  const sessionId = options.sessionId ?? session
  const storeId = id(1), projectId = id(2), controllerId = id(3), agentCredentialId = id(4), ownerCredentialId = id(5)
  const agentToken = token(storeId, agentCredentialId), ownerToken = token(storeId, ownerCredentialId)
  const origin = options.origin ?? "http://127.0.0.1:18681"
  const target = registeredSessionDirectory(root, sessionId)
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
  await fs.mkdir(target, { mode: 0o700 })
  const binding = { controllerId, directory, formatVersion: 1, projectId, projectRoot: directory, sessionId, storeId }
  const profile = { active: { credentialId: ownerCredentialId, token: ownerToken },
    agent: { credentialId: agentCredentialId, principalId: id(6), token: agentToken },
    formatVersion: 1, origin, pending: null, principalId: id(7), projectId, storeId }
  const write = async (name: "binding.json" | "profile.json", value: Record<string, unknown> | string) =>
    await fs.writeFile(path.join(target, name), typeof value === "string" ? value : JSON.stringify(value))
  await write("binding.json", options.binding ? options.binding(binding) : binding)
  await write("profile.json", options.profile ? options.profile(profile) : profile)
  return { root, serve, directory, sessionId, target, storeId, projectId, controllerId,
    agentCredentialId, agentToken, ownerToken, origin }
}

test("reader returns the exact registration binding with the agent scoped key and service origin", async () => {
  const fixture = await prepare("reader-happy")
  const binding = await registeredSessionBinding(fixture.root, fixture.sessionId)
  assert.deepEqual(binding, { sessionId: fixture.sessionId, directory: fixture.directory, projectRoot: fixture.directory,
    storeId: fixture.storeId, projectId: fixture.projectId, controllerId: fixture.controllerId,
    principalId: id(6), agentCredentialId: fixture.agentCredentialId, agentToken: fixture.agentToken, origin: fixture.origin })
  // The owner credential never enters the binding this runtime consumes.
  assert.ok(!JSON.stringify(binding).includes(fixture.ownerToken))
})

interface PrepareOptions {
  origin?: string; sessionId?: string
  binding?: (record: Record<string, unknown>) => Record<string, unknown> | string
  profile?: (record: Record<string, unknown>) => Record<string, unknown> | string
}

const malformedCases: ReadonlyArray<readonly [string, PrepareOptions]> = [
  ["garbage binding", { binding: () => "not json at all" }],
  ["extra binding field", { binding: r => ({ ...r, extra: "field" }) }],
  ["missing binding field", { binding: r => { const { controllerId, ...rest } = r; void controllerId; return rest } }],
  ["binding format drift", { binding: r => ({ ...r, formatVersion: 2 }) }],
  ["foreign session record", { binding: r => ({ ...r, sessionId: "ses_someone_else" }) }],
  ["relative directory", { binding: r => ({ ...r, directory: "relative/path" }) }],
  ["garbage profile", { profile: () => "{ nope" }],
  ["extra profile field", { profile: r => ({ ...r, extra: 1 }) }],
  ["non-loopback origin", { profile: r => ({ ...r, origin: "http://10.0.0.5:1" }) }],
  ["cross-file store mismatch", { profile: r => ({ ...r, storeId: id(99) }) }],
  ["cross-file project mismatch", { profile: r => ({ ...r, projectId: id(98) }) }],
  ["owner credential malformed", { profile: r => ({ ...r, active: { credentialId: id(5) } }) }],
  ["agent secret not a scoped key", { profile: r => ({ ...r, agent: { ...(r.agent as Record<string, unknown>), token: "wh2.other.secret" } }) }],
  ["agent key names another store", { profile: r => ({ ...r, agent: { ...(r.agent as Record<string, unknown>), token: token(id(97), (r.agent as { credentialId: string }).credentialId) } }) }],
  ["agent key names another credential", { profile: r => ({ ...r, agent: { ...(r.agent as Record<string, unknown>), token: token(r.storeId as string, id(96)) } }) }],
  ["agent token not a string", { profile: r => ({ ...r, agent: { ...(r.agent as Record<string, unknown>), token: 7 } }) }],
]

test("absence — missing records, garbage JSON, foreign or incomplete registrations — is never an error", async () => {
  const missing = await prepare("reader-missing")
  assert.equal(await registeredSessionBinding(missing.root, "ses_never_registered"), undefined)
  assert.equal(await registeredSessionBinding(missing.root, "not-a-session"), undefined)
  assert.equal(await registeredSessionBinding(missing.root, "ses_" + "a".repeat(300)), undefined)
  const onlyBinding = await prepare("reader-half", { profile: () => "}} garbage" })
  assert.equal(await registeredSessionBinding(onlyBinding.root, onlyBinding.sessionId), undefined)
  for (const [name, options] of malformedCases)
    assert.equal(await registeredSessionBinding((await prepare("reader-bad-" + name.split(" ")[0], options)).root, session),
      undefined, name)
})

test("filesystem transport failures surface as plain errors, never as absence", async () => {
  const refused = async (fixture: Fixture) => await assert.rejects(
    registeredSessionBinding(fixture.root, fixture.sessionId),
    (error: unknown) => error instanceof Error && error.message === "registered session custody read refused")
  const notDirectory = await prepare("reader-enotdir")
  await fs.rm(notDirectory.target, { recursive: true, force: true })
  await fs.writeFile(notDirectory.target, "a file where the record directory belongs")
  await refused(notDirectory)
  const linked = await prepare("reader-eloop")
  await fs.rm(path.join(linked.target, "binding.json"))
  await fs.symlink(path.join(linked.target, "profile.json"), path.join(linked.target, "binding.json"))
  await refused(linked)
})

test("resolver binds a controller work channel to the registration and rechecks custody on every call", async () => {
  const { server, origin, seen } = await startService(() => ({ status: 200, body: '{"kind":"settled"}' }))
  try {
    const fixture = await prepare("resolver-channel", { origin })
    const requests = new LinuxWorkRequestCustody(path.join(fixture.root, "satellite-requests"), [fixture.serve])
    const resolver = registeredWorkResolver(fixture.root, requests)
    const call = (sessionID: string, signal?: AbortSignal) => ({ sessionID, messageID: "msg_unit", id: "call_unit",
      signal: signal ?? new AbortController().signal }) as unknown as ToolContext
    const aborted = new AbortController(); aborted.abort()
    assert.equal(await resolver.resolve(call("ses_never_registered")), undefined)
    assert.equal(await resolver.resolve(call("garbage")), undefined)
    assert.equal(await resolver.resolve(call(fixture.sessionId, aborted.signal)), undefined)
    const actual = call(fixture.sessionId)
    const channel = await resolver.resolve(actual)
    assert.ok(channel, "registered chat resolves a work channel")
    assert.equal(channel!.projectID, fixture.projectId)
    assert.equal(channel!.scope, "controller")
    const scope = JSON.parse(channel!.readBinding!)
    assert.deepEqual(Object.keys(scope).sort(), ["assignmentId", "bindingJSON", "controllerId", "delegationId",
      "executionGeneration", "principalId", "projectId", "scope", "sessionID", "storeId"])
    assert.equal(scope.sessionID, fixture.sessionId)
    assert.equal(scope.projectId, fixture.projectId)
    assert.equal(scope.scope, "controller")
    assert.deepEqual([scope.delegationId, scope.assignmentId, scope.executionGeneration, scope.bindingJSON], [null, null, null, null])
    const command = JSON.stringify({ formatVersion: 3, projectId: fixture.projectId, requestKey: id(9),
      operation: "record_memory", payload: { note: "satellite scoped dispatch" } })
    assert.equal(JSON.parse(await channel!.send("commands", command, actual.signal)).kind, "settled")
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, "/api/v1/commands")
    assert.equal(seen[0].authorization, "Bearer " + fixture.agentToken)
    assert.equal(seen[0].raw, command)
    // Per-call recheck: removing the registration refuses the next resolve and never falls back
    // to the owner credential.
    await fs.rm(fixture.target, { recursive: true, force: true })
    assert.equal(await resolver.resolve(actual), undefined)
  } finally { server.close() }
})
