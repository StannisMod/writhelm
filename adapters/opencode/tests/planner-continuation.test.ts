// SPDX-License-Identifier: AGPL-3.0-only
// H1-PLANNER-RESOLUTION-CONTINUATION-001: satellite request-lane planner continuation after a
// confirmed owner decision settle (T1) and a retained planner-incident (T2). Self-contained in
// the canonical node suite: synthetic loopback services, real Linux custody/protected files and
// real OpenCode.make SDK client over loopback HTTP for the Milestone-0 injection measurement.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import * as http from "node:http"
import path from "node:path"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { OpenCode } from "@opencode/client"
import type { OpenCodeClient } from "@opencode/client"
import type { Caller } from "@opencode/plugin/gui"
import { reply, type Reply, type Session } from "../src/contracts.js"
import { serviceResult } from "../src/wire.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { LinuxProtectedFiles } from "../src/protected.js"
import { credential } from "../src/helper.js"
import { ApprovalDelivery } from "../src/approval-delivery.js"
import { PlannerIncidents, type IncidentScope } from "../src/planner-incidents.js"
import { approvalReference, type ExactLink } from "../src/link.js"
import { PlannerContinuation } from "../src/planner-continuation.js"
import { observeNativeContinuationAdmission } from "../src/native-role-continuation.js"
import { createPresentationCore } from "../src/presentation-core.js"
import type { PresentationPorts, StoragePort } from "../src/presentation-ports.js"
import { contextJSON } from "../src/native-context-codec.js"
import {nativeTestRoot} from "./native-test-root.js"

const base =nativeTestRoot()
assert.ok(base, "WRITHELM_NATIVE_TEST_ROOT is required")

const bundleRaw = await fs.readFile(new URL("../../tests/fixtures/bundle.json", import.meta.url), "utf8")
const fixtureBundle = serviceResult(bundleRaw).data
const fixtureRef: ExactLink = {
  project: fixtureBundle.request.payload.projectId,
  requestId: fixtureBundle.request.key,
  requestDigest: fixtureBundle.request.payload.requestDigest,
  packetDigest: fixtureBundle.request.payload.packetDigest,
}
const fixtureItemId: string = fixtureBundle.request.payload.packet.items[0].id

const hash = (raw: string) => createHash("sha256").update(raw).digest("hex")
const hex64 = () => randomBytes(32).toString("hex")
const makeRef = (project = fixtureRef.project): ExactLink =>
  ({ project, requestId: randomUUID(), requestDigest: hex64(), packetDigest: hex64() })
const makeSession = (directory: string, id = "ses_pc_" + randomBytes(8).toString("hex")): Session =>
  ({ key: "sidecar\n" + id, id, server: "sidecar", directory, projectRoot: directory })

const settledReceipt = (requestId: string, projectId: string, requestKey = randomUUID()): string =>
  JSON.stringify({
    formatVersion: 1, kind: "settled",
    identity: { principalId: randomUUID(), projectId, operation: "resolve_approval", requestKey },
    fingerprint: "a".repeat(64), validatedAt: { algorithm: "sha1", hex: "b".repeat(40) },
    authenticatedByCredentialId: randomUUID(),
    outcome: { kind: "success", operation: "resolve_approval", result: requestId, domainReplayed: false },
    commandReplayed: false, publication: null,
  })

const rotateReceipt = (projectId: string): string =>
  JSON.stringify({
    formatVersion: 1, kind: "settled",
    identity: { principalId: randomUUID(), projectId, operation: "rotate_credential", requestKey: randomUUID() },
    fingerprint: "a".repeat(64), validatedAt: { algorithm: "sha1", hex: "b".repeat(40) },
    authenticatedByCredentialId: randomUUID(),
    outcome: { kind: "success", operation: "rotate_credential", result: { credentialId: randomUUID(), replacedCredentialId: randomUUID() }, domainReplayed: false },
    commandReplayed: false, publication: null,
  })

