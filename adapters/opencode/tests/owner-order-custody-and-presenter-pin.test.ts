// SPDX-License-Identifier: AGPL-3.0-only
// Contract pins for docs/contracts/task-contract.md TASK-02 (routine planner authority with the
// explicit pre-launch owner order checkpoint, retained on REAL Linux custody: proposal is not
// selection, only explicit owner edges order work, no fictitious dependencies) and
// docs/contracts/service-interface.md API-06 (complete exact reads and human review: one read,
// complete bundle, closed choices, exact anchored comments through resolve_approval, dismiss
// leaves pending, changed request/packet isolates the local draft). Real Linux protected files
// and custody; the service HTTP endpoint is a loopback stub, no model is called.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { Schema } from "effect"
import type { Caller } from "@opencode/plugin/gui"
import { Inputs, Fault, type Session } from "../src/contracts.js"
import { serviceResult, httpRaw, loopback } from "../src/wire.js"
import { workRead } from "../src/work-read.js"
import { Controller } from "../src/controller.js"
import { openProtected } from "../src/protected.js"
import { credential } from "../src/helper.js"
import { NativeOwnerOrder, OwnerOrderHold } from "../src/native-owner-order.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { ReviewDraftStore, type DraftScope } from "../src/review-drafts.js"
import { contextJSON } from "../src/native-context-codec.js"

const id = (n: number) => `00000000-0000-0000-0000-${n.toString(16).padStart(12,"0")}`
const held = (code: string) => (e: unknown) => e instanceof OwnerOrderHold && e.code === code

const orderScopeBase = { storeId: id(50), projectId: id(1), controllerId: id(2), sessionID: "ses_pin_order" }
const planRef = contextJSON({ family: "dispatch-plans", key: { projectId: id(1), id: id(3) }, digest: "a".repeat(64) })
const taskRef = (n: number, revision = 0) => contextJSON({ family: "task-revisions",
  key: { projectId: id(1), taskId: id(n), revision }, digest: "b".repeat(64) })
const selection = (proposalId = id(9)) => ({ proposalId, planRefJSON: planRef,
  tasks: [{ taskJSON: taskRef(4), after: [] }, { taskJSON: taskRef(5), after: [id(4)] }] })

async function orderFixture() {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base, "explicit protected Linux test root required")
  const root = await fs.mkdtemp(path.join(base, "owner-order-pin-"))
  const work = path.join(root, "work"); await fs.mkdir(work, { mode: 0o700 })
  const custodyRoot = path.join(root, "order")
  const custody = new LinuxNativeCustody(custodyRoot, [work]); await custody.initialize()
  const reopen = async () => { const c = new LinuxNativeCustody(custodyRoot, [work]); await c.initialize(); return c }
  return { root, custody, reopen, scope: { ...orderScopeBase },
    cleanup: () => fs.rm(root, { recursive: true, force: true }) }
}

test("TASK-02 pin: routine planning proposes the graph, but only explicit owner selection on real custody admits launch order", async t => {
  if (process.platform !== "linux") return t.skip("Linux custody adapter")
  const f = await orderFixture()
  try {
    const order = new NativeOwnerOrder(f.custody, f.scope)
    const proposal = await order.propose(selection())
    assert.match(proposal.proposalDigest, /^[a-f0-9]{64}$/)
    // The proposal itself is not launch authorization; routine delegation cannot bypass the checkpoint.
    await assert.rejects(order.current(), held("OWNER_ORDER_REQUIRED"))
    await assert.rejects(order.admit(planRef, taskRef(4), async () => "started"), held("OWNER_ORDER_REQUIRED"))
    const pending = await order.pending()
    assert.equal(pending!.selection.proposalId, proposal.proposalId)
    assert.equal(pending!.selected, false)
    assert.equal(pending!.expectedDecision, null)
    // A changed proposal digest refuses; only the exact owner click with the CAS witness selects.
    await assert.rejects(order.select(proposal.proposalId, "c".repeat(64), null), held("OWNER_ORDER_PROPOSAL_CHANGED"))
    const decision = await order.select(proposal.proposalId, proposal.proposalDigest, null)
    assert.match(decision.decisionDigest, /^[a-f0-9]{64}$/)
    assert.deepEqual(await order.select(proposal.proposalId, proposal.proposalDigest, null), decision, "repeat select is idempotent")
    const after = await order.pending()
    assert.equal(after!.selected, true)
    assert.equal(after!.expectedDecision, decision.decisionDigest)
    assert.equal((await f.custody.scan("owner-order-decision")).length, 1, "the decision is retained, not a UI state")
    // Restart on the same real custody retains the selected scope/order for this chat.
    const restored = new NativeOwnerOrder(await f.reopen(), f.scope)
    assert.equal((await restored.current()).decisionDigest, decision.decisionDigest)
    // Another chat's planner scope has no launch order of its own.
    await assert.rejects(new NativeOwnerOrder(f.custody, { ...f.scope, sessionID: "ses_pin_other_chat" }).current(),
      held("OWNER_ORDER_REQUIRED"))
  } finally { await f.cleanup() }
})

