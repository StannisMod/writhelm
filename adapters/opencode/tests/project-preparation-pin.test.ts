// SPDX-License-Identifier: AGPL-3.0-only
// Contract pins for K-PREPARE (docs/contracts/project-preparation.md): PP-01 automatic
// registration preserving owner files/Git history/index, PP-03 available execution settings
// with separate executor/reviewer restrictions bound as an immutable version, PP-08 connected
// acceptance for empty/existing folders, reopen, two chats and restart without preseeded
// tasks. Real Linux custody + real Git; the service channel and native inventory are stubs.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { randomUUID, createHash } from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { ProjectPreparation, ProjectPreparationHold, observePreparationProfile, preparationIdentity,
  type PreparationScope } from "../src/project-preparation.js"
import { receiverCreatePermissions } from "../src/native-initial.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { LinuxGitWitness } from "../src/linux-git-witness.js"
import { contextJSON } from "../src/native-context-codec.js"

const selected = { providerID: "synthetic", id: "no-call" }
const baseScope: PreparationScope = { storeId: randomUUID(), projectId: randomUUID(), controllerId: randomUUID(),
  sessionID: "ses_pin_preparation", root: "/unused/private", workRoot: "/unused/source",
  worktreeParent: "/unused/areas", repositoryId: randomUUID() }
function nativeFor(scope: PreparationScope, options: { missing?: boolean } = {}) {
  return { session: { get: async () => ({ id: scope.sessionID, location: { directory: scope.workRoot }, model: selected }) },
    model: { list: async () => ({ data: options.missing ? [] :
      [{ ...selected, enabled: true, limit: { context: 32768, output: 4096 }, variants: [], settings: { authorization: "never copy me" } }] }) },
    config: { get: async () => [] } } as any
}
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex")

/** Real temp root, real Git witness and real custody; only the service channel and the native
 * model inventory are stubs. `existing` initializes a repository with one committed owner file. */
async function pinFixture(sessionID: string, existing: boolean) {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base, "explicit protected Linux test root required")
  const root = await fs.mkdtemp(path.join(base, "project-preparation-pin-"))
  const workRoot = path.join(root, "source"), worktreeParent = path.join(root, "areas")
  await fs.mkdir(workRoot, { mode: 0o700 }); await fs.mkdir(worktreeParent, { mode: 0o700 })
  const call = promisify(execFile)
  const env = { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Synthetic fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Synthetic fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" }
  const git = async (...args: string[]) => (await call("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", "-C", workRoot, ...args], { env })).stdout.trim()
  if (existing) {
    await git("init", "-b", "main")
    await fs.writeFile(path.join(workRoot, "owner-file.txt"), "exact owner bytes\n")
    await git("add", "owner-file.txt")
    await git("commit", "--no-gpg-sign", "-m", "owner file")
  }
  const executable = await fs.realpath("/usr/bin/git")
  const witness = new LinuxGitWitness({ path: executable, sha256: createHash("sha256").update(await fs.readFile(executable)).digest("hex") })
  const s: PreparationScope = { ...baseScope, projectId: randomUUID(), repositoryId: randomUUID(), sessionID,
    root: path.join(root, "private"), workRoot, worktreeParent }
  const custodyRoot = path.join(s.root, "native")
  const custody = new LinuxNativeCustody(custodyRoot, [workRoot, worktreeParent])
  await custody.initialize()
  const commands: string[] = [], reads: string[] = []
  const channel = (settle: boolean) => ({ scope: "controller" as const, projectID: s.projectId,
    send: async (route: string, raw: string) => {
      if (route === "reads") { reads.push(raw); return '{"kind":"read"}' }
      commands.push(raw)
      return settle ? '{"kind":"settled","outcome":{"kind":"success"}}' : '{"kind":"error","code":"RATE_LIMIT"}'
    } })
  const reopen = async () => { const c = new LinuxNativeCustody(custodyRoot, [workRoot, worktreeParent]); await c.initialize(); return c }
  return { root, s, git, witness, custody, reopen, commands, reads, channel, cleanup: () => fs.rm(root, { recursive: true, force: true }) }
}