const settle = async (condition: () => boolean, boundMs = 3000, what = "condition"): Promise<void> => {
  const start = Date.now()
  while (!condition()) {
    assert.ok(Date.now() - start < boundMs, "bounded " + what + " timed out")
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
const grace = (ms = 200) => new Promise(resolve => setTimeout(resolve, ms))

const areaFixture = async (prefix: string) => {
  const area = await fs.mkdtemp(path.join(base, prefix + "-"))
  const root = path.join(area, "primary")
  const projectDir = path.join(area, "project")
  await fs.mkdir(root, { mode: 0o700 })
  await fs.mkdir(projectDir, { mode: 0o700 })
  return { area, root, projectDir, forbidden: [projectDir] }
}

const deliveryFor = async (root: string, forbidden: string[]) => {
  const custody = new LinuxNativeCustody(path.join(root, "approval-delivery"), forbidden)
  await custody.initialize()
  return new ApprovalDelivery(custody)
}
const incidentsFor = async (root: string, forbidden: string[]) => {
  const custody = new LinuxNativeCustody(path.join(root, "planner-incidents"), forbidden)
  await custody.initialize()
  return new PlannerIncidents(custody)
}
const continuationCustodyIfAny = async (root: string, forbidden: string[]) => {
  try { await fs.lstat(path.join(root, "planner-continuation")) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error }
  const custody = new LinuxNativeCustody(path.join(root, "planner-continuation"), forbidden)
  await custody.initialize()
  return custody
}

type Behavior = "ok" | "throw-after-queue" | "throw-no-queue" | "hang" | "bad-reply"
/** Fake native session API with real inbox/message queues so observeNativeContinuationAdmission
 * reads exactly the record shapes it checks for. */
const nativeStub = (directory: string) => {
  const inbox = new Map<string, any[]>()
  const messages = new Map<string, any>()
  const syntheticInputs: any[] = []
  const missing = new Set<string>()
  let wrongDirectory: string | undefined
  let behavior: Behavior = "ok"
  let sendDelayMs = 0
  let inboxError = false
  let inboxReads = 0
  const client = {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        if (missing.has(sessionID)) throw new Error("session not found")
        return { id: sessionID, location: { directory: wrongDirectory ?? directory } }
      },
      synthetic: async (input: any) => {
        syntheticInputs.push(structuredClone(input))
        if (sendDelayMs) await new Promise(resolve => setTimeout(resolve, sendDelayMs))
        const enqueue = () => {
          const item = {
            id: input.id, sessionID: input.sessionID, type: "synthetic", delivery: input.delivery,
            time: { created: 1000 }, payload: { text: input.text, metadata: input.metadata },
          }
          const list = inbox.get(input.sessionID) ?? []
          if (!list.some(existing => existing.id === input.id)) list.push(item)
          inbox.set(input.sessionID, list)
          messages.set(`${input.sessionID}\n${input.id}`,
            { id: input.id, type: "synthetic", text: input.text, metadata: input.metadata, time: { created: 1000 } })
          return item
        }
        if (behavior === "hang") return new Promise(() => {})
        if (behavior === "throw-no-queue") throw new Error("transport failed before admission")
        const item = enqueue()
        if (behavior === "throw-after-queue") throw new Error("reply lost after queue admission")
        if (behavior === "bad-reply") return { ...item, payload: { ...item.payload, text: "diverged" } }
        return item
      },
      inbox: {
        list: async ({ sessionID }: { sessionID: string }) => {
          inboxReads++
          if (inboxError) throw new Error("inbox read failed")
          return (inbox.get(sessionID) ?? []).map(item => structuredClone(item))
        },
      },
      message: {
        get: async ({ sessionID, messageID }: { sessionID: string; messageID: string }) => {
          const found = messages.get(`${sessionID}\n${messageID}`)
          if (found === undefined) throw new Error("message not found")
          return structuredClone(found)
        },
      },
    },
    project: { list: async () => [] },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() { await new Promise(() => {}) } }) },
  }
  return {
    client, syntheticInputs, inbox, messages,
    counts: () => ({ inboxReads }),
    setBehavior: (next: Behavior) => { behavior = next },
    setSendDelay: (ms: number) => { sendDelayMs = ms },
    setMissing: (ids: string[]) => { missing.clear(); for (const id of ids) missing.add(id) },
    setWrongDirectory: (dir: string | undefined) => { wrongDirectory = dir },
    setInboxError: (value: boolean) => { inboxError = value },
  }
}

const unitContinuation = (root: string, projectDir: string, native: ReturnType<typeof nativeStub>,
  extra?: { sendTimeoutMs?: number; observeTimeoutMs?: number }) =>
  new PlannerContinuation({
    client: () => native.client as unknown as OpenCodeClient,
    primaryRoot: root,
    forbidden: async () => [projectDir],
    sendTimeoutMs: extra?.sendTimeoutMs ?? 1000,
    observeTimeoutMs: extra?.observeTimeoutMs ?? 1000,
  })

const incidentScopeFor = (sessionID: string): IncidentScope => ({
  storeId: randomUUID(), projectId: fixtureRef.project, controllerId: randomUUID(), sessionID,
})

const closeServer = async (server: http.Server) => {
  await new Promise<void>(resolve => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
}

// --- Milestone 0: measured SDK client path (OpenCodeClient.session.synthetic / inbox / message) ---

test("Milestone 0: real OpenCode.make session.synthetic, inbox.list and message.get admit and reconcile continuations over loopback HTTP", async () => {
  const { root, projectDir } = await areaFixture("pc-m0")
  const directory = projectDir
  const sessionID = "ses_pc_milestone0"
  const ref = makeRef(), ref2 = makeRef()
  const delivery = await deliveryFor(root, [projectDir])
  await delivery.request(sessionID, ref)
  await delivery.request(sessionID, ref2)
  const queue: any[] = []
  const messages = new Map<string, any>()
  const posts: Array<{ body: any; authorization: string | undefined }> = []
  let dropNextReply = false
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", chunk => chunks.push(chunk))
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent)
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" })
        res.end(JSON.stringify(body))
      }
      if (req.method === "GET" && parts.length === 3 && parts[0] === "api" && parts[1] === "session")
        return send(200, { data: { id: parts[2], location: { directory } } })
      if (req.method === "POST" && parts.length === 4 && parts[3] === "synthetic") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
        posts.push({ body, authorization: req.headers.authorization })
        const item = {
          id: body.id, sessionID: parts[2], type: "synthetic", delivery: body.delivery,
          time: { created: Date.now() }, payload: { text: body.text, metadata: body.metadata },
        }
        if (!queue.some(existing => existing.id === item.id)) queue.push(item)
        messages.set(item.id, { id: item.id, type: "synthetic", text: item.payload.text, metadata: item.payload.metadata, time: item.time })
        if (dropNextReply) { dropNextReply = false; req.socket.destroy(); return }
        return send(200, { data: item })
      }
      if (req.method === "GET" && parts.length === 4 && parts[3] === "inbox")
        return send(200, { data: queue.filter(item => item.sessionID === parts[2]) })
      if (req.method === "GET" && parts.length === 5 && parts[3] === "message") {
        const found = messages.get(parts[4])
        return found ? send(200, { data: found }) : send(404, { message: "message not found" })
      }
      send(404, { message: "no route" })
    })
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()))
  try {
    const address = server.address()
    assert.ok(address && typeof address === "object")
    const client = OpenCode.make({ baseUrl: `http://127.0.0.1:${address.port}` })
    const continuation = new PlannerContinuation({
      client: () => client, primaryRoot: root, forbidden: async () => [projectDir],
      sendTimeoutMs: 3000, observeTimeoutMs: 3000,
    })
    const session = makeSession(directory, sessionID)

    assert.equal(await continuation.wakeDecision(session, "approve", settledReceipt(ref.requestId, ref.project)), "admitted")
    assert.equal(posts.length, 1)
    assert.equal(posts[0]!.body.delivery, "queue")
    assert.equal(posts[0]!.body.resume, true)
    assert.equal(posts[0]!.authorization, undefined, "no Authorization credential header on synthetic POST")
    assert.equal(JSON.stringify(posts[0]!.body).includes("wh1."), false, "no token in synthetic body")
    // Positive observation against the REAL SDK client: queued inbox row, then message history row.
    assert.equal(await observeNativeContinuationAdmission(client.session, posts[0]!.body), "admitted")
    const item = queue.shift()
    assert.ok(item)
    assert.equal(await observeNativeContinuationAdmission(client.session, posts[0]!.body), "admitted")
    // Duplicate after positive ack: zero new POSTs.
    assert.equal(await continuation.wakeDecision(session, "approve", settledReceipt(ref.requestId, ref.project)), "already-admitted")
    assert.equal(posts.length, 1)

    // Uncertain admission over real HTTP: server enqueues, then drops the reply socket.
    dropNextReply = true
    assert.equal(await continuation.wakeDecision(session, "reject", settledReceipt(ref2.requestId, ref2.project)), "uncertain-held")
    assert.equal(posts.length, 2)
    // Reconciliation reads the queued row over real HTTP inbox.list and never resends.
    assert.equal(await continuation.wakeDecision(session, "reject", settledReceipt(ref2.requestId, ref2.project)), "reconciled")
    assert.equal(posts.length, 2)
    continuation.close()
  } finally {
    await closeServer(server)
  }
})

