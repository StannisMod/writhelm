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
import { createHash, randomBytes } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { registerRegisteredSessionsRuntime } from "../src/registered-runtime.js"
import { registeredSessionDirectory } from "../src/registered-sessions.js"
import { registeredPlanningResolver, satelliteInstructionExclusions } from "../src/registered-planning.js"
import { LinuxWorkRequestCustody } from "../src/connected-tools.js"
import { primaryInstructions } from "../src/native-primary.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { ReviewDisplayCustody } from "../src/review-display-custody.js"
import { ApprovalDelivery } from "../src/approval-delivery.js"

const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)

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
  root: string; serve: string; directory: string; sessionId: string; target: string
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
const prepare = async (prefix: string, origin: string, withBootstrap = true): Promise<Fixture> => {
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
  if (withBootstrap) {
    const bootstrap = new LinuxNativeCustody(path.join(root, "bootstrap"), [directory])
    await bootstrap.initialize()
    await bootstrap.retain("automatic-bootstrap", "current", JSON.stringify({
      formatVersion: 1, storeId, serviceOrigin: origin, nativeOrigin: "http://127.0.0.1:18691",
      nativeRegistrationFile: path.join(area, "registration.json"),
      enrollmentProof: randomBytes(32).toString("base64url"), clientPolicyFile: path.join(area, "policy.json"),
      schemas: { "knowledge-command1": schemaBundle("knowledge-command1"), "knowledge-read1": schemaBundle("knowledge-read1") } }))
  }
  return { root, serve, directory, sessionId: session, target, storeId, projectId, agentToken, ownerToken }
}

/** Promise-plugin context double: captures the context hooks, the tools added through the
 * transform and the sessions the layer looks up (the same double registered-runtime tests
 * use; the planning lane registers through the tool transform it captures). */
const harness = async (prefix: string) => {
  const serve = await fs.mkdtemp(path.join(base, prefix + "-"))
  const tools = new Map<string, { name: string; input: unknown; execute(input: unknown, actual: ToolContext): Promise<{ content?: unknown; metadata?: Record<string, unknown> }> }>()
  const contextHooks: Array<(event: unknown) => Promise<void>> = []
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
  } as unknown as Plugin.Context
  return { serve, tools, contextHooks, sessions, ctx }
}

const event = (sessionID: string, extraTools: string[] = []) => ({
  sessionID, agent: "build", system: [{ type: "text", text: "base prompt" }], messages: [], options: {},
  tools: Object.fromEntries(["bash", "edit", ...extraTools].map(name => [name, { description: name, input: {} }])),
})
const planning = ["writhelm_knowledge_read", "writhelm_propose_document", "writhelm_request_review",
  "writhelm_open_approval", "writhelm_schema"]
const workSurface = ["writhelm_work_command", "writhelm_work_contract", "writhelm_work_read",
  "writhelm_prepare_worker", "writhelm_start_worker", "writhelm_status"]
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
const settledReply = () => JSON.stringify({ formatVersion: 1, kind: "settled",
  identity: { requestKey: id(40), projectId: null, principalId: id(41), operation: "submit_review" },
  outcome: { kind: "success" } })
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
  try {
    assert.deepEqual([...double.tools.keys()].sort(), [...workSurface, ...planning].sort(),
      "the satellite surface is the work/worker surface plus the whole request lane")
    // Unregistered chats keep ordinary tools only; the new lane is cut exactly like the rest.
    const unknown = event("ses_ordinary_planning", [...planning, "writhelm_work_read"])
    for (const hook of double.contextHooks) await hook(unknown)
    assert.deepEqual(Object.keys(unknown.tools).sort(), ["bash", "edit"])
    assert.equal(unknown.system.length, 1)
    // A live session diverging from its registration is cut the same way.
    double.sessions.set(fixture.sessionId, { location: { directory: "/somewhere/else/entirely" }, parentID: undefined, fork: false, revert: false })
    const diverged = event(fixture.sessionId, planning)
    for (const hook of double.contextHooks) await hook(diverged)
    assert.deepEqual(Object.keys(diverged.tools).sort(), ["bash", "edit"])
    // The registered chat keeps the full planner surface and the planner instructions.
    double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
    const registered = event(fixture.sessionId, [...planning, "read", "write", "shell"])
    for (const hook of double.contextHooks) await hook(registered)
    assert.deepEqual(Object.keys(registered.tools).sort(), [...planning, "read"].sort())
    assert.ok(registered.system.at(-1)!.text.startsWith(primaryInstructions))
    assert.ok(registered.system.at(-1)!.text.endsWith("Canonical projectId: " + fixture.projectId))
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
    call.url === "/api/v1/commands" ? { status: 200, body: settledReply() } : { status: 200, body: errorReply("NOT_FOUND") })
  try {
    const fixture = await prepare("planning-propose", origin)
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
    if (call.url === "/api/v1/commands") return { status: 200, body: settledReply() }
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
    const fixture = await prepare("planning-review", origin)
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
    // The live finding this regression pins: instructions promising tools the surface lacks.
    const named = [...new Set([...primaryInstructions.matchAll(/writhelm_[a-z_]+/g)].map(match => match[0]))]
    assert.ok(named.length >= 15, "the instructions name a substantial tool family")
    const missing = named.filter(name => !double.tools.has(name) && !Object.hasOwn(satelliteInstructionExclusions, name))
    assert.deepEqual(missing, [], "every named tool is on the satellite surface or explicitly excluded with a reason")
    // The request lane this task delivers is registered, not excluded.
    for (const name of planning) assert.ok(double.tools.has(name), name + " is registered on the satellite surface")
    // The exclusion list stays honest: nothing on it may silently become registered.
    const stale = Object.keys(satelliteInstructionExclusions).filter(name => double.tools.has(name))
    assert.deepEqual(stale, [], "no excluded tool is registered on the satellite surface")
  } finally { await runtime.dispose() }
})

test("without the trusted bootstrap the planning lane is honestly absent and the serve keeps its surface", async () => {
  const fixture = await prepare("planning-degraded", "http://127.0.0.1:18689", false)
  const double = await harness("planning-serve-degraded")
  double.sessions.set(fixture.sessionId, { location: { directory: fixture.directory }, parentID: undefined, fork: false, revert: false })
  const runtime = await registerRegisteredSessionsRuntime(double.ctx, fixture.root)
  try {
    assert.deepEqual([...double.tools.keys()].sort(), [...workSurface].sort(),
      "the prior satellite surface is unchanged when the schema source is unavailable")
    const registered = event(fixture.sessionId, [...workSurface, "read"])
    for (const hook of double.contextHooks) await hook(registered)
    assert.ok(registered.system.at(-1)!.text.startsWith(primaryInstructions))
    assert.deepEqual(Object.keys(registered.tools).sort(), [...workSurface, "read"].sort())
  } finally { await runtime.dispose() }
})