test("TASK-02 pin: retained order uses only explicit owner edges — list order never becomes a fictitious dependency and invalid graphs leave no custody rows", async t => {
  if (process.platform !== "linux") return t.skip("Linux custody adapter")
  const f = await orderFixture()
  try {
    const order = new NativeOwnerOrder(f.custody, f.scope)
    const proposal = await order.propose(selection())
    const decision = await order.select(proposal.proposalId, proposal.proposalDigest, null)
    // Explicit edge: the successor waits for a fresh authoritative observation of its predecessor.
    await assert.rejects(order.admit(planRef, taskRef(5), async () => "not-started"), held("OWNER_ORDER_PREDECESSOR_PENDING"))
    await assert.rejects(order.admit(planRef, taskRef(5), async () => "unknown"), held("OWNER_ORDER_PREDECESSOR_UNKNOWN"))
    const observed: string[] = []
    assert.equal(await order.admit(planRef, taskRef(5), async prior => { observed.push(prior); return "started" }),
      decision.decisionDigest)
    assert.deepEqual(observed, [taskRef(4)], "the edge observes exactly the selected predecessor bytes")
    await assert.rejects(order.admit(planRef, taskRef(6), async () => "started"), held("OWNER_ORDER_TASK_NOT_SELECTED"))
    await assert.rejects(order.admit(planRef.replace("a".repeat(64), "c".repeat(64)), undefined, async () => "started"),
      held("OWNER_ORDER_PLAN_CHANGED"))
    // No implicit edges: a parallel owner selection admits in any list order without observing anything.
    const parallel = await order.propose({ ...selection(id(10)), tasks: [{ taskJSON: taskRef(4), after: [] }, { taskJSON: taskRef(5), after: [] }] })
    const previous = await order.current()
    const reselected = await order.select(parallel.proposalId, parallel.proposalDigest, previous.decisionDigest)
    assert.equal(await order.admit(planRef, taskRef(5), async () => { throw Error("ordinary list order is not a dependency") }),
      reselected.decisionDigest)
  } finally { await f.cleanup() }
  // Invalid graphs (self edges, cycles, duplicates, unknown/foreign predecessors) refuse BEFORE retention.
  for (const tasks of [
    [{ taskJSON: taskRef(4), after: [id(4)] }],
    [{ taskJSON: taskRef(4), after: [id(5)] }, { taskJSON: taskRef(5), after: [id(4)] }],
    [{ taskJSON: taskRef(4), after: [] }, { taskJSON: taskRef(4), after: [] }],
    [{ taskJSON: taskRef(4), after: [id(99)] }],
    [{ taskJSON: taskRef(4).replace(id(1), id(99)), after: [] }]
  ]) {
    const broken = await orderFixture()
    await assert.rejects(new NativeOwnerOrder(broken.custody, broken.scope).propose({ ...selection(), tasks }))
    assert.equal((await broken.custody.scan("owner-order-proposal")).length, 0, "zero custody rows for a refused graph")
    assert.equal((await broken.custody.scan("owner-order-pending")).length, 0)
    await broken.cleanup()
  }
})

const rawBundle = await fs.readFile(new URL("../../tests/fixtures/bundle.json", import.meta.url), "utf8")
const bundleData = serviceResult(rawBundle).data
const requestId = bundleData.request.key
const requestDigest = bundleData.request.payload.requestDigest
const packetDigest = bundleData.request.payload.packetDigest
const bundleItemId = bundleData.request.payload.packet.items[0].id

