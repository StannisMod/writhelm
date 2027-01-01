// SPDX-License-Identifier: AGPL-3.0-only
// T3 contract pins for K-DISPATCH clauses DP-04, DP-07, DP-08, DP-10.
// Real production modules under test: permission translation, assignment-context delivery,
// runtime client/credential registry, candidate review lifecycle + automatic review, role
// continuation, order-open delivery, service/work panels, passive worker preparation.
// Service/SDK/IPC ports are explicit bounded doubles, never the tested logic.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { createRoot } from "solid-js"
import { parseHTML } from "linkedom"
import type { OpenCodeClient } from "@opencode/client"
import { receiverCreatePermissions } from "../src/native-initial.js"
import { deliverNativeAssignmentContext } from "../src/native-assignment-context.js"
import { NativeRuntimeClient, NativeRuntimeReadHold } from "../src/native-runtime-client.js"
import { NativeCredentialRegistry } from "../src/native-credentials.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { LinuxWorkRequestCustody } from "../src/connected-tools.js"
import { NativeCandidateReviewLifecycle } from "../src/native-candidate-review.js"
import { NativeAutomaticCandidateReview } from "../src/native-automatic-review.js"
import { NativeRoleContinuation, type RoleProgress } from "../src/native-role-continuation.js"
import { OrderOpenDelivery } from "../src/order-open-delivery.js"
import { NativePassiveWorkers } from "../src/native-passive-worker.js"
import { LinuxGitWitness } from "../src/linux-git-witness.js"
import { servicePanel } from "../src/service-panel.js"
import { workPanel } from "../src/work-panel.js"
import { reply, type Session } from "../src/contracts.js"
import { contextJSON } from "../src/native-context-codec.js"
import {nativeTestRoot} from "./native-test-root.js"

const run = promisify(execFile)
const base =nativeTestRoot()
assert.ok(base, "WRITHELM_NATIVE_TEST_ROOT must be provided for the dispatch-authority contract pins")
const uuid = (n: number): `${string}-${string}-${string}-${string}-${string}` =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`
const unavailable = /native runtime unavailable/
const turn = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)) }

async function freshArea(prefix: string) {
  const root = await fs.mkdtemp(path.join(base, prefix))
  return { root, clean: async () => { await fs.rm(root, { recursive: true, force: true }) } }
}

const gitEnv = { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Pin fixture", GIT_AUTHOR_EMAIL: "pin@example.invalid",
  GIT_COMMITTER_NAME: "Pin fixture", GIT_COMMITTER_EMAIL: "pin@example.invalid" }
const git = async (root: string, ...args: string[]) =>
  (await run("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", "-C", root, ...args], { env: gitEnv })).stdout.trim()

/** Real custody + real loopback service + real runtime client; only the service policy is a MOCK. */
async function nativeServiceFixture() {
  const a = await freshArea("pin-dispatch-service-")
  const work = path.join(a.root, "work")
  await fs.mkdir(work)
  const custodyRoot = path.join(a.root, "private")
  const custody = new LinuxNativeCustody(custodyRoot, [work])
  await custody.initialize()
  const requests = new LinuxWorkRequestCustody(path.join(a.root, "requests"), [work])
  const storeId = uuid(120), projectId = uuid(121), controllerId = uuid(122), hostId = uuid(123)
  const principal = uuid(124), controllerCredential = uuid(125), workerCredential = uuid(126)
  const assignmentId = uuid(127), delegationId = uuid(128)
  const bindingJSON = JSON.stringify({ family: "assignment-bindings",
    key: { projectId, assignmentId, generation: "0" }, digest: "b".repeat(64) })
  const subject = { assignmentId, executionGeneration: "0", bindingJSON }
  const knobs = { mode: "ok" as "ok" | "deny" | "refuse", statusSession: "ses_pin_worker",
    identityPrincipal: principal, identityGeneration: "0", sdkDirectory: work }
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const part of request) chunks.push(Buffer.from(part))
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    const credentialId = request.headers.authorization!.split(".")[2]!
    if (knobs.mode === "refuse") { response.writeHead(503); response.end("private-response-sentinel"); return }
    if (knobs.mode === "deny") { response.writeHead(403); response.end("{}"); return }
    response.setHeader("Content-Type", "application/json")
    if (input.operation === "identity" || input.operation === "source-identity") {
      const controller = credentialId === controllerCredential
      response.end(JSON.stringify({ formatVersion: 1, storeId, projectId, controllerId, nativeHostId: hostId,
        principalId: knobs.identityPrincipal, credentialId, scope: controller ? "controller" : "assignment",
        delegationId: controller ? null : delegationId, assignmentId: controller ? null : assignmentId,
        executionGeneration: controller ? null : knobs.identityGeneration }))
      return
    }
    if (input.operation === "status") {
      response.end(JSON.stringify({ formatVersion: 1, basis: {}, active: false, quiescent: false,
        freshEnvelope: false, freshPause: false, prepare: false, dispatch: false, pause: false, delivery: false,
        bindingJSON: subject.bindingJSON, nativeHostId: hostId, nativeSessionId: knobs.statusSession,
        intentId: null, intentOperation: null, attemptId: null, envelopeDigest: null }))
      return
    }
    response.writeHead(400); response.end("{}")
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address(); assert.ok(address && typeof address !== "string")
  const origin = `http://127.0.0.1:${address.port}`
  const service = new NativeRuntimeClient(origin, Buffer.alloc(32, 7).toString("base64url"),
    storeId, projectId, controllerId, hostId)
  const ctx = { app: { version: "2.2.5" }, session: { get: async ({ sessionID }: { sessionID: string }) =>
    ({ id: sessionID, location: { directory: knobs.sdkDirectory } }) } }
  const makeRegistry = (epoch: string) =>
    new NativeCredentialRegistry(ctx as never, custody, service, origin, requests, epoch)
  let closed = false
  return { knobs, custody, custodyRoot, work, areaRoot: a.root, ctx, service, origin, requests, storeId, projectId, hostId, principal,
    controllerCredential, workerCredential, subject, registry: makeRegistry("a".repeat(64)), makeRegistry,
    reset() { knobs.mode = "ok"; knobs.statusSession = "ses_pin_worker"; knobs.identityPrincipal = principal;
      knobs.identityGeneration = "0"; knobs.sdkDirectory = work },
    async close() { if (closed) return; closed = true
      ;(server as { closeAllConnections?: () => void }).closeAllConnections?.()
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) },
    async clean() { await a.clean() } }
}

