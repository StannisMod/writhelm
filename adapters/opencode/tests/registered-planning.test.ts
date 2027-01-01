// SPDX-License-Identifier: AGPL-3.0-only
// Planner request-lane on the registered satellite (H1-PLANNER-REQUEST-LANE-001): the
// knowledge-read / propose / review / open-approval / schema tools dispatch through a
// per-binding planning-knowledge channel re-read from enrollment custody on every call,
// the approval lane reuses the primary-root delivery/display records the interface surfaces
// already read by binding, and the instruction-consistency regression pins that every
// writhelm_* the delivered planner instructions name exists on this surface or is explicitly
// excluded. The service is a loopback fake this test owns; every credential is synthetic.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import * as http from "node:http"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { registerRegisteredSessionsRuntime } from "../src/registered-runtime.js"
import { registeredSessionDirectory } from "../src/registered-sessions.js"
import { registeredPlanningResolver, registerRegisteredPlanningTools } from "../src/registered-planning.js"
import { LinuxWorkRequestCustody } from "../src/connected-tools.js"
import { primaryInstructions, primaryTools } from "../src/native-primary.js"
import { registerTuiOwnerOrder } from "../src/primary-tui.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { ReviewDisplayCustody } from "../src/review-display-custody.js"
import { ApprovalDelivery } from "../src/approval-delivery.js"
import { NativeOwnerOrder } from "../src/native-owner-order.js"
import { OrderOpenDelivery, openOrderPanelByTarget } from "../src/order-open-delivery.js"
import { contextJSON } from "../src/native-context-codec.js"
import {nativeTestRoot} from "./native-test-root.js"

const base =nativeTestRoot()

const id = (n: number) => `00000000-0000-4000-a000-${n.toString(16).padStart(12, "0")}`
const token = (storeId: string, credentialId: string) => `wh1.${storeId}.${credentialId}.${randomBytes(32).toString("base64url")}`
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")
const session = "ses_planning_unit"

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
  root: string; serve: string; directory: string; sessionId: string; target: string; controllerId: string
  storeId: string; projectId: string; agentToken: string; ownerToken: string
}

const schemaBundle = (namespace: string) => JSON.stringify({ formatVersion: 1, kind: "canonical-codec-source-v1",
  namespace, notice: "unit fixture", files: [] })

/** Test-owned views of the primary-root delivery/display records the interface surfaces read;
 * each needs its own initialized custody instance over the same roots the lane registered. */
const deliveryFor = async (fixture: Fixture) => {
  const custody = new LinuxNativeCustody(path.join(fixture.root, "approval-delivery"), [fixture.directory])
  await custody.initialize()
  return new ApprovalDelivery(custody)
}
const displayFor = async (fixture: Fixture) => {
  const custody = new LinuxNativeCustody(path.join(fixture.root, "review-display"), [fixture.directory])
  await custody.initialize()
  return new ReviewDisplayCustody(custody)
}

/** The satellite topology a real registered serve has: enrollment custody for the binding plus
 * the trusted automatic bootstrap the schema source and the satellite branch itself read. */
const prepare = async (prefix: string, origin: string, withBootstrap = true, controllerId = id(3)): Promise<Fixture> => {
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
  }
  return { root, serve, directory, sessionId: session, target, controllerId, storeId, projectId, agentToken, ownerToken }
}

/** Promise-plugin context double: captures the context hooks, the tools added through the
 * transform and the sessions the layer looks up (the same double registered-runtime tests
 * use; the planning lane registers through the tool transform it captures). */
const harness = async (prefix: string) => {
  const serve = await fs.mkdtemp(path.join(base, prefix + "-"))
  const tools = new Map<string, { name: string; input: unknown; execute(input: unknown, actual: ToolContext): Promise<{ content?: unknown; metadata?: Record<string, unknown> }> }>()
  const contextHooks: Array<(event: unknown) => Promise<void>> = []
  const idleHooks: Array<(event: { sessionID: string; background: readonly { sessionID: string }[] }) => Promise<void>> = []
  const rpcRegistrations: Array<{ spec: unknown; handlers: Record<string, (input: unknown) => Promise<unknown>> }> = []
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
    },
    tool: {
      reload: async () => { },
      hook: async (_name: string, _callback: (event: unknown) => Promise<void>) => ({ dispose: async () => { } }),
      transform: async (callback: (editor: unknown) => void) => {
        callback({ add: (tool: { name: string; input: unknown; execute: (input: unknown, actual: ToolContext) => Promise<{ content?: unknown; metadata?: Record<string, unknown> }> }) =>
          tools.set(tool.name, tool) })
        return { dispose: async () => { } }
      },
    },
    permission: {
      hook: async (_name: string, _callback: (event: unknown) => Promise<void>) => ({ dispose: async () => { } }),
    },
    rpc: {
      register: async (spec: unknown, handlers: Record<string, (input: unknown) => Promise<unknown>>) => {
        rpcRegistrations.push({ spec, handlers })
        return { dispose: async () => { } }
      },
    },
  } as unknown as Plugin.Context
  return { serve, tools, contextHooks, idleHooks, rpcRegistrations, sessions, ctx }
}

const event = (sessionID: string, extraTools: string[] = []) => ({
  sessionID, agent: "build", system: [{ type: "text", text: "base prompt" }], messages: [], options: {},
  tools: Object.fromEntries(["bash", "edit", ...extraTools].map(name => [name, { description: name, input: {} }])),
})
const planning = ["writhelm_knowledge_read", "writhelm_propose_document", "writhelm_request_review",
  "writhelm_open_approval", "writhelm_schema"]
const workSurface = ["writhelm_work_command", "writhelm_work_contract", "writhelm_work_read",
  "writhelm_prepare_worker", "writhelm_start_worker", "writhelm_status"]
const cycleTools = ["writhelm_prepare_project", "writhelm_prepare_task", "writhelm_prepare_staged_task",
  "writhelm_resume_task", "writhelm_prepare_checks", "writhelm_project_checks", "writhelm_prepare_dispatch",
  "writhelm_activate_dispatch", "writhelm_activate_candidate", "writhelm_prepare_review_inputs",
  "writhelm_resume_review_inputs", "writhelm_start_candidate_review", "writhelm_candidate_review_report",
  "writhelm_recovery_status", "writhelm_request_launch_order"] as const
const actual = (sessionID: string) => ({ sessionID, messageID: "msg_planning", id: "call_planning",
  signal: new AbortController().signal }) as unknown as ToolContext

/** Fake-service fixtures: one exact clause reference the whole review lane can share, and the
 * read/command envelopes the tools validate. */
const clauseReference = (projectId: string) => ({ kind: "clause",
  revision: { document: { projectId, documentId: id(21) }, revisionId: id(22) },
  revisionDigest: "b".repeat(64), clauseId: "c1", contentDigest: sha256("hello") })
const material = (reference: unknown) => ({ reference, fragments: [{ text: "hello", span: { start: 0, endExclusive: 5 } }],
  observation: "observed", trace: "recorded" })
const readReply = (operation: string, data: unknown) => JSON.stringify({ formatVersion: 1, kind: "read",
  basis: { algorithm: "sha1", hex: "a".repeat(40) }, operation, data })
const errorReply = (code: string) => JSON.stringify({ formatVersion: 1, kind: "error", code })
/** A truthful settled command receipt echoes the command's projectId/operation/requestKey —
 * the canonical service contract NativePlannerActivity.after verifies on the planner lane. */
const settledReply = (commandRaw?: string) => {
  const command = commandRaw ? JSON.parse(commandRaw) : undefined
  return JSON.stringify({ formatVersion: 1, kind: "settled",
    identity: { requestKey: command?.requestKey ?? id(40), projectId: command?.projectId ?? null,
      principalId: id(41), operation: command?.operation ?? "submit_review" },
    outcome: { kind: "success" } })
}
const requestRecord = (projectId: string, requestId: string) => ({ family: "requests", key: requestId, formatVersion: 1,
  payload: { projectId, requestDigest: "c".repeat(64), packetDigest: "d".repeat(64) } })