/** Real Linux protected profile files with a synthetic credential; loopback service stub. */
async function presenterFixture() {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base, "explicit protected Linux test root required")
  const temp = await fs.mkdtemp(path.join(base, "presenter-pin-"))
  const projectDirectory = path.join(temp, "project"); await fs.mkdir(projectDirectory, { mode: 0o700 })
  const session: Session = { key: "sidecar\nsynthetic", id: "synthetic", server: "sidecar",
    directory: projectDirectory, projectRoot: projectDirectory }
  const caller: Caller = { window: 1, signal: new AbortController().signal }
  const host = { async verify(s: Session, window: number) {
    if (window < 1 || s.key !== session.key || s.directory !== session.directory) throw new Fault("STALE_VIEW") } }
  const protectedRoot = path.join(temp, "private-" + randomUUID()) // created by openProtected itself
  const files = await openProtected(protectedRoot, [projectDirectory], true)
  const owner = credential(id(1), id(2), id(3)), agent = credential(id(1), id(2), id(5))
  const profile = { formatVersion: 1, origin: "http://127.0.0.1:45678", storeId: id(1), projectId: id(2), principalId: id(3),
    active: { credentialId: owner.credentialId, token: owner.token },
    agent: { principalId: id(5), credentialId: agent.credentialId, token: agent.token }, pending: null }
  await files.write(profile)
  const settled = (body: string) => { const command = JSON.parse(body)
    return { formatVersion: 1, kind: "settled", identity: { principalId: profile.principalId, projectId: profile.projectId,
      operation: command.operation, requestKey: command.requestKey }, fingerprint: "a".repeat(64),
      validatedAt: { algorithm: "sha1", hex: "b".repeat(40) }, authenticatedByCredentialId: profile.active.credentialId,
      outcome: { kind: "success", operation: command.operation, result: command.payload.requestId, domainReplayed: false },
      commandReplayed: true, publication: null } }
  const response = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } })
  return { temp, session, caller, host, files, profile, settled, response,
    open: { session, requestId, requestDigest, packetDigest },
    cleanup: () => fs.rm(temp, { recursive: true, force: true }) }
}

test("API-06 pin: one exact read composes the complete review bundle; partial or non-actionable material never reaches approval", async t => {
  if (process.platform !== "linux") return t.skip("Linux protected files adapter")
  const f = await presenterFixture()
  const parsed = JSON.parse(rawBundle)
  const variants = [rawBundle,
    JSON.stringify({ ...parsed, data: { ...parsed.data, materials: [] } }),
    JSON.stringify({ ...parsed, data: { ...parsed.data, actionable: false } }),
    rawBundle]
  const reads: string[] = []; let commands = 0
  const c = new Controller(f.host, async (url, init) => {
    if (String(url).endsWith("/reads")) { reads.push(String(init!.body)); return new Response(variants[reads.length - 1]) }
    commands++
    return f.response(f.settled(String(init!.body)))
  })
  await c.attach(f.files)
  try {
    const view = await c.dispatch("open", f.open, f.caller)
    assert.equal(view.ok, true)
    assert.equal(view.bundleJSON, rawBundle, "exact UTF-8 service bytes reach the view, unnormalized")
    assert.equal(reads.length, 1, "one read resolves the whole bundle from one H")
    assert.equal(JSON.parse(reads[0]!).operation, "read_review_bundle")
    // A bundle that cannot resolve its declared material refuses completely: no partial approval path.
    const partial = await c.dispatch("open", f.open, f.caller)
    assert.equal(partial.ok, false); assert.equal(partial.code, "INCOMPLETE")
    // Non-actionable material is marked so in the view and can never be approved.
    const heldView = await c.dispatch("open", f.open, f.caller)
    assert.equal(heldView.ok, true)
    const refused = await c.dispatch("answer", { session: f.session, handle: heldView.handle, choice: "approve", comments: [] }, f.caller)
    assert.equal(refused.code, "INCOMPLETE")
    assert.equal(commands, 0, "no command left the boundary for refused material")
    // Positive control: the complete actionable bundle approves through resolve_approval.
    const fresh = await c.dispatch("open", f.open, f.caller)
    const approved = await c.dispatch("answer", { session: f.session, handle: fresh.handle, choice: "approve", comments: [] }, f.caller)
    assert.equal(approved.ok, true)
    assert.equal(commands, 1)
    assert.equal(reads.length, 4, "every open is one single exact read")
  } finally { await c.close(); await f.cleanup() }
})