// --- T1: three choices wake; pointer-only content; dedupe; fail-closed ---

test("T1: approve, reject and changes-required each wake the custody-routed planner once with a pointer-only payload", async () => {
  for (const choice of ["approve", "reject", "changes-required"] as const) {
    const { root, projectDir } = await areaFixture("pc-t1-" + choice)
    const session = makeSession(projectDir)
    const ref = makeRef()
    await (await deliveryFor(root, [projectDir])).request(session.id, ref)
    const native = nativeStub(projectDir)
    const c = unitContinuation(root, projectDir, native)
    const outcome = await c.wakeDecision(session, choice, settledReceipt(ref.requestId, ref.project))
    assert.equal(outcome, "admitted")
    assert.equal(native.syntheticInputs.length, 1)
    const sent = native.syntheticInputs[0]
    assert.equal(sent.sessionID, session.id)
    assert.equal(sent.delivery, "queue")
    assert.equal(sent.resume, true)
    assert.match(sent.id, /^msg_writhelm_pc_[0-9a-f]{32}$/)
    assert.equal(sent.metadata.decision, choice)
    assert.equal(sent.metadata.requestId, ref.requestId)
    assert.equal(sent.metadata.reference, approvalReference(ref))
    assert.ok(sent.text.includes(approvalReference(ref)))
    assert.ok(sent.text.includes(ref.requestId))
    assert.ok(sent.text.includes("writhelm_open_approval") && sent.text.includes("read_resolution"))
    assert.ok(Object.values(sent.metadata).every(v => typeof v === "string"))
    assert.equal(JSON.stringify(sent).includes("wh1."), false)
  }
  // Unknown/arbitrary choice strings never pass through into metadata or text verbatim.
  const { root, projectDir } = await areaFixture("pc-t1-allowlist")
  const session = makeSession(projectDir), ref = makeRef()
  await (await deliveryFor(root, [projectDir])).request(session.id, ref)
  const native = nativeStub(projectDir), c = unitContinuation(root, projectDir, native)
  assert.equal(await c.wakeDecision(session, "approve; DROP TABLE comments", settledReceipt(ref.requestId, ref.project)), "admitted")
  assert.equal(native.syntheticInputs[0].metadata.decision, "settled")
  assert.equal(JSON.stringify(native.syntheticInputs[0]).includes("DROP TABLE"), false)
})

test("T1 exactly-once: concurrent, sequential and post-restart duplicates produce one admitted continuation", async () => {
  const { root, projectDir } = await areaFixture("pc-t1-dedupe")
  const session = makeSession(projectDir), ref = makeRef()
  await (await deliveryFor(root, [projectDir])).request(session.id, ref)
  const receipt = settledReceipt(ref.requestId, ref.project)
  const native = nativeStub(projectDir)
  native.setSendDelay(30)
  const c = unitContinuation(root, projectDir, native)
  const outcomes = await Promise.all([c.wakeDecision(session, "approve", receipt), c.wakeDecision(session, "approve", receipt),
    c.wakeDecision(session, "approve", receipt), c.wakeDecision(session, "approve", receipt)])
  assert.ok(outcomes.includes("admitted"))
  assert.equal(native.syntheticInputs.length, 1)

  const beforeReads = native.counts().inboxReads
  assert.equal(await c.wakeDecision(session, "approve", receipt), "already-admitted")
  assert.equal(native.counts().inboxReads, beforeReads, "pc-ack short-circuits before any native inbox read")

  // Fresh instances (process restart), including a reconcile trigger without choice context:
  // retained original bytes keep one frontier identity and one admitted continuation.
  const restartedA = unitContinuation(root, projectDir, native), restartedB = unitContinuation(root, projectDir, native)
  assert.equal(await restartedA.wakeDecision(session, undefined, receipt), "already-admitted")
  assert.equal(await restartedB.wakeDecision(session, "reject", receipt), "already-admitted")
  assert.equal(native.syntheticInputs.length, 1)
})

test("T1 exactly-once across two concurrent instances sharing custody: one native synthetic send", async () => {
  const { root, projectDir } = await areaFixture("pc-t1-race")
  const session = makeSession(projectDir), ref = makeRef()
  await (await deliveryFor(root, [projectDir])).request(session.id, ref)
  const receipt = settledReceipt(ref.requestId, ref.project)
  const native = nativeStub(projectDir)
  native.setSendDelay(40)
  const c1 = unitContinuation(root, projectDir, native), c2 = unitContinuation(root, projectDir, native)
  await Promise.all([c1.wakeDecision(session, "approve", receipt), c2.wakeDecision(session, "approve", receipt)])
  assert.equal(native.syntheticInputs.length, 1)
  // A later trigger on either instance still never sends again.
  await c2.wakeDecision(session, "approve", receipt)
  assert.equal(native.syntheticInputs.length, 1)
})