const reviewBundle = (projectId: string, requestId: string, items: Array<{ id: string; target: unknown }>) => ({
  request: { family: "requests", formatVersion: 1, key: requestId,
    payload: { ...requestRecord(projectId, requestId).payload, packet: { items,
      question: "q", scope: "s", rationale: "r", consequences: [], alternatives: [], uncertainties: [],
      contexts: [], dependencies: [], informationGaps: [],
      presentations: [{ language: "en", sourceLanguage: "en", items: items.map(item => ({ itemId: item.id, title: "T", text: "X" })) }] } } },
  resolution: null, feedbackAllowed: true, approvalBlockers: [], blockers: [], complete: true, actionable: true,
  materials: items.map(item => material(item.target)) })

test("the planning lane registers on a trusted bootstrap; unregistered and diverged chats never see it", async () => {
  const fixture = await prepare("planning-surface", "http://127.0.0.1:18682")
  const double = await harness("planning-serve-surface")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  const all26 = [...workSurface, ...planning, ...cycleTools]
  try {
    assert.equal(new Set(all26).size, 26, "6 workSurface (incl. status) + 5 planning + 15 cycle tools are distinct")
    assert.equal(cycleTools.length, 15)
    assert.equal(double.tools.size, 26)
    assert.deepEqual([...double.tools.keys()].sort(), [...all26].sort(),
      "trusted bootstrap satellite surface is work/worker (6) + request lane (5) + cycle tools (15) = 26 tools")
    assert.deepEqual([...double.tools.keys()].sort(),
      [...new Set([...primaryTools].filter(n => n.startsWith("writhelm_")).concat("writhelm_status"))].sort(),
      "the 26 tools are exactly the 25 primaryTools writhelm_* tools plus satellite writhelm_status")
    // Model-facing input schemas are $ref/$defs-free (Moonshot flavored-schema validator rejects
    // non-recursive $ref chains into oneOf as "infinite recursion"), while staying closed objects.
    const assertRefFree = (node: unknown): void => {
      if (Array.isArray(node)) { for (const item of node) assertRefFree(item); return }
      if (!node || typeof node !== "object") return
      for (const [k, v] of Object.entries(node)) {
        assert.ok(k !== "$ref" && k !== "$defs" && k !== "definitions", "unexpected schema ref keyword " + k)
        assertRefFree(v)
      }
    }
    for (const [name, tool] of double.tools) assertRefFree(tool.input)
    const stagedInput = double.tools.get("writhelm_prepare_staged_task")!.input as Record<string, any>
    assert.equal(stagedInput.type, "object")
    assert.equal(stagedInput.additionalProperties, false)
    assert.equal(stagedInput.properties.stages.items.properties.inputs.items.oneOf.length, 3,
      "stages.inputs.items inlines work-model2--source oneOf branches without $ref")
    const prepareInput = double.tools.get("writhelm_prepare_project")!.input as Record<string, any>
    assert.deepEqual(prepareInput.required, ["intentId"])
    assert.equal(prepareInput.properties.intentId.type, "string")
    // Unregistered chats keep ordinary tools only; all 26 planner tools are cut.
    const unknown = event("ses_ordinary_planning", all26)
    for (const hook of double.contextHooks) await hook(unknown)
    assert.deepEqual(Object.keys(unknown.tools).sort(), ["bash", "edit"])
    for (const name of all26) assert.ok(!(name in unknown.tools), name + " is hidden from unregistered chats")
    assert.equal(unknown.system.length, 1)
    // A live session diverging from its registration is cut the same way (all 26 cut, no instructions).
    double.sessions.set(fixture.sessionId, { location: { directory: "/somewhere/else/entirely" }, parentID: undefined, fork: false, revert: false })
    const diverged = event(fixture.sessionId, all26)
    for (const hook of double.contextHooks) await hook(diverged)
    assert.deepEqual(Object.keys(diverged.tools).sort(), ["bash", "edit"])
    for (const name of all26) assert.ok(!(name in diverged.tools), name + " is hidden from diverged chats")
    assert.ok(!diverged.system.some(item => item.text.startsWith(primaryInstructions)), "no primaryInstructions for a diverged chat")
    // The registered live chat sees all 26 tools plus read-only ordinary tools, and exact instructions.
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const registered = event(fixture.sessionId, [...all26, "read", "glob", "grep", "question", "write", "shell"])
    for (const hook of double.contextHooks) await hook(registered)
    assert.deepEqual(Object.keys(registered.tools).sort(), [...all26, "read", "glob", "grep", "question"].sort())
    assert.ok(registered.tools["writhelm_prepare_task"] && registered.tools["writhelm_prepare_project"])
    assert.equal(registered.system.at(-1)!.text, primaryInstructions + "\nCanonical projectId: " + fixture.projectId)
    // H1-10 hook count stays 3 (no extra context hook from cycle/idle additions).
    assert.equal(double.contextHooks.length, 3, "exactly 3 context hooks on the satellite")
    assert.equal(double.idleHooks.length, 1, "exactly 1 experimental.idle hook per location")
  } finally { await runtime.dispose() }
})