test("API-06 pin: changes-required carries nonblank comments under exact item IDs through resolve_approval; dismiss leaves pending", async t => {
  if (process.platform !== "linux") return t.skip("Linux protected files adapter")
  const f = await presenterFixture()
  const sent: string[] = []
  const c = new Controller(f.host, async (url, init) => {
    if (String(url).endsWith("/reads")) return new Response(rawBundle)
    sent.push(String(init!.body))
    return f.response(f.settled(String(init!.body)))
  })
  await c.attach(f.files)
  try {
    const view = await c.dispatch("open", f.open, f.caller)
    assert.equal(view.ok, true)
    // Closed choices; no default assent: malformed submissions never reach the service.
    assert.throws(() => Schema.decodeUnknownSync(Inputs.answer)({ session: f.session, handle: view.handle, choice: "other", comments: [] }))
    const submit = (choice: "approve" | "reject" | "changes-required", comments: { itemId: string; text: string }[]) =>
      c.dispatch("answer", { session: f.session, handle: view.handle, choice, comments }, f.caller)
    for (const refused of [
      await submit("changes-required", []),
      await submit("changes-required", [{ itemId: randomUUID(), text: "unknown anchor" }]),
      await submit("changes-required", [{ itemId: bundleItemId, text: "   " }]),
      await submit("approve", [{ itemId: bundleItemId, text: "comment on approve" }])
    ]) assert.equal(refused.code, "INVALID_INPUT")
    assert.equal(sent.length, 0, "nothing is submitted for malformed answers")
    // Cancel/dismiss removes the local view and leaves the request pending: no command, no assent.
    const dismissed = await c.dispatch("dismiss", { session: f.session, handle: view.handle }, f.caller)
    assert.equal(dismissed.ok, true)
    assert.equal((await c.dispatch("answer", { session: f.session, handle: view.handle, choice: "approve", comments: [] }, f.caller)).code, "STALE_VIEW")
    assert.equal(sent.length, 0)
    // Positive control: an exact anchored changes-required answer submits the original digests.
    const reopened = await c.dispatch("open", f.open, f.caller)
    const text = "Точное замечание по пункту.\r\nБез изменения смысла."
    const answered = await c.dispatch("answer", { session: f.session, handle: reopened.handle, choice: "changes-required",
      comments: [{ itemId: bundleItemId, text }] }, f.caller)
    assert.equal(answered.ok, true)
    assert.equal(sent.length, 1)
    const command = JSON.parse(sent[0]!)
    assert.equal(command.operation, "resolve_approval")
    assert.deepEqual(command.payload, { requestId, requestDigest, packetDigest,
      answer: { kind: "changes-required", comments: [{ itemId: bundleItemId, text }] } })
    assert.ok(!JSON.stringify(answered).includes(f.profile.active.token))
  } finally { await c.close(); await f.cleanup() }
})