test("T1 uncertain admission: never auto-resends after a lost reply, before or after restart; reconciles positive evidence", async () => {
  // Case A: server queued the message but the reply was lost -> reconcile confirms without resending.
  {
    const { root, projectDir } = await areaFixture("pc-t1-uncertain-queued")
    const session = makeSession(projectDir), ref = makeRef()
    await (await deliveryFor(root, [projectDir])).request(session.id, ref)
    const receipt = settledReceipt(ref.requestId, ref.project)
    const native = nativeStub(projectDir)
    native.setBehavior("throw-after-queue")
    const c = unitContinuation(root, projectDir, native)
    assert.equal(await c.wakeDecision(session, "approve", receipt), "uncertain-held")
    assert.equal(native.syntheticInputs.length, 1)
    const custody = (await continuationCustodyIfAny(root, [projectDir]))!
    assert.deepEqual(await custody.scan("pc-ack"), [], "uncertain send never writes an ack marker")
    assert.equal(await c.wakeDecision(session, "approve", receipt), "reconciled")
    assert.equal(native.syntheticInputs.length, 1, "positive inbox evidence settles admission without resend")
    assert.equal((await custody.scan("pc-ack")).length, 1)
    const restarted = unitContinuation(root, projectDir, native)
    assert.equal(await restarted.wakeDecision(session, "approve", receipt), "already-admitted")
    assert.equal(native.syntheticInputs.length, 1)
  }
  // Case B: message is absent from inbox and history -> STILL no auto-resend (inbox absence is not non-send proof).
  {
    const { root, projectDir } = await areaFixture("pc-t1-uncertain-absent")
    const session = makeSession(projectDir), ref = makeRef()
    await (await deliveryFor(root, [projectDir])).request(session.id, ref)
    const receipt = settledReceipt(ref.requestId, ref.project)
    const native = nativeStub(projectDir)
    native.setBehavior("throw-no-queue")
    assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "reject", receipt), "uncertain-held")
    assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "reject", receipt), "uncertain-held")
    native.setInboxError(true)
    assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "reject", receipt), "uncertain-held")
    native.setInboxError(false)
    assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "reject", receipt), "uncertain-held")
    assert.equal(native.syntheticInputs.length, 1, "uncertain admission never auto-resends, even across restarts and empty reads")
  }
  // Case C: native reply payload diverged from request -> uncertain-held, no resend.
  {
    const { root, projectDir } = await areaFixture("pc-t1-bad-reply")
    const session = makeSession(projectDir), ref = makeRef()
    await (await deliveryFor(root, [projectDir])).request(session.id, ref)
    const native = nativeStub(projectDir)
    native.setBehavior("bad-reply")
    assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "approve", settledReceipt(ref.requestId, ref.project)), "uncertain-held")
    assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "approve", settledReceipt(ref.requestId, ref.project)), "reconciled")
    assert.equal(native.syntheticInputs.length, 1)
  }
})

test("T1 fail-closed: no custody, custody session mismatch, ambiguity or tampered custody never wake nor write wake custody", async () => {
  // 1. No approval-open custody record for the settled request.
  {
    const { root, projectDir } = await areaFixture("pc-fc-nocustody")
    const session = makeSession(projectDir), ref = makeRef()
    await deliveryFor(root, [projectDir]) // root exists, zero approval-open entries
    const native = nativeStub(projectDir)
    assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "approve", settledReceipt(ref.requestId, ref.project)), "fail-closed")
    assert.equal(native.syntheticInputs.length, 0)
    assert.equal(await continuationCustodyIfAny(root, [projectDir]), undefined, "no wake custody created on fail-closed")
  }
  // 2. Custody routes reference to a DIFFERENT session than the panel session (custody mismatch).
  {
    const { root, projectDir } = await areaFixture("pc-fc-mismatch")
    const session = makeSession(projectDir), other = makeSession(projectDir)
    const ref = makeRef()
    await (await deliveryFor(root, [projectDir])).request(other.id, ref)
    const native = nativeStub(projectDir)
    assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "approve", settledReceipt(ref.requestId, ref.project)), "fail-closed")
    assert.equal(native.syntheticInputs.length, 0)
    assert.equal(await continuationCustodyIfAny(root, [projectDir]), undefined)
  }
  // 3. Ambiguous custody (two distinct sessions recorded for the same exact reference).
  {
    const { root, projectDir } = await areaFixture("pc-fc-ambiguous")
    const session = makeSession(projectDir), other = makeSession(projectDir)
    const ref = makeRef()
    const delivery = await deliveryFor(root, [projectDir])
    await delivery.request(session.id, ref)
    await delivery.request(other.id, ref)
    const native = nativeStub(projectDir)
    assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "approve", settledReceipt(ref.requestId, ref.project)), "fail-closed")
    assert.equal(native.syntheticInputs.length, 0)
    assert.equal(await continuationCustodyIfAny(root, [projectDir]), undefined)
  }
  // 4. Tampered filename keyDigest on a matching approval-open record.
  {
    const { root, projectDir } = await areaFixture("pc-fc-tamper")
    const session = makeSession(projectDir), ref = makeRef()
    await (await deliveryFor(root, [projectDir])).request(session.id, ref)
    const deliveryDir = path.join(root, "approval-delivery")
    // Plant an entry whose filename keyDigest does not match its canonical key hash.
    const forged = contextJSON({ formatVersion: 1, sessionID: session.id, reference: approvalReference(ref) })
    const forgedKey = contextJSON({ sessionID: session.id, reference: approvalReference(ref) })
    const realDigest = hash(forgedKey)
    const fakeDigest = realDigest === "f".repeat(64) ? "e".repeat(64) : "f".repeat(64)
    const file = path.join(deliveryDir, `approval-open-${fakeDigest}.json`)
    await fs.writeFile(file, forged, { mode: 0o600 })
    await fs.chmod(file, 0o600)
    const native = nativeStub(projectDir)
    assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "approve", settledReceipt(ref.requestId, ref.project)), "fail-closed")
    assert.equal(native.syntheticInputs.length, 0)
    assert.equal(await continuationCustodyIfAny(root, [projectDir]), undefined)
  }
  // 5. Non-success / non-resolve / non-settled / pending replies never wake.
  {
    const { root, projectDir } = await areaFixture("pc-fc-receipts")
    const session = makeSession(projectDir), ref = makeRef()
    await (await deliveryFor(root, [projectDir])).request(session.id, ref)
    const native = nativeStub(projectDir), c = unitContinuation(root, projectDir, native)
    assert.equal(await c.wakeDecision(session, "approve", "{not-json"), "fail-closed")
    assert.equal(await c.wakeDecision(session, "approve", rotateReceipt(ref.project)), "fail-closed")
    const settled = settledReceipt(ref.requestId, ref.project)
    c.decisionSettled(session, "approve", reply("DOMAIN_REJECTED", { resultJSON: settled }))
    c.decisionSettled(session, "approve", reply("OK", { pending: true, resultJSON: settled }))
    c.decisionSettled(session, "approve", reply("UNAVAILABLE"))
    await grace(150)
    assert.equal(native.syntheticInputs.length, 0)
    assert.equal(await continuationCustodyIfAny(root, [projectDir]), undefined)
  }
  // 6. Session missing on the serve / directory mismatch: preflight returns not-sent with ZERO
  // native input calls and no pc-dispatched claim; recovery then admits cleanly once.
  {
    const { root, projectDir } = await areaFixture("pc-fc-preflight")
    const session = makeSession(projectDir), ref = makeRef()
    await (await deliveryFor(root, [projectDir])).request(session.id, ref)
    const native = nativeStub(projectDir), c = unitContinuation(root, projectDir, native)
    const receipt = settledReceipt(ref.requestId, ref.project)
    native.setMissing([session.id])
    assert.equal(await c.wakeDecision(session, "approve", receipt), "not-sent")
    native.setMissing([])
    native.setWrongDirectory(path.join(projectDir, "..", "elsewhere"))
    assert.equal(await c.wakeDecision(session, "approve", receipt), "not-sent")
    assert.equal(native.syntheticInputs.length, 0)
    native.setWrongDirectory(undefined)
    assert.equal(await c.wakeDecision(session, "approve", receipt), "admitted")
    assert.equal(native.syntheticInputs.length, 1)
  }
})