const actualFor = (sessionID: string, signal: AbortSignal) =>
  ({ sessionID, messageID: "msg_pin", id: "call_pin", signal }) as never

test("DP-04: receiver create permissions are deny-first, canonical-tool-only and reviewer-write-free", () => {
  const payload = { platform: "linux", permissions: [
    { tool: "read", scope: "workspace", action: "allow" },
    { tool: "edit", scope: "workspace", action: "allow" },
    { tool: "shell", scope: "workspace", action: "allow" }] }
  const executor = receiverCreatePermissions(payload, "executor-v1")
  assert.deepEqual(executor[0], { action: "*", resource: "*", effect: "deny" }, "the deny-all baseline stays first")
  for (const rule of executor) assert.equal(rule.resource, "*")
  assert.ok(executor.some(rule => rule.action === "edit" && rule.effect === "allow"))
  assert.ok(executor.some(rule => rule.action === "shell" && rule.effect === "allow"))
  for (const action of ["external_directory", "subagent"])
    assert.ok(executor.filter(rule => rule.action === action).every(rule => rule.effect === "deny"),
      `${action} is never granted to a receiver`)
  for (const action of ["writhelm_work_contract", "writhelm_work_read", "writhelm_work_command", "writhelm_schema"])
    assert.ok(executor.some(rule => rule.action === action && rule.effect === "allow" && rule.resource === "*"),
      "canonical work tools are present from creation; no post-start widening is ever needed")
  const vocabulary = new Set(["*", "read", "glob", "grep", "shell", "edit", "execute", "question", "subagent",
    "external_directory", "writhelm_work_contract", "writhelm_work_read", "writhelm_work_command", "writhelm_schema"])
  for (const rule of executor) assert.ok(vocabulary.has(rule.action), `no owner/store action is minted: ${rule.action}`)
  const reviewer = receiverCreatePermissions(payload, "reviewer-v1")
  for (const action of ["edit", "shell", "execute"]) {
    const rules = reviewer.filter(rule => rule.action === action)
    assert.ok(rules.length > 0)
    assert.equal(rules[rules.length - 1]!.effect, "deny",
      `a reviewer's ${action} authority ends denied even when the profile allows it`)
  }
  assert.throws(() => receiverCreatePermissions({ platform: "linux", permissions: [
    { tool: "sudo", scope: "workspace", action: "allow" }] }, "executor-v1"),
    /qualified native permission translation is unavailable/, "an unknown tool refuses instead of degrading")
  assert.throws(() => receiverCreatePermissions({ platform: "linux", permissions: [
    { tool: "read", scope: "system", action: "allow" }] }, "executor-v1"), /qualified native permission translation/)
  assert.throws(() => receiverCreatePermissions({ platform: "linux", permissions: [
    { tool: "read", scope: "workspace", action: "grant" }] }, "executor-v1"), /qualified native permission translation/)
  assert.throws(() => receiverCreatePermissions({ platform: "win32", permissions: payload.permissions }, "executor-v1"),
    unavailable, "a non-Linux profile is refused, not silently translated")
})

test("DP-04: assigned context delivery installs only writhelm packet entries and never an owner secret", async () => {
  const assignmentId = uuid(130), marker = "OWNER_TOKEN_SECRET_MARKER_4242"
  const binding = { scope: "assignment" as const, assignmentId, executionGeneration: "0",
    bindingJSON: "exact binding", hostId: "host", credentialId: uuid(131), principalId: uuid(132),
    workRoot: "/synthetic-pin-work", epoch: "a".repeat(64), sessionID: "ses_pin_worker", delegationId: uuid(133) }
  const packet = contextJSON([
    { key: "writhelm-task", value: "exact mandatory task" },
    { key: "writhelm-record-binding", value: "exact binding record" }])
  const frame = { assignmentId, executionGeneration: "0", bindingJSON: binding.bindingJSON,
    profileRecordJSON: `{"ownerSecret":"${marker}"}`, packet }
  const puts: Array<{ sessionID: string; key: string; value: string }> = []
  const installed: Array<{ key: string; value: string }> = []
  const native = { instructions: { entry: { list: async () => [...installed],
    put: async (input: { sessionID: string; key: string; value: string }) => {
      installed.push({ key: input.key, value: input.value }); puts.push(input) } } } }
  const registry = { inspect: async () => binding, assignmentContext: async () => frame }
  const signal = new AbortController().signal
  const delivered = await deliverNativeAssignmentContext(native as never, registry as never,
    "ses_pin_worker", signal)
  assert.equal(delivered.executionGranted, false, "packet delivery grants no execution")
  assert.equal(delivered.entries, 2)
  assert.deepEqual(puts.map(put => put.key), ["writhelm-task", "writhelm-record-binding"])
  assert.equal(JSON.stringify(puts).includes(marker), false,
    "owner secret material never reaches the receiver's native instructions")
  assert.equal(JSON.stringify(delivered).includes(marker), false)
  puts.length = 0
  await deliverNativeAssignmentContext(native as never, registry as never, "ses_pin_worker", signal)
  assert.equal(puts.length, 0, "identical entries are not rewritten")
  installed.length = 0; installed.push({ key: "writhelm-task", value: "different bytes" })
  await assert.rejects(() => deliverNativeAssignmentContext(native as never, registry as never,
    "ses_pin_worker", signal), unavailable, "an incompatible installed entry refuses instead of being replaced")
  assert.equal(puts.length, 0)
  installed.length = 0
  const foreign = { ...frame, packet: contextJSON([{ key: "owner-token-secret", value: marker }]) }
  await assert.rejects(() => deliverNativeAssignmentContext(native as never,
    { inspect: async () => binding, assignmentContext: async () => foreign } as never,
    "ses_pin_worker", signal), unavailable, "a packet entry outside the writhelm namespace is refused")
  assert.equal(puts.length, 0, "no partial installation happened")
})