test("API-06 pin: a changed request or packet isolates the locally prepared draft answer on real custody", async t => {
  if (process.platform !== "linux") return t.skip("Linux custody adapter")
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base, "explicit protected Linux test root required")
  const root = await fs.mkdtemp(path.join(base, "draft-pin-"))
  try {
    const work = path.join(root, "work"); await fs.mkdir(work, { mode: 0o700 })
    const custody = new LinuxNativeCustody(path.join(root, "custody"), [work]); await custody.initialize()
    const otherItem = randomUUID()
    const items = new Set<string>([bundleItemId, otherItem])
    const scope: DraftScope = { storeId: id(1), projectId: id(2), controllerId: id(3), sessionID: "ses_pin_draft",
      requestId, requestDigest, packetDigest }
    const content = { comments: [{ itemId: bundleItemId, text: "Уточнить пункт.\r\nБез изменения смысла." }], reason: "" }
    const store = new ReviewDraftStore(custody)
    const saved = await store.save(scope, "", content, items)
    // Reopen (restart) restores the exact draft for the unchanged request/packet.
    const reopened = new LinuxNativeCustody(path.join(root, "custody"), [work]); await reopened.initialize()
    assert.deepEqual(await new ReviewDraftStore(reopened).load(scope, items), { digest: saved.digest, ...content })
    // A changed request or packet invalidates the locally prepared answer: no leakage across scopes.
    const changedScopes: DraftScope[] = [
      { ...scope, requestDigest: scope.requestDigest + "00" },
      { ...scope, packetDigest: scope.packetDigest + "00" }]
    for (const changed of changedScopes)
      assert.deepEqual(await store.load(changed, items), { digest: "", comments: [], reason: "" },
        changed.requestDigest === scope.requestDigest ? "changed packet isolates the draft" : "changed request isolates the draft")
    // A changed point-set never remaps the old draft onto new item IDs.
    await assert.rejects(store.load(scope, new Set([otherItem])))
    assert.deepEqual(await store.load(scope, items), { digest: saved.digest, ...content }, "the refused load kept the original")
    // A stale optimistic digest refuses to overwrite the retained draft.
    await assert.rejects(store.save(scope, "0".repeat(64), { comments: [], reason: "concurrent edit" }, items), /STALE_VIEW/)
    assert.equal((await reopened.scan("review-draft")).length, 1)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("AU-10 pin: client HTTP surfaces pin loopback destination, forbid redirect following and omit ambient cookies", async () => {
  const badOrigins = [
    "http://evil.example.com:8080", "https://127.0.0.1:8080", "http://localhost:8080",
    "http://127.0.0.1", "http://user:pw@127.0.0.1:8080", "http://127.0.0.1:8080/path",
    "http://127.0.0.1:8080?x=1", "http://127.0.0.1:8080#frag", "http://127.0.0.1:8080/",
  ]
  for (const bad of badOrigins) {
    assert.throws(() => loopback(bad), (e: unknown) => e instanceof Fault && e.code === "INVALID_INPUT")
  }
  const origin = "http://127.0.0.1:49152"
  const token = "wh1." + id(40) + "." + id(41) + "." + "a".repeat(43)

  // httpRaw (wire.ts): refuses every non-exact loopback origin before fetcher is called.
  let badFetches = 0
  const neverFetch = (async () => { badFetches++; return new Response("{}") }) as unknown as typeof fetch
  for (const bad of badOrigins) {
    await assert.rejects(httpRaw(bad, token, "reads", "{}", neverFetch),
      (e: unknown) => e instanceof Fault && e.code === "INVALID_INPUT")
  }
  assert.equal(badFetches, 0, "non-loopback destination never reaches fetch")

  // httpRaw positive: exact loopback URL, POST, redirect:"error" (Authorization never forwarded on redirect), credentials:"omit".
  const rawCalls: Array<{ url: string, init: RequestInit }> = []
  const okRawFetcher = (async (url: unknown, init: RequestInit = {}) => {
    rawCalls.push({ url: String(url), init })
    return new Response('{"formatVersion":1,"kind":"read","operation":"list_projects","data":[]}', { status: 200 })
  }) as unknown as typeof fetch
  const rawOk = await httpRaw(origin, token, "reads", '{"formatVersion":1}', okRawFetcher)
  assert.equal(rawOk.status, 200)
  assert.equal(rawCalls.length, 1)
  assert.equal(rawCalls[0]!.url, origin + "/api/v1/reads")
  assert.equal(rawCalls[0]!.init.method, "POST")
  assert.equal(rawCalls[0]!.init.redirect, "error")
  assert.equal(rawCalls[0]!.init.credentials, "omit")
  assert.equal((rawCalls[0]!.init.headers as Record<string, string>).Authorization, "Bearer " + token)

  // workRead (work-read.ts): refuses non-loopback before fetcher, and on loopback also pins redirect:"error" and credentials:"omit".
  for (const bad of ["http://evil.example.com:49152", "https://127.0.0.1:49152", "http://127.0.0.1:49152/"]) {
    await assert.rejects(workRead(bad, token, id(1), "list_documents", { cursor: null, pageSize: 8 }, neverFetch, new AbortController().signal),
      (e: unknown) => e instanceof Fault && e.code === "INTEGRITY")
  }
  assert.equal(badFetches, 0, "workRead non-loopback destination never reaches fetch")

  const workBody = JSON.stringify({ formatVersion: 2, kind: "read", operation: "list_documents",
    basis: { algorithm: "sha1", hex: "a".repeat(40) }, data: [] })
  const workCalls: Array<{ url: string, init: RequestInit }> = []
  const okWorkFetcher = (async (url: unknown, init: RequestInit = {}) => {
    workCalls.push({ url: String(url), init })
    return new Response(workBody, { status: 200 })
  }) as unknown as typeof fetch
  const workOk = await workRead(origin, token, id(1), "list_documents", { cursor: null, pageSize: 8 }, okWorkFetcher, new AbortController().signal)
  assert.equal(workCalls.length, 1)
  assert.equal(workCalls[0]!.url, origin + "/api/v1/reads")
  assert.equal(workCalls[0]!.init.method, "POST")
  assert.equal(workCalls[0]!.init.redirect, "error")
  assert.equal(workCalls[0]!.init.credentials, "omit")
  assert.equal(workOk.value.operation, "list_documents")
})