// --- T2: planner incident wakes ---

test("CT-09/CT-06 tampered pc-dispatched bytes diverging from retained pc-original return conflict without resend or state change", async () => {
  const { root, projectDir } = await areaFixture("pc-tampered-dispatched-bytes")
  const session = makeSession(projectDir), ref = makeRef()
  await (await deliveryFor(root, [projectDir])).request(session.id, ref)
  const receipt = settledReceipt(ref.requestId, ref.project)
  const native = nativeStub(projectDir)
  native.setBehavior("throw-no-queue")
  // First wake claims pc-dispatched and throws before queue admission: pc-dispatched exists, pc-ack does not.
  assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "approve", receipt), "uncertain-held")
  assert.equal(native.syntheticInputs.length, 1)
  const custody = (await continuationCustodyIfAny(root, [projectDir]))!
  assert.deepEqual(await custody.scan("pc-ack"), [])
  const key = hash(contextJSON({ kind: "planner-resolution-v1", sessionID: session.id, reference: approvalReference(ref) }))
  assert.equal(hash(key), (await custody.scan("pc-dispatched"))[0]!.keyDigest, "derived frontier key matches recorded pc-dispatched entry")
  const original = (await custody.read("pc-original", key))!
  const dispatchedOld = (await custody.read("pc-dispatched", key))!
  assert.ok(original && dispatchedOld === original, "pristine pc-dispatched matches pc-original")
  const forgedDispatched = original + "\n"
  assert.equal(await custody.replace("pc-dispatched", key, hash(dispatchedOld), forgedDispatched), true)

  const restarted = unitContinuation(root, projectDir, native)
  const outcome = await restarted.wakeDecision(session, "approve", receipt)
    .catch((e: unknown) => "THREW:" + ((e as Error)?.message ?? String(e)))
  assert.equal(outcome, "conflict", "divergent retained dispatch bytes must refuse as explicit conflict")
  assert.equal(native.syntheticInputs.length, 1, "conflict never auto-resends native input")
  assert.deepEqual(await custody.scan("pc-ack"), [], "conflict never writes an ack marker")
  assert.equal(await custody.read("pc-original", key), original, "retained original frontier untouched")
  assert.equal(await custody.read("pc-dispatched", key), forgedDispatched, "divergent dispatch bytes not silently overwritten")

  // Positive control: restore exact dispatched bytes -> normal reconcile path resumes without conflict.
  assert.equal(await custody.replace("pc-dispatched", key, hash(forgedDispatched), original), true)
  assert.equal(await unitContinuation(root, projectDir, native).wakeDecision(session, "approve", receipt), "uncertain-held")
  assert.equal(native.syntheticInputs.length, 1, "restored reconcile still never auto-resends absent inbox evidence")
})