test("DP-04/DP-10: the assignment-context transport refuses process-attestation and owner-secret wire fields", async () => {
  const storeId = uuid(140), projectId = uuid(141), credentialId = uuid(142),
    controllerId = uuid(143), hostId = uuid(144)
  const token = `wh1.${storeId}.${credentialId}.${Buffer.alloc(32, 9).toString("base64url")}`
  const frame = { formatVersion: 1, basis: {}, assignmentId: projectId, executionGeneration: "0",
    bindingJSON: "exact binding", profileRecordJSON: "profile", packet: "[]" }
  const clientFor = (body: unknown) => new NativeRuntimeClient("http://127.0.0.1:9",
    Buffer.alloc(32, 8).toString("base64url"), storeId, projectId, controllerId, hostId,
    (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch)
  const positive = await clientFor(frame).assignmentContext(token)
  assert.equal(positive.assignmentId, projectId)
  assert.equal(positive.executionGeneration, "0")
  assert.equal(positive.packet, "[]")
  for (const extra of [{ pid: 1234 }, { startTime: "1790000000" }, { executableDigest: "a".repeat(64) },
    { ownerTokenSecret: "wh1.secret-material" }]) {
    await assert.rejects(() => clientFor({ ...frame, ...extra }).assignmentContext(token), unavailable,
      "the wire carries scoped capabilities only; PID/boot/start-tick/attestation and owner fields are refused")
  }
})

test("DP-04: lost or refusing service contact grants no new authority-bound actions", async () => {
  const f = await nativeServiceFixture()
  try {
    await f.registry.prepare(f.principal, f.controllerCredential)
    await f.registry.bind("ses_pin_ctrl", f.controllerCredential, f.work)
    const actual = actualFor("ses_pin_ctrl", new AbortController().signal)
    const channel = await f.registry.resolve(actual)
    assert.equal(channel?.scope, "controller")
    assert.equal(JSON.stringify(channel).includes("wh1."), false, "the resolved channel exposes no bearer token")
    f.knobs.mode = "refuse"
    await assert.rejects(() => f.registry.resolve(actual), (error: unknown) =>
      error instanceof NativeRuntimeReadHold && error.status === 503
      && !String(error.message).includes("private-response-sentinel"),
      "a transient read hold is surfaced sanitized, never as an unbound session")
    assert.equal(f.registry.bound("ses_pin_ctrl"), true)
    f.knobs.mode = "deny"
    assert.equal(await f.registry.resolve(actual), undefined, "revoked authority resolves to no channel")
    const before = (await fs.readdir(f.custodyRoot)).sort()
    f.knobs.mode = "ok"
    await f.close()
    assert.equal(await f.registry.resolve(actualFor("ses_pin_ctrl", AbortSignal.timeout(900))), undefined,
      "lost service contact never fabricates a bound channel")
    assert.equal(f.registry.bound("ses_pin_ctrl"), true, "lost contact is a hold, not an unbound session")
    assert.deepEqual((await fs.readdir(f.custodyRoot)).sort(), before,
      "no new local effects were retained while contact was lost")
  } finally { await f.close(); await f.clean() }
})

test("DP-10: native binding joins credential, service identity and the exact session/workspace first", async () => {
  const f = await nativeServiceFixture()
  try {
    await f.registry.prepare(f.principal, f.workerCredential)
    await f.registry.bind("ses_pin_worker", f.workerCredential, f.work, f.subject)
    const record = JSON.parse((await f.custody.read("session", "ses_pin_worker"))!)
    assert.equal(record.scope, "assignment")
    assert.equal(record.sessionID, "ses_pin_worker")
    assert.equal(record.hostId, f.hostId)
    assert.equal(record.assignmentId, f.subject.assignmentId)
    assert.equal(record.executionGeneration, "0")
    assert.equal(record.bindingJSON, f.subject.bindingJSON)
    assert.equal(record.workRoot, f.work)
    const channel = await f.registry.resolve(actualFor("ses_pin_worker", new AbortController().signal))
    assert.equal(channel?.scope, "assignment")
    const readScope = JSON.parse(channel!.readBinding!)
    assert.equal(readScope.assignmentId, f.subject.assignmentId)
    assert.equal(readScope.executionGeneration, "0")
    assert.equal(readScope.bindingJSON, f.subject.bindingJSON)
    assert.equal(channel!.readBinding!.includes("wh1."), false)
    // Every negative pairs a matching statusSession with a fresh sessionID and a positive control on
    // the same setup before mutating exactly one factor; otherwise an unrelated statusSession mismatch
    // (statusSession="ses_pin_worker" vs sessionID="ses_pin_refused") would mask all later checks.
    for (const [tag, refusal] of [
      ["status", () => { f.knobs.statusSession = "ses_other" }],
      ["gen", () => { f.knobs.identityGeneration = "1" }],
      ["dir", () => { f.knobs.sdkDirectory = f.areaRoot }]
    ] as const) {
      f.reset()
      const sid = `ses_pin_refused_${tag}`, control = `${sid}_ok`
      f.knobs.statusSession = control
      await assert.doesNotReject(() => f.registry.bind(control, f.workerCredential, f.work, f.subject),
        `positive control for ${tag} must bind before the single-factor mutation`)
      assert.ok(await f.custody.read("session", control) !== undefined)
      f.reset(); f.knobs.statusSession = sid; refusal()
      await assert.rejects(() => f.registry.bind(sid, f.workerCredential, f.work, f.subject),
        unavailable, `a mismatched ${tag} refuses the binding`)
      assert.equal(await f.custody.read("session", sid), undefined,
        "a refused binding persists no session mapping")
    }
    const inside = path.join(f.custodyRoot, "inside")
    const sidInside = "ses_pin_refused_inside"
    f.reset(); f.knobs.statusSession = `${sidInside}_ok`
    await assert.doesNotReject(() => f.registry.bind(`${sidInside}_ok`, f.workerCredential, f.work, f.subject))
    // Create the foreign directory entry only after the positive control: custody publish refuses a
    // non-record entry in its root regardless of binding (layout guard, also part of the boundary).
    await fs.mkdir(inside)
    // SDK reports the inside directory itself so only custody requireOutside can refuse it.
    f.reset(); f.knobs.statusSession = sidInside; f.knobs.sdkDirectory = inside
    await assert.rejects(() => f.registry.bind(sidInside, f.workerCredential, inside, f.subject),
      unavailable, "a workspace inside the protected custody root is never a binding target")
    assert.equal(await f.custody.read("session", sidInside), undefined)
    await fs.rmdir(inside)
    // Non-vacuous custody.requireOutside pin: workRoot is the PARENT of a dedicated custody root
    // (not of requests2 root and adding no foreign entry into c2.root). With custody.requireOutside
    // intact, bind refuses before any session record is persisted in c2; without it, bind would succeed.
    const outerWork = path.join(f.areaRoot, "outer-work")
    await fs.mkdir(outerWork, { mode: 0o700 })
    const c2 = new LinuxNativeCustody(path.join(outerWork, "custody"), [f.work])
    await c2.initialize()
    const requests2 = new LinuxWorkRequestCustody(path.join(f.areaRoot, "requests2"), [f.work])
    const epoch2 = "d".repeat(64)
    const reg2 = new NativeCredentialRegistry(f.ctx as never, c2, f.service, f.origin, requests2, epoch2)
    await reg2.prepare(f.principal, f.workerCredential)
    f.reset(); f.knobs.statusSession = "ses_pin_reg2_ok"
    await assert.doesNotReject(() => reg2.bind("ses_pin_reg2_ok", f.workerCredential, f.work, f.subject))
    const sidOuter = "ses_pin_reg2_outer"
    f.reset(); f.knobs.statusSession = sidOuter; f.knobs.sdkDirectory = outerWork
    await assert.rejects(() => reg2.bind(sidOuter, f.workerCredential, outerWork, f.subject),
      unavailable, "a workRoot containing the protected custody root is refused by custody requireOutside")
    assert.equal(await c2.read("session", sidOuter), undefined)
    const linked = path.join(f.areaRoot, "linked-work")
    await fs.symlink(f.work, linked)
    for (const [tag, sdkDir] of [["phys", f.work], ["link", linked]] as const) {
      f.reset()
      const sid = `ses_pin_refused_${tag}`
      f.knobs.statusSession = `${sid}_ok`
      await assert.doesNotReject(() => f.registry.bind(`${sid}_ok`, f.workerCredential, f.work, f.subject))
      f.reset(); f.knobs.statusSession = sid; f.knobs.sdkDirectory = sdkDir
      await assert.rejects(() => f.registry.bind(sid, f.workerCredential, linked, f.subject),
        unavailable, "a symlinked workspace is refused whether or not the SDK reports the physical root")
      assert.equal(await f.custody.read("session", sid), undefined)
    }
    f.reset(); f.knobs.statusSession = "ses_pin_worker2"
    await f.registry.bind("ses_pin_worker2", f.workerCredential, f.work, f.subject)
    assert.equal(JSON.parse((await f.custody.read("session", "ses_pin_worker2"))!).workRoot, f.work,
      "the exact binding still succeeds after every refusal")
  } finally { await f.close(); await f.clean() }
})

test("DP-10: a host restart does not invalidate bindings; reconnection rechecks exact session and authority", async () => {
  const f = await nativeServiceFixture()
  try {
    await f.registry.prepare(f.principal, f.controllerCredential)
    await f.registry.prepare(f.principal, f.workerCredential)
    await f.registry.bind("ses_pin_ctrl", f.controllerCredential, f.work)
    await f.registry.bind("ses_pin_worker", f.workerCredential, f.work, f.subject)
    const originalController = await f.custody.read("session", "ses_pin_ctrl")
    const restarted = f.makeRegistry("b".repeat(64))
    const resumed = await restarted.inspect("ses_pin_ctrl")
    assert.equal(resumed?.scope, "controller")
    assert.equal(resumed?.epoch, "b".repeat(64), "a new host incarnation reconnects the same session")
    assert.equal(await f.custody.read("session", "ses_pin_ctrl"), originalController,
      "the historical epoch bytes are never rewritten")
    assert.equal((await f.custody.scan("controller-connection")).length, 1)
    assert.equal((await restarted.resolve(actualFor("ses_pin_worker", new AbortController().signal)))?.scope,
      "assignment", "binding identifies session/workspace/generation, not the process epoch")
    f.knobs.identityPrincipal = uuid(145)
    const refused = f.makeRegistry("c".repeat(64))
    await assert.rejects(() => refused.inspect("ses_pin_worker"), unavailable,
      "reconnection rechecks current scoped authority")
    f.reset()
    f.knobs.sdkDirectory = f.areaRoot
    await assert.rejects(() => refused.inspect("ses_pin_ctrl"), unavailable,
      "reconnection rechecks the exact session workspace")
    f.reset()
    assert.equal((await f.custody.scan("controller-connection")).length, 1,
      "rejected identities never publish a connection")
  } finally { await f.close(); await f.clean() }
})

test("DP-07: candidate review keeps produced, reviewed and accepted distinct without integration authority", async () => {
  const a = await freshArea("pin-dp07-lifecycle-"), work = path.join(a.root, "work")
  await fs.mkdir(work)
  try {
    const custody = new LinuxNativeCustody(path.join(a.root, "private"), [work]); await custody.initialize()
    const projectId = uuid(150), reviewId = uuid(151), assignmentId = uuid(152)
    let starts = 0, reportState: "pending" | "recorded" | "blocked" = "pending"
    const registry = {
      async issueCandidateReviewTicket(_session: string, ticketJSON: string) {
        return { ticketJSON, ticketDigest: createHash("sha256").update(ticketJSON).digest("hex") } },
      async candidateReviewReport() { return { reportJSON: "canonical report", integrationAllowed: false as const } },
      async candidateReviewStatus() {
        if (reportState === "pending") return { kind: "pending" as const }
        return { kind: "report" as const, integrationAllowed: false as const, reportRefJSON: "ref",
          reportJSON: JSON.stringify({ payload: reportState === "blocked"
            ? { findings: [{ blocking: true }], limits: [] } : { findings: [], limits: [] } }) } } }
    const initial = { async runController() { starts++; return { phase: "active-admission-confirmed" } } }
    const lifecycle = new NativeCandidateReviewLifecycle(registry as never, initial, custody,
      "ses_pin_controller", projectId)
    const signal = new AbortController().signal
    const candidate = { commit: { algorithm: "sha1" as const, hex: "1".repeat(40) },
      tree: { algorithm: "sha1" as const, hex: "2".repeat(40) } }
    const head = { repositoryId: projectId, ...candidate, dirtyContentDigest: null, retainedLocatorId: assignmentId }
    const profile = { planRefJSON: contextJSON({ family: "dispatch-plans",
        key: { projectId, id: assignmentId }, digest: "d".repeat(64) }),
      operationId: reviewId, candidateId: assignmentId, head, time: "1790000000 +0000",
      testPlanId: assignmentId, capacity: 1 } as const
    const selected = [{ family: "results", key: { projectId, id: reviewId }, digest: "e".repeat(64) }]
    assert.equal((await lifecycle.advance(profile, candidate, JSON.stringify(selected), signal)).phase,
      "waiting-for-review-assignment", "produced work without a review ticket is not reviewed")
    const plan = { family: "dispatch-plans", key: { projectId, id: assignmentId }, digest: "d".repeat(64) }
    const ticket = { formatVersion: 1, projectId, reviewId, contextId: reviewId,
      assignment: { assignmentId, generation: 0 },
      binding: { family: "assignment-bindings", key: { projectId, assignmentId, generation: 0 }, digest: "f".repeat(64) },
      assemblyId: reviewId, checkPlanId: assignmentId, plan, candidate: head, selected }
    await lifecycle.start(JSON.stringify(ticket), signal, contextJSON({ family: "assignments",
      key: { projectId, id: assignmentId }, generation: 0 }))
    const pending = await lifecycle.advance(profile, candidate, JSON.stringify(selected), signal)
    assert.equal(pending.phase, "review-pending")
    assert.equal(pending.integrationAllowed, false, "a worker report does not freeze or release anything")
    await assert.rejects(() => lifecycle.advance(profile, { ...candidate,
      tree: { algorithm: "sha1", hex: "9".repeat(40) } }, JSON.stringify(selected), signal), unavailable,
      "new changes cannot be silently attributed to the immutable reviewed subject")
    reportState = "recorded"
    const recorded = await lifecycle.advance(profile, candidate, JSON.stringify(selected), signal)
    assert.equal(recorded.phase, "review-recorded")
    assert.equal(recorded.integrationAllowed, false)
    reportState = "blocked"
    const blocked = await lifecycle.advance(profile, candidate, JSON.stringify(selected), signal)
    assert.equal(blocked.phase, "review-blocked")
    assert.equal(blocked.integrationAllowed, false)
    assert.equal((await lifecycle.report(reviewId, "reference", signal)).integrationAllowed, false,
      "a recorded verification report still grants no integration")
    assert.equal(starts, 1, "one reviewer start; attribution attempts dispatch nothing")
  } finally { await a.clean() }
})

test("DP-07: automatic review preparation refuses a basis or candidate mismatch before any retain or command", async () => {
  const a = await freshArea("pin-dp07-automatic-"), work = path.join(a.root, "work")
  await fs.mkdir(work)
  try {
    const custody = new LinuxNativeCustody(path.join(a.root, "private"), [work]); await custody.initialize()
    const projectId = uuid(160), operationId = uuid(161), checkPlanId = uuid(162), resultId = uuid(163)
    const candidate = { commit: { algorithm: "sha1" as const, hex: "3".repeat(40) },
      tree: { algorithm: "sha1" as const, hex: "4".repeat(40) } }
    const selected = [{ family: "results", key: { projectId, id: resultId }, digest: "5".repeat(64) }]
    const planRef = { family: "dispatch-plans", key: { projectId, id: uuid(164) }, digest: "6".repeat(64) }
    const profile = { planRefJSON: contextJSON(planRef), operationId, candidateId: resultId,
      head: { repositoryId: projectId, ...candidate, dirtyContentDigest: null, retainedLocatorId: resultId },
      time: "1790000000 +0000", testPlanId: checkPlanId, capacity: 1 } as const
    const basis = (commit: string, tree: string, chosen: unknown[]) => contextJSON({ projectId,
      controllerId: projectId, assemblyId: operationId, checkPlanId, plan: planRef, selected: chosen,
      candidate: { commit: { algorithm: "sha1", hex: commit }, tree: { algorithm: "sha1", hex: tree } } })
    const sends: string[] = []
    let runs = 0
    const channel = { scope: "controller" as const, projectID: projectId,
      send: async (_route: string, raw: string) => { sends.push(raw)
        const command = JSON.parse(raw)
        return contextJSON({ kind: "settled", outcome: { kind: "success" },
          identity: { projectId, operation: command.operation, requestKey: command.requestKey } }) } }
    const proposal = (basisJSON: string) => ({ taskCommandJSON: contextJSON({ formatVersion: 1,
        requestKey: uuid(165), projectId, operation: "create_task_revision", payload: {} }),
      manifestCommandJSON: contextJSON({ formatVersion: 1, requestKey: uuid(166), projectId,
        operation: "pin_input_manifest", payload: {} }),
      selectionJSON: contextJSON({ assignment: {} }), preparationId: uuid(167), ticketBasisJSON: basisJSON })
    const preparation = { async runController() { runs++; return { phase: "review-preparation-held" } } }
    const lifecycle = new NativeCandidateReviewLifecycle({} as never, {} as never, custody,
      "ses_pin_controller", projectId)
    const review = (registry: unknown) => new NativeAutomaticCandidateReview(registry as never, preparation,
      lifecycle, custody, "ses_pin_controller", projectId)
    const signal = new AbortController().signal
    const held = await review({ async candidateReviewPreparation() {
        return proposal(basis(candidate.commit.hex, candidate.tree.hex, selected)) },
      async contextChannel() { return channel } }).prepare(profile, candidate, JSON.stringify(selected), signal)
    assert.equal(held.phase, "review-preparation-held")
    assert.equal(held.integrationAllowed, false)
    assert.equal(sends.length, 2)
    assert.equal(runs, 1)
    assert.equal((await custody.scan("candidate-review-automatic")).length, 1)
    await assert.rejects(() => review({ async candidateReviewPreparation() {
        return proposal(basis(candidate.commit.hex, "9".repeat(40), selected)) },
      async contextChannel() { return channel } }).prepare(profile, candidate, JSON.stringify(selected), signal),
      unavailable, "a service basis naming a different candidate tree refuses")
    await assert.rejects(() => review({ async candidateReviewPreparation() {
        return proposal(basis(candidate.commit.hex, candidate.tree.hex, [])) },
      async contextChannel() { return channel } }).prepare(profile, candidate, JSON.stringify(selected), signal),
      unavailable, "a changed selected-result basis refuses")
    assert.equal(sends.length, 2, "no command was dispatched for a mismatched basis")
    assert.equal(runs, 1)
    assert.equal((await custody.scan("candidate-review-automatic")).length, 1, "no second original was retained")
  } finally { await a.clean() }
})

test("DP-08: recovery status exposes dispatch-unknown with safe actions and no effect, permission or prompt leak", async () => {
  const a = await freshArea("pin-dp08-continuation-"), work = path.join(a.root, "work")
  await fs.mkdir(work)
  try {
    const custody = new LinuxNativeCustody(path.join(a.root, "private"), [work]); await custody.initialize()
    const sessionID = "ses_pin_role"
    const frame = (): RoleProgress => ({ assignmentId: uuid(170), executionGeneration: "0",
      bindingJSON: "exact binding", nativeReady: true, finishedHandoff: false,
      planJSON: contextJSON({ payload: { generation: 0, steps: [{ id: "step-1", state: "active", blockers: [] }] } }),
      checkpointJSON: null })
    let sends = 0
    const send = async () => { sends++; throw Error("lost native reply") }
    const idle = { sessionID, background: [] }
    const roles = new NativeRoleContinuation(custody, async () => frame(), send as never)
    assert.equal(roles.recoveryStatus(sessionID).state, "unobserved")
    assert.equal(await roles.idle(idle), "dispatch-unknown")
    const report = roles.recoveryStatus(sessionID)
    assert.equal(report.state, "dispatch-unknown")
    assert.match(report.lastContinuation!.messageID, /^msg_writhelm_role_/)
    assert.ok(report.nextActions.includes("do-not-resend-or-reset-markers"))
    assert.ok(report.nextActions.includes("preserve-claims-and-unknown-effects"))
    assert.equal(report.effectsAsserted, false)
    assert.equal(report.permissionsGranted, false)
    assert.equal(JSON.stringify(report).includes("canonical assigned outcome"), false,
      "no raw continuation prompt is exposed by the status read")
    const reopened = new NativeRoleContinuation(custody, async () => frame(), send as never)
    assert.equal(await reopened.idle(idle), "dispatch-unknown")
    assert.equal(sends, 1, "a fresh incarnation never resends after an unknown native admission")
    assert.equal(roles.recoveryStatus("ses_pin_other_chat").lastContinuation, null)
    const okSession = "ses_pin_role_ok"
    let okSends = 0
    const okSend = async (input: { sessionID: string; id: string; text: string; metadata: Record<string, string> }) => {
      okSends++
      return { type: "synthetic", sessionID: input.sessionID, id: input.id,
        payload: { text: input.text, metadata: input.metadata } } }
    const okRoles = new NativeRoleContinuation(custody, async () => ({ ...frame(), bindingJSON: "ok binding" }),
      okSend as never)
    assert.equal(await okRoles.idle({ sessionID: okSession, background: [] }), "continued")
    assert.equal(okSends, 1)
    const okReport = okRoles.recoveryStatus(okSession)
    assert.equal(okReport.state, "continued")
    assert.equal(okReport.effectsAsserted, false)
    assert.deepEqual(okReport.nextActions, ["observe-canonical-progress"])
  } finally { await a.clean() }
})

test("DP-08: in-harness panels show stopping states literally without completion or rollback claims", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  const session: Session = { key: "sidecar\nses_pin_panel", id: "ses_pin_panel", server: "sidecar",
    directory: "/synthetic-pin-work", projectRoot: "/synthetic-pin-work" }
  const statusCalls: unknown[] = []
  const actions: unknown[] = []
  const serviceBridge = { status: async (input: unknown) => { statusCalls.push(input)
      return reply("OK", { pageJSON: JSON.stringify({ kind: "planner-service-status", instances: [
        { id: "primary-instance-pin", kind: "primary", phase: "STOPPING", stage: "stopping", attempt: 2,
          problem: null, health: "healthy", healthCause: null, cliConfigured: true }] }) }) },
    action: async (input: unknown) => { actions.push(input); return reply("UNAVAILABLE") } }
  let disposeService = () => {}
  let serviceRoot!: HTMLElement
  createRoot(dispose => { disposeService = dispose
    serviceRoot = servicePanel(() => session, serviceBridge as never, () => {})
    document.body.append(serviceRoot) })
  try {
    await turn()
    assert.ok(serviceRoot.textContent!.includes("STOPPING"),
      "the service phase is shown literally, never as a claimed completed stop")
    assert.ok(serviceRoot.textContent!.includes("(попытка 2)"))
    assert.equal(serviceRoot.textContent!.includes("stopped"), false)
    assert.equal(serviceRoot.textContent!.includes("CLOSED"), false)
    assert.equal(actions.length, 0, "rendering performs no service action")
    const read = (operation: string, data: string) =>
      `{"formatVersion":2,"kind":"read","basis":{"algorithm":"sha1","hex":"${"a".repeat(40)}"},"operation":"${operation}","data":${data}}`
    const key = `{"projectId":"${uuid(171)}","id":"${uuid(172)}"}`
    const panelCalls: string[] = []
    const workBridge = { workList: async () => { panelCalls.push("list")
        return reply("OK", { pageJSON: read("list_work_records",
          `{"snapshotId":"${uuid(173)}","complete":true,"nextCursor":null,"items":[{"family":"assignments","key":${key},"generation":0}]}`) }) },
      workOpen: async () => { panelCalls.push("open")
        return reply("OK", { bundleJSON: read("read_assignments",
          `{"formatVersion":1,"family":"assignments","key":${key},"payload":{"state":"stopping","generation":0,"pending":[]}}`) }) } }
    let disposeWork = () => {}
    let workRoot!: HTMLElement
    createRoot(dispose => { disposeWork = dispose
      workRoot = workPanel(() => session, workBridge as never)
      document.body.append(workRoot) })
    try {
      await turn()
      const open = [...workRoot.querySelectorAll("button")].find(button => button.textContent!.startsWith("Open exact"))!
      open.click(); await turn()
      assert.ok(workRoot.textContent!.includes("Canonical state — not physical completion"))
      assert.ok(workRoot.textContent!.includes("stopping"))
      assert.equal(workRoot.textContent!.includes("stopped"), false)
      assert.deepEqual(panelCalls, ["list", "open"],
        "the work view only reads; no session or record writes exist on this surface")
    } finally { disposeWork() }
    assert.equal(statusCalls.length, 1)
  } finally { disposeService() }
})

