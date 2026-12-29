// SPDX-License-Identifier: AGPL-3.0-only
// Owner model selection: custody CAS/cold-reopen persistence, capability/vision/tools fail-closed
// validation, canonical derived profile/task/manifest/plan publication with gate and edge
// preservation, retry idempotency, deployment model binding (WProfile.model, not session.model),
// panel DOM UI and full single-bridge presentation-core integration (registered + automatic paths).
// All native/service HTTP surfaces are explicit doubles; zero live model calls.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import { createRoot } from "solid-js"
import { parseHTML } from "linkedom"
import { isLosslessNumber } from "lossless-json"
import { contextJSON } from "../src/native-context-codec.js"
import { exactJSON } from "../src/strict-json.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { LinuxProtectedFiles } from "../src/protected.js"
import { NativeOwnerOrder } from "../src/native-owner-order.js"
import { credential } from "../src/helper.js"
import { AutomaticApprovalClients, approvalClientDirectory } from "../src/automatic-approval.js"
import { provisionHarnessExecutionDeployment } from "../src/primary-bootstrap.js"
import { decodeNativeExecutionDeployment } from "../src/native-initial.js"
import { buildPreparedVerification } from "../src/project-preparation.js"
import { reply } from "../src/contracts.js"
import { createPresentationCore } from "../src/presentation-core.js"
import { ownerOrderPanel } from "../src/owner-order-panel.js"
import {
  NativeOwnerModelSelection, OwnerModelHold, OWNER_MODEL_MESSAGES, applyOwnerModelPreference,
  buildOwnerModelPanelState, selectOwnerModelPreference, type OwnerModelChoice, type OwnerModelPorts,
} from "../src/owner-model-selection.js"

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`
const hash = (raw: string) => createHash("sha256").update(raw, "utf8").digest("hex")
const pause = () => new Promise(resolve => setImmediate(resolve))
const refOf = (record: any) => ({ family: record.family, key: record.key, digest: hash(contextJSON(record)) })
const basis = { algorithm: "sha1", hex: "a".repeat(40) }

const providerModel = (providerID: string, mid: string, name: string, opts: { vision?: boolean; tools?: boolean; enabled?: boolean; baseURL?: string; variants?: Array<{ id: string; settings?: Record<string, unknown> }> } = {}) => ({
  id: mid, modelID: mid, providerID, name,
  enabled: opts.enabled ?? true,
  capabilities: { tools: opts.tools ?? true, input: opts.vision ? ["text", "image"] : ["text"], output: ["text"] },
  variants: opts.variants ?? [],
  limit: { context: 128000, output: 16384 },
  settings: { baseURL: opts.baseURL ?? "http://127.0.0.1:19101/v1" },
  cost: [], status: "active", time: { released: 1 },
})

const defaultInventory = () => [
  providerModel("planner-prov", "planner-text", "Planner Text", { vision: false, baseURL: "http://127.0.0.1:19101/v1" }),
  providerModel("vision-prov", "vision-pro", "Vision Pro", { vision: true, baseURL: "http://127.0.0.1:19102/v1", variants: [{ id: "high", settings: {} }] }),
  providerModel("alt-prov", "alt-tools", "Alt Tools", { vision: false, baseURL: "http://127.0.0.1:19103/v1" }),
  providerModel("no-tools-prov", "no-tools", "No Tools", { tools: false, vision: true }),
  providerModel("disabled-prov", "disabled-m", "Disabled Model", { enabled: false, vision: true }),
]

function nativeStub(opts: { sessionModel?: { providerID: string; id: string; variant?: string } | undefined } = {}) {
  const sessionModel = "sessionModel" in opts ? opts.sessionModel : { providerID: "planner-prov", id: "planner-text", variant: "default" }
  const calls: string[] = []
  const workRootRef = { directory: "" }
  return {
    calls, workRootRef,
    native: {
      session: {
        get: async ({ sessionID }: { sessionID: string }) => {
          calls.push("session.get")
          return { id: sessionID, location: { directory: workRootRef.directory }, model: sessionModel, cost: 0 }
        },
        create: async () => { calls.push("session.create"); throw new Error("model session creation forbidden in selection") },
        prompt: async () => { calls.push("session.prompt"); throw new Error("model prompt forbidden") },
      },
      model: {
        list: async () => { calls.push("model.list"); return { data: defaultInventory() } },
        default: async () => { calls.push("model.default"); return { data: sessionModel ? { providerID: sessionModel.providerID, id: sessionModel.id } : undefined } },
      },
      config: {
        get: async () => {
          calls.push("config.get")
          return [{ type: "document", info: {
            compaction: { auto: true, background: false, keep: { tokens: 2048 }, buffer: 1024 },
            experimental: { background_compaction: false },
          } }]
        },
      },
    } as unknown as OwnerModelPorts["native"],
  }
}

function wProfilePayload(modelChoice: OwnerModelChoice) {
  return {
    nativeProfileId: "writhelm-preparation-v1", qualificationEvidence: [],
    model: { providerId: modelChoice.providerID, modelId: modelChoice.id, variant: modelChoice.variant },
    route: `native:${modelChoice.providerID}:${modelChoice.id}`, effort: "native-default", contextTokens: 128000,
    outputReserveTokens: 8192, toolReserveTokens: 8192, compactionReserveTokens: 8192,
    compactionPolicyId: "native-foreground-v1", requestAccountingProfileId: "native-request-v1",
    executionAssurance: "E-COOP-1",
    permissions: ["read", "glob", "grep", "edit", "shell", "question"].map(tool => ({ tool, scope: "workspace", action: "allow" })),
    platform: "linux", qualification: "unqualified",
  }
}

function miniService(origin: string, storeId: string, projectId: string, controllerId: string, allowedTokens: string[]) {
  const records = new Map<string, { record: any; digest: string }>()
  const mutableHeads = new Map<string, { generation: number; payload: any }>()
  const receipts = new Map<string, { raw: string; reply: any }>()
  const attemptsByPlan = new Map<string, string[]>()
  const knowledgeV1 = new Map<string, any>()
  const stats = { commands: 0, commandRequests: 0, reads: 0, nativeCalls: 0 }
  const keyOf = (family: string, key: any) => family + "|" + contextJSON(key)
  const num = (v: any): number | null => v === null || v === undefined ? null : isLosslessNumber(v) ? Number(v.value) : Number(v)

  const putRecord = (family: string, key: any, payload: any) => {
    const record = { formatVersion: 1, family, key, payload }
    const digest = hash(contextJSON(record))
    records.set(keyOf(family, key), { record, digest })
    return { record, digest }
  }

  const dispatchContextFor = (planId: string) => {
    const entry = [...records.values()].find(r => r.record.family === "dispatch-plans" && r.record.key.id === planId)
    if (!entry) throw new Error("unknown plan " + planId)
    const plan = entry.record, planPayload = plan.payload
    const outEntries = planPayload.entries.map((pe: any) => {
      const taskRow = records.get(keyOf("task-revisions", pe.task))?.record
      if (!taskRow) throw new Error("missing task in dispatchContextFor")
      const selectionJSON = contextJSON({
        task: pe.task, manifest: pe.manifest, profile: pe.profile,
        resources: pe.resources.map((r: any) => ({ resource: r, expectedGeneration: null })), reviewSubjects: [],
      })
      return {
        preparationId: pe.preparationId, startId: pe.startId,
        taskJSON: contextJSON(taskRow), selectionJSON, closedJSON: null,
        claimsAvailable: true, futureReady: false,
      }
    })
    return {
      formatVersion: 1, basis, planJSON: contextJSON(plan), entries: outEntries,
      activeAssignments: [], attemptsJSON: attemptsByPlan.get(planId) ?? [],
    }
  }

  const jsonResponse = (body: unknown, status = 200) => new Response(contextJSON(body), { status, headers: { "Content-Type": "application/json" } })

  const handleReads = (body: any) => {
    stats.reads++
    const op = body.operation, subject = body.subject, fmt = num(body.formatVersion)
    if (fmt === 1) {
      if (op === "read_resolution" || op === "read_request") {
        const found = knowledgeV1.get(op + ":" + subject?.id)
        if (!found) return jsonResponse({ formatVersion: 1, kind: "error", code: "NOT_FOUND" }, 404)
        return jsonResponse({ formatVersion: 1, kind: "read", operation: op, basis, data: { record: found } })
      }
      return jsonResponse({ formatVersion: 1, kind: "error", code: "INVALID_INPUT" }, 400)
    }
    if (fmt !== 2 || body.projectId !== projectId) return jsonResponse({ formatVersion: 2, kind: "error", code: "INVALID_INPUT" }, 400)
    const family = String(op).replace(/^read_/, "").replace(/_/g, "-")
    if (op === "list_work_records") {
      const items: any[] = []
      if (subject.family === "task-heads") {
        for (const [taskId, h] of mutableHeads) {
          if (subject.taskId !== null && subject.taskId !== taskId) continue
          items.push({ family: "task-heads", key: { projectId, taskId }, generation: h.generation })
        }
      } else {
        for (const r of records.values()) {
          if (r.record.family !== subject.family) continue
          items.push({ family: subject.family, key: r.record.key, digest: r.digest })
        }
      }
      return jsonResponse({ formatVersion: 2, kind: "read", operation: op, basis,
        data: { items, nextCursor: null, complete: true, snapshotId: id(999) } })
    }
    if (subject?.generation !== undefined) {
      const head = mutableHeads.get(subject.key?.taskId)
      if (!head || head.generation !== num(subject.generation)) return jsonResponse({ formatVersion: 2, kind: "error", code: "STALE_GENERATION" }, 409)
      return jsonResponse({ formatVersion: 2, kind: "read", operation: op, basis, data: { formatVersion: 1, family, key: subject.key, payload: head.payload } })
    }
    const row = records.get(keyOf(family, subject?.key))
    if (!row) return jsonResponse({ formatVersion: 2, kind: "error", code: "INVALID_REFERENCE" }, 404)
    if (row.digest !== subject.digest) return jsonResponse({ formatVersion: 2, kind: "error", code: "DIGEST_MISMATCH" }, 409)
    return jsonResponse({ formatVersion: 2, kind: "read", operation: op, basis, data: row.record })
  }

  const handleCommands = (raw: string) => {
    stats.commandRequests++
    const cmd = exactJSON(raw, () => { throw new Error("bad command json") }) as any
    const prior = receipts.get(cmd.requestKey)
    if (prior) {
      if (prior.raw !== raw) return jsonResponse({ formatVersion: 1, kind: "error", code: "IDENTITY_CONFLICT" }, 409)
      return jsonResponse({ ...prior.reply, commandReplayed: true })
    }
    stats.commands++
    let resultKey: any = null
    let rejectCode: string | undefined
    const data = cmd.payload?.data
    switch (cmd.operation) {
      case "create_profile": {
        const k = keyOf("profiles", cmd.payload.key)
        if (records.has(k)) rejectCode = "DUPLICATE_ID"
        else putRecord("profiles", cmd.payload.key, data)
        resultKey = cmd.payload.key
        break
      }
      case "create_task_revision": {
        const k = keyOf("task-revisions", cmd.payload.key)
        const vp = cmd.payload.newVerificationPlan
        if (records.has(k)) { rejectCode = "DUPLICATE_ID"; break }
        if (!vp || contextJSON(vp.data.task) !== contextJSON(cmd.payload.key) ||
          contextJSON(data.verificationPlan) !== contextJSON(vp.key) ||
          (data.state === "executable" && !(data.approvedDesign?.length > 0))) {
          rejectCode = "INVALID_REFERENCE"; break
        }
        putRecord("verification-plans", vp.key, vp.data)
        putRecord("task-revisions", cmd.payload.key, data)
        resultKey = cmd.payload.key
        break
      }
      case "pin_input_manifest": {
        const k = keyOf("input-manifests", cmd.payload.key)
        if (records.has(k)) { rejectCode = "DUPLICATE_ID"; break }
        if (!Array.isArray(data.knownGaps) || data.knownGaps.length !== 0) { rejectCode = "BLOCKED_INPUT"; break }
        putRecord("input-manifests", cmd.payload.key, data)
        resultKey = cmd.payload.key
        break
      }
      case "set_task_head": {
        const taskId = cmd.payload.key.taskId, prev = mutableHeads.get(taskId)
        const currentGen = prev ? prev.generation : null
        if (num(cmd.payload.expectedGeneration) !== currentGen) { rejectCode = "STALE_GENERATION"; break }
        const gen = currentGen === null ? 0 : currentGen + 1
        mutableHeads.set(taskId, { generation: gen, payload: { generation: gen, title: cmd.payload.title, draft: cmd.payload.draft, executable: cmd.payload.executable } })
        resultKey = cmd.payload.key
        break
      }
      case "record_dispatch_plan": {
        const p = cmd.payload, v = num(p.formatVersion)
        const key = { projectId, id: p.planId }
        if (records.has(keyOf("dispatch-plans", key))) { rejectCode = "DUPLICATE_ID"; break }
        const hasFuture = p.entries.some((e: any) => Array.isArray(e.futureDependencies) && e.futureDependencies.length > 0)
        const checks = Array.isArray(p.candidateChecks) ? p.candidateChecks : []
        if (v !== (checks.length ? 3 : hasFuture ? 2 : 1)) { rejectCode = "INVALID_INPUT"; break }
        const allPrep = new Set([...records.values()].filter(r => r.record.family === "dispatch-plans").flatMap(r => r.record.payload.entries.flatMap((e: any) => [e.preparationId, e.startId])))
        const seenIds = new Set<string>()
        for (const e of p.entries) {
          if (allPrep.has(e.preparationId) || allPrep.has(e.startId) || seenIds.has(e.preparationId) || seenIds.has(e.startId)) { rejectCode = "DUPLICATE_ID"; break }
          seenIds.add(e.preparationId); seenIds.add(e.startId)
          const taskRow = records.get(keyOf("task-revisions", e.task))
          const manifestRow = records.get(keyOf("input-manifests", e.manifest.key))
          const profileRow = records.get(keyOf("profiles", e.profile))
          if (!taskRow || !manifestRow || !profileRow || manifestRow.digest !== e.manifest.digest ||
            contextJSON(taskRow.record.payload.executionProfile) !== contextJSON(e.profile) ||
            contextJSON(manifestRow.record.payload.task) !== contextJSON(e.task) ||
            contextJSON(manifestRow.record.payload.base) !== contextJSON(taskRow.record.payload.base)) { rejectCode = "INVALID_REFERENCE"; break }
          if (v === 1 && e.futureDependencies !== undefined) { rejectCode = "INVALID_INPUT"; break }
          if (v >= 2) {
            if (!Array.isArray(e.futureDependencies)) { rejectCode = "INVALID_INPUT"; break }
            for (const fd of e.futureDependencies) {
              if (!records.has(keyOf("task-revisions", fd.producer)) || fd.readiness !== "implemented") { rejectCode = "INVALID_REFERENCE"; break }
            }
          }
          if (rejectCode) break
        }
        if (!rejectCode) {
          putRecord("dispatch-plans", key, p)
          resultKey = key
        }
        break
      }
      default: rejectCode = "INVALID_INPUT"
    }
    const replyObj = rejectCode
      ? { formatVersion: 1, kind: "settled", identity: { operation: cmd.operation, projectId, requestKey: cmd.requestKey },
          outcome: { kind: "rejected", code: rejectCode }, commandReplayed: false }
      : { formatVersion: 1, kind: "settled", identity: { operation: cmd.operation, projectId, requestKey: cmd.requestKey },
          outcome: { kind: "success", result: { key: resultKey, generation: null, digest: hash("result:" + contextJSON(resultKey)) } }, commandReplayed: false }
    receipts.set(cmd.requestKey, { raw, reply: replyObj })
    return jsonResponse(replyObj, rejectCode ? 409 : 200)
  }

  const principalByToken = new Map<string, string>()
  const handleNative = (req: any, headers: Headers, serviceProof: string) => {
    stats.nativeCalls++
    assert.equal(headers.get("X-Writhelm-Native-Proof"), serviceProof)
    if (req.operation === "identity") {
      const token = String(headers.get("Authorization") ?? "").replace(/^Bearer /, "")
      assert.ok(allowedTokens.includes(token))
      return jsonResponse({
        formatVersion: 1, storeId, projectId, controllerId, nativeHostId: hostIdRef.id,
        principalId: principalByToken.get(token) ?? id(208), credentialId: token.split(".")[2], scope: "controller",
        delegationId: null, assignmentId: null, executionGeneration: null,
      })
    }
    if (req.operation === "dispatch-context") return jsonResponse(dispatchContextFor(req.planId))
    return jsonResponse({ formatVersion: 1, kind: "error", code: "INVALID_INPUT" }, 400)
  }
  const hostIdRef = { id: id(209) }
  const makeFetcher = (serviceProof: string): typeof fetch => async (input: any, init?: any) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    assert.equal(init?.method, "POST")
    const raw = String(init.body)
    if (url === origin + "/api/v1/reads" || url === origin + "/api/v1/commands") {
      const token = String(headers.get("Authorization") ?? "").replace(/^Bearer /, "")
      assert.ok(allowedTokens.includes(token), "allowed bearer token required on HTTP calls")
    }
    if (url === origin + "/api/v1/reads") return handleReads(exactJSON(raw, () => { throw new Error("bad read json") }))
    if (url === origin + "/api/v1/commands") return handleCommands(raw)
    if (url === origin + "/internal/native/v1") return handleNative(exactJSON(raw, () => { throw new Error("bad native json") }), headers, serviceProof)
    throw new Error("unexpected URL " + url)
  }

  return {
    records, mutableHeads, putRecord, stats, knowledgeV1, attemptsByPlan, hostIdRef, principalByToken,
    fetcher: (serviceProof: string) => makeFetcher(serviceProof),
    dispatchContextFor,
  }
}

/** Build a realistic 2-task prepared graph in mini store + <deploymentRoot> custody. */
async function buildPreparedFixture() {
  const baseRoot = process.env.WRITHELM_NATIVE_TEST_ROOT
  assert.ok(baseRoot)
  const area = await fs.mkdtemp(path.join(baseRoot, "owner-model-"))
  await fs.chmod(area, 0o700)
  const work = path.join(area, "work"), deploymentRoot = path.join(area, "controller-runtime")
  await fs.mkdir(work, { mode: 0o700 })
  await fs.mkdir(deploymentRoot, { mode: 0o700 })

  const storeId = id(1), projectId = id(2), controllerId = id(5), hostId = id(209)
  const sessionID = "ses_owner_model_test"
  const origin = "http://127.0.0.1:19234"
  const ctrlCredId = id(21), principalId = id(208)
  const controllerToken = `wh1.${storeId}.${ctrlCredId}.${Buffer.alloc(32, 3).toString("base64url")}`
  const forbidden = [work]

  const svc = miniService(origin, storeId, projectId, controllerId, [controllerToken])
  const serviceProof = Buffer.alloc(32, 7).toString("base64url")
  svc.hostIdRef.id = hostId

  const approvalId = id(30), clauseRef = { kind: "clause", clauseId: id(31), documentId: id(32), revision: id(33) }
  svc.knowledgeV1.set("read_resolution:" + approvalId, {
    family: "resolutions", key: approvalId, payload: { answer: { kind: "approve" }, approved: [clauseRef] },
  })
  svc.knowledgeV1.set("read_request:" + approvalId, {
    family: "requests", key: approvalId,
    payload: { projectId, packet: { items: [{ target: clauseRef }], contexts: [], dependencies: [] } },
  })

  const plannerChoice: OwnerModelChoice = { providerID: "planner-prov", id: "planner-text", variant: null }
  const baseProfileKey = { projectId, profileId: id(40), revision: 0 }
  svc.putRecord("profiles", baseProfileKey, wProfilePayload(plannerChoice))

  const nativeCustody = new LinuxNativeCustody(path.join(deploymentRoot, "native"), forbidden)
  await nativeCustody.initialize()
  const scopeLite = { storeId, projectId, controllerId, sessionID }
  const taskIds = [id(50), id(51)]
  const intents = ["intent-task-1", "intent-task-2"]
  const taskKeys: any[] = [], manifestRefs: any[] = []

  for (let i = 0; i < 2; i++) {
    const intent = intents[i]!, taskId = taskIds[i]!
    const key = { projectId, taskId, revision: 0 }
    const input = {
      intentId: intent, projectIntentId: "project-intent-1", taskId, revision: "0",
      title: `Task ${i + 1}`, approvalRequestIds: [approvalId],
      objective: `Objective of task ${i + 1}`, scope: { read: "src", write: "src", decision: "code", exclusions: [] },
      constraints: ["Keep scope"], criteria: [`Criterion statement ${i + 1}`], escalation: ["Stop on ambiguity"],
      expectedOutput: "Verified patch", dependencies: [], assessmentRationale: "Approved scope",
    }
    const taskPrepKey = contextJSON([storeId, projectId, controllerId, sessionID, intent])
    await nativeCustody.retain("task-preparation", taskPrepKey, contextJSON(input))

    const selection = { references: [clauseRef], packets: new Map([[approvalId, [clauseRef]]]) }
    const built = buildPreparedVerification(scopeLite, input, selection, [], key)
    const manifestKey = { projectId, id: id(60 + i) }
    const base = { code: [{ repositoryId: id(70), commit: { algorithm: "sha1", hex: "b".repeat(40) }, tree: { algorithm: "sha1", hex: "c".repeat(40) }, dirtyContentDigest: null, retainedLocatorId: id(71) }], knowledgeManifestId: id(80 + i), knowledgeManifestDigest: hash(contextJSON({ m: i })) }
    const applicabilityKey = { projectId, id: id(90 + i), revision: 0 }
    const manifestPayload = {
      task: key, base, applicability: applicabilityKey,
      items: [{ source: { kind: "knowledge", reference: clauseRef }, mandatory: true, reason: input.assessmentRationale, exactFragments: [] }],
      declaredClosureAssessment: { kind: "knowledge", reference: clauseRef },
      knownGaps: [],
    }
    const manifestEnsured = svc.putRecord("input-manifests", manifestKey, manifestPayload)
    svc.putRecord("task-revisions", key, {
      kind: "implementation", state: "executable", objective: input.objective, base, scope: input.scope,
      constraints: input.constraints, dependencies: [], criteria: built.criteria, escalation: input.escalation,
      expectedOutput: input.expectedOutput, executionProfile: baseProfileKey, verificationPlan: built.verificationKey,
      approvedDesign: built.approved, unresolved: [],
    })
    svc.putRecord("verification-plans", built.verificationKey, built.verification)
    await nativeCustody.retain("prepared-task", taskPrepKey, contextJSON({
      result: { kind: "task-prepared", task: key, manifest: { family: "input-manifests", key: manifestKey, digest: manifestEnsured.digest }, profile: baseProfileKey },
      dependencies: [],
    }))
    taskKeys.push(key)
    manifestRefs.push({ family: "input-manifests", key: manifestKey, digest: manifestEnsured.digest })
  }

  const planId = id(100)
  svc.putRecord("dispatch-plans", { projectId, id: planId }, {
    formatVersion: 1, projectId, planId, controllerId,
    entries: taskKeys.map((task, i) => ({
      task, manifest: manifestRefs[i], profile: baseProfileKey,
      resources: [{ projectId, resourceId: id(110 + i) }],
      preparationId: id(120 + i), startId: id(130 + i),
    })),
  })

  const areaPrivate = path.join(area, "private")
  await fs.mkdir(areaPrivate, { mode: 0o700 })
  const orderCustody = new LinuxNativeCustody(path.join(areaPrivate, "owner-orders"), forbidden)
  await orderCustody.initialize()
  const scope = { storeId, projectId, controllerId, sessionID }
  const order = new NativeOwnerOrder(orderCustody, scope)
  const planRow = svc.records.get("dispatch-plans|" + contextJSON({ projectId, id: planId }))!
  const tasks = taskKeys.map((key, i) => ({
    taskJSON: contextJSON(refOf(svc.records.get("task-revisions|" + contextJSON(key))!.record)),
    after: i === 1 ? [taskIds[0]!] : [],
  }))
  await order.propose({ proposalId: id(140), planRefJSON: contextJSON(refOf(planRow.record)), tasks })
  const pending = (await order.pending())!

  const selStoreCustody = new LinuxNativeCustody(path.join(areaPrivate, "owner-model-selection"), forbidden)
  await selStoreCustody.initialize()
  const cmdStoreCustody = new LinuxNativeCustody(path.join(areaPrivate, "owner-model-commands"), forbidden)
  await cmdStoreCustody.initialize()
  const selectionStore = new NativeOwnerModelSelection(selStoreCustody, scope)
  const deployment = new LinuxNativeCustody(path.join(deploymentRoot, "bootstrap"), forbidden)
  await deployment.initialize()

  const nativeBundle = nativeStub()
  nativeBundle.workRootRef.directory = work
  const svcFetcher = svc.fetcher(serviceProof)
  const ports: OwnerModelPorts = {
    native: nativeBundle.native,
    selectionStore,
    commandStore: cmdStoreCustody,
    storeId, projectId, controllerId, sessionID, workRoot: work,
    origin, token: controllerToken, deploymentRoot,
    service: {
      dispatchContext: async (token: string, planId: string) => {
        assert.equal(token, controllerToken)
        const frame = svc.dispatchContextFor(planId)
        // Exercise the real NativeRuntimeClient decoder contract via its closed fields.
        assert.equal(frame.formatVersion, 1)
        return frame as unknown as Record<string, any>
      },
    },
    forbidden, fetcher: svcFetcher,
  }

  const mkRecords = (p: NonNullable<Awaited<ReturnType<NativeOwnerOrder["pending"]>>>) =>
    p.selection.tasks.map(t => {
      const key = JSON.parse(t.taskJSON).key
      return contextJSON({ formatVersion: 2, kind: "read", operation: "read_task_revisions", basis, data: svc.records.get("task-revisions|" + contextJSON(key))!.record })
    })

  return { area, areaPrivate, work, deploymentRoot, storeId, projectId, controllerId, sessionID, origin, controllerToken, serviceProof, forbidden,
    svc, order, pending, selectionStore, cmdStoreCustody, deployment, nativeBundle, ports, plannerChoice, baseProfileKey, taskIds, taskKeys, mkRecords }
}

test("NativeOwnerModelSelection persists across cold reopen, enforces CAS and content-addressed decisions", async () => {
  const baseRoot = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(baseRoot)
  const area = await fs.mkdtemp(path.join(baseRoot, "model-store-")); await fs.chmod(area, 0o700)
  const forbidden = [path.join(area, "work")]; await fs.mkdir(forbidden[0]!, { mode: 0o700 })
  const scope = { storeId: id(1), projectId: id(2), controllerId: id(3), sessionID: "ses_store_cold" }
  const dir = path.join(area, "selection-custody")
  const s1 = new LinuxNativeCustody(dir, forbidden); await s1.initialize()
  const store1 = new NativeOwnerModelSelection(s1, scope)
  assert.equal(await store1.read(), undefined)
  assert.equal(await store1.readApplied(), undefined)

  const global: OwnerModelChoice = { providerID: "vision-prov", id: "vision-pro", variant: null }
  const applied1 = await store1.apply(null, { global, tasks: { [id(9)]: { model: null, requireVision: true } } })
  assert.match(applied1.digest, /^[a-f0-9]{64}$/)

  const s2 = new LinuxNativeCustody(dir, forbidden); await s2.initialize()
  const store2 = new NativeOwnerModelSelection(s2, scope)
  const readBack = await store2.read()
  assert.equal(readBack?.digest, applied1.digest)
  assert.deepEqual(readBack?.preference.global, global)

  await assert.rejects(store2.apply(applied1.digest + "0", { global, tasks: {} }),
    (e: any) => e instanceof OwnerModelHold && e.code === "OWNER_MODEL_STALE" && e.stale)
  const otherGlobal: OwnerModelChoice = { providerID: "alt-prov", id: "alt-tools", variant: null }
  const applied2 = await store2.apply(applied1.digest, { global: otherGlobal, tasks: {} })
  await assert.rejects(store1.apply(applied1.digest, { global, tasks: {} }),
    (e: any) => e instanceof OwnerModelHold && e.code === "OWNER_MODEL_STALE")
  assert.equal((await store1.read())?.digest, applied2.digest)

  await store2.markApplied("b".repeat(64))
  assert.deepEqual(await store1.readApplied(), { decisionDigest: "b".repeat(64) })
  await store2.markApplied("c".repeat(64))
  assert.deepEqual(await store1.readApplied(), { decisionDigest: "c".repeat(64) })
})

test("model preference validation enforces inventory, variant, tools and vision without model calls or canonical writes", async () => {
  const f = await buildPreparedFixture()
  const call = (input: Parameters<typeof selectOwnerModelPreference>[2]) =>
    selectOwnerModelPreference(f.ports, f.pending, input)

  const planner = { providerID: "planner-prov", id: "planner-text", variant: null }
  const vision = { providerID: "vision-prov", id: "vision-pro", variant: null }
  const alt = { providerID: "alt-prov", id: "alt-tools", variant: null }

  const beforeState: any = await buildOwnerModelPanelState(f.ports, f.order, f.pending, f.mkRecords(f.pending))
  assert.equal(beforeState.available, true)
  assert.deepEqual(beforeState.global, planner)
  assert.equal(beforeState.options.some((o: any) => o.choice.providerID === "disabled-prov"), false)
  assert.equal(beforeState.options.find((o: any) => o.choice.id === "vision-pro").vision, true)
  assert.equal(beforeState.options.find((o: any) => o.choice.id === "planner-text").vision, false)

  await assert.rejects(call({ proposalDigest: f.pending.proposalDigest, expectedModelDigest: "", scope: "global", model: { providerID: "disabled-prov", id: "disabled-m", variant: null } }),
    (e: any) => e instanceof OwnerModelHold && e.code === "MODEL_UNAVAILABLE")
  await assert.rejects(call({ proposalDigest: f.pending.proposalDigest, expectedModelDigest: "", scope: "global", model: { providerID: "no-such", id: "m", variant: null } }),
    (e: any) => e instanceof OwnerModelHold && e.code === "MODEL_UNAVAILABLE")
  await assert.rejects(call({ proposalDigest: f.pending.proposalDigest, expectedModelDigest: "", scope: "global", model: { providerID: "vision-prov", id: "vision-pro", variant: "missing" } }),
    (e: any) => e instanceof OwnerModelHold && e.code === "MODEL_VARIANT_UNAVAILABLE")
  await assert.rejects(call({ proposalDigest: f.pending.proposalDigest, expectedModelDigest: "", scope: "global", model: { providerID: "no-tools-prov", id: "no-tools", variant: null } }),
    (e: any) => e instanceof OwnerModelHold && e.code === "MODEL_TOOLS_UNSUPPORTED")
  assert.equal(f.svc.stats.commands, 0)

  const g1 = await call({ proposalDigest: f.pending.proposalDigest, expectedModelDigest: "", scope: "global", model: alt })
  await call({ proposalDigest: f.pending.proposalDigest, expectedModelDigest: g1.digest, scope: "task", taskId: f.taskIds[1]!, model: vision, requireVision: true })
  const view1: any = await buildOwnerModelPanelState(f.ports, f.order, (await f.order.pending())!, f.mkRecords(f.pending))
  assert.deepEqual(view1.global, alt)
  assert.deepEqual(view1.tasks[f.taskIds[1]!].effective, vision)
  assert.deepEqual(view1.tasks[f.taskIds[0]!].effective, alt)

  const curDigest = async () => (await f.selectionStore.read())?.digest ?? ""
  await assert.rejects(call({ proposalDigest: f.pending.proposalDigest, expectedModelDigest: await curDigest(), scope: "task", taskId: f.taskIds[1]!, model: alt, requireVision: true }),
    (e: any) => e instanceof OwnerModelHold && e.code === "MODEL_CAPABILITY_MISMATCH")

  // Task 0 inherits global `alt` (non-vision) and has requireVision=false; make it requireVision=true while
  // inheriting `alt` -> refused; set vision on task 0 explicitly then requireVision=true works, and
  // switching global to non-vision does NOT block because task 0 has explicit model (not inheriting).
  await assert.rejects(call({ proposalDigest: f.pending.proposalDigest, expectedModelDigest: await curDigest(), scope: "task", taskId: f.taskIds[0]!, model: null, requireVision: true }),
    (e: any) => e instanceof OwnerModelHold && e.code === "MODEL_CAPABILITY_MISMATCH")
  await call({ proposalDigest: f.pending.proposalDigest, expectedModelDigest: await curDigest(), scope: "task", taskId: f.taskIds[0]!, model: vision, requireVision: true })
  await assert.rejects(call({ proposalDigest: f.pending.proposalDigest, expectedModelDigest: await curDigest(), scope: "task", taskId: f.taskIds[0]!, model: alt, requireVision: true }),
    (e: any) => e instanceof OwnerModelHold && e.code === "MODEL_CAPABILITY_MISMATCH")

  await assert.rejects(call({ proposalDigest: "0".repeat(64), expectedModelDigest: await curDigest(), scope: "global", model: vision }),
    (e: any) => e instanceof OwnerModelHold && e.code === "OWNER_ORDER_PROPOSAL_CHANGED" && e.stale)

  assert.equal(f.svc.stats.commands, 0)
  assert.equal(f.nativeBundle.calls.filter(c => c === "session.prompt" || c === "session.create").length, 0)
})

test("provisionHarnessExecutionDeployment binds canonical WProfile.model and baseURL even when session model differs", async () => {
  const f = await buildPreparedFixture()
  const target: OwnerModelChoice = { providerID: "vision-prov", id: "vision-pro", variant: "high" }
  const key = { projectId: f.projectId, profileId: id(401), revision: 0 }
  const profileRecord = { formatVersion: 1, family: "profiles", key, payload: wProfilePayload(target) }
  const res = await provisionHarnessExecutionDeployment({
    root: f.deploymentRoot, projectId: f.projectId, forbiddenAreas: f.forbidden, sessionID: f.sessionID,
    workRoot: f.work, profileRecordJSON: contextJSON(profileRecord),
  }, f.nativeBundle.native)
  assert.equal(res.kind, "deployment-provisioned")
  const executionJSON = await f.deployment.read("execution-profile", contextJSON(key))
  assert.ok(executionJSON)
  const decoded = decodeNativeExecutionDeployment(contextJSON(profileRecord), executionJSON)
  assert.equal(decoded.selected.providerID, "vision-prov")
  assert.equal(decoded.selected.id, "vision-pro")
  assert.equal(decoded.selected.variant, "high")
  assert.equal(decoded.d.baseURL, "http://127.0.0.1:19102/v1")
  assert.equal(f.nativeBundle.calls.includes("session.create"), false)
  assert.equal(f.nativeBundle.calls.includes("session.prompt"), false)

  const badPayload = wProfilePayload({ providerID: "disabled-prov", id: "disabled-m", variant: null })
  await assert.rejects(provisionHarnessExecutionDeployment({
    root: f.deploymentRoot, projectId: f.projectId, forbiddenAreas: f.forbidden, sessionID: f.sessionID,
    workRoot: f.work, profileRecordJSON: contextJSON({ formatVersion: 1, family: "profiles", key: { projectId: f.projectId, profileId: id(402), revision: 0 }, payload: badPayload }),
  }, f.nativeBundle.native))
})

test("applyOwnerModelPreference derives canonical profiles/tasks/manifests/plan, preserves gates and after edges, and is retry-idempotent", async () => {
  const f = await buildPreparedFixture()
  const vision: OwnerModelChoice = { providerID: "vision-prov", id: "vision-pro", variant: null }
  const alt: OwnerModelChoice = { providerID: "alt-prov", id: "alt-tools", variant: null }
  const vision1 = await selectOwnerModelPreference(f.ports, f.pending, {
    proposalDigest: f.pending.proposalDigest, expectedModelDigest: "", scope: "global", model: vision,
  })
  await selectOwnerModelPreference(f.ports, f.pending, {
    proposalDigest: f.pending.proposalDigest, expectedModelDigest: vision1.digest, scope: "task", taskId: f.taskIds[1]!, model: alt, requireVision: false,
  })

  // Cold-reopen selection store before applying.
  const coldSelectionCustody = new LinuxNativeCustody(path.join(f.areaPrivate, "owner-model-selection"), f.forbidden)
  await coldSelectionCustody.initialize()
  f.ports = { ...f.ports, selectionStore: new NativeOwnerModelSelection(coldSelectionCustody, {
    storeId: f.storeId, projectId: f.projectId, controllerId: f.controllerId, sessionID: f.sessionID }) }

  // Inject one transient 503 on record_dispatch_plan after profiles/tasks/manifests already published.
  let failNextPlan = true
  const baseFetcher = f.ports.fetcher!
  const flakyFetcher: typeof fetch = async (input, init) => {
    const url = String(input), bodyText = init?.body ? String(init.body) : ""
    if (url === f.origin + "/api/v1/commands" && bodyText.includes('"record_dispatch_plan"') && failNextPlan) {
      failNextPlan = false
      return new Response('{"formatVersion":1,"kind":"error","code":"UNAVAILABLE"}', { status: 503 })
    }
    return baseFetcher(input, init)
  }
  const flakyPorts: OwnerModelPorts = { ...f.ports, fetcher: flakyFetcher }

  await assert.rejects(applyOwnerModelPreference(flakyPorts, f.order, f.pending, f.mkRecords(f.pending)),
    (e: any) => e instanceof OwnerModelHold && e.code === "MODEL_COMMAND_HELD")

  assert.equal(await f.order.current().then(() => "selected", (e: any) => e?.code), "OWNER_ORDER_REQUIRED")
  assert.equal((await f.order.pending())!.selection.proposalId, f.pending.selection.proposalId)

  const freshPending = (await f.order.pending())!
  const result = await applyOwnerModelPreference(flakyPorts, f.order, freshPending, f.mkRecords(freshPending))
  assert.equal(result.mode, "derived")
  if (result.mode !== "derived") throw new Error("unreachable")
  const selected = await f.order.select(result.proposalId, result.proposalDigest, result.expectedDecision)
  await f.selectionStore.updatePreference(current => ({ global: current?.global ?? result.global, tasks: result.taskPreferences }))
  await f.selectionStore.markApplied(selected.decisionDigest)

  const current = await f.order.current()
  assert.equal(current.selection.proposalId, result.proposalId)
  assert.notEqual(current.selection.planRefJSON, f.pending.selection.planRefJSON)
  assert.equal(current.selection.tasks.length, 2)

  for (const task of current.selection.tasks) {
    await f.order.admit(current.selection.planRefJSON, task.taskJSON, async () => "started")
  }

  const newPlanId = JSON.parse(current.selection.planRefJSON).key.id
  const derivedFrame = f.svc.dispatchContextFor(newPlanId)
  const derivedPlan = JSON.parse(derivedFrame.planJSON)
  assert.equal(derivedPlan.payload.entries.length, 2)
  const modelsByObjective = new Map<string, string>()
  for (const pe of derivedPlan.payload.entries) {
    const taskRow = f.svc.records.get("task-revisions|" + contextJSON(pe.task))!.record
    assert.equal(contextJSON(taskRow.payload.executionProfile), contextJSON(pe.profile))
    assert.ok(!f.taskIds.includes(pe.task.taskId), "overridden tasks use fresh taskIds")
    const profileRow = f.svc.records.get("profiles|" + contextJSON(pe.profile))!.record
    const executionJSON = await f.deployment.read("execution-profile", contextJSON(pe.profile))
    assert.ok(executionJSON, "execution-profile present at derived profile key for NativeInitialStart")
    const decoded = decodeNativeExecutionDeployment(contextJSON(profileRow), executionJSON)
    assert.equal(decoded.selected.id, profileRow.payload.model.modelId)
    modelsByObjective.set(String(taskRow.payload.objective), decoded.selected.id)
  }
  assert.equal(modelsByObjective.get("Objective of task 1"), "vision-pro")
  assert.equal(modelsByObjective.get("Objective of task 2"), "alt-tools")

  // Gate reasons/independence preserved from authoritative original verification plan.
  const allVp = [...f.svc.records.values()].filter(r => r.record.family === "verification-plans").map(r => r.record)
  for (const t of current.selection.tasks) {
    const ref = JSON.parse(t.taskJSON)
    const taskRow = f.svc.records.get("task-revisions|" + contextJSON(ref.key))!.record
    const origTask = [f.taskKeys[0], f.taskKeys[1]]
      .map(k => f.svc.records.get("task-revisions|" + contextJSON(k))!.record)
      .find(r => r.payload.objective === taskRow.payload.objective)!
    const origVp = allVp.find(r => contextJSON(r.key) === contextJSON(origTask.payload.verificationPlan))!
    const vp = allVp.find(r => contextJSON(r.key) === contextJSON(taskRow.payload.verificationPlan))!
    assert.deepEqual(vp.payload.criteria.map((c: any) => c.statement).sort(), origVp.payload.criteria.map((c: any) => c.statement).sort())
    assert.equal(JSON.stringify(vp.payload.gates.map((g: any) => [g.reason, g.independent, g.stage]).sort()),
      JSON.stringify(origVp.payload.gates.map((g: any) => [g.reason, g.independent, g.stage]).sort()))
    assert.equal(contextJSON(vp.payload.gates.map((g: any) => g.criterionIds)), contextJSON(origVp.payload.gates.map((g: any) => g.criterionIds)),
      "criterion IDs are intent-derived and preserved identically")
  }
  const task1Entry = current.selection.tasks.find(t => {
    const r = f.svc.records.get("task-revisions|" + contextJSON(JSON.parse(t.taskJSON).key))!.record
    return r.payload.objective === "Objective of task 1"
  })!
  const task2Entry = current.selection.tasks.find(t => {
    const r = f.svc.records.get("task-revisions|" + contextJSON(JSON.parse(t.taskJSON).key))!.record
    return r.payload.objective === "Objective of task 2"
  })!
  assert.deepEqual(task2Entry.after, [JSON.parse(task1Entry.taskJSON).key.taskId], "after edge preserved through old->new taskId mapping")

  const afterPending = (await f.order.pending())!
  const afterView: any = await buildOwnerModelPanelState(f.ports, f.order, afterPending, f.mkRecords(afterPending))
  assert.equal(afterView.appliedToCurrentSelection, true)
  assert.equal(afterView.tasks[JSON.parse(task1Entry.taskJSON).key.taskId].effective.id, "vision-pro")

  // Re-applying on derived proposal is direct (profiles already match) and writes zero new commands.
  const derivedPending = (await f.order.pending())!
  const commandsBefore = f.svc.stats.commands
  const secondDirect = await applyOwnerModelPreference(f.ports, f.order, derivedPending, f.mkRecords(derivedPending))
  assert.equal(secondDirect.mode, "direct")
  assert.equal(f.svc.stats.commands, commandsBefore)
  assert.equal(f.nativeBundle.calls.includes("session.prompt"), false)
})

test("futureDependencies producer keys are remapped to derived taskIds when overriding dependent tasks", async () => {
  const f = await buildPreparedFixture()
  // Add a futureDependencies link on plan entry 2 pointing to task 1 producer key.
  const planId = f.pending.selection.planRefJSON ? JSON.parse(f.pending.selection.planRefJSON).key.id : ""
  const planRow = f.svc.records.get("dispatch-plans|" + contextJSON({ projectId: f.projectId, id: planId }))!.record
  const p2 = JSON.parse(JSON.stringify(planRow.payload))
  p2.formatVersion = 2
  p2.entries[1].futureDependencies = [{ producer: p2.entries[0].task, readiness: "implemented" }]
  for (const e of p2.entries) e.futureDependencies = e.futureDependencies ?? []
  f.svc.records.set("dispatch-plans|" + contextJSON(planRow.key), { record: { ...planRow, payload: p2 }, digest: hash(contextJSON({ ...planRow, payload: p2 })) })
  const updatedPlanRow = f.svc.records.get("dispatch-plans|" + contextJSON(planRow.key))!.record
  const ref = f.pending.selection.tasks.map((t, i) => ({ taskJSON: t.taskJSON, after: t.after }))
  await f.order.propose({ proposalId: id(141), planRefJSON: contextJSON(refOf(updatedPlanRow)), tasks: ref })
  const pend2 = (await f.order.pending())!

  await selectOwnerModelPreference(f.ports, pend2, {
    proposalDigest: pend2.proposalDigest, expectedModelDigest: "", scope: "global",
    model: { providerID: "vision-prov", id: "vision-pro", variant: null },
  })
  const res = await applyOwnerModelPreference(f.ports, f.order, pend2, f.mkRecords(pend2))
  assert.equal(res.mode, "derived")
  if (res.mode !== "derived") return
  await f.order.select(res.proposalId, res.proposalDigest, res.expectedDecision)
  const cur = await f.order.current()
  const newPlan = f.svc.records.get("dispatch-plans|" + contextJSON(JSON.parse(cur.selection.planRefJSON).key))!.record
  const t1NewKey = JSON.parse(cur.selection.tasks.find(t => {
    const row = f.svc.records.get("task-revisions|" + contextJSON(JSON.parse(t.taskJSON).key))!.record
    return row.payload.objective === "Objective of task 1"
  })!.taskJSON).key
  assert.equal(contextJSON(newPlan.payload.entries[1].futureDependencies), contextJSON([{ producer: t1NewKey, readiness: "implemented" }]))
  assert.equal(contextJSON(newPlan.payload.formatVersion), "2")
})

test("record_dispatch_plan formatVersion 3 with candidateChecks and empty futureDependencies keeps futureDependencies: [] on every entry", async () => {
  const f = await buildPreparedFixture()
  const planId = f.pending.selection.planRefJSON ? JSON.parse(f.pending.selection.planRefJSON).key.id : ""
  const basePlan = f.svc.records.get("dispatch-plans|" + contextJSON({ projectId: f.projectId, id: planId }))!.record
  const p3 = JSON.parse(JSON.stringify(basePlan.payload))
  p3.formatVersion = 3
  p3.candidateChecks = [{ checkId: "node-test", command: ["node", "--test"], safeRepeat: true, dependencies: [] }]
  for (const e of p3.entries) e.futureDependencies = []
  f.svc.putRecord("dispatch-plans", basePlan.key, p3)
  const updatedPlanRow = f.svc.records.get("dispatch-plans|" + contextJSON(basePlan.key))!.record
  const tasks = f.pending.selection.tasks.map(t => ({ taskJSON: t.taskJSON, after: t.after }))
  await f.order.propose({ proposalId: id(142), planRefJSON: contextJSON(refOf(updatedPlanRow)), tasks })
  const pend3 = (await f.order.pending())!

  await selectOwnerModelPreference(f.ports, pend3, {
    proposalDigest: pend3.proposalDigest, expectedModelDigest: "", scope: "global",
    model: { providerID: "vision-prov", id: "vision-pro", variant: null },
  })
  const res = await applyOwnerModelPreference(f.ports, f.order, pend3, f.mkRecords(pend3))
  assert.equal(res.mode, "derived")
  if (res.mode !== "derived") return
  await f.order.select(res.proposalId, res.proposalDigest, res.expectedDecision)
  const cur = await f.order.current()
  const derivedPlanKey = JSON.parse(cur.selection.planRefJSON).key
  assert.notEqual(derivedPlanKey.id, planId)
  const newPlan = f.svc.records.get("dispatch-plans|" + contextJSON(derivedPlanKey))!.record
  assert.equal(contextJSON(newPlan.payload.formatVersion), "3")
  assert.equal(newPlan.payload.candidateChecks.length, 1)
  assert.equal(newPlan.payload.entries.length, 2)
  for (const e of newPlan.payload.entries) {
    assert.ok(Array.isArray(e.futureDependencies), "v3 entry must carry futureDependencies array")
    assert.equal(e.futureDependencies.length, 0)
  }
})

test("applyOwnerModelPreference fail-closed guards: direct passthrough when unused, dispatching hold, missing origin hold", async () => {
  const f = await buildPreparedFixture()
  const records = f.mkRecords(f.pending)

  const readsBefore = f.svc.stats.reads, cmdsBefore = f.svc.stats.commandRequests
  const direct = await applyOwnerModelPreference(f.ports, f.order, f.pending, records)
  assert.deepEqual(direct, { mode: "direct" })
  assert.equal(f.svc.stats.reads, readsBefore)
  assert.equal(f.svc.stats.commandRequests, cmdsBefore)

  await selectOwnerModelPreference(f.ports, f.pending, {
    proposalDigest: f.pending.proposalDigest, expectedModelDigest: "", scope: "global",
    model: { providerID: "vision-prov", id: "vision-pro", variant: null },
  })
  const origPlanId = JSON.parse(f.pending.selection.planRefJSON).key.id
  f.svc.attemptsByPlan.set(origPlanId, ['{"dispatchAttempt":true}'])
  const commandsBefore = f.svc.stats.commands
  await assert.rejects(applyOwnerModelPreference(f.ports, f.order, f.pending, records),
    (e: any) => e instanceof OwnerModelHold && e.code === "MODEL_ORDER_ALREADY_DISPATCHING")
  assert.equal(f.svc.stats.commands, commandsBefore)
  f.svc.attemptsByPlan.delete(origPlanId)

  // Remove task-preparation rows from custody directory (all three retries hold on origin).
  const nativeDir = path.join(f.deploymentRoot, "native")
  for (const name of await fs.readdir(nativeDir)) if (name.startsWith("task-preparation-")) await fs.unlink(path.join(nativeDir, name))
  await assert.rejects(applyOwnerModelPreference(f.ports, f.order, f.pending, records),
    (e: any) => e instanceof OwnerModelHold && e.code === "MODEL_TASK_ORIGIN_UNAVAILABLE")
  assert.equal(f.svc.stats.commands, commandsBefore)
  assert.equal(await f.order.current().then(() => "selected", (e: any) => e?.code), "OWNER_ORDER_REQUIRED")
})

function selectedOptionValue(select: HTMLSelectElement): string {
  for (let i = 0; i < select.options.length; i++) if (select.options[i]!.selected) return select.options[i]!.getAttribute("value") ?? ""
  return ""
}

test("ownerOrderPanel renders global + per-task model selectors with capability badges, explicit selectModel events and apply-model button state", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  const plannerChoice = { providerID: "planner-prov", id: "planner-text", variant: null }
  const visionChoice = { providerID: "vision-prov", id: "vision-pro", variant: null }
  const altChoice = { providerID: "alt-prov", id: "alt-tools", variant: null }
  const options = [
    { choice: altChoice, label: "Alt Tools · alt-prov", vision: false, tools: true, contextTokens: 128000 },
    { choice: plannerChoice, label: "Planner Text · planner-prov", vision: false, tools: true, contextTokens: 128000 },
    { choice: visionChoice, label: "Vision Pro · vision-prov", vision: true, tools: true, contextTokens: 128000 },
  ]
  const taskId1 = id(601), taskId2 = id(602)
  const proposalId = id(603), planId = id(604)
  const taskRef = (taskId: string) => contextJSON({ family: "task-revisions", key: { projectId: id(2), taskId, revision: 0 }, digest: "a".repeat(64) })
  const makeModelState = (over: Record<string, unknown> = {}) => ({
    available: true, plannerModel: plannerChoice, global: plannerChoice, globalAvailable: true,
    options, digest: "b".repeat(64), appliedToCurrentSelection: false,
    tasks: {
      [taskId1]: { model: null, effective: plannerChoice, requireVision: false, vision: false, available: true, profileModel: plannerChoice },
      [taskId2]: { model: null, effective: plannerChoice, requireVision: false, vision: false, available: true, profileModel: plannerChoice },
    },
    ...over,
  })
  let modelState: any = makeModelState()
  let selected = false
  const pageJSON = () => contextJSON({
    selection: { proposalId, planRefJSON: contextJSON({ family: "dispatch-plans", key: { projectId: id(2), id: planId }, digest: "c".repeat(64) }),
      tasks: [{ taskJSON: taskRef(taskId1), after: [] }, { taskJSON: taskRef(taskId2), after: [taskId1] }] },
    proposalDigest: "d".repeat(64), expectedDecision: selected ? "e".repeat(64) : null, selected,
    records: [
      contextJSON({ data: { family: "task-revisions", payload: { objective: "First task", criteria: [] } } }),
      contextJSON({ data: { family: "task-revisions", payload: { objective: "Second task", criteria: [] } } }),
    ],
    modelState,
  })

  const modelInputs: any[] = []
  let selectCalls = 0, modelRefusal: string | undefined
  const bridge: any = {
    view: async () => reply("OK", { pageJSON: pageJSON() }),
    select: async () => { selectCalls++; selected = true; return reply() },
    selectModel: async (input: any) => {
      modelInputs.push(input)
      if (modelRefusal) return reply("DOMAIN_REJECTED", { resultJSON: contextJSON({ reasonCode: modelRefusal, message: OWNER_MODEL_MESSAGES[modelRefusal] }) })
      if (input.scope === "global") {
        modelState = makeModelState({ global: input.model, digest: "f".repeat(64), tasks: Object.fromEntries(Object.entries(modelState.tasks).map(([k, v]: any) => [k, { ...v, effective: v.model ?? input.model }])) })
      } else {
        const t = modelState.tasks[input.taskId]
        modelState = makeModelState({ digest: "a".repeat(64), tasks: { ...modelState.tasks,
          [input.taskId]: { ...t, model: input.model, requireVision: input.requireVision, effective: input.model ?? modelState.global } } })
      }
      return reply()
    },
  }

  const session = { key: "sidecar\nses_panel_model", id: "ses_panel_model", server: "sidecar", directory: "/work", projectRoot: "/work" }
  const timers: Array<() => void> = []
  const origSetInterval = globalThis.setInterval
  globalThis.setInterval = ((fn: () => void) => { timers.push(fn); return 1 as unknown as NodeJS.Timeout }) as typeof globalThis.setInterval
  let dispose = () => {}
  const flush = async () => { for (let i = 0; i < 16; i++) await pause() }
  try {
    let root!: HTMLElement
    createRoot(d => { dispose = d; root = ownerOrderPanel(() => session, bridge) })
    document.body.appendChild(root)
    await flush()

    const globalSelect = root.querySelector('[data-action="select-global-model"]') as HTMLSelectElement
    assert.ok(globalSelect, "global model selector rendered")
    assert.equal(selectedOptionValue(globalSelect).startsWith("m"), true)
    const cards = [...root.querySelectorAll("[data-order-position]")]
    assert.equal(cards.length, 2)
    assert.equal(root.querySelectorAll('[data-action="select-task-model"]').length, 2)
    assert.equal(root.querySelectorAll('[data-action="toggle-task-vision"]').length, 2)
    const firstButton = root.querySelector("button") as HTMLButtonElement
    assert.equal(firstButton.getAttribute("data-action"), "select-order")
    assert.equal(cards[0]!.querySelectorAll("p")[0]!.textContent, "Стартует сразу (без ограничений по порядку запуска)")
    assert.equal(modelInputs.length, 0, "mount never calls selectModel")
    for (const fn of timers) fn()
    await flush()
    assert.equal(modelInputs.length, 0, "poll never calls selectModel")

    const visionOptIdx = options.findIndex(o => o.choice.id === "vision-pro")
    globalSelect.options[visionOptIdx]!.selected = true
    globalSelect.dispatchEvent(new window.Event("change"))
    await flush()
    assert.equal(modelInputs.length, 1)
    assert.equal(modelInputs[0]!.scope, "global")
    assert.deepEqual(modelInputs[0]!.model, visionChoice)
    assert.equal(modelInputs[0]!.expectedModelDigest, "b".repeat(64))
    assert.equal(modelInputs[0]!.proposalDigest, "d".repeat(64))

    const t2Select = root.querySelectorAll('[data-action="select-task-model"]')[1] as HTMLSelectElement
    const altOptIdx = options.findIndex(o => o.choice.id === "alt-tools")
    t2Select.options[altOptIdx + 1]!.selected = true // +1 for inherit option at index 0
    t2Select.dispatchEvent(new window.Event("change"))
    await flush()
    assert.equal(modelInputs.length, 2)
    assert.equal(modelInputs[1]!.scope, "task")
    assert.equal(modelInputs[1]!.taskId, taskId2)
    assert.deepEqual(modelInputs[1]!.model, altChoice)

    const t1Vision = root.querySelectorAll('[data-action="toggle-task-vision"]')[0] as HTMLInputElement
    t1Vision.checked = true
    t1Vision.dispatchEvent(new window.Event("change"))
    await flush()
    assert.equal(modelInputs.length, 3)
    assert.equal(modelInputs[2]!.requireVision, true)
    assert.equal(modelInputs[2]!.taskId, taskId1)

    modelRefusal = "MODEL_CAPABILITY_MISMATCH"
    const t1SelectAgain = root.querySelectorAll('[data-action="select-task-model"]')[0] as HTMLSelectElement
    t1SelectAgain.options[altOptIdx + 1]!.selected = true
    t1SelectAgain.dispatchEvent(new window.Event("change"))
    await flush()
    assert.ok(root.textContent!.includes(OWNER_MODEL_MESSAGES.MODEL_CAPABILITY_MISMATCH))
    assert.equal(root.textContent!.includes("MODEL_CAPABILITY_MISMATCH"), false)
    assert.equal(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(root.textContent!), false)
    assert.equal(/\b[a-f0-9]{64}\b/i.test(root.textContent!), false)

    modelRefusal = undefined
    selected = true
    modelState = makeModelState({ appliedToCurrentSelection: false })
    for (const fn of timers) fn()
    await flush()
    const applyBtn = root.querySelector('[data-action="select-order"]') as HTMLButtonElement
    assert.equal(applyBtn.disabled, false)
    assert.equal(applyBtn.textContent, "Применить модели и порядок")
    applyBtn.click()
    await flush()
    assert.equal(selectCalls, 1)

    modelState = makeModelState({ appliedToCurrentSelection: true })
    for (const fn of timers) fn()
    await flush()
    // P71: applied model selection + confirmed order renders the live service-launch button.
    const launchBtn = root.querySelector('[data-action="launch-order"]') as HTMLButtonElement
    assert.ok(launchBtn, "applied selection renders the service-launch button")
    assert.equal(launchBtn.disabled, false)
    assert.equal(launchBtn.textContent, "Запустить реализацию по плану")
    assert.ok(root.querySelector('[data-action="select-order"]') === null, "no choose button after applied selection")
  } finally {
    dispose()
    globalThis.setInterval = origSetInterval
  }
})

/** Shared server/custody fixture for full single-bridge presentation-core integration tests. */
async function buildBridgeEnv(opts: { locatorKind: "registered-controller" | "automatic-worker-runtime" }) {
  const baseRoot = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(baseRoot)
  const area = await fs.mkdtemp(path.join(baseRoot, "bridge-model-")); await fs.chmod(area, 0o700)
  const root = path.join(area, "private"); await fs.mkdir(root, { mode: 0o700 })
  const work = path.join(area, "work"); await fs.mkdir(work, { mode: 0o700 })

  const storeId = id(201), projectId = id(202), controllerId = id(203), hostId = id(204)
  const deploymentRoot = path.join(root, "controllers", "controller-" + controllerId)
  await fs.mkdir(deploymentRoot, { recursive: true, mode: 0o700 })
  const sessionID = "ses_bridge_model_ui"
  const session = { key: "sidecar\n" + sessionID, id: sessionID, server: "sidecar", directory: work, projectRoot: work }
  const origin = "http://127.0.0.1:19345"

  const ownerPrincipal = id(207), owner = credential(storeId, projectId, ownerPrincipal)
  const agentPrincipal = id(208), agent = credential(storeId, projectId, agentPrincipal)
  const ctrlCredId = id(209)
  const controllerToken = `wh1.${storeId}.${ctrlCredId}.${Buffer.alloc(32, 11).toString("base64url")}`

  // Protected approval-client files (profile.json + binding.json).
  const clientDir = approvalClientDirectory(root, sessionID)
  await fs.mkdir(path.dirname(clientDir), { recursive: true, mode: 0o700 })
  const files = await LinuxProtectedFiles.open(clientDir, [work], true)
  await files.write({ formatVersion: 1, origin, storeId, projectId, principalId: ownerPrincipal,
    active: { credentialId: owner.credentialId, token: owner.token },
    agent: { principalId: agentPrincipal, credentialId: agent.credentialId, token: agent.token }, pending: null })
  await files.close()
  await fs.writeFile(path.join(clientDir, "binding.json"), contextJSON({
    formatVersion: 1, storeId, projectId, sessionId: sessionID, directory: work, projectRoot: work, controllerId,
  }), { mode: 0o600 })

  const serviceProofBuf = Buffer.alloc(32, 7)
  const serviceProof = serviceProofBuf.toString("base64url")
  const svc = miniService(origin, storeId, projectId, controllerId, [controllerToken, owner.token])
  svc.hostIdRef.id = hostId
  svc.principalByToken.set(controllerToken, ownerPrincipal)
  const baseFetcher = svc.fetcher(serviceProof)

  // Native credential + session binding in <deploymentRoot>/native (controller scope).
  const nativeCustody = new LinuxNativeCustody(path.join(deploymentRoot, "native"), [work])
  await nativeCustody.initialize()
  await nativeCustody.retain("credential", ctrlCredId, JSON.stringify({
    formatVersion: 1, kind: "native-scoped-key-v1", storeId, projectId, principalId: ownerPrincipal, credentialId: ctrlCredId, token: controllerToken,
  }))
  await nativeCustody.retain("session", sessionID, JSON.stringify({
    formatVersion: 1, kind: "native-session-v1", sessionID, hostId, epoch: "a".repeat(64), workRoot: work,
    principalId: ownerPrincipal, credentialId: ctrlCredId, scope: "controller",
    delegationId: null, assignmentId: null, executionGeneration: null, bindingJSON: null,
  }))

  // Primary bootstrap custody with automatic-bootstrap + locator (registered-controller or automatic-worker-runtime).
  const bootstrapCustody = new LinuxNativeCustody(path.join(root, "bootstrap"), [work])
  await bootstrapCustody.initialize()
  await bootstrapCustody.retain("automatic-bootstrap", "current", contextJSON({
    formatVersion: 1, storeId, serviceOrigin: origin, nativeOrigin: "http://127.0.0.1:19456",
    nativeRegistrationFile: path.join(root, "native-reg.json"), enrollmentProof: Buffer.alloc(32, 9).toString("base64url"),
    clientPolicyFile: path.join(root, "policy.json"), schemas: { "knowledge-read1": "{}" },
  }))
  if (opts.locatorKind === "automatic-worker-runtime") {
    await bootstrapCustody.retain("automatic-worker-runtime", controllerId, contextJSON({
      formatVersion: 1, storeId, projectId, controllerId, hostId, root: deploymentRoot,
      controllerSessionID: sessionID, sourceRoot: work, nativeOrigin: "http://127.0.0.1:19456", serviceOrigin: origin,
      serviceProof, ownerOrderRoot: root,
    }))
  } else {
    const transportProof = Buffer.alloc(32, 13).toString("base64url")
    await bootstrapCustody.retain("registered-controller", controllerId, contextJSON({
      formatVersion: 1, kind: "registered-controller-locator-v1", storeId, projectId, controllerId, hostId,
      serviceOrigin: origin, transportOrigin: "http://127.0.0.1:19567", serviceProof, transportProof,
    }))
  }

  const orderCustody = new LinuxNativeCustody(path.join(root, "owner-orders"), [work])
  await orderCustody.initialize()
  const scope = { storeId, projectId, controllerId, sessionID }
  const order = new NativeOwnerOrder(orderCustody, scope)

  const plannerChoice: OwnerModelChoice = { providerID: "planner-prov", id: "planner-text", variant: null }
  const baseProfileKey = { projectId, profileId: id(210), revision: 0 }
  svc.putRecord("profiles", baseProfileKey, wProfilePayload(plannerChoice))

  const approvalId = id(211), clauseRef = { kind: "clause", clauseId: id(212), documentId: id(215), revision: id(216) }
  svc.knowledgeV1.set("read_resolution:" + approvalId, { family: "resolutions", key: approvalId, payload: { answer: { kind: "approve" }, approved: [clauseRef] } })
  svc.knowledgeV1.set("read_request:" + approvalId, { family: "requests", key: approvalId, payload: { projectId, packet: { items: [{ target: clauseRef }], contexts: [], dependencies: [] } } })

  const taskIds = [id(213), id(214)]
  const taskKeys: any[] = [], manifestRefs: any[] = []
  for (let i = 0; i < 2; i++) {
    const intent = `bridge-intent-${i + 1}`, taskId = taskIds[i]!
    const key = { projectId, taskId, revision: 0 }
    const input = {
      intentId: intent, projectIntentId: "bridge-project-intent", taskId, revision: "0", title: `Bridge task ${i + 1}`,
      approvalRequestIds: [approvalId], objective: `Bridge objective ${i + 1}`,
      scope: { read: "src", write: "src", decision: "code", exclusions: [] }, constraints: ["Keep scope"],
      criteria: [`Bridge criterion ${i + 1}`], escalation: ["Escalate"], expectedOutput: "Patch", dependencies: [], assessmentRationale: "Approved",
    }
    const prepKey = contextJSON([storeId, projectId, controllerId, sessionID, intent])
    await nativeCustody.retain("task-preparation", prepKey, contextJSON(input))
    const built = buildPreparedVerification({ storeId, projectId, controllerId, sessionID }, input,
      { references: [clauseRef], packets: new Map([[approvalId, [clauseRef]]]) }, [], key)
    const base = { code: [{ repositoryId: id(217), commit: { algorithm: "sha1", hex: "d".repeat(40) }, tree: { algorithm: "sha1", hex: "e".repeat(40) }, dirtyContentDigest: null, retainedLocatorId: id(218) }], knowledgeManifestId: id(219 + i), knowledgeManifestDigest: hash(contextJSON({ bm: i })) }
    const applicabilityKey = { projectId, id: id(220 + i), revision: 0 }
    const manifestKey = { projectId, id: id(230 + i) }
    const manifestEnsured = svc.putRecord("input-manifests", manifestKey, {
      task: key, base, applicability: applicabilityKey,
      items: [{ source: { kind: "knowledge", reference: clauseRef }, mandatory: true, reason: input.assessmentRationale, exactFragments: [] }],
      declaredClosureAssessment: { kind: "knowledge", reference: clauseRef }, knownGaps: [],
    })
    svc.putRecord("task-revisions", key, {
      kind: "implementation", state: "executable", objective: input.objective, base, scope: input.scope, constraints: input.constraints,
      dependencies: [], criteria: built.criteria, escalation: input.escalation, expectedOutput: input.expectedOutput,
      executionProfile: baseProfileKey, verificationPlan: built.verificationKey, approvedDesign: built.approved, unresolved: [],
    })
    svc.putRecord("verification-plans", built.verificationKey, built.verification)
    await nativeCustody.retain("prepared-task", prepKey, contextJSON({
      result: { kind: "task-prepared", task: key, manifest: { family: "input-manifests", key: manifestKey, digest: manifestEnsured.digest }, profile: baseProfileKey },
      dependencies: [],
    }))
    taskKeys.push(key)
    manifestRefs.push({ family: "input-manifests", key: manifestKey, digest: manifestEnsured.digest })
  }
  const planId = id(240)
  svc.putRecord("dispatch-plans", { projectId, id: planId }, {
    formatVersion: 1, projectId, planId, controllerId,
    entries: taskKeys.map((task, i) => ({ task, manifest: manifestRefs[i], profile: baseProfileKey,
      resources: [{ projectId, resourceId: id(250 + i) }], preparationId: id(260 + i), startId: id(270 + i) })),
  })
  const planRow = svc.records.get("dispatch-plans|" + contextJSON({ projectId, id: planId }))!
  await order.propose({
    proposalId: id(280), planRefJSON: contextJSON(refOf(planRow.record)),
    tasks: taskKeys.map((k, i) => ({ taskJSON: contextJSON(refOf(svc.records.get("task-revisions|" + contextJSON(k))!.record)), after: i === 1 ? [taskIds[0]!] : [] })),
  })

  // Seed original execution-profile deployment at baseProfileKey (as ProjectPreparation does).
  await provisionHarnessExecutionDeployment({
    root: deploymentRoot, projectId, forbiddenAreas: [work], sessionID, workRoot: work,
    profileRecordJSON: contextJSON(svc.records.get("profiles|" + contextJSON(baseProfileKey))!.record),
  }, {
    session: { get: async ({ sessionID: sid }: { sessionID: string }) => ({ id: sid, location: { directory: work }, model: { providerID: "planner-prov", id: "planner-text", variant: "default" } }) },
    model: { list: async () => ({ data: defaultInventory() }) },
    config: { get: async () => [{ type: "document", info: { compaction: { auto: true, background: false, keep: { tokens: 2048 }, buffer: 1024 }, experimental: { background_compaction: false } } }] },
  } as any)

  const nativeClient = {
    project: { list: async () => [{ id: "np", canonical: work, sandboxes: [] }] },
    session: {
      get: async ({ sessionID: sid }: { sessionID: string }) => ({ id: sid, location: { directory: work }, model: { providerID: "planner-prov", id: "planner-text", variant: "default" } }),
      context: async () => [], active: async () => ({}),
    },
    model: {
      list: async () => ({ data: defaultInventory() }),
      default: async () => ({ data: { providerID: "planner-prov", id: "planner-text" } }),
    },
    config: { get: async () => [{ type: "document", info: { compaction: { auto: true, background: false, keep: { tokens: 2048 }, buffer: 1024 }, experimental: { background_compaction: false } } }] },
    event: { subscribe: () => ({ [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}) }) },
    rpc: () => ({}),
  }

  const caller = { window: 7, signal: new AbortController().signal }
  const sessionInput = { key: session.key, id: session.id, server: "sidecar", directory: work, projectRoot: work }
  const origFetch = globalThis.fetch
  globalThis.fetch = baseFetcher

  const compose = () => createPresentationCore({
    client: () => nativeClient as any,
    storage: { store: (_k: string, opts: any) => ({ value: opts.initial, set() {} }) },
    serveDiscovery: () => undefined,
    caller: { verify: async () => {}, ownsWindow: () => true },
    filePicker: { openFile: async () => ({ canceled: true, filePaths: [] }), openDirectory: async () => ({ canceled: true, filePaths: [] }) },
    env: { primaryRoot: root },
    lifecycle: { onWindowClose: () => {} },
    log: { write: () => {} },
  } as any)

  const cleanup = async () => { globalThis.fetch = origFetch }
  return { area, root, work, deploymentRoot, storeId, projectId, controllerId, hostId, sessionID, origin, controllerToken,
    svc, order, taskIds, taskKeys, compose, caller, sessionInput, cleanup }
}

for (const locatorKind of ["registered-controller", "automatic-worker-runtime"] as const) {
  test(`single-bridge createPresentationCore (${locatorKind}): selectModel persists across cold compose and select publishes derived launchable graph`, async () => {
    const env = await buildBridgeEnv({ locatorKind })
    let p1 = env.compose()
    try {
      const call = (method: string, payload: unknown, core = p1) => core.call({ v: 1, method, payload }, env.caller)

      const v0 = await call("owner-order.view", { session: env.sessionInput })
      assert.equal(v0.ok, true, JSON.stringify(v0))
      const view0 = JSON.parse(v0.pageJSON)
      assert.equal(view0.modelState.global.id, "planner-text")
      assert.equal(view0.modelState.options.some((o: any) => o.vision === true), true)

      const visionChoice: OwnerModelChoice = { providerID: "vision-prov", id: "vision-pro", variant: null }
      const altChoice: OwnerModelChoice = { providerID: "alt-prov", id: "alt-tools", variant: null }
      const plannerChoice: OwnerModelChoice = { providerID: "planner-prov", id: "planner-text", variant: null }

      const sm1 = await call("owner-order.selectModel", {
        session: env.sessionInput, proposalDigest: view0.proposalDigest, expectedModelDigest: view0.modelState.digest,
        scope: "global", model: visionChoice,
      })
      assert.equal(sm1.ok, true, JSON.stringify(sm1))

      const v1 = JSON.parse((await call("owner-order.view", { session: env.sessionInput })).pageJSON)
      const sm2 = await call("owner-order.selectModel", {
        session: env.sessionInput, proposalDigest: v1.proposalDigest, expectedModelDigest: v1.modelState.digest,
        scope: "task", taskId: env.taskIds[1], model: altChoice, requireVision: false,
      })
      assert.equal(sm2.ok, true, JSON.stringify(sm2))

      // Task 1 inherits global vision-pro and toggles requireVision=true -> allowed.
      const v2 = JSON.parse((await call("owner-order.view", { session: env.sessionInput })).pageJSON)
      const sm3 = await call("owner-order.selectModel", {
        session: env.sessionInput, proposalDigest: v2.proposalDigest, expectedModelDigest: v2.modelState.digest,
        scope: "task", taskId: env.taskIds[0], model: null, requireVision: true,
      })
      assert.equal(sm3.ok, true, JSON.stringify(sm3))

      // Switching task 1 explicit override to non-vision model with requireVision=true -> refused.
      const v2b = JSON.parse((await call("owner-order.view", { session: env.sessionInput })).pageJSON)
      const smReject = await call("owner-order.selectModel", {
        session: env.sessionInput, proposalDigest: v2b.proposalDigest, expectedModelDigest: v2b.modelState.digest,
        scope: "task", taskId: env.taskIds[0], model: plannerChoice, requireVision: true,
      })
      assert.equal(smReject.ok, false)
      assert.equal(smReject.code, "DOMAIN_REJECTED")
      assert.equal(JSON.parse(smReject.resultJSON).reasonCode, "MODEL_CAPABILITY_MISMATCH")
      assert.equal(env.svc.stats.commands, 0, "selectModel RPC never publishes canonical commands")

      // Cold restart of presentation core: preferences survive from protected custody.
      await p1.dispose()
      p1 = env.compose()
      const coldView = JSON.parse((await call("owner-order.view", { session: env.sessionInput })).pageJSON)
      assert.equal(coldView.modelState.global.id, "vision-pro")
      assert.equal(coldView.modelState.tasks[env.taskIds[1]].effective.id, "alt-tools")
      assert.equal(coldView.selected, false)

      // Confirm order selection via bridge: derives canonical graph and selects derived proposal.
      const sel = await call("owner-order.select", {
        session: env.sessionInput, proposalId: coldView.selection.proposalId,
        proposalDigest: coldView.proposalDigest, expectedDecision: coldView.expectedDecision ?? "",
      })
      assert.equal(sel.ok, true, JSON.stringify(sel))
      assert.ok(env.svc.stats.commands > 0)

      const current = await env.order.current()
      assert.notEqual(current.selection.planRefJSON, coldView.selection.planRefJSON)
      const newPlanId = JSON.parse(current.selection.planRefJSON).key.id
      const derivedFrame = env.svc.dispatchContextFor(newPlanId)
      const selectedModels: string[] = []
      const deploymentCustody = new LinuxNativeCustody(path.join(env.deploymentRoot, "bootstrap"), [env.work])
      await deploymentCustody.initialize()
      for (const entry of derivedFrame.entries) {
        const selection = JSON.parse(entry.selectionJSON)
        const taskRow = env.svc.records.get("task-revisions|" + contextJSON(selection.task))!.record
        const profileRow = env.svc.records.get("profiles|" + contextJSON(selection.profile))!.record
        selectedModels.push(profileRow.payload.model.modelId)
        const executionRaw = await deploymentCustody.read("execution-profile", contextJSON(selection.profile))
        assert.ok(executionRaw, "NativeInitialStart execution-profile present at derived profile key")
        const decoded = decodeNativeExecutionDeployment(JSON.stringify(profileRow), executionRaw)
        assert.equal(decoded.selected.id, profileRow.payload.model.modelId)
        assert.equal(contextJSON(taskRow.payload.executionProfile), contextJSON(selection.profile))
      }
      assert.deepEqual(selectedModels.sort(), ["alt-tools", "vision-pro"])

      // Panel now sees models applied to the selected order.
      const afterView = JSON.parse((await call("owner-order.view", { session: env.sessionInput })).pageJSON)
      assert.equal(afterView.selected, true)
      assert.equal(afterView.modelState.appliedToCurrentSelection, true)
    } finally {
      await p1.dispose().catch(() => {})
      await env.cleanup()
    }
  })
}

test("ownerModelContext uses registered-controller locator + <CR>/native controller credential (never renderer-exposed)", async () => {
  const env = await buildBridgeEnv({ locatorKind: "registered-controller" })
  try {
    const clients = new AutomaticApprovalClients(env.root, { verify: async () => {} }, async () => [env.work])
    try {
      const info = await clients.ownerModelContext(env.sessionInput as any, 7)
      assert.equal(info.token, env.controllerToken, "controller-scoped native custody token is used (not agent.token)")
      assert.equal(info.deploymentRoot, env.deploymentRoot)
      assert.equal(info.origin, env.origin)
      assert.equal(info.service.controllerId, env.controllerId)
      assert.equal(info.service.hostId, env.hostId)
      // Returned context never carries serviceProof or profile secrets.
      assert.equal("serviceProof" in info, false)
    } finally { await clients.close() }
  } finally { await env.cleanup() }
})