test("T2: retained planner incidents wake the scope session once, carry incident pointers, and fail closed without custody/sessionID", async () => {
  const { root, projectDir } = await areaFixture("pc-t2")
  const session = makeSession(projectDir)
  const scope = incidentScopeFor(session.id)
  const incidents = await incidentsFor(root, [projectDir])
  const id1 = await incidents.retain(scope, "review-operation", "UNAVAILABLE")
  const native = nativeStub(projectDir)
  const c = unitContinuation(root, projectDir, native)

  assert.equal(await c.wakeIncident(session, scope, id1, "review-operation", "UNAVAILABLE", ""), "admitted")
  assert.equal(native.syntheticInputs.length, 1)
  const first = native.syntheticInputs[0]
  assert.equal(first.sessionID, scope.sessionID)
  assert.equal(first.delivery, "queue")
  assert.equal(first.resume, true)
  assert.ok(first.text.includes(id1) && first.text.includes("review-operation") && first.text.includes("UNAVAILABLE"))
  assert.equal(first.metadata.incidentId, id1)
  assert.equal(first.metadata.stage, "review-operation")
  assert.equal(first.metadata.code, "UNAVAILABLE")
  assert.ok(Object.values(first.metadata).every(v => typeof v === "string"))
  assert.equal(JSON.stringify(first).includes("wh1."), false)

  // Duplicate incident trigger and duplicate custody retain -> one admitted continuation.
  assert.equal(await incidents.retain(scope, "review-operation", "UNAVAILABLE"), id1)
  assert.equal(await c.wakeIncident(session, scope, id1, "review-operation", "UNAVAILABLE", ""), "already-admitted")
  assert.equal(await unitContinuation(root, projectDir, native).wakeIncident(session, scope, id1, "review-operation", "UNAVAILABLE", ""), "already-admitted")
  assert.equal(native.syntheticInputs.length, 1)

  // Second incident with exact subject reference -> distinct frontier, exact reference in text/metadata.
  const ref = makeRef(), subject = approvalReference(ref)
  const id2 = await incidents.retain(scope, "review-operation", "INCOMPLETE", subject)
  assert.notEqual(id2, id1)
  assert.equal(await c.wakeIncident(session, scope, id2, "review-operation", "INCOMPLETE", subject), "admitted")
  assert.equal(native.syntheticInputs.length, 2)
  assert.equal(native.syntheticInputs[1].sessionID, scope.sessionID)
  assert.equal(native.syntheticInputs[1].metadata.reference, subject)
  assert.ok(native.syntheticInputs[1].text.includes(subject))

  // Fail-closed: sessionID mismatch / bad sessionID, unretained incident id, record field mismatch.
  const before = native.syntheticInputs.length
  assert.equal(await c.wakeIncident(session, { ...scope, sessionID: "ses_other_chat" }, id1, "review-operation", "UNAVAILABLE", ""), "fail-closed")
  assert.equal(await c.wakeIncident(session, { ...scope, sessionID: "not-a-session" }, id1, "review-operation", "UNAVAILABLE", ""), "fail-closed")
  assert.equal(await c.wakeIncident(session, scope, "a".repeat(64), "review-operation", "UNAVAILABLE", ""), "fail-closed")
  assert.equal(await c.wakeIncident(session, scope, id1, "approval-poll", "UNAVAILABLE", ""), "fail-closed")
  assert.equal(await c.wakeIncident(session, scope, id1, "review-operation", "UNAVAILABLE", subject), "fail-closed")
  assert.equal(native.syntheticInputs.length, before)

  // Fresh root with no retained incident record -> no wake custody writes at all.
  const fresh = await areaFixture("pc-t2-empty")
  const freshSession = makeSession(fresh.projectDir)
  const freshNative = nativeStub(fresh.projectDir)
  assert.equal(await unitContinuation(fresh.root, fresh.projectDir, freshNative).wakeIncident(freshSession,
    incidentScopeFor(freshSession.id), "b".repeat(64), "review-operation", "UNAVAILABLE", ""), "fail-closed")
  assert.equal(freshNative.syntheticInputs.length, 0)
  assert.equal(await continuationCustodyIfAny(fresh.root, [fresh.projectDir]), undefined)
})

// --- Non-blocking / reservation freedom / bounded hang / close ---

test("non-blocking wake: hung synthetic never stalls the caller, times out into held state without resend, and close is immediate", async () => {
  const { root, projectDir } = await areaFixture("pc-nonblock-unit")
  const session = makeSession(projectDir), ref = makeRef()
  await (await deliveryFor(root, [projectDir])).request(session.id, ref)
  const native = nativeStub(projectDir)
  native.setBehavior("hang")
  const c = unitContinuation(root, projectDir, native, { sendTimeoutMs: 120 })
  const start = Date.now()
  const outcome = await c.wakeDecision(session, "approve", settledReceipt(ref.requestId, ref.project))
  assert.equal(outcome, "uncertain-held")
  assert.ok(Date.now() - start < 1000, "hung synthetic bounded by sendTimeoutMs")
  assert.equal(native.syntheticInputs.length, 1)
  assert.equal(await c.wakeDecision(session, "approve", settledReceipt(ref.requestId, ref.project)), "uncertain-held")
  assert.equal(native.syntheticInputs.length, 1)

  const hangAgain = unitContinuation(root, projectDir, native, { sendTimeoutMs: 60000 })
  const otherSession = makeSession(projectDir), otherRef = makeRef()
  await (await deliveryFor(root, [projectDir])).request(otherSession.id, otherRef)
  void hangAgain.wakeDecision(otherSession, "approve", settledReceipt(otherRef.requestId, otherRef.project))
  await settle(() => native.syntheticInputs.length === 2, 2000, "second hung send started")
  const closeStart = Date.now()
  hangAgain.close()
  assert.ok(Date.now() - closeStart < 50, "close() never awaits a hung native call")
  assert.equal(await hangAgain.wakeDecision(otherSession, "approve", settledReceipt(otherRef.requestId, otherRef.project)), "closed")
})

// --- Full presentation-core bridge integration (shared by desktop GUI and TUI T3 core.call) ---

interface BridgeFixture {
  root: string
  projectDir: string
  session: Session
  profile: any
  native: ReturnType<typeof nativeStub>
  core: Awaited<ReturnType<typeof createPresentationCore>>
  commands: any[]
  call: (method: string, payload: unknown) => Promise<Reply>
  close: () => Promise<void>
}

const memoryStorage = (): StoragePort => ({
  store: (_key, options) => {
    let value = options.initial
    return { get value() { return value }, set(next) { value = next } }
  },
}) as StoragePort