test("DP-08: a shown launch-order panel never re-opens on its own; only an explicit request publishes a fresh token", async () => {
  const a = await freshArea("pin-dp08-order-open-"), work = path.join(a.root, "work"), custodyDir = path.join(a.root, "private")
  await fs.mkdir(work)
  try {
    const custody = new LinuxNativeCustody(custodyDir, [work]); await custody.initialize()
    const delivery = new OrderOpenDelivery(custody)
    const sessionID = "ses_pin_order", proposalId = uuid(180), digest = "a".repeat(64)
    const first = await delivery.request(sessionID, proposalId, digest)
    assert.equal(first.state, "requested")
    assert.deepEqual(await delivery.pending(sessionID), { token: first.token, proposalId })
    await delivery.acknowledge(sessionID, first.token)
    for (let poll = 0; poll < 3; poll++)
      assert.equal(await delivery.pending(sessionID), undefined,
        "a shown token stays closed across polls and reloads without a new owner request")
    const inventory = (await fs.readdir(custodyDir)).sort()
    const second = await delivery.request(sessionID, proposalId, digest)
    assert.notEqual(second.token, first.token, "an explicit new request publishes a fresh token")
    assert.deepEqual(await delivery.pending(sessionID), { token: second.token, proposalId })
    const after = (await fs.readdir(custodyDir)).sort()
    assert.equal(after.length, inventory.length, "repeated opens never grow the file inventory")
    for (const name of after) assert.match(name, /^order-open-(current|shown)-[0-9a-f]{64}\.json$/,
      "open delivery writes only its fixed pointer keys, never a selection or launch record")
    await assert.rejects(() => delivery.request("not-a-session", proposalId, digest), unavailable)
    await assert.rejects(() => delivery.request(sessionID, proposalId, "not-a-digest"), unavailable)
  } finally { await a.clean() }
})