test("PP-01 pin: opening an existing owner folder prepares and restores this chat's planner without touching files, Git history or index", async () => {
  const f = await pinFixture("ses_pin_owner_folder", true)
  try {
    const head = await f.git("rev-parse", "HEAD"), subjects = await f.git("log", "--format=%s")
    const work = f.channel(true), signal = new AbortController().signal
    const prep = new ProjectPreparation(f.s, f.custody, f.witness, nativeFor(f.s))
    const result = await prep.prepare("open-folder", work, signal)
    assert.equal(result.kind, "project-prepared")
    assert.equal(result.launchAuthorized, false)
    assert.equal(result.snapshot.retainedLocatorId, preparationIdentity(f.s, "open-folder", "source"))
    // PP-01: existing files, Git history and index are preserved.
    assert.equal(await f.git("rev-parse", "HEAD"), head, "owner history unchanged")
    assert.equal(await f.git("log", "--format=%s"), subjects)
    assert.equal(await f.git("diff", "--cached", "--name-only"), "", "index untouched")
    assert.equal(await f.git("status", "--porcelain"), "", "worktree still clean")
    assert.equal(await fs.readFile(path.join(f.s.workRoot, "owner-file.txt"), "utf8"), "exact owner bytes\n")
    assert.equal(await f.git("rev-parse", `refs/writhelm/inputs/${result.snapshot.retainedLocatorId}`), head,
      "retained input ref points at the selected owner base")
    // Restore after reopen (normal restart of the private root): the same retained prepared project.
    const reopened = await f.reopen()
    const restored = new ProjectPreparation(f.s, reopened, f.witness, nativeFor(f.s))
    const loaded = await restored.load("open-folder")
    assert.equal(String(loaded.formatVersion), "1"); assert.equal(loaded.intentId, "open-folder")
    assert.equal(loaded.snapshot.commit.hex, head)
    assert.equal(loaded.profileRecord.key.projectId, f.s.projectId)
    // The current chat's planner is separate: another chat's scope cannot restore this record.
    const foreign = new ProjectPreparation({ ...f.s, sessionID: "ses_pin_foreign_chat" }, reopened, f.witness,
      nativeFor({ ...f.s, sessionID: "ses_pin_foreign_chat" }))
    await assert.rejects(() => foreign.load("open-folder"), /PROJECT_NOT_PREPARED/)
  } finally { await f.cleanup() }
})