const bridgeFixture = async (prefix: string, options?: { enrollSecond?: boolean }): Promise<BridgeFixture & { second?: Session }> => {
  const { root, projectDir } = await areaFixture(prefix)
  const projectId = fixtureRef.project
  const storeId = randomUUID(), principalId = randomUUID(), agentPrincipalId = randomUUID()
  const owner = credential(storeId, projectId, principalId), agent = credential(storeId, projectId, agentPrincipalId)
  const commands: any[] = []

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", chunk => chunks.push(chunk))
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8")
      const send = (status: number, body: string) => {
        res.writeHead(status, { "Content-Type": "application/json" })
        res.end(body)
      }
      if (req.method === "POST" && req.url === "/api/v1/reads") {
        const input = JSON.parse(raw)
        if (input.operation === "read_review_bundle") return send(200, bundleRaw)
        if (input.operation === "list_projects")
          return send(200, JSON.stringify({ formatVersion: 1, kind: "read", basis: { algorithm: "sha1", hex: "a".repeat(40) },
            operation: "list_projects", data: { complete: true, nextCursor: null, snapshotId: randomUUID(), items: [{ projectId }] } }))
        return send(200, JSON.stringify({ formatVersion: 1, kind: "error", code: "INVALID_INPUT" }))
      }
      if (req.method === "POST" && req.url === "/api/v1/commands") {
        const command = JSON.parse(raw)
        commands.push(command)
        const settled = {
          formatVersion: 1, kind: "settled",
          identity: { principalId, projectId, operation: command.operation, requestKey: command.requestKey },
          fingerprint: "a".repeat(64), validatedAt: { algorithm: "sha1", hex: "b".repeat(40) },
          authenticatedByCredentialId: owner.credentialId,
          outcome: { kind: "success", operation: command.operation, result: command.payload?.requestId ?? projectId, domainReplayed: false },
          commandReplayed: false, publication: null,
        }
        return send(200, JSON.stringify(settled))
      }
      send(404, JSON.stringify({ formatVersion: 1, kind: "error", code: "INVALID_INPUT" }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()))
  const address = server.address()
  assert.ok(address && typeof address === "object")
  const origin = `http://127.0.0.1:${address.port}`
  const profile = { formatVersion: 1, origin, storeId, projectId, principalId,
    active: { credentialId: owner.credentialId, token: owner.token },
    agent: { principalId: agentPrincipalId, credentialId: agent.credentialId, token: agent.token }, pending: null }

  const writeEnrollment = async (session: Session) => {
    const dir = path.join(root, "enrollment", "approval-clients", hash(session.id))
    await fs.mkdir(path.join(root, "enrollment", "approval-clients"), { recursive: true, mode: 0o700 })
    const files = await LinuxProtectedFiles.open(dir, [session.directory], true)
    try { await files.write(profile) } finally { await files.close() }
    const binding = { formatVersion: 1, storeId, projectId, sessionId: session.id, directory: session.directory,
      projectRoot: session.projectRoot, controllerId: randomUUID() }
    await fs.writeFile(path.join(dir, "binding.json"), JSON.stringify(binding), { mode: 0o600 })
    await fs.chmod(path.join(dir, "binding.json"), 0o600)
  }

  const session = makeSession(projectDir)
  await writeEnrollment(session)
  const native = nativeStub(projectDir)
  const caller: Caller = { window: 1, signal: new AbortController().signal }
  const ports: PresentationPorts = {
    client: () => native.client as unknown as OpenCodeClient,
    storage: memoryStorage(),
    serveDiscovery: () => undefined,
    caller: { verify: async () => {}, ownsWindow: () => true },
    filePicker: {
      openFile: async () => ({ canceled: true, filePaths: [] }),
      openDirectory: async () => ({ canceled: true, filePaths: [] }),
    },
    env: { primaryRoot: root },
    lifecycle: { onWindowClose: () => {} },
  }
  const core = createPresentationCore(ports)
  const call = (method: string, payload: unknown) => core.call({ v: 1, method, payload }, caller)
  const close = async () => { await core.dispose(); await closeServer(server) }

  let second: Session | undefined
  if (options?.enrollSecond) {
    const projectDir2 = path.join(path.dirname(root), "project2")
    await fs.mkdir(projectDir2, { mode: 0o700 })
    second = makeSession(projectDir2)
    await writeEnrollment(second)
  }
  return { root, projectDir, session, profile, native, core, commands, call, close, ...(second ? { second } : {}) }
}

test("presentation-core bridge: settled owner decisions (all three choices) auto-wake the planner with pointer-only text, once", async () => {
  for (const choice of ["approve", "reject", "changes-required"] as const) {
    const f = await bridgeFixture("pc-bridge-" + choice)
    try {
      await (await deliveryFor(f.root, [f.projectDir])).request(f.session.id, fixtureRef)
      const opened = await f.call("review.open", { session: f.session, requestId: fixtureRef.requestId,
        requestDigest: fixtureRef.requestDigest, packetDigest: fixtureRef.packetDigest })
      assert.equal(opened.ok, true, opened.code)

      const secretReason = "OWNER_SECRET_REASON_" + randomUUID()
      const secretComment = "OWNER_SECRET_COMMENT_" + randomUUID()
      const payload = choice === "changes-required"
        ? { session: f.session, handle: opened.handle, choice, comments: [{ itemId: fixtureItemId, text: secretComment }] }
        : choice === "reject"
          ? { session: f.session, handle: opened.handle, choice, comments: [], reason: secretReason }
          : { session: f.session, handle: opened.handle, choice, comments: [] }
      const answered = await f.call("review.answer", payload)
      assert.equal(answered.ok, true, answered.code)
      assert.equal(answered.pending, false)
      assert.equal(serviceResult(answered.resultJSON).outcome.result, fixtureRef.requestId)
      assert.equal(f.commands.length, 1)

      await settle(() => f.native.syntheticInputs.length === 1, 3000, "planner wake admitted")
      const sent = f.native.syntheticInputs[0]
      assert.equal(sent.sessionID, f.session.id)
      assert.equal(sent.delivery, "queue")
      assert.equal(sent.resume, true)
      assert.equal(sent.metadata.decision, choice)
      assert.equal(sent.metadata.requestId, fixtureRef.requestId)
      assert.ok(sent.text.includes(approvalReference(fixtureRef)))
      const whole = JSON.stringify(sent)
      assert.equal(whole.includes(secretReason), false, "owner reject reason never copied into queue")
      assert.equal(whole.includes(secretComment), false, "owner comment never copied into queue")
      assert.equal(whole.includes(f.profile.active.token), false, "owner token never copied into queue")
      assert.equal(whole.includes(f.profile.agent.token), false, "agent token never copied into queue")

      // Pending is cleared and a reconcile retry is refused without minting a second wake.
      const reconcile = await f.call("review.reconcile", { session: f.session })
      assert.equal(reconcile.ok, false)
      // Fresh continuation instance over the same durable root (process restart) sees the admitted
      // frontier: a recovered reconcile of the same settle still admits nothing new.
      const restarted = new PlannerContinuation({ client: () => f.native.client as unknown as OpenCodeClient,
        primaryRoot: f.root, forbidden: async () => [f.projectDir] })
      assert.equal(await restarted.wakeDecision(f.session, undefined, answered.resultJSON), "already-admitted")
      await grace(150)
      assert.equal(f.native.syntheticInputs.length, 1)
    } finally {
      await f.close()
    }
  }
})