test("knowledge reads dispatch through the per-binding agent key and retain read references", async () => {
  const holder: { fixture?: Fixture } = {}
  const { server, origin, seen } = await startService(call => {
    const fixture = holder.fixture
    assert.ok(fixture, "the service is only consulted after the fixture exists")
    return call.url === "/api/v1/reads"
      ? { status: 200, body: readReply("list_documents", { snapshotId: id(12), nextCursor: null, complete: true,
          items: [{ document: { projectId: fixture.projectId, documentId: id(13) } }] }) }
      : { status: 200, body: settledReply() }
  })
  try {
    const fixture = holder.fixture = await prepare("planning-read", origin)
    const double = await harness("planning-serve-read")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
    try {
      const reply = await double.tools.get("writhelm_knowledge_read")!.execute({ operation: "list_documents" }, actual(fixture.sessionId))
      assert.match(String(reply.content), /Writhelm knowledge: list_documents/)
      assert.match(String(reply.content), /Read reference: wr1_[A-Za-z0-9_-]{24}/)
      assert.equal(seen.at(-1)!.url, "/api/v1/reads")
      assert.equal(seen.at(-1)!.authorization, "Bearer " + fixture.agentToken)
      assert.equal(JSON.parse(seen.at(-1)!.raw).projectId, fixture.projectId)
      assert.equal(JSON.parse(seen.at(-1)!.raw).operation, "list_documents")
      // Readable output needs the adapter-side reference custody this serve shares with work reads.
      const references = await fs.readdir(path.join(fixture.root, "satellite-read-references"))
      assert.ok(references.some(name => name.startsWith("model-read-")), "the wr1_ reference is retained adapter-side")
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("propose_document composes the canonical command, retains original bytes and keeps deterministic identities", async () => {
  const { server, origin, seen } = await startService(call =>
    call.url === "/api/v1/commands" ? { status: 200, body: settledReply(call.raw) } : { status: 200, body: errorReply("NOT_FOUND") })
  try {
    const fixture = await prepare("planning-propose", origin, true, randomUUID())
    const double = await harness("planning-serve-propose")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
    try {
      const input = { intentId: "prop-1", context: "normative context", clauses: [{ id: "c-1", title: "Title", text: "Body text" }] }
      const reply = await double.tools.get("writhelm_propose_document")!.execute(input, actual(fixture.sessionId))
      assert.match(String(reply.content), /Proposal is canonically settled; reference delivery held/,
        "a failed verification read keeps the settled receipt, never a silent success")
      const command = JSON.parse(seen.findLast(c => c.url === "/api/v1/commands")!.raw)
      assert.equal(command.operation, "propose_revision")
      assert.equal(command.projectId, fixture.projectId)
      assert.equal(command.formatVersion, 1)
      assert.ok(/^[0-9a-f-]{36}$/.test(command.requestKey), "the intent identity is a stable native request key")
      assert.equal(command.payload.revisionKey.document.projectId, fixture.projectId)
      assert.equal(command.payload.body, "normative context\n\nc-1 — Title\nBody text\n\n")
      assert.equal(seen.at(-2)!.authorization, "Bearer " + fixture.agentToken)
      // The same intent retries the SAME canonical identity and bytes (original-command custody).
      await double.tools.get("writhelm_propose_document")!.execute(input, actual(fixture.sessionId))
      const retry = JSON.parse(seen.findLast(c => c.url === "/api/v1/commands")!.raw)
      assert.equal(retry.requestKey, command.requestKey)
      assert.equal(retry.payload.revisionKey.revisionId, command.payload.revisionKey.revisionId)
      const requests = await fs.readdir(path.join(fixture.root, "satellite-requests"))
      assert.ok(requests.some(name => name.startsWith("work-request-")), "original command bytes are retained in satellite custody")
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("request_review waits for the interface language, then submits and requests the native panel through the delivery journal", async () => {
  const { server, origin, seen } = await startService(call => {
    const body = JSON.parse(call.raw)
    if (call.url === "/api/v1/commands") return { status: 200, body: settledReply(call.raw) }
    if (body.operation === "read_clause")
      return { status: 200, body: readReply("read_clause", material(clauseReference(body.projectId))) }
    if (body.operation === "read_request")
      return { status: 200, body: readReply("read_request", { record: requestRecord(body.projectId, body.subject.id) }) }
    assert.equal(body.operation, "read_review_bundle")
    const command = JSON.parse(seen.findLast(c => c.url === "/api/v1/commands")!.raw)
    assert.equal(command.operation, "submit_review")
    return { status: 200, body: readReply("read_review_bundle",
      reviewBundle(body.projectId, body.subject.id, command.payload.draft.items.map((item: { id: string; target: unknown }) => item))) }
  })
  try {
    const fixture = await prepare("planning-review", origin, true, randomUUID())
    const double = await harness("planning-serve-review")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
    try {
      // Seed one exact clause reference through the real read tool, then target it in the review.
      const reference = clauseReference(fixture.projectId)
      const seeded = await double.tools.get("writhelm_knowledge_read")!.execute(
        { operation: "read_clause", documentId: reference.revision.document.documentId, revisionId: reference.revision.revisionId,
          revisionDigest: reference.revisionDigest, clauseId: reference.clauseId, contentDigest: reference.contentDigest },
        actual(fixture.sessionId))
      const wr1 = String(seeded.content).match(/wr1_[A-Za-z0-9_-]{24}/)![0]!
      const review = { intentId: "rev-1", reviewLanguage: "en",
        items: [{ key: "k1", target: { reference: wr1, clauseId: reference.clauseId }, before: null }],
        question: "Approve?", scope: "the exact clause", rationale: "needed", consequences: [], alternatives: [],
        uncertainties: [], contexts: [], dependencies: [], informationGaps: [],
        presentations: [{ language: "en", sourceLanguage: "en", items: [{ itemKey: "k1", title: "T", text: "X" }] }] }
      // The governed parity hold: no interface language yet means no review is published.
      await assert.rejects(double.tools.get("writhelm_request_review")!.execute(review, actual(fixture.sessionId)),
        /Review preparation held: INTERFACE_LANGUAGE_PENDING/)
      assert.ok(!seen.some(c => c.url === "/api/v1/commands"), "no canonical command was submitted by the held attempt")
      // The interface act that remembers the display language is what unblocks the review.
      const display = await displayFor(fixture)
      await display.rememberInterface(fixture.storeId, fixture.projectId, fixture.sessionId, "en")
      const reply = await double.tools.get("writhelm_request_review")!.execute(review, actual(fixture.sessionId))
      assert.match(String(reply.content), /Native approval panel: requested\. This is not an owner decision\./)
      assert.match(String(reply.content), /"state":"ready"/)
      const command = JSON.parse(seen.findLast(c => c.url === "/api/v1/commands")!.raw)
      assert.equal(command.operation, "submit_review")
      assert.equal(command.projectId, fixture.projectId)
      assert.equal(command.payload.requireReady, true, "the typed lane always publishes ready reviews")
      assert.ok(/^[0-9a-f-]{36}$/.test(command.payload.requestId))
      // The panel lane reads the request and bundle through the same per-binding channel.
      const operations = seen.filter(c => c.url === "/api/v1/reads").map(c => JSON.parse(c.raw).operation)
      assert.deepEqual(operations, ["read_clause", "read_request", "read_review_bundle"])
      for (const call of seen) assert.equal(call.authorization, "Bearer " + fixture.agentToken)
      // The delivery journal is the primary-root record the interface surfaces read by binding (A4).
      const delivery = await deliveryFor(fixture)
      const selected = await delivery.selected(fixture.sessionId, fixture.projectId)
      assert.equal(selected!.requestId, command.payload.requestId)
      assert.equal(selected!.requestDigest, "c".repeat(64))
      assert.ok(!String(reply.content).includes(fixture.agentToken))
      assert.ok(!String(reply.content).includes(fixture.ownerToken))
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("open_approval resolves an existing request and records the panel the interface surfaces read", async () => {
  const requestId = id(30)
  const { server, origin, seen } = await startService(call => {
    const body = JSON.parse(call.raw)
    if (body.operation === "read_request")
      return { status: 200, body: readReply("read_request", { record: requestRecord(body.projectId, requestId) }) }
    assert.equal(body.operation, "read_review_bundle")
    return { status: 200, body: readReply("read_review_bundle",
      reviewBundle(body.projectId, requestId, [{ id: "item-1", target: clauseReference(body.projectId) }])) }
  })
  try {
    const fixture = await prepare("planning-open", origin)
    const double = await harness("planning-serve-open")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
    const delivery = await deliveryFor(fixture)
    const display = await displayFor(fixture)
    try {
      // Without a prepared display the panel is an honest preparation error, never a requested panel.
      const unprepared = await double.tools.get("writhelm_open_approval")!.execute({ requestId }, actual(fixture.sessionId))
      assert.match(String(unprepared.content), /Native approval panel: preparation-error for request /)
      assert.match(String(unprepared.content), /APPROVAL_PREPARATION_FAILED/)
      assert.equal(await delivery.selected(fixture.sessionId, fixture.projectId), undefined,
        "a preparation error never writes a delivery journal record")
      // Once the interface language is known the exact request is delivered through the journal.
      await display.rememberInterface(fixture.storeId, fixture.projectId, fixture.sessionId, "en")
      const reply = await double.tools.get("writhelm_open_approval")!.execute({ requestId }, actual(fixture.sessionId))
      assert.match(String(reply.content), /Native approval panel: requested for request /)
      assert.match(String(reply.content), /Await the canonical owner resolution; panel delivery is not approval\./)
      assert.equal(reply.metadata!.writhelmReviewReference,
        `writhelm-review/v1/${fixture.projectId}/${requestId}/${"c".repeat(64)}/${"d".repeat(64)}`)
      const selected = await delivery.selected(fixture.sessionId, fixture.projectId)
      assert.equal(selected!.requestId, requestId)
      assert.deepEqual(seen.map(c => c.url), ["/api/v1/reads", "/api/v1/reads", "/api/v1/reads", "/api/v1/reads"],
        "each open reads the request and the bundle through the per-binding channel")
      for (const call of seen) assert.equal(call.authorization, "Bearer " + fixture.agentToken)
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("open_approval opens this chat's launch-order panel by proposalId without duplicates and reports exact selection state", async () => {
  const orderProposalId = id(81), planId = id(82), taskId = id(83)
  const { server, origin } = await startService(call => {
    const body = JSON.parse(call.raw)
    if (body.operation === "read_request") return { status: 200, body: readReply("read_request", { record: null }) }
    return { status: 400, body: errorReply("DOMAIN_REJECTED") }
  })
  try {
    const fixture = await prepare("planning-order-open", origin)
    const double = await harness("planning-serve-order-open")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
    const orderCustody = new LinuxNativeCustody(path.join(fixture.root, "owner-orders"), [fixture.directory])
    await orderCustody.initialize()
    const order = new NativeOwnerOrder(orderCustody, {
      storeId: fixture.storeId, projectId: fixture.projectId, controllerId: fixture.controllerId, sessionID: fixture.sessionId,
    })
    const planRefJSON = contextJSON({ family: "dispatch-plans", key: { projectId: fixture.projectId, id: planId }, digest: "a".repeat(64) })
    const taskRef = contextJSON({ family: "task-revisions", key: { projectId: fixture.projectId, taskId, revision: { value: "0" } }, digest: "b".repeat(64) })
    const proposal = await order.propose({ proposalId: orderProposalId, planRefJSON, tasks: [{ taskJSON: taskRef, after: [] }] })
    const openDelivery = new OrderOpenDelivery(new LinuxNativeCustody(path.join(fixture.root, "order-open-delivery"), [fixture.directory]))
    try {
      const tool = double.tools.get("writhelm_open_approval")!
      // Not selected yet: opens existing order panel, reports pending choice.
      const r1 = await tool.execute({ requestId: orderProposalId }, actual(fixture.sessionId))
      assert.match(String(r1.content), /Native launch-order panel: requested/)
      assert.match(String(r1.content), /No owner choice is recorded/)
      const p1 = await openDelivery.pending(fixture.sessionId)
      assert.ok(p1 && p1.proposalId === orderProposalId)
      await openDelivery.acknowledge(fixture.sessionId, p1!.token)

      // Owner already chose: open_approval reopens panel and explicitly says ALREADY selected.
      await order.select(orderProposalId, proposal.proposalDigest, null)
      const decisionBefore = (await order.current()).decisionDigest
      const r2 = await tool.execute({ requestId: orderProposalId }, actual(fixture.sessionId))
      assert.match(String(r2.content), /Native launch-order panel: order-already-selected/)
      assert.match(String(r2.content), /ALREADY selected/)
      assert.match(String(r2.content), /Do NOT ask the owner to choose again/)
      assert.equal((await order.current()).decisionDigest, decisionBefore, "opening order panel never mutates owner selection")

      // Literal 'launch-order' also opens the current order of this chat.
      const r3 = await tool.execute({ requestId: "launch-order" }, actual(fixture.sessionId))
      assert.match(String(r3.content), /order-already-selected/)
      assert.ok((await openDelivery.pending(fixture.sessionId))?.proposalId === orderProposalId)

      // Live per-turn context hook tells the model launch-order choice is already satisfied.
      const allTools = [...double.tools.keys()]
      const ev = event(fixture.sessionId, allTools) as { system: Array<{ text: string }> }
      for (const hook of double.contextHooks) await hook(ev)
      assert.ok(ev.system.some(item => item.text.includes("OWNER_ORDER_ALREADY_SELECTED") &&
        item.text.includes(orderProposalId) && item.text.includes("ALREADY SATISFIED") &&
        item.text.includes("Do NOT ask the owner to choose again")), "context hook supplies live OWNER_ORDER_ALREADY_SELECTED fact")

      // Another chat cannot open this chat's order proposal by its ID: scope keys differ.
      const foreignOpen = await openOrderPanelByTarget(orderCustody, openDelivery, {
        storeId: fixture.storeId, projectId: fixture.projectId, controllerId: fixture.controllerId, sessionID: "ses_other_chat_scope",
      }, orderProposalId)
      assert.equal(foreignOpen, undefined)
      assert.equal(await openDelivery.pending("ses_other_chat_scope"), undefined)

      // Unknown UUID (neither approval request nor order proposal) gets an honest identifier-mismatch error, not 'runtime unavailable'.
      await assert.rejects(tool.execute({ requestId: randomUUID() }, actual(fixture.sessionId)),
        (error: unknown) => error instanceof Error &&
          /identifier mismatch, NOT a native runtime outage/.test(error.message) &&
          !/native runtime unavailable or forbidden/.test(error.message))
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("planning tools refuse without a binding and never leak credential material", async () => {
  const { server, origin, seen } = await startService(() => ({ status: 200, body: errorReply("UNAVAILABLE") }))
  try {
    const fixture = await prepare("planning-unbound", origin)
    const double = await harness("planning-serve-unbound")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
    try {
      // A first read proves the lane is live; the binding then disappears between calls.
      await double.tools.get("writhelm_knowledge_read")!.execute({ operation: "list_documents" }, actual(fixture.sessionId))
      const dispatched = seen.length
      // The per-binding channel keeps the existing boundedChannel discipline: an operation
      // outside the closed planning family is a scope mismatch, never a dispatch.
      const resolver = registeredPlanningResolver(fixture.root,
        new LinuxWorkRequestCustody(path.join(fixture.root, "satellite-requests"), [fixture.directory]))
      const channel = await resolver.resolve(actual(fixture.sessionId))
      assert.ok(channel)
      await assert.rejects(channel.send("reads", JSON.stringify({ formatVersion: 1, projectId: fixture.projectId,
        operation: "read_credential_status", subject: { credentialId: id(32) } }), actual(fixture.sessionId).signal),
        /work channel scope mismatch/)
      await assert.rejects(channel.send("commands", JSON.stringify({ formatVersion: 1, projectId: fixture.projectId,
        requestKey: id(33), operation: "create_task_revision", payload: {} }), actual(fixture.sessionId).signal),
        /work channel scope mismatch/)
      assert.equal(seen.length, dispatched, "foreign operations never reach the service")
      // An unknown session never resolves a channel at all: no binding, no dispatch.
      assert.equal(await resolver.resolve(actual("ses_foreign_planning")), undefined)
      await fs.rm(fixture.target, { recursive: true, force: true })
      await assert.rejects(double.tools.get("writhelm_knowledge_read")!.execute({ operation: "list_documents" }, actual(fixture.sessionId)),
        (error: unknown) => error instanceof Error && error.message ===
          "Writhelm knowledge read held: this chat is not the registered planning controller for this project. No read was sent.")
      await assert.rejects(double.tools.get("writhelm_schema")!.execute({ name: "knowledge-read1" }, actual(fixture.sessionId)),
        /Writhelm schema help held: this chat is not the registered planning controller/)
      for (const tool of ["writhelm_propose_document", "writhelm_request_review"])
        await assert.rejects(double.tools.get(tool)!.execute({ intentId: "x" }, actual(fixture.sessionId)),
          (error: unknown) => error instanceof Error && /held at controller-selection/.test(error.message) &&
            !error.message.includes(fixture.agentToken) && !error.message.includes(fixture.ownerToken))
      await assert.rejects(double.tools.get("writhelm_open_approval")!.execute({ requestId: id(31) }, actual(fixture.sessionId)),
        /native runtime unavailable or forbidden/)
      assert.equal(seen.length, dispatched, "no dispatch happens after the binding disappeared")
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("schema help serves the installation's selected contract schemas", async () => {
  const fixture = await prepare("planning-schema", "http://127.0.0.1:18687")
  const double = await harness("planning-serve-schema")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    const tool = double.tools.get("writhelm_schema")!
    assert.deepEqual((tool.input as { properties: { name: { enum: string[] } } }).properties.name.enum,
      ["knowledge-command1", "knowledge-read1"], "the namespace list is the bootstrap's selected schemas")
    const index = await tool.execute({ name: "knowledge-read1" }, actual(fixture.sessionId))
    const parsed = JSON.parse(String(index.content))
    assert.equal(parsed.namespace, "knowledge-read1")
    assert.ok(parsed.operations.includes("list_documents"))
    assert.ok(parsed.operations.includes("read_review_bundle"))
    const operation = await tool.execute({ name: "knowledge-read1", operation: "list_documents" }, actual(fixture.sessionId))
    assert.equal(JSON.parse(String(operation.content)).operation, "list_documents")
    const authoring = await tool.execute({ name: "knowledge-command1" }, actual(fixture.sessionId))
    assert.deepEqual(JSON.parse(String(authoring.content)).authoring, ["writhelm_propose_document", "writhelm_request_review"])
    await assert.rejects(tool.execute({ name: "bogus" }, actual(fixture.sessionId)),
      /is not a schema namespace; available: knowledge-command1, knowledge-read1/)
  } finally { await runtime.dispose() }
})

test("instruction consistency: every writhelm_* the planner instructions name is registered or explicitly excluded", async () => {
  const fixture = await prepare("planning-consistency", "http://127.0.0.1:18688")
  const double = await harness("planning-serve-consistency")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    // Anti-lying contract without any exclusion list: instructions are only delivered when
    // every writhelm_* tool they name is genuinely registered on this serve.
    const named = [...new Set([...primaryInstructions.matchAll(/writhelm_[a-z_]+/g)].map(match => match[0]))]
    assert.equal(named.length, 20, "primaryInstructions names the pinned 20 writhelm_* tools")
    const primaryWrithelmTools = new Set([...primaryTools].filter(n => n.startsWith("writhelm_")))
    assert.equal(primaryWrithelmTools.size, 25, "primaryTools carries exactly 25 writhelm_* tools")
    const missingNamed = named.filter(name => !double.tools.has(name))
    assert.deepEqual(missingNamed, [], "every tool named in primaryInstructions is actually registered on the satellite")
    const missingPrimary = [...primaryWrithelmTools].filter(name => !double.tools.has(name))
    assert.deepEqual(missingPrimary, [], "every primaryTools writhelm_* tool is registered on the satellite")
    for (const name of planning) assert.ok(double.tools.has(name), name + " is registered on the satellite surface")
    assert.deepEqual([...double.tools.keys()].sort(), [...workSurface, ...planning, ...cycleTools].sort(),
      "all 26 planner tools are registered with zero exclusions")

    const registered = event(fixture.sessionId, [...double.tools.keys(), "bash", "edit", "write", "shell", "read", "glob", "grep", "question"])
    for (const hook of double.contextHooks) await hook(registered)
    const visible = Object.keys(registered.tools)
    for (const name of [...named, ...primaryWrithelmTools])
      assert.ok(visible.includes(name), name + " is visible to the bound planner and not cut by plannerToolAllowed")
    for (const ordinary of ["question", "read", "glob", "grep"])
      assert.ok(visible.includes(ordinary), ordinary + " stays visible to the planner")
    for (const cut of ["bash", "edit", "write", "shell"])
      assert.ok(!visible.includes(cut), cut + " is cut from the planner surface")
    assert.equal(registered.system.length, 2)
    assert.equal(registered.system.at(-1)!.text, primaryInstructions + "\nCanonical projectId: " + fixture.projectId,
      "primaryInstructions text is delivered verbatim, never edited or filtered")
  } finally { await runtime.dispose() }
})

test("without the trusted bootstrap the planning lane is honestly absent and the serve keeps its surface", async () => {
  const fixture = await prepare("planning-degraded", "http://127.0.0.1:18689", false)
  const double = await harness("planning-serve-degraded")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    assert.deepEqual([...double.tools.keys()].sort(), [...workSurface].sort(),
      "the work/worker surface stays unchanged when the trusted bootstrap is unavailable")
    const registered = event(fixture.sessionId, [...workSurface, "read"])
    for (const hook of double.contextHooks) await hook(registered)
    assert.ok(!registered.system.some(item => item.text.startsWith(primaryInstructions)),
      "a degraded surface without the full planner tools must never receive instructions promising them")
    assert.equal(registered.system.length, 1)
    assert.deepEqual(Object.keys(registered.tools).sort(), [...workSurface, "read"].sort())
  } finally { await runtime.dispose() }
})

test("sendKnowledge journals paired planner-intent and planner-settled records through the real planner custody", async () => {
  const controllerId = randomUUID()
  const { server, origin, seen } = await startService(call =>
    call.url === "/api/v1/commands" ? { status: 200, body: settledReply(call.raw) } : { status: 200, body: errorReply("NOT_FOUND") })
  try {
    const fixture = await prepare("planning-activity-pair", origin, true, controllerId)
    const double = await harness("planning-serve-activity-pair")
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
    try {
      const input = { intentId: "prop-activity", context: "normative context", clauses: [{ id: "c-1", title: "Title", text: "Body text" }] }
      const reply = await double.tools.get("writhelm_propose_document")!.execute(input, actual(fixture.sessionId))
      assert.match(String(reply.content), /Proposal is canonically settled; reference delivery held/)
      const storeDir = path.join(fixture.root, "controllers", "controller-" + controllerId, "planner-state")
      const store = new LinuxNativeCustody(storeDir, [fixture.directory])
      await store.initialize()
      const intents = await store.scan("planner-intent")
      const settled = await store.scan("planner-settled")
      assert.equal(intents.length, 1, "exactly one planner-intent recorded for the original command")
      assert.equal(settled.length, 1, "planner-settled is paired 1:1 with planner-intent")
      const intent = JSON.parse(intents[0]!.raw)
      const done = JSON.parse(settled[0]!.raw)
      assert.equal(intent.operation, "propose_revision")
      assert.equal(intent.scope.sessionID, fixture.sessionId)
      assert.equal(intent.scope.controllerId, controllerId)
      assert.equal(done.operation, intent.operation)
      assert.equal(done.requestKey, intent.requestKey)
      assert.equal(done.commandDigest, intent.commandDigest)
      assert.equal(done.success, true)
      // An unbound session never resolves a planner channel and never writes planner-intent.
      await assert.rejects(double.tools.get("writhelm_propose_document")!.execute(input, actual("ses_unbound_activity")),
        /held at controller-selection/)
      assert.equal((await store.scan("planner-intent")).length, 1)
      assert.equal(seen.filter(c => c.url === "/api/v1/commands").length, 1, "only the bound planner command reached HTTP")
    } finally { await runtime.dispose() }
  } finally { server.close() }
})

test("registerTuiOwnerOrder opens only on owner command, confirms via dialog.confirm and cleans up idempotently", async () => {
  const previousRoot = process.env.WRITHELM_PRIMARY_ROOT
  const primaryRoot = await fs.mkdtemp(path.join(base, "tui-owner-order-root-"))
  process.env.WRITHELM_PRIMARY_ROOT = primaryRoot
  const sessionID = "ses_tui_order_owner", directory = "/work/tui-order-project"
  const proposalId = "11111111-2222-4333-8444-555555555555", proposalDigest = "a".repeat(64)
  const taskId = "66666666-7777-4888-8999-000000000000"
  const pageJSON = JSON.stringify({
    selection: { proposalId, planRefJSON: "{}", tasks: [{ taskJSON: JSON.stringify({ family: "task-revisions", key: { projectId: id(2), taskId, revision: 0 }, digest: "b".repeat(64) }), after: [] }] },
    proposalDigest, expectedDecision: "", selected: false,
    records: [JSON.stringify({ data: { payload: { objective: "Fix \u001b[31mred\u001b[0m auth\nwith newline" } } })],
  })
  const pendingView = { ok: true, code: "OK", pageJSON }
  const emptyView = { ok: true, code: "OK", pageJSON: "" }
  try {
    const dialogCalls: Array<{ title: string; options: Array<{ title: string; value: string; description?: string; disabled?: boolean }> }> = []
    const confirmCalls: Array<{ title: string; message: string }> = []
    const scriptedChoices: Array<string | undefined> = []
    const scriptedConfirms: Array<boolean | undefined> = []
    const scriptedViews: Array<typeof pendingView | { ok: boolean; code: string; pageJSON: string }> = []
    const scriptedWake: Array<{ ok: boolean; code: string }> = []
    const scriptedStatus: Array<{ ok: boolean; code: string; statusJSON: string }> = []
    const scriptedControl: Array<{ ok: boolean; code: string }> = []
    const scriptedHold: Array<{ ok: boolean; code: string }> = []
    const scriptedRelease: Array<{ ok: boolean; code: string }> = []
    const rpcCalls: Array<{ method: string; input: unknown; options: unknown }> = []
    const toasts: Array<{ variant?: string; title?: string; message: string }> = []
    let slotDisposed = 0
    let slotRender: (() => unknown) | undefined
    let capturedLayer: { enabled?: boolean | (() => boolean); commands?: Array<{ id?: string; enabled?: boolean | (() => boolean); run: () => unknown }> } | undefined
    const ctx = {
      app: { version: "2.2.5" },
      keymap: { layer: (factory: () => NonNullable<typeof capturedLayer>) => { capturedLayer = factory() } },
      client: {
        session: { get: async ({ sessionID: sid }: { sessionID: string }) => ({ id: sid, location: { directory } }) },
        rpc: (_token: unknown) => ({
          view: async (input: unknown, options: unknown) => {
            rpcCalls.push({ method: "view", input, options })
            return scriptedViews.length ? scriptedViews.shift() : pendingView
          },
          select: async (input: unknown, options: unknown) => {
            rpcCalls.push({ method: "select", input, options })
            return { ok: true, code: "OK" }
          },
          wake: async (input: unknown, options: unknown) => {
            rpcCalls.push({ method: "wake", input, options })
            return scriptedWake.length ? scriptedWake.shift() : { ok: true, code: "OK" }
          },
          status: async (input: unknown, options: unknown) => {
            rpcCalls.push({ method: "status", input, options })
            return scriptedStatus.length ? scriptedStatus.shift() : { ok: true, code: "OK", statusJSON: "" }
          },
          control: async (input: unknown, options: unknown) => {
            rpcCalls.push({ method: "control", input, options })
            return scriptedControl.length ? scriptedControl.shift() : { ok: true, code: "OK" }
          },
          hold: async (input: unknown, options: unknown) => {
            rpcCalls.push({ method: "hold", input, options })
            return scriptedHold.length ? scriptedHold.shift() : { ok: true, code: "OK" }
          },
          release: async (input: unknown, options: unknown) => {
            rpcCalls.push({ method: "release", input, options })
            return scriptedRelease.length ? scriptedRelease.shift() : { ok: true, code: "OK" }
          },
        }),
      },
      ui: {
        router: { current: () => ({ type: "session", sessionID }) },
        slot: (claim: { render: () => unknown }) => { slotRender = claim.render; return () => { slotDisposed++ } },
        dialog: {
          select: async (req: { title: string; options: Array<{ title: string; value: string; description?: string }> }) => {
            dialogCalls.push(req)
            return scriptedChoices.shift()
          },
          confirm: async (req: { title: string; message: string }) => {
            confirmCalls.push(req)
            return scriptedConfirms.shift()
          },
        },
        toast: { show: (t: { variant?: string; title?: string; message: string }) => { toasts.push(t) } },
      },
    } as unknown as Parameters<typeof registerTuiOwnerOrder>[0]

    // Without WRITHELM_PRIMARY_ROOT the surface is a no-op and registers nothing.
    delete process.env.WRITHELM_PRIMARY_ROOT
    const noopClose = registerTuiOwnerOrder(ctx)
    await noopClose()
    assert.equal(capturedLayer, undefined)

    process.env.WRITHELM_PRIMARY_ROOT = primaryRoot
    const close = registerTuiOwnerOrder(ctx)
    try {
      const getLayer = (): typeof capturedLayer => capturedLayer
      const cmd = getLayer()?.commands?.find((c: { id?: string }) => c.id === "writhelm-owner-order") as unknown as { enabled: () => boolean; run: () => Promise<void> } | undefined
      assert.ok(cmd, "keymap command writhelm-owner-order is registered")
      assert.equal(typeof cmd.enabled, "function")
      assert.equal(cmd.enabled(), true)
      assert.ok(slotRender && slotRender() === null, "initial banner is empty")
      assert.equal(rpcCalls.length, 0, "registration does not fire an immediate background RPC")

      // 1. Confirm cancelled (false) -> zero select RPC, one menu select, one confirm.
      scriptedChoices.push("choose")
      scriptedConfirms.push(false)
      await cmd.run()
      assert.equal(rpcCalls.filter(r => r.method === "select").length, 0)
      assert.equal(dialogCalls.length, 1)
      assert.equal(confirmCalls.length, 1)
      for (const option of dialogCalls[0]!.options) {
        assert.ok(!option.title.includes("\u001b") && !(option.description ?? "").includes("\u001b"),
          "ANSI escape sequences from task objective are stripped from dialog options")
      }
      assert.ok(dialogCalls[0]!.options.some(o => o.title.includes("Fix red auth")), "sanitized objective remains readable")

      // 2. Confirm dismissed (undefined / Esc) -> still zero select RPC.
      scriptedChoices.push("choose")
      scriptedConfirms.push(undefined)
      await cmd.run()
      assert.equal(rpcCalls.filter(r => r.method === "select").length, 0)
      assert.equal(dialogCalls.length, 2)
      assert.equal(confirmCalls.length, 2)

      // 3. Explicit confirm (true) -> exactly one select RPC with exact payload and location, success toast.
      scriptedChoices.push("choose")
      scriptedConfirms.push(true)
      await cmd.run()
      const selectCalls = rpcCalls.filter(r => r.method === "select")
      assert.equal(selectCalls.length, 1)
      assert.deepEqual(selectCalls[0]!.input, { sessionID, proposalId, proposalDigest, expectedDecision: "" })
      const selectOptions = selectCalls[0]!.options as { location?: { directory?: string }; signal?: unknown }
      assert.deepEqual(selectOptions.location, { directory })
      assert.ok(selectOptions.signal instanceof AbortSignal)
      assert.ok(toasts.some(t => t.variant === "success" && t.message === "Порядок выбран. Запуск всё ещё требует текущего допуска сервиса."))

      // 4. Empty pending view and unavailable view -> toasts only, no extra dialog or select.
      scriptedViews.push(emptyView, { ok: false, code: "STALE_VIEW", pageJSON: "" })
      const dialogsBefore = dialogCalls.length
      await cmd.run()
      await cmd.run()
      assert.equal(dialogCalls.length, dialogsBefore)
      assert.equal(rpcCalls.filter(r => r.method === "select").length, 1)
      assert.ok(toasts.some(t => t.message === "Нет ожидающего выбора порядка запуска для этого чата."))
      assert.ok(toasts.some(t => t.message === "Предложение порядка изменилось. Откройте панель ещё раз, чтобы увидеть актуальный порядок."))
      assert.ok(!toasts.some(t => t.message.includes("STALE_VIEW") || t.message.includes("proposalId") || t.message.includes(proposalId)),
        "TUI toasts never expose machine codes or proposal UUIDs")
      for (const call of dialogCalls) for (const option of call.options) {
        assert.ok(!option.description?.includes(proposalId), "dialog option descriptions never expose proposalId")
        assert.ok(!option.title.includes(proposalId) && !option.title.includes(taskId) && !option.description?.includes(taskId),
          "dialog option text never exposes task/proposal UUIDs")
      }
      for (const call of confirmCalls)
        assert.ok(!call.message.includes(proposalId), "confirm message never exposes proposalId")

      // 5. P71 service launch: an already-selected order offers «Запустить реализацию по плану»
      // (no dead disabled marker), one wake RPC with exact payload/location, success toast that
      // names neither codes nor UUIDs, and no confirmation dialog (launch is a service nudge,
      // not an owner decision — the serve's admission still gates every worker).
      const selectedView = { ok: true, code: "OK", pageJSON: JSON.stringify(JSON.parse(pageJSON), (k, v) => k === "selected" ? true : v) }
      scriptedViews.push(selectedView)
      scriptedChoices.push("launch")
      const dialogsBeforeLaunch = dialogCalls.length, confirmsBeforeLaunch = confirmCalls.length
      await cmd.run()
      const wakeCalls = rpcCalls.filter(r => r.method === "wake")
      assert.equal(wakeCalls.length, 1)
      assert.deepEqual(wakeCalls[0]!.input, { sessionID })
      assert.deepEqual((wakeCalls[0]!.options as { location?: { directory?: string } }).location, { directory })
      assert.ok((wakeCalls[0]!.options as { signal?: unknown }).signal instanceof AbortSignal)
      assert.equal(confirmCalls.length, confirmsBeforeLaunch, "launch never opens a decision confirmation")
      assert.equal(dialogCalls.length, dialogsBeforeLaunch + 1)
      assert.ok(dialogCalls[dialogCalls.length - 1]!.options.some(o => o.value === "launch" && o.title === "Запустить реализацию по плану"),
        "selected order offers the service-launch option")
      assert.ok(!dialogCalls[dialogCalls.length - 1]!.options.some(o => o.disabled === true),
        "no dead disabled marker remains for an already-selected order")
      assert.ok(toasts.some(t => t.variant === "success" && t.message === "Запуск передан сервису. Задачи начнутся после его проверок допуска."))
      assert.ok(!toasts.some(t => t.message.includes("STALE") || t.message.includes(proposalId)),
        "launch toasts never expose machine codes or proposal UUIDs")

      // 6. Refused wake answers honestly and changes nothing: error toast, still exactly one wake.
      scriptedViews.push(selectedView)
      scriptedChoices.push("launch")
      scriptedWake.push({ ok: false, code: "UNAVAILABLE" })
      await cmd.run()
      assert.equal(rpcCalls.filter(r => r.method === "wake").length, 2)
      assert.equal(rpcCalls.filter(r => r.method === "select").length, 1, "a refused launch never selects anything")
      assert.ok(toasts.some(t => t.variant === "error" && t.message === "Сервис не принял запуск. Порядок задач не изменён — попробуйте ещё раз позже."))

      // 7. P72 implementation status: a selected order offers «Статус реализации»; the choice
      // fetches the read-only status RPC once and renders a per-task rows dialog — states in
      // words, worker counts and event times, no codes, UUIDs or worker session identities.
      const eventTime = Date.UTC(2026, 5, 15, 9, 41)
      const expectedClock = (() => { const d = new Date(eventTime), pad = (v: number) => String(v).padStart(2, "0")
        return pad(d.getHours()) + ":" + pad(d.getMinutes()) })()
      const statusJSON = JSON.stringify({ formatVersion: 1, kind: "owner-order-status-v1", selected: true,
        proposalId, dispatchHeld: false, recoveryHolds: 0, transportListening: true,
        tasks: [{ taskId, state: "started", workers: ["ses_tui_status_worker"], lastEventAt: eventTime }],
        summary: { total: 1, started: 1, paused: 0, stopped: 0, unknown: 0, notStarted: 0 } })
      scriptedViews.push(selectedView)
      scriptedChoices.push("status", "close")
      scriptedStatus.push({ ok: true, code: "OK", statusJSON })
      const dialogsBeforeStatus = dialogCalls.length
      await cmd.run()
      const statusCalls = rpcCalls.filter(r => r.method === "status")
      assert.equal(statusCalls.length, 1, "one status choice is exactly one status RPC")
      assert.deepEqual(statusCalls[0]!.input, { sessionID })
      assert.deepEqual((statusCalls[0]!.options as { location?: { directory?: string } }).location, { directory })
      assert.equal(dialogCalls.length, dialogsBeforeStatus + 3, "menu, task rows dialog, then the menu again")
      const rowsDialog = dialogCalls[dialogsBeforeStatus + 1]!
      assert.ok(rowsDialog.title.includes("Статус реализации Writhelm — запущено 1 из 1"), "rows dialog title carries the summary")
      assert.ok(rowsDialog.options.some(o => o.title.includes("запущена") && o.title.includes("воркеров: 1") && o.title.includes("событие " + expectedClock)),
        "rows state the task state, worker count and event time in words")
      for (const option of rowsDialog.options) {
        assert.ok(!option.title.includes(taskId) && !option.title.includes("ses_tui_status_worker"),
          "status rows never expose task or worker session UUIDs")
      }
      assert.ok(!toasts.some(t => t.message.includes("STALE") || t.message.includes(proposalId)),
        "status toasts never expose machine codes or proposal UUIDs")

      // 8. The banner becomes the live status line for a selected order: the 5s poller composes
      // the same counts into the composer-top slot (the persistent status bar). A missing status
      // reply keeps the banner absent rather than inventing one.
      const bannerView = selectedView
      scriptedViews.push(bannerView)
      scriptedStatus.push({ ok: true, code: "OK", statusJSON })
      const bannerDeadline = Date.now() + 7000
      let line: unknown = slotRender!()
      while (!(typeof line === "string" && line.includes("реализация 1/1")) && Date.now() < bannerDeadline) {
        await new Promise(resolve => setTimeout(resolve, 200))
        line = slotRender!()
      }
      assert.ok(typeof line === "string" && line.includes("реализация 1/1"), "banner shows the implementation status line")
      assert.ok(typeof line === "string" && line.includes("Writhelm: "), "banner carries the Writhelm prefix")
      assert.ok(typeof line === "string" && line.includes("[wo]"), "banner keeps the dialog hint")
      assert.ok(!(typeof line === "string" && line.includes("ses_tui_status_worker")),
        "banner never exposes worker session identities")

      // 9. P72 task control: pause picks a task, confirms the exact verb, and issues exactly one
      // control RPC pinned to the rendered decision digest. Words only — never codes or UUIDs.
      const decisionDigest = "c".repeat(64)
      const selectedCasView = { ok: true, code: "OK", pageJSON: JSON.stringify(JSON.parse(pageJSON), (k, v) =>
        k === "selected" ? true : k === "expectedDecision" ? decisionDigest : v) }
      scriptedViews.push(selectedCasView)
      scriptedChoices.push("pause-task", "0", "close")
      scriptedConfirms.push(true)
      const confirmsBeforeControl = confirmCalls.length
      await cmd.run()
      const controlCalls9 = rpcCalls.filter(r => r.method === "control")
      assert.equal(controlCalls9.length, 1, "one confirmed pause is exactly one control RPC")
      assert.deepEqual(controlCalls9[0]!.input, { sessionID, expectedDecision: decisionDigest, taskId, transition: "pause" })
      assert.deepEqual((controlCalls9[0]!.options as { location?: { directory?: string } }).location, { directory })
      const picker = dialogCalls.find(d => d.title === "Задача для управления Writhelm")!
      assert.ok(picker, "the task picker dialog renders")
      assert.ok(picker.options.some(o => o.value === "0" && !o.disabled && !o.title.includes(taskId)),
        "the picker lists the human task title, never the task UUID")
      assert.ok(picker.options.some(o => o.value === "cancel" && o.title === "Отмена"), "the picker always offers cancel")
      assert.equal(confirmCalls.length, confirmsBeforeControl + 1)
      assert.equal(confirmCalls[confirmsBeforeControl]!.title, "Приостановить задачу?")
      assert.ok(confirmCalls[confirmsBeforeControl]!.message.includes("задачи 1"), "the confirm names the task position")
      assert.ok(!confirmCalls[confirmsBeforeControl]!.message.includes(taskId), "the confirm never exposes the task UUID")
      assert.ok(toasts.some(t => t.variant === "success" && t.message === "Команда приостановки передана сервису. Статус обновится после её подтверждения."))

      // 10. Stop carries the stronger confirmation wording and the stop transition.
      scriptedViews.push(selectedCasView)
      scriptedChoices.push("stop-task", "0", "close")
      scriptedConfirms.push(true)
      const confirmsBeforeStop = confirmCalls.length
      await cmd.run()
      const controlCalls10 = rpcCalls.filter(r => r.method === "control")
      assert.equal(controlCalls10.length, 2)
      assert.deepEqual(controlCalls10[1]!.input, { sessionID, expectedDecision: decisionDigest, taskId, transition: "stop" })
      assert.equal(confirmCalls[confirmsBeforeStop]!.title, "Остановить задачу?")
      assert.match(confirmCalls[confirmsBeforeStop]!.message, /воркеры завершатся/)
      assert.ok(toasts.some(t => t.variant === "success" && t.message === "Команда остановки передана сервису. Статус обновится после её подтверждения."))

      // 11. A cancelled confirmation never issues the RPC.
      scriptedViews.push(selectedCasView)
      scriptedChoices.push("stop-task", "0", "close")
      scriptedConfirms.push(undefined)
      await cmd.run()
      assert.equal(rpcCalls.filter(r => r.method === "control").length, 2, "a cancelled stop never issues a control RPC")

      // 12. Dispatch hold: one status read learns the state, one confirm flips it. Holding stops
      // STARTING new tasks only — the wording says exactly that.
      scriptedViews.push(selectedCasView)
      scriptedChoices.push("dispatch-hold", "close")
      scriptedStatus.push({ ok: true, code: "OK", statusJSON: JSON.stringify(JSON.parse(statusJSON), (k, v) =>
        k === "dispatchHeld" ? false : v) })
      scriptedConfirms.push(true)
      const confirmsBeforeHold = confirmCalls.length
      await cmd.run()
      const holdCalls12 = rpcCalls.filter(r => r.method === "hold")
      assert.equal(holdCalls12.length, 1)
      assert.deepEqual(holdCalls12[0]!.input, { sessionID, expectedDecision: decisionDigest })
      assert.deepEqual((holdCalls12[0]!.options as { location?: { directory?: string } }).location, { directory })
      assert.equal(confirmCalls[confirmsBeforeHold]!.title, "Приостановить запуск новых задач?")
      assert.match(confirmCalls[confirmsBeforeHold]!.message, /уже работающие задачи продолжат/i)
      assert.ok(toasts.some(t => t.variant === "success" && t.message === "Удержание запуска новых задач включено. Уже работающие задачи продолжают."))

      // 13. A held dispatch offers release; a refused release answers in words, never codes.
      scriptedViews.push(selectedCasView)
      scriptedChoices.push("dispatch-hold", "close")
      scriptedStatus.push({ ok: true, code: "OK", statusJSON: JSON.stringify(JSON.parse(statusJSON), (k, v) =>
        k === "dispatchHeld" ? true : v) })
      scriptedConfirms.push(true)
      scriptedRelease.push({ ok: false, code: "UNAVAILABLE" })
      const confirmsBeforeRelease = confirmCalls.length
      await cmd.run()
      const releaseCalls13 = rpcCalls.filter(r => r.method === "release")
      assert.equal(releaseCalls13.length, 1)
      assert.deepEqual(releaseCalls13[0]!.input, { sessionID, expectedDecision: decisionDigest })
      assert.equal(confirmCalls[confirmsBeforeRelease]!.title, "Снять удержание запуска?")
      assert.ok(toasts.some(t => t.variant === "error" && t.message === "Сервис сейчас не изменил удержание запуска. Ничего не изменено — попробуйте ещё раз позже."))
      assert.ok(!toasts.some(t => t.message.includes("UNAVAILABLE") || t.message.includes(proposalId)),
        "hold/release toasts never expose machine codes or proposal UUIDs")
    } finally { await close() }
    assert.equal(slotDisposed, 1)
    await close()
    assert.equal(slotDisposed, 1, "cleanup is idempotent")
  } finally {
    if (previousRoot === undefined) delete process.env.WRITHELM_PRIMARY_ROOT
    else process.env.WRITHELM_PRIMARY_ROOT = previousRoot
  }
})

test("deferred ctx.tool.transform callbacks still yield complete addedTools, 26 tools and primaryInstructions", async () => {
  const fixture = await prepare("planning-deferred-transform", "http://127.0.0.1:18683")
  const double = await harness("planning-serve-deferred")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const queued: Array<(editor: unknown) => void> = []
  let reloadCount = 0
  const origCtx = double.ctx as unknown as Record<string, unknown>
  const origTool = origCtx.tool as Record<string, unknown>
  ;(double.ctx as unknown as { tool: unknown }).tool = {
    ...origTool,
    transform: async (callback: (editor: unknown) => void) => {
      // Real OpenCode 2.4.2 deferred callbacks: transform() returns before editor callback runs.
      queued.push(callback)
      return { dispose: async () => { } }
    },
    reload: async () => { reloadCount++ },
  }
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    assert.ok(reloadCount > 0)
    assert.equal(double.tools.size, 0, "transform callbacks have not been invoked by host yet")
    // Instruction completeness must already be decided from exact prebuilt addedTools, not deferred pushes.
    assert.ok(queued.length >= 3)
    for (const cb of queued.splice(0)) cb({ add: (tool: { name: string; input: unknown }) => { double.tools.set(tool.name, tool as never) } })
    assert.equal(double.tools.size, 26, "all 26 tools materialize once deferred callbacks run")
    const registered = event(fixture.sessionId, [...double.tools.keys(), "read", "glob", "grep", "question", "bash"])
    for (const hook of double.contextHooks) await hook(registered)
    assert.equal(registered.system.at(-1)!.text, primaryInstructions + "\nCanonical projectId: " + fixture.projectId,
      "primaryInstructions delivered with full 26-tool surface despite deferred transform callbacks")
    for (const name of [...double.tools.keys()]) assert.ok(name in registered.tools, name + " visible to planner")
  } finally { await runtime.dispose() }
})

test("registerRegisteredPlanningTools disposes transform handle on reload failure and never reports phantom/empty mismatch", async () => {
  const fixture = await prepare("planning-reload-failure", "http://127.0.0.1:18684")
  const tmpRequests = new LinuxWorkRequestCustody(path.join(fixture.root, "test-planning-requests"), [fixture.directory])
  const refCustody = new LinuxNativeCustody(path.join(fixture.root, "test-planning-refs"), [fixture.directory])
  const reads = new (await import("../src/model-read.js")).ModelReads(refCustody)
  await reads.initialize()

  // Case 1: deferred transform + reload failure -> handle disposed and addedTools is honestly [].
  let disposed = 0, reloadCalls = 0
  let capturedCallback: ((editor: unknown) => void) | undefined
  const failingCtx = {
    tool: {
      transform: async (cb: (editor: unknown) => void) => { capturedCallback = cb; return { dispose: async () => { disposed++ } } },
      reload: async () => { reloadCalls++; throw new Error("simulated reload failure") },
    },
  } as unknown as Plugin.Context
  const failed = await registerRegisteredPlanningTools(failingCtx, fixture.root, fixture.directory, tmpRequests, reads, async () => undefined)
  assert.deepEqual(failed.addedTools, [])
  assert.equal(disposed, 1, "transform handle disposed when reload fails after transform succeeded")
  assert.equal(reloadCalls, 2, "reload retried once after disposal")
  const callsBefore = disposed
  await failed.dispose()
  assert.equal(disposed, callsBefore, "returned failed handle dispose is a no-op (already disposed)")
  assert.ok(capturedCallback, "transform callback was captured")

  // Case 2: happy path with deferred transform -> addedTools already has all 5 names before editor callback runs.
  const addedByEditor: string[] = []
  const deferredCtx = {
    tool: {
      transform: async () => ({ dispose: async () => { } }),
      reload: async () => { },
    },
  } as unknown as Plugin.Context
  const okRes = await registerRegisteredPlanningTools(deferredCtx, fixture.root, fixture.directory, tmpRequests, reads, async () => undefined)
  assert.ok(capturedCallback)
  assert.equal(okRes.addedTools.length, 5)
  assert.ok(okRes.addedTools.includes("writhelm_open_approval") && okRes.addedTools.includes("writhelm_schema"))
  // editor callback adds exactly those names
  capturedCallback!({ add: (tool: { name: string }) => { addedByEditor.push(tool.name) } })
  assert.deepEqual([...addedByEditor].sort(), [...okRes.addedTools].sort())
  assert.equal(addedByEditor.length, 5)
  assert.ok(okRes.addedTools.every(n => addedByEditor.includes(n)), "addedTools computed synchronously matches what editor receives")
  await okRes.dispose()
})
