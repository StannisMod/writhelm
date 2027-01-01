// SPDX-License-Identifier: AGPL-3.0-only
// T3 contract pins for K-EXECUTION clauses EX-01, EX-02, EX-04, EX-05, EX-06, EX-07.
// Real production modules under test: LinuxNativeCustody, LinuxGitWitness, preparation profile
// observation, deployment selection, review-input judgment, candidate review lifecycle, worker
// recovery. Service/SDK/native ports are explicit bounded doubles, never the tested logic.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { observePreparationProfile, type PreparationScope } from "../src/project-preparation.js"
import { executionDeploymentSelection } from "../src/primary-bootstrap.js"
import { retainAndPublishReviewInputs, originalReviewInputJudgment } from "../src/native-review-inputs.js"
import { NativeCandidateReviewLifecycle } from "../src/native-candidate-review.js"
import { restoreRetainedWorkerSessions } from "../src/native-worker-coordinator.js"
import { LinuxGitWitness } from "../src/linux-git-witness.js"
import { contextJSON } from "../src/native-context-codec.js"
import {nativeTestRoot} from "./native-test-root.js"

const run = promisify(execFile)
const base =nativeTestRoot()
assert.ok(base, "WRITHELM_NATIVE_TEST_ROOT must be provided for the execution-isolation contract pins")
const hex64 = (raw: string) => createHash("sha256").update(raw, "utf8").digest("hex")
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`
const unavailable = /native runtime unavailable/

async function freshArea(prefix: string) {
  const root = await fs.mkdtemp(path.join(base, prefix))
  return { root, clean: async () => { await fs.rm(root, { recursive: true, force: true }) } }
}

const gitEnv = { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Pin fixture", GIT_AUTHOR_EMAIL: "pin@example.invalid",
  GIT_COMMITTER_NAME: "Pin fixture", GIT_COMMITTER_EMAIL: "pin@example.invalid" }
const git = async (root: string, ...args: string[]) =>
  (await run("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", "-C", root, ...args], { env: gitEnv })).stdout.trim()

/** A canonical execution profile bundle shaped exactly like the trusted installation input. */
function pinProfileRecord(overrides: Readonly<{ executionAssurance?: string; platform?: string }>) {
  const key = { projectId: uuid(2), profileId: uuid(5), revision: 0 }
  const payload = { nativeProfileId: "writhelm-preparation-v1", qualificationEvidence: [],
    model: { providerId: "pin-provider", modelId: "pin-model", variant: null },
    route: "native:pin-provider:pin-model", effort: "native-default", contextTokens: 8192,
    outputReserveTokens: 1024, toolReserveTokens: 1024, compactionReserveTokens: 1024,
    compactionPolicyId: "native-foreground-v1", requestAccountingProfileId: "native-request-v1",
    executionAssurance: "E-COOP-1", permissions: [{ tool: "read", scope: "workspace", action: "allow" },
      { tool: "edit", scope: "workspace", action: "allow" }], platform: "linux",
    qualification: "unqualified", ...overrides }
  const record = { formatVersion: 1, family: "profiles", key, payload }
  return { profileRecordJSON: contextJSON(record),
    executionJSON: contextJSON({ formatVersion: 1, profileKeyJSON: contextJSON(key),
      model: { providerID: "pin-provider", id: "pin-model" }, baseURL: null,
      routeID: "native:pin-provider:pin-model", effortOptionKey: null, nativeOptions: { maxTokens: 1024 } }),
    contextPolicyJSON: contextJSON({ formatVersion: 1, profileKeyJSON: contextJSON(key),
      policyId: "native-foreground-v1", nativeProfileId: "writhelm-preparation-v1",
      auto: true, background: false, keepTokens: 512, bufferTokens: 256 }), key }
}

test("EX-01: cooperative preparation profile reports E-COOP-1, linux and unqualified assurance honestly", async () => {
  const a = await freshArea("pin-ex01-profile-"), work = path.join(a.root, "work")
  await fs.mkdir(work)
  try {
    const scope: PreparationScope = { storeId: uuid(1), projectId: uuid(2), controllerId: uuid(3),
      sessionID: "ses_pin_prepare", root: path.join(a.root, "private"), workRoot: work,
      worktreeParent: path.join(a.root, "areas"), repositoryId: uuid(4) }
    let gets = 0, lists = 0
    const info = { id: scope.sessionID, revert: false, location: { directory: work },
      model: { providerID: "pin-provider", id: "pin-model" } }
    const native = { session: { get: async () => { gets++; return info } },
      model: { list: async () => { lists++; return { data: [{ enabled: true, providerID: "pin-provider",
        id: "pin-model", variants: [], limit: { context: 8192, output: 2048 } }] } } } }
    const profile = await observePreparationProfile(native as never, scope)
    assert.equal(profile.executionAssurance, "E-COOP-1", "the first pilot profile is the cooperative scope only")
    assert.equal(profile.platform, "linux")
    assert.equal(profile.qualification, "unqualified", "no OS-confinement qualification is claimed")
    assert.deepEqual(profile.qualificationEvidence, [])
    assert.deepEqual(profile.permissions, ["read", "glob", "grep", "edit", "shell", "question"]
      .map(tool => ({ tool, scope: "workspace", action: "allow" })))
    assert.equal(profile.model.providerId, "pin-provider")
    assert.equal(profile.model.modelId, "pin-model")
    assert.equal(profile.model.variant, null)
    assert.equal(gets, 2, "session identity is rechecked before and after the inventory read")
    assert.equal(lists, 1)
    assert.deepEqual(await fs.readdir(work), [], "profile observation has no worktree side effect")
  } finally { await a.clean() }
})

test("EX-01: deployment selection accepts only the owner-approved E-COOP-1 assurance scope", async () => {
  const a = await freshArea("pin-ex01-selection-"), work = path.join(a.root, "work")
  await fs.mkdir(work)
  const neverRoot = path.join(a.root, "never-created")
  try {
    const bundle = pinProfileRecord({})
    const positive = executionDeploymentSelection({ profileRecordJSON: bundle.profileRecordJSON,
      executionJSON: bundle.executionJSON, contextPolicyJSON: bundle.contextPolicyJSON,
      root: neverRoot, projectId: bundle.key.projectId, forbiddenAreas: [work] })
    assert.equal(positive.profileKeyJSON, contextJSON(bundle.key))
    assert.ok(positive.original.includes("E-COOP-1"))
    await assert.rejects(() => fs.stat(neverRoot), { code: "ENOENT" }, "selection itself provisions nothing")
    const sandbox = pinProfileRecord({ executionAssurance: "E-SANDBOX-1" })
    assert.throws(() => executionDeploymentSelection({ profileRecordJSON: sandbox.profileRecordJSON,
      executionJSON: sandbox.executionJSON, contextPolicyJSON: sandbox.contextPolicyJSON,
      root: neverRoot, projectId: sandbox.key.projectId, forbiddenAreas: [work] }), unavailable,
      "a profile claiming a stronger OS-sandbox assurance is refused, not silently installed")
    await assert.rejects(() => fs.stat(neverRoot), { code: "ENOENT" }, "a refused assurance has zero side effects")
  } finally { await a.clean() }
})

test("EX-02: custody keeps every exclusive work area outside the protected roots in both directions", async () => {
  const a = await freshArea("pin-ex02-custody-"), work = path.join(a.root, "work"),
    work2 = path.join(a.root, "work2"), root = path.join(a.root, "private")
  await fs.mkdir(work); await fs.mkdir(work2)
  try {
    const custody = new LinuxNativeCustody(root, [work, work2])
    await custody.initialize()
    assert.equal(await custody.retain("observation", "area-a", "original bytes"), true)
    assert.equal(await custody.read("observation", "area-a"), "original bytes")
    for (const dir of [work, work2]) await custody.requireOutside(dir)
    const nested = path.join(root, "nested-work")
    await fs.mkdir(nested)
    await assert.rejects(() => custody.requireOutside(nested), unavailable,
      "a work area inside the protected root is not separation")
    await assert.rejects(() => new LinuxNativeCustody(root, [nested]).initialize(), unavailable)
    await assert.rejects(() => new LinuxNativeCustody(path.join(work, "private"), [work]).initialize(), unavailable,
      "a protected root inside a work area is not separation either")
    const target = path.join(a.root, "target"), link = path.join(a.root, "link")
    await fs.mkdir(target)
    await fs.symlink(root, link)
    await assert.rejects(() => custody.requireOutside(link), unavailable,
      "a symlink resolving into the protected root is refused by its physical target")
    const linkedAncestor = path.join(a.root, "linked-root")
    await fs.symlink(target, linkedAncestor)
    await assert.rejects(() => new LinuxNativeCustody(path.join(linkedAncestor, "must-not-create"), [work]).initialize(), unavailable)
    await assert.rejects(() => fs.stat(path.join(target, "must-not-create")), { code: "ENOENT" })
    const unsafe = path.join(a.root, "unsafe")
    await fs.mkdir(unsafe, { mode: 0o777 }); await fs.chmod(unsafe, 0o777)
    await assert.rejects(() => new LinuxNativeCustody(path.join(unsafe, "must-not-create"), [work]).initialize(), unavailable)
    await assert.rejects(() => fs.stat(path.join(unsafe, "must-not-create")), { code: "ENOENT" })
    assert.deepEqual(await fs.readdir(work), [], "no custody file ever appears inside a work area")
    assert.deepEqual(await fs.readdir(work2), [])
  } finally { await a.clean() }
})

test("EX-02: retained originals are immutable, owner-only and refuse chmod or hardlink tampering", async () => {
  const a = await freshArea("pin-ex02-immutable-"), work = path.join(a.root, "work"), root = path.join(a.root, "private")
  await fs.mkdir(work)
  try {
    const custody = new LinuxNativeCustody(root, [work]); await custody.initialize()
    assert.equal(await custody.retain("result-input", "r1", "exact R1 bytes"), true)
    assert.equal(await custody.retain("result-input", "r1", "exact R1 bytes"), false)
    await assert.rejects(() => custody.retain("result-input", "r1", "rewritten R1"), unavailable,
      "an existing identity never dispatches different bytes")
    const file = path.join(root, `result-input-${hex64("r1")}.json`)
    const stat = await fs.lstat(file)
    assert.equal(stat.mode & 0o777, 0o600, "retained inputs stay owner-only")
    await fs.chmod(file, 0o644)
    await assert.rejects(() => custody.read("result-input", "r1"), unavailable,
      "an input chmodded writable is not readable as an unchanged assessed subject")
    await fs.chmod(file, 0o600)
    assert.equal(await custody.read("result-input", "r1"), "exact R1 bytes",
      "identity before and after the refused tampering is unchanged")
    await fs.link(file, path.join(a.root, "linked-secret"))
    await assert.rejects(() => custody.read("result-input", "r1"), unavailable,
      "a hardlinked original is not a private assessed input")
    await fs.unlink(path.join(a.root, "linked-secret"))
  } finally { await a.clean() }
})

test("EX-04: reviewer input judgment retains exact original bytes and publishes only settled commands", async () => {
  const a = await freshArea("pin-ex04-review-inputs-"), work = path.join(a.root, "work"),
    custodyDir = path.join(a.root, "private")
  await fs.mkdir(work)
  try {
    const custody = new LinuxNativeCustody(custodyDir, [work]); await custody.initialize()
    const projectId = uuid(10), assessmentId = uuid(11), manifestId = uuid(12), consumerId = uuid(13)
    const scope = { projectId, sessionID: "ses_pin_controller",
      planRefJSON: contextJSON({ family: "dispatch-plans", key: { projectId, id: uuid(14) }, digest: "a".repeat(64) }),
      assemblyId: uuid(15), checkPlanId: uuid(16) }
    const inputKey = contextJSON([scope.sessionID, scope.planRefJSON, scope.assemblyId, scope.checkPlanId])
    const results = [{ family: "results", key: { projectId, id: uuid(17), revision: 1 }, digest: "b".repeat(64) },
      { family: "results", key: { projectId, id: uuid(18), revision: 1 }, digest: "c".repeat(64) }]
    const rationale = "Pin rationale: exact reviewer inputs for the assessed candidate"
    const assessmentCommandJSON = contextJSON({ formatVersion: 1, requestKey: uuid(19), projectId,
      operation: "record_assessment", payload: { rationale, assessmentId } })
    const pinCommandJSON = contextJSON({ formatVersion: 1, requestKey: uuid(20), projectId,
      operation: "pin_consumer", payload: { assessmentId, manifestId, consumerId } })
    const applicability = (selected: typeof results, state = "applicable") => contextJSON({ formatVersion: 3,
      requestKey: uuid(21), projectId, operation: "revise_applicability",
      payload: { key: { projectId }, data: { entries: selected.map(ref => ({ source: ref, state, reason: rationale })),
        basis: selected } } })
    const sends: string[] = []
    const channel = { projectID: projectId, scope: "controller" as const,
      send: async (_route: string, raw: string) => { sends.push(raw)
        const command = JSON.parse(raw)
        return contextJSON({ kind: "settled", outcome: { kind: "success" },
          identity: { projectId, operation: command.operation, requestKey: command.requestKey } }) } }
    const valid = { selectedJSON: contextJSON(results), assessmentCommandJSON,
      knowledgeCommandJSON: pinCommandJSON, applicabilityCommandJSON: applicability(results) }
    const signal = new AbortController().signal
    const recorded = await retainAndPublishReviewInputs(scope, rationale, valid, custody,
      channel as never, channel as never, signal)
    assert.deepEqual(recorded, { phase: "review-inputs-recorded", integrationAllowed: false })
    assert.equal(sends.length, 3)
    assert.equal(sends[0], assessmentCommandJSON)
    assert.equal(sends[1], pinCommandJSON)
    assert.equal(sends[2], valid.applicabilityCommandJSON)
    const original = await custody.read("candidate-review-inputs", inputKey)
    assert.ok(original !== undefined && original.includes(rationale))
    await assert.rejects(() => retainAndPublishReviewInputs(scope, rationale,
      { ...valid, selectedJSON: contextJSON([results[1]]) }, custody, channel as never, channel as never, signal),
      unavailable, "a changed judgment for the same scope never rewrites the retained original")
    assert.equal(sends.length, 3, "nothing is dispatched for a conflicting judgment")
    assert.equal(await custody.read("candidate-review-inputs", inputKey), original)
    await assert.rejects(() => retainAndPublishReviewInputs(scope, rationale, { ...valid,
      selectedJSON: contextJSON([{ family: "tasks", key: { projectId }, digest: "b".repeat(64) }]) },
      custody, channel as never, channel as never, signal), unavailable)
    await assert.rejects(() => retainAndPublishReviewInputs(scope, rationale, { ...valid,
      applicabilityCommandJSON: applicability(results, "not-applicable") }, custody, channel as never, channel as never, signal),
      unavailable, "a non-applicable entry is never published as an assessed input")
    assert.equal(sends.length, 3)
    assert.equal(await custody.read("candidate-review-inputs", inputKey), original)
    assert.equal(await originalReviewInputJudgment(scope, custody), rationale)
    await assert.rejects(() => originalReviewInputJudgment({ ...scope, sessionID: "ses_other_controller" }, custody),
      unavailable, "another session's judgment is not adoptable as this review's original")
    const judgmentFile = path.join(custodyDir, `candidate-review-inputs-${hex64(inputKey)}.json`)
    await fs.chmod(judgmentFile, 0o644)
    await assert.rejects(() => originalReviewInputJudgment(scope, custody), unavailable,
      "the reviewer cannot chmod assessed inputs writable to fix a finding")
    await fs.chmod(judgmentFile, 0o600)
    assert.equal(await originalReviewInputJudgment(scope, custody), rationale,
      "the unchanged judgment is recoverable with identical bytes")
  } finally { await a.clean() }
})

test("EX-05: immutable R1 stays exact while the live worktree advances to R2", async () => {
  const a = await freshArea("pin-ex05-git-"), source = path.join(a.root, "source"), work = path.join(a.root, "work")
  await fs.mkdir(source); await fs.mkdir(work)
  try {
    await git(source, "init", "-b", "main")
    await fs.writeFile(path.join(source, "result.txt"), "R1 exact bytes\n")
    await git(source, "add", "result.txt")
    await git(source, "commit", "--no-gpg-sign", "-m", "R1")
    const r1Commit = await git(source, "rev-parse", "HEAD"), r1Tree = await git(source, "rev-parse", "HEAD^{tree}")
    const witness = new LinuxGitWitness({ path: "/usr/bin/git",
      sha256: createHash("sha256").update(await fs.readFile("/usr/bin/git")).digest("hex") })
    const signal = new AbortController().signal
    const snapshot = await witness.observeSource(source, uuid(30), uuid(31), signal)
    assert.equal(snapshot.commit.hex, r1Commit); assert.equal(snapshot.tree.hex, r1Tree)
    assert.equal(snapshot.dirtyContentDigest, null)
    await witness.retainSource(source, snapshot, signal)
    await fs.writeFile(path.join(source, "result.txt"), "R2 continuing work bytes\n")
    await fs.writeFile(path.join(source, "next.txt"), "R2 file\n")
    await git(source, "add", "result.txt", "next.txt")
    await git(source, "commit", "--no-gpg-sign", "-m", "R2")
    const r2Commit = await git(source, "rev-parse", "HEAD"), r2Tree = await git(source, "rev-parse", "HEAD^{tree}")
    assert.notEqual(r2Commit, r1Commit); assert.notEqual(r2Tree, r1Tree)
    await witness.verifyRetainedSource(source, snapshot, signal)
    assert.equal(await git(source, "rev-parse", `${r1Commit}^{tree}`), r1Tree, "the R1 tree object is unchanged")
    assert.equal(await git(source, "rev-parse", `refs/writhelm/inputs/${snapshot.retainedLocatorId}`), r1Commit,
      "the retained R1 input ref still points at the exact original commit")
    assert.equal(await git(source, "show", `${r1Commit}:result.txt`), "R1 exact bytes")
    assert.equal(await git(source, "rev-parse", "HEAD"), r2Commit,
      "the live worktree stays on R2; R1 publication released nothing")
  } finally { await a.clean() }
})

test("EX-05: the review ticket pins exact R1 and refuses R2 attribution without integration authority", async () => {
  const a = await freshArea("pin-ex05-lifecycle-"), source = path.join(a.root, "source"), work = path.join(a.root, "work")
  await fs.mkdir(source); await fs.mkdir(work)
  try {
    await git(source, "init", "-b", "main")
    await fs.writeFile(path.join(source, "result.txt"), "R1 exact bytes\n")
    await git(source, "add", "result.txt")
    await git(source, "commit", "--no-gpg-sign", "-m", "R1")
    const r1 = { commit: { algorithm: "sha1" as const, hex: await git(source, "rev-parse", "HEAD") },
      tree: { algorithm: "sha1" as const, hex: await git(source, "rev-parse", "HEAD^{tree}") } }
    await fs.writeFile(path.join(source, "result.txt"), "R2 bytes\n")
    await git(source, "add", "result.txt")
    await git(source, "commit", "--no-gpg-sign", "-m", "R2")
    const r2Tree = { algorithm: "sha1" as const, hex: await git(source, "rev-parse", "HEAD^{tree}") }
    const custody = new LinuxNativeCustody(path.join(a.root, "private"), [work]); await custody.initialize()
    const projectId = uuid(40), reviewId = uuid(41), assignmentId = uuid(42)
    let reports = 0, reportState: "pending" | "recorded" = "pending"
    const registry = {
      async issueCandidateReviewTicket(_session: string, ticketJSON: string) {
        return { ticketJSON, ticketDigest: createHash("sha256").update(ticketJSON).digest("hex") } },
      async candidateReviewReport() { reports++
        return { reportJSON: "canonical MOCK report", integrationAllowed: false as const } },
      async candidateReviewStatus() {
        return reportState === "pending" ? { kind: "pending" as const } : { kind: "report" as const,
          integrationAllowed: false as const, reportRefJSON: "exact MOCK canonical ref",
          reportJSON: JSON.stringify({ payload: { findings: [], limits: [] } }) } } }
    // Idempotent retained initial-start driver: the native prompt fires once per startId; a
    // repeated reconciliation of the same unconfirmed (held) start returns the saved outcome
    // without a second prompt, exactly like the real held/unknown native admission protocol.
    const calls: Array<{ selectionJSON: string; startId: string }> = []
    const served = new Map<string, { phase: string }>()
    let nativePrompts = 0
    const initial = { async runController(selectionJSON: string, startId: string) {
      assert.ok(await custody.read("candidate-review-start", reviewId))
      assert.equal(JSON.parse(selectionJSON).assignment.key.id, assignmentId)
      calls.push({ selectionJSON, startId })
      let outcome = served.get(startId)
      if (outcome === undefined) { nativePrompts++; outcome = { phase: "held-native-MOCK" }
        served.set(startId, outcome) }
      return outcome } }
    const lifecycle = new NativeCandidateReviewLifecycle(registry as never, initial, custody,
      "ses_pin_controller", projectId)
    const signal = new AbortController().signal
    const head = { repositoryId: projectId, ...r1, dirtyContentDigest: null, retainedLocatorId: assignmentId }
    const profile = { planRefJSON: contextJSON({ family: "dispatch-plans",
        key: { projectId, id: assignmentId }, digest: "d".repeat(64) }),
      operationId: reviewId, candidateId: assignmentId, head, time: "1790000000 +0000",
      testPlanId: assignmentId, capacity: 1 } as const
    const selected = [{ family: "results", key: { projectId, id: reviewId }, digest: "e".repeat(64) }]
    const plan = { family: "dispatch-plans", key: { projectId, id: assignmentId }, digest: "d".repeat(64) }
    const ticket = { formatVersion: 1, projectId, reviewId, contextId: reviewId,
      assignment: { assignmentId, generation: 0 },
      binding: { family: "assignment-bindings", key: { projectId, assignmentId, generation: 0 }, digest: "f".repeat(64) },
      assemblyId: reviewId, checkPlanId: assignmentId, plan, candidate: head, selected }
    await lifecycle.start(JSON.stringify(ticket), signal, contextJSON({ family: "assignments",
      key: { projectId, id: assignmentId }, generation: 2 }))
    const original = await custody.read("candidate-review-start", reviewId)
    assert.equal(nativePrompts, 1, "exactly one native prompt starts the reviewer")
    const callsAfterStart = calls.length
    const pending = await lifecycle.advance(profile, { commit: r1.commit, tree: r1.tree },
      JSON.stringify(selected), signal)
    assert.equal(pending.phase, "review-pending")
    assert.equal(pending.integrationAllowed, false, "a pending review releases no write claim")
    assert.ok(calls.length > callsAfterStart,
      "an unconfirmed retained start is reconciled through the original driver, never assumed complete")
    assert.equal(nativePrompts, 1, "reconciling the same retained start never prompts the model twice")
    const callsBeforeR2 = calls.length
    await assert.rejects(() => lifecycle.advance(profile, { commit: r1.commit, tree: r2Tree },
      JSON.stringify(selected), signal), unavailable,
      "R2 work in the live worktree cannot be attributed to the immutable R1 ticket")
    assert.equal(calls.length, callsBeforeR2,
      "an R2-attribution advance attempt never even reconciles or invokes the start driver")
    assert.equal(nativePrompts, 1)
    const callsBeforeRecorded = calls.length
    reportState = "recorded"
    const recorded = await lifecycle.advance(profile, { commit: r1.commit, tree: r1.tree },
      JSON.stringify(selected), signal)
    assert.equal(recorded.phase, "review-recorded")
    assert.equal(recorded.integrationAllowed, false, "a recorded review is still not integration authority")
    assert.equal((await lifecycle.report(reviewId, "exact reference", signal)).integrationAllowed, false)
    assert.equal(calls.length, callsBeforeRecorded,
      "a recorded review and its report never touch the start driver again")
    assert.ok(calls.length >= 2, "the original start driver was reconciled at least once")
    for (const call of calls) {
      assert.equal(call.startId, reviewId, "every driver call reconciles the same original review ticket")
      assert.equal(call.selectionJSON, calls[0]!.selectionJSON,
        "reconciliation reuses byte-identical original selection bytes, never a fresh dispatch") }
    assert.equal(nativePrompts, 1, "one native prompt serves the whole R1 lifecycle while R2 exists")
    assert.equal(await custody.read("candidate-review-start", reviewId), original,
      "the R1 ticket bytes never change while R2 exists")
    assert.equal(reports, 1)
    let attackerPrompts = 0
    const attacker = new NativeCandidateReviewLifecycle(registry as never,
      { async runController() { attackerPrompts++; return { phase: "held-native-MOCK" } } }, custody,
      "ses_pin_attacker", projectId)
    await assert.rejects(() => attacker.start(JSON.stringify(ticket), signal, contextJSON({ family: "assignments",
      key: { projectId, id: assignmentId }, generation: 2 })), unavailable,
      "a different session cannot reissue or restart the retained R1 review start")
    assert.equal(attackerPrompts, 0, "the refused restart never prompts the native driver")
    assert.equal(await custody.read("candidate-review-start", reviewId), original,
      "the refused restart never rewrites the retained R1 ticket")
    assert.equal(nativePrompts, 1)
  } finally { await a.clean() }
})

test("EX-06: scoped worker recovery holds affected sessions as held, never stopped or released", async () => {
  const a = await freshArea("pin-ex06-recovery-"), work = path.join(a.root, "work")
  await fs.mkdir(work)
  try {
    const custody = new LinuxNativeCustody(path.join(a.root, "private"), [work]); await custody.initialize()
    const sessions = ["ses_recovery_pin_a", "ses_recovery_pin_b"]
    const records = new Map(sessions.map(id => [id, { sessionID: id, scope: "assignment", hostId: "host-pin",
      assignmentId: id, executionGeneration: "0", bindingJSON: "original", workRoot: "original", epoch: "original" }]))
    for (const id of sessions) await custody.retain("session", id, JSON.stringify({ sessionID: id, scope: "assignment" }))
    const machine = { attach: async () => {}, restore: async (sessionID: string) =>
      [{ sessionID, intentId: "original", phase: "active-admission-restored" }] }
    const recover = (connect: () => Promise<void>) => restoreRetainedWorkerSessions({ custody,
      registry: { inspect: async (sessionID: string) => records.get(sessionID) } as never,
      machine: machine as never, hostId: "host-pin", signal: new AbortController().signal, connect })
    const healthy = await recover(async () => {})
    assert.deepEqual([...healthy.restored].sort(), [...sessions].sort())
    assert.deepEqual(healthy.held, [])
    assert.equal((await custody.scan("worker-recovery-hold")).length, 0)
    const lostConnection = await recover(async () => { throw Error("connection lost") })
    assert.deepEqual(lostConnection.restored, [])
    const heldRows = await custody.scan("worker-recovery-hold")
    assert.deepEqual(heldRows.map(row => JSON.parse(row.raw).sessionID).sort(), [...sessions].sort())
    for (const row of heldRows) {
      assert.equal(JSON.parse(row.raw).state, "held", "recovery records a visible hold, never a claimed stop")
      assert.equal(JSON.parse(row.raw).stage, "execution-reconnection")
    }
    const scoped = await recover(async () => { Object.assign(records.get(sessions[0])!, { bindingJSON: "changed" }) })
    assert.deepEqual(scoped.restored, [sessions[1]], "the unaffected session still recovers")
    assert.deepEqual(scoped.held, [{ sessionID: sessions[0], stage: "initial-admission-restoration" }],
      "only the changed binding is held; uncontained effects block conflicting reuse, not independent work")
    for (const row of await custody.scan("worker-recovery-hold")) {
      const value = JSON.parse(row.raw)
      assert.equal(value.state, "held")
      assert.equal(typeof value.stage, "string")
    }
    assert.ok(!JSON.stringify(await custody.scan("worker-recovery-hold")).includes("stopped"))
  } finally { await a.clean() }
})

test("EX-07: deployment selection refuses a non-Linux platform instead of silently reusing the Linux profile", async () => {
  const a = await freshArea("pin-ex07-platform-"), work = path.join(a.root, "work")
  await fs.mkdir(work)
  const neverRoot = path.join(a.root, "never-created")
  try {
    const linux = pinProfileRecord({})
    executionDeploymentSelection({ profileRecordJSON: linux.profileRecordJSON,
      executionJSON: linux.executionJSON, contextPolicyJSON: linux.contextPolicyJSON,
      root: neverRoot, projectId: linux.key.projectId, forbiddenAreas: [work] })
    const windows = pinProfileRecord({ platform: "win32" })
    assert.throws(() => executionDeploymentSelection({ profileRecordJSON: windows.profileRecordJSON,
      executionJSON: windows.executionJSON, contextPolicyJSON: windows.contextPolicyJSON,
      root: neverRoot, projectId: windows.key.projectId, forbiddenAreas: [work] }), unavailable,
      "a non-Linux profile is refused by the native translation, not silently treated as Linux")
    await assert.rejects(() => fs.stat(neverRoot), { code: "ENOENT" })
  } finally { await a.clean() }
})

test("EX-07: non-Linux adapters fail closed with explicit platform faults and no filesystem effects", async () => {
  const a = await freshArea("pin-ex07-failclosed-"), work = path.join(a.root, "work")
  await fs.mkdir(work)
  const never = path.join(a.root, "never"), neverCustody = path.join(a.root, "never-custody"),
    linuxCustody = path.join(a.root, "linux-custody")
  try {
    const script = [
      "Object.defineProperty(process,'platform',{value:'win32',configurable:true})",
      "const protectedFiles=await import(process.env.WRITHELM_PIN_PROTECTED)",
      "try{await protectedFiles.openProtected(process.env.WRITHELM_PIN_NEVER,[]);console.log('protected-opened')}",
      "catch(error){console.log('protected:'+(error&&error.code))}",
      "const custodyModule=await import(process.env.WRITHELM_PIN_CUSTODY)",
      "try{await new custodyModule.LinuxNativeCustody(process.env.WRITHELM_PIN_NEVER_CUSTODY,[process.env.WRITHELM_PIN_WORK]).initialize();console.log('custody-opened')}",
      "catch(error){console.log('custody:'+error.message)}",
      "const passive=await import(process.env.WRITHELM_PIN_PASSIVE)",
      "const workers=new passive.NativePassiveWorkers({},{},{},'ses_pin_child',{agents:{}},{})",
      "try{await workers.prepare('00000000-0000-4000-8000-000000000009','0',new AbortController().signal);console.log('passive-opened')}",
      "catch(error){console.log('passive:'+error.message)}",
      "Object.defineProperty(process,'platform',{value:'linux',configurable:true})",
      "try{await workers.prepare('00000000-0000-4000-8000-000000000009','0',new AbortController().signal);console.log('passive-linux-opened')}",
      "catch(error){console.log('passive-linux:'+(error.code||error.message))}",
      "try{await new custodyModule.LinuxNativeCustody(process.env.WRITHELM_PIN_LINUX_CUSTODY,[process.env.WRITHELM_PIN_WORK]).initialize();console.log('custody-linux:ok')}",
      "catch(error){console.log('custody-linux:'+error.message)}"
    ].join("\n")
    const result = await run(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env,
      WRITHELM_PIN_PROTECTED: new URL("../src/protected.js", import.meta.url).href,
      WRITHELM_PIN_CUSTODY: new URL("../src/native-runtime-custody.js", import.meta.url).href,
      WRITHELM_PIN_PASSIVE: new URL("../src/native-passive-worker.js", import.meta.url).href,
      WRITHELM_PIN_NEVER: never, WRITHELM_PIN_NEVER_CUSTODY: neverCustody,
      WRITHELM_PIN_LINUX_CUSTODY: linuxCustody, WRITHELM_PIN_WORK: work } })
    assert.equal(result.stderr, "")
    const lines = result.stdout.trim().split("\n")
    assert.ok(lines.includes("protected:UNSUPPORTED_PLATFORM"),
      `the protected-files adapter must fail closed with its explicit platform fault: ${lines.join(" | ")}`)
    assert.ok(lines.includes("custody:protected native runtime unavailable"),
      `custody must refuse on a spoofed platform: ${lines.join(" | ")}`)
    assert.ok(lines.includes("passive:native runtime unavailable or forbidden"),
      `passive preparation must refuse before any effect: ${lines.join(" | ")}`)
    assert.ok(lines.some(line => line.startsWith("passive-linux:") && !line.includes("native runtime unavailable")),
      `on Linux the platform gate passes and a different boundary applies: ${lines.join(" | ")}`)
    assert.ok(lines.includes("custody-linux:ok"), `the Linux positive control must initialize: ${lines.join(" | ")}`)
    await assert.rejects(() => fs.stat(never), { code: "ENOENT" }, "a refused platform creates no protected root")
    await assert.rejects(() => fs.stat(neverCustody), { code: "ENOENT" }, "a refused platform creates no custody root")
    const stat = await fs.lstat(linuxCustody)
    assert.equal(stat.mode & 0o777, 0o700)
  } finally { await a.clean() }
})