test("presentation-core bridge: without approval-open custody the decision still settles and NO wake is created (fail-closed degradation)", async () => {
  const f = await bridgeFixture("pc-bridge-fc")
  try {
    await deliveryFor(f.root, [f.projectDir]) // custody root exists but has no approval-open for this request
    const opened = await f.call("review.open", { session: f.session, requestId: fixtureRef.requestId,
      requestDigest: fixtureRef.requestDigest, packetDigest: fixtureRef.packetDigest })
    assert.equal(opened.ok, true)
    const answered = await f.call("review.answer", { session: f.session, handle: opened.handle, choice: "approve", comments: [] })
    assert.equal(answered.ok, true, "owner decision itself is unaffected by missing wake routing")
    assert.equal(f.commands.length, 1)
    await grace(250)
    assert.equal(f.native.syntheticInputs.length, 0)
    assert.equal(await continuationCustodyIfAny(f.root, [f.projectDir]), undefined)
  } finally {
    await f.close()
  }
})

test("presentation-core bridge: planner-incident report wakes scope session and GUI outbox retry does not double-wake", async () => {
  const f = await bridgeFixture("pc-bridge-incident")
  try {
    const first = await f.call("planner-incident.report", { session: f.session, stage: "review-operation", code: "UNAVAILABLE" })
    assert.equal(first.ok, true, first.code)
    await settle(() => f.native.syntheticInputs.length === 1, 3000, "incident wake admitted")
    const sent = f.native.syntheticInputs[0]
    assert.equal(sent.sessionID, f.session.id)
    assert.equal(sent.metadata.kind, "planner-incident")
    assert.equal(sent.metadata.stage, "review-operation")
    assert.equal(sent.delivery, "queue")
    assert.equal(sent.resume, true)
    assert.equal(JSON.stringify(sent).includes("wh1."), false)

    // Exact GUI outbox retry shape (gui.ts report loop re-sends identical stage/code until ok).
    const retry = await f.call("planner-incident.report", { session: f.session, stage: "review-operation", code: "UNAVAILABLE" })
    assert.equal(retry.ok, true)
    await grace(250)
    assert.equal(f.native.syntheticInputs.length, 1, "duplicate incident report never wakes twice")

    const withRef = await f.call("planner-incident.report", { session: f.session, stage: "approval-poll", code: "INCOMPLETE",
      reference: approvalReference(fixtureRef) })
    assert.equal(withRef.ok, true)
    await settle(() => f.native.syntheticInputs.length === 2, 3000, "second distinct incident wake admitted")
    assert.equal(f.native.syntheticInputs[1].sessionID, f.session.id)
    assert.equal(f.native.syntheticInputs[1].metadata.reference, approvalReference(fixtureRef))
  } finally {
    await f.close()
  }
})

test("TUI session identity: PlannerContinuation is transport-agnostic (terminal own-serve Session routes and admits identically)", async () => {
  const { root, projectDir } = await areaFixture("pc-tui-session")
  const sessionID = "ses_pc_tuiown"
  const tuiSession: Session = { key: "tui-own-serve\n" + sessionID, id: sessionID, server: "tui-own-serve",
    directory: projectDir, projectRoot: projectDir }
  const ref = makeRef()
  await (await deliveryFor(root, [projectDir])).request(sessionID, ref)
  const native = nativeStub(projectDir)
  const c = unitContinuation(root, projectDir, native)
  assert.equal(await c.wakeDecision(tuiSession, "changes-required", settledReceipt(ref.requestId, ref.project)), "admitted")
  assert.equal(native.syntheticInputs.length, 1)
  assert.equal(native.syntheticInputs[0].sessionID, sessionID)
  assert.equal(native.syntheticInputs[0].metadata.decision, "changes-required")
})

test("presentation-core bridge: hung synthetic never blocks panel answer, later commands or core.dispose (no reservation deadlock)", async () => {
  const f = await bridgeFixture("pc-bridge-hang")
  f.native.setBehavior("hang")
  try {
    await (await deliveryFor(f.root, [f.projectDir])).request(f.session.id, fixtureRef)
    const opened = await f.call("review.open", { session: f.session, requestId: fixtureRef.requestId,
      requestDigest: fixtureRef.requestDigest, packetDigest: fixtureRef.packetDigest })
    assert.equal(opened.ok, true)
    const start = Date.now()
    const answered = await f.call("review.answer", { session: f.session, handle: opened.handle, choice: "approve", comments: [] })
    assert.equal(answered.ok, true)
    assert.ok(Date.now() - start < 500, `panel answer returned promptly (${Date.now() - start}ms) despite hung wake`)
    await settle(() => f.native.syntheticInputs.length === 1, 2000, "background wake reached synthetic")

    // While synthetic is still hanging, Controller reservation is free for subsequent commands.
    const reopened = await f.call("review.open", { session: f.session, requestId: fixtureRef.requestId,
      requestDigest: fixtureRef.requestDigest, packetDigest: fixtureRef.packetDigest })
    assert.equal(reopened.ok, true, `new open after answer is not BUSY/deadlocked (${reopened.code})`)
    const status = await f.call("review.status", { session: f.session })
    assert.equal(status.ok, true)

    const closeStart = Date.now()
    await f.close()
    assert.ok(Date.now() - closeStart < 1000, "core.dispose completes without waiting on hung wake")
  } finally {
    f.native.setBehavior("ok")
  }
})