test("PP-03 pin: shared canonical settings still separate executor and reviewer restrictions; unavailable settings hold, never invent", async () => {
  const payload = await observePreparationProfile(nativeFor(baseScope), baseScope)
  assert.equal(payload.qualification, "unqualified")
  const payloadBytes = JSON.stringify(payload)
  assert.ok(!payloadBytes.includes("authorization"), "no private provider settings discovery")
  const executor = receiverCreatePermissions(payload, "executor-v1")
  const reviewer = receiverCreatePermissions(payload, "reviewer-v1")
  // PP-03: even on one canonical profile the reviewer carries the extra role restrictions only.
  assert.deepEqual(reviewer.slice(0, executor.length), executor, "same canonical base for both roles")
  assert.deepEqual(reviewer.slice(executor.length).map(r => r.action).sort(), ["edit", "execute", "shell"])
  assert.ok(executor.every(r => !(r.effect === "deny" && ["edit", "shell", "execute"].includes(r.action))))
  for (const set of [executor, reviewer]) {
    assert.ok(set.some(r => r.action === "subagent" && r.effect === "deny"))
    assert.ok(set.some(r => r.action === "external_directory" && r.effect === "deny"))
    for (const action of ["writhelm_work_contract", "writhelm_work_read", "writhelm_work_command", "writhelm_schema"])
      assert.ok(set.some(r => r.action === action && r.resource === "*" && r.effect === "allow"),
        "canonical work tools are included from create for every receiver")
  }
  // The native permission engine resolves by the LAST matching rule, not by rule presence: the
  // shared base profile may carry allow rules for edit/shell while the reviewer tail denies them.
  // Evaluate the effective effect per action with a self-checked helper instead of listing
  // which allow rules exist anywhere in the array.
  const effectiveEffect = (rules: readonly { action: string; effect: string }[], action: string): string => {
    let effect: string | undefined
    for (const rule of rules) if (rule.action === action || rule.action === "*") effect = rule.effect
    return effect!
  }
  assert.equal(effectiveEffect([{ action: "*", effect: "deny" }, { action: "read", effect: "allow" }], "read"), "allow",
    "helper self-check: a later matching allow overrides the global deny")
  assert.equal(effectiveEffect([{ action: "*", effect: "deny" }, { action: "read", effect: "allow" }], "shell"), "deny",
    "helper self-check: an action with no specific rule keeps the global deny")
  const reviewerEffects: Record<string, string> = {
    read: "allow", glob: "allow", grep: "allow", question: "allow",
    edit: "deny", shell: "deny", execute: "deny",
    subagent: "deny", external_directory: "deny",
    writhelm_work_contract: "allow", writhelm_work_read: "allow", writhelm_work_command: "allow", writhelm_schema: "allow"
  }
  for (const [action, effect] of Object.entries(reviewerEffects))
    assert.equal(effectiveEffect(reviewer, action), effect, `reviewer effective ${action}`)
  // The executor keeps the shared profile's edit/shell; the reviewer's extra denies are the only
  // role difference, and the executor's execute deny (when present) comes from the base, not the role.
  const executorEffects: Record<string, string> = { ...reviewerEffects, edit: "allow", shell: "allow" }
  for (const [action, effect] of Object.entries(executorEffects))
    assert.equal(effectiveEffect(executor, action), effect, `executor effective ${action}`)
  // Create-time purity: deriving either role's set never mutates the canonical settings payload.
  assert.equal(JSON.stringify(payload), payloadBytes, "create-permission derivation never mutates the canonical settings")
  // An unavailable model is a concrete hold with the original intent preserved, not invented settings.
  const held = await observePreparationProfile(nativeFor(baseScope, { missing: true }), baseScope).then(() => undefined,
    error => error as ProjectPreparationHold)
  assert.ok(held instanceof ProjectPreparationHold && held.code === "EXECUTION_MODEL_UNAVAILABLE")
})

test("PP-03 pin: prepare binds the chosen immutable settings version through one deterministic create_profile command", async () => {
  const f = await pinFixture("ses_pin_binding", false)
  try {
    const work = f.channel(true), signal = new AbortController().signal
    const prep = new ProjectPreparation(f.s, f.custody, f.witness, nativeFor(f.s))
    const result = await prep.prepare("bind-check", work, signal)
    assert.equal(f.commands.length, 1)
    const command = JSON.parse(f.commands[0]!)
    assert.equal(command.operation, "create_profile")
    assert.equal(command.requestKey, preparationIdentity(f.s, "bind-check", "create-profile"))
    assert.equal(contextJSON(command.payload.key), contextJSON(result.profile))
    assert.equal(contextJSON(command.payload.data), contextJSON(result.settings))
    assert.deepEqual(command.payload.bodies, [])
    assert.equal(String(result.profile.revision), "0", "chosen version is bound immutable at revision 0")
    assert.equal(result.profileReference.digest,
      hash(contextJSON({ formatVersion: 1, family: "profiles", key: result.profile, payload: result.settings })))
    // Repeated prepare of the same intent replays the identical retained command bytes.
    const again = await prep.prepare("bind-check", work, signal)
    assert.equal(f.commands.length, 2); assert.equal(f.commands[1], f.commands[0])
    assert.equal(again.profileReference.digest, result.profileReference.digest)
    assert.equal(await f.custody.read("preparation-command", command.requestKey), f.commands[0])
  } finally { await f.cleanup() }
})