test("DP-08/EX-02: a lost passive receiver acknowledgement is reconciled exactly once with no model wake", async () => {
  const a = await freshArea("pin-dp08-passive-"), source = path.join(a.root, "source"), parent = path.join(a.root, "areas")
  await fs.mkdir(source); await fs.mkdir(parent, { mode: 0o700 })
  try {
    await git(source, "init", "-b", "main")
    await fs.writeFile(path.join(source, "score.txt"), "score=0\n")
    await git(source, "add", "score.txt")
    await git(source, "commit", "--no-gpg-sign", "-m", "pin baseline")
    const snapshot = { repositoryId: uuid(190),
      commit: { algorithm: "sha1" as const, hex: await git(source, "rev-parse", "HEAD") },
      tree: { algorithm: "sha1" as const, hex: await git(source, "rev-parse", "HEAD^{tree}") },
      dirtyContentDigest: null, retainedLocatorId: uuid(191) }
    const key = { projectId: uuid(192), taskId: uuid(193), revision: 0 }
    const profileKey = { projectId: key.projectId, profileId: uuid(194), revision: 0 }
    const manifestKey = { projectId: key.projectId, id: uuid(195) }
    const intended = { controllerId: uuid(196), executionId: uuid(197), template: "executor-v1",
      nativeHostId: uuid(198), nativeSessionId: "ses_passive_pin" }
    const assignment = { family: "assignments", key: { projectId: key.projectId, id: uuid(199) },
      payload: { state: "reserved", executionGeneration: 0, intendedExecution: intended,
        currentIntent: { projectId: key.projectId, id: uuid(200) }, workspaceId: uuid(201), task: key,
        profile: profileKey, manifest: { family: "input-manifests", key: manifestKey, digest: "a".repeat(64) } } }
    const frame = { assignmentJSON: JSON.stringify(assignment),
      intentJSON: JSON.stringify({ family: "native-intents", key: assignment.payload.currentIntent,
        payload: { assignment: { assignmentId: assignment.key.id, generation: 0 }, operation: "prepare",
          outcome: "pending", expectedSession: intended.nativeSessionId,
          expectedWorkspace: assignment.payload.workspaceId } }),
      taskJSON: JSON.stringify({ family: "task-revisions", key,
        payload: { state: "executable", base: { code: [snapshot] } } }),
      profileJSON: JSON.stringify({ family: "profiles", key: profileKey,
        payload: { qualification: "unqualified", qualificationEvidence: [],
          model: { providerId: "MOCK", modelId: "no-call", variant: null }, platform: "linux",
          permissions: [{ tool: "read", action: "allow", scope: "workspace" }] } }),
      manifestJSON: JSON.stringify({ family: "input-manifests", key: manifestKey }) }
    let lost = false, creates = 0, sessions = 0, prompts = 0
    const inventory: Array<{ directory: string; strategy: string }> = []
    const nativeSessions = new Map<string, unknown>()
    const native = { project: { list: async () => [{ id: "native-project", canonical: source, vcs: "git", commands: {} }] },
      worktree: { list: async () => inventory,
        create: async (input: { directory: string; name: string; branch: string }) => {
          creates++
          const directory = path.join(input.directory, input.name)
          await git(source, "worktree", "add", "--detach", directory, input.branch)
          inventory.push({ directory, strategy: "git" })
          return { directory } } },
      session: { create: async (input: { id: string }) => {
          sessions++
          const value = { ...input, projectID: "native-project", cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }
          nativeSessions.set(input.id, value)
          if (lost) { lost = false; throw Error("MOCK lost native create acknowledgement") }
          return value },
        get: async (query: { sessionID: string }) => {
          const value = nativeSessions.get(query.sessionID)
          if (!value) throw { _tag: "SessionNotFoundError", sessionID: query.sessionID, message: "MOCK missing receiver" }
          return value },
        context: async () => [], inbox: { list: async () => [] }, active: async () => ({}),
        prompt: async () => { prompts++; throw Error("MODEL WAKE FORBIDDEN IN PASSIVE PREPARATION") } } }
    const registry = { inspect: async () => ({ scope: "controller", sessionID: "ses_controller",
        hostId: intended.nativeHostId, epoch: "a".repeat(64) }),
      preparationContext: async () => frame }
    const witness = new LinuxGitWitness({ path: "/usr/bin/git",
      sha256: createHash("sha256").update(await fs.readFile("/usr/bin/git")).digest("hex") })
    const custodyRoot = path.join(a.root, "custody")
    const make = () => new NativePassiveWorkers(native as unknown as OpenCodeClient,
      registry as unknown as NativeCredentialRegistry, new LinuxNativeCustody(custodyRoot, [source, parent]),
      "ses_controller", { sourceRoot: source, worktreeParent: parent, nativeProjectId: "native-project",
        repositoryId: snapshot.repositoryId, controllerId: intended.controllerId, hostId: intended.nativeHostId,
        agents: { "executor-v1": "build", "reviewer-v1": "plan" } }, witness)
    const preparer = make(), signal = new AbortController().signal, assignmentId = assignment.key.id
    lost = true
    await assert.rejects(() => preparer.prepare(assignmentId, "0", signal), /lost native create acknowledgement/,
      "the lost acknowledgement surfaces as an explicit unknown, never as silence")
    assert.deepEqual({ creates, sessions }, { creates: 1, sessions: 1 },
      "the original worktree and receiver creation happened; only its reply was lost")
    const prepared = await preparer.prepare(assignmentId, "0", signal)
    assert.deepEqual({ creates, sessions }, { creates: 1, sessions: 1 },
      "the unknown create is reconciled through the exact receiver, never repeated")
    const restarted = make()
    assert.equal((await restarted.prepare(assignmentId, "0", signal)).observation, prepared.observation,
      "a new incarnation reconciles the same retained originals")
    assert.deepEqual({ creates, sessions }, { creates: 1, sessions: 1 })
    assert.equal(prompts, 0, "passive reconciliation never wakes the model")
  } finally { await a.clean() }
})