test("PP-08 pin: empty folder, reopen, two chats and restart keep automatic preparation honest", async () => {
  const f = await pinFixture("ses_pin_chat_a", false)
  try {
    const signal = new AbortController().signal
    const chatA = new ProjectPreparation(f.s, f.custody, f.witness, nativeFor(f.s))
    const first = await chatA.prepare("fresh", f.channel(true), signal)
    assert.equal(first.kind, "project-prepared")
    assert.equal(await f.git("symbolic-ref", "--short", "HEAD"), "main")
    assert.equal(await f.git("rev-list", "--count", "HEAD"), "1", "empty folder gets one empty root commit")
    assert.equal(await f.git("ls-tree", "--name-only", "HEAD"), "", "root commit is empty")
    assert.equal(await f.git("diff", "--cached", "--name-only"), "", "nothing staged")
    const head = await f.git("rev-parse", "HEAD")
    // Reopen (restart) reuses the retained snapshot; no second commit, no new profile bytes.
    const reopened = await f.reopen()
    const chatARestarted = new ProjectPreparation(f.s, reopened, f.witness, nativeFor(f.s))
    const repeated = await chatARestarted.prepare("fresh", f.channel(true), signal)
    assert.equal(repeated.snapshot.commit.hex, head)
    assert.equal(await f.git("rev-list", "--count", "HEAD"), "1")
    // A second chat on the same project keeps its own separate planner record, never the first chat's.
    const scopeB = { ...f.s, sessionID: "ses_pin_chat_b" }
    const chatB = new ProjectPreparation(scopeB, reopened, f.witness, nativeFor(scopeB))
    const fromB = await chatB.prepare("fresh-b", f.channel(true), signal)
    assert.equal(fromB.kind, "project-prepared")
    assert.notEqual(contextJSON(fromB.profile), contextJSON(first.profile), "no preseeded shared profile between chats")
    await assert.rejects(() => chatB.load("fresh"), /PROJECT_NOT_PREPARED/)
    assert.equal((await reopened.scan("prepared-project")).length, 2, "two chats retain two separate preparations")
    // Automatic preparation is profiles only: no canonical task is created or disguised as prepared.
    for (const raw of f.commands) assert.equal(JSON.parse(raw).operation, "create_profile")
    for (const raw of f.reads) assert.equal(JSON.parse(raw).operation, "read_profiles")
    assert.ok(!("task" in first) && !("task" in fromB), "prepare never returns a task reference")
    assert.equal(first.launchAuthorized, false)
    assert.ok(["held", "prepared"].includes(String(first.executionDeployment.kind)))
    if (first.executionDeployment.kind === "held") {
      assert.match(String(first.executionDeployment.code), /^NATIVE_[A-Z_]+$/)
      assert.ok(!String(first.executionDeployment.reason).includes("wh1."))
    }
  } finally { await f.cleanup() }
})

test("PP-08 pin: a restart preserves the unfinished original preparation command byte-exactly and never authorizes launch", async () => {
  const f = await pinFixture("ses_pin_interrupted", false)
  try {
    const signal = new AbortController().signal
    const failing: string[] = []
    const limited = { scope: "controller" as const, projectID: f.s.projectId,
      send: async (route: string, raw: string) => {
        if (route === "reads") return '{"kind":"read"}'
        failing.push(raw); return '{"kind":"error","code":"RATE_LIMIT"}'
      } }
    const original = new ProjectPreparation(f.s, f.custody, f.witness, nativeFor(f.s))
    await assert.rejects(() => original.prepare("interrupted", limited, signal), /RATE_LIMIT/)
    assert.equal(failing.length, 3); assert.equal(new Set(failing).size, 1, "retries replay the original bytes")
    // Normal restart: a reopened custody plus a healthy channel finishes the SAME original operation.
    const reopened = await f.reopen()
    const restarted = new ProjectPreparation(f.s, reopened, f.witness, nativeFor(f.s))
    const commands: string[] = []
    const working = { scope: "controller" as const, projectID: f.s.projectId,
      send: async (route: string, raw: string) => {
        if (route === "reads") return '{"kind":"read"}'
        commands.push(raw); return '{"kind":"settled","outcome":{"kind":"success"}}'
      } }
    const result = await restarted.prepare("interrupted", working, signal)
    assert.equal(result.kind, "project-prepared")
    assert.deepEqual(commands, [failing[0]], "restart continues the retained original command, not a new one")
    const requestKey = preparationIdentity(f.s, "interrupted", "create-profile")
    assert.equal(await reopened.read("preparation-command", requestKey), commands[0])
    assert.equal(result.launchAuthorized, false, "recovery of a preparation command is never launch authorization")
  } finally { await f.cleanup() }
})
