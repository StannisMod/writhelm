// SPDX-License-Identifier: AGPL-3.0-only
// Contract pins for docs/contracts/agent-workflow.md: H1-11 outcome-complete planner roles
// without any native Goal UI, H1-02/H1-03 exact service packet delivery to assigned receivers
// (contracts, never parent transcript summaries, granting no execution), and the H1-01
// TypeScript-level pin that the governed surface is an OpenCode V2 plugin entry with a closed
// work catalogue. Real Linux custody where retention is involved; native/service ports are stubs.
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { randomUUID, createHash } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import type { OpenCodeClient } from "@opencode/client"
import type { NativeCredentialRegistry } from "../src/native-credentials.js"
import type { LinuxGitWitness } from "../src/linux-git-witness.js"
import { NativeInitialAdapter } from "../src/native-initial.js"
import { deliverNativeAssignmentContext } from "../src/native-assignment-context.js"
import { ProjectPreparation, preparationIdentity, type PreparationScope } from "../src/project-preparation.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { contextJSON } from "../src/native-context-codec.js"
import nativePrimaryPluginEffect from "../src/primary-server.js"
import { connectedCommands, connectedReads } from "../src/connected-catalogue.js"

const id = (n: number) => `00000000-0000-0000-0000-${n.toString(16).padStart(12, "0")}`

test("H1-11 pin: planner completion ends in an explicit owner launch-order question, never silent launch or a fake-complete graph", async t => {
  if (process.platform !== "linux") return t.skip("Linux custody adapter")
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base, "explicit protected Linux test root required")
  const root = await fs.mkdtemp(path.join(base, "h1-plan-pin-"))
  try {
    const workArea = path.join(root, "work"); await fs.mkdir(workArea, { mode: 0o700 })
    const custody = new LinuxNativeCustody(path.join(root, "custody"), [workArea]); await custody.initialize()
    const s: PreparationScope = { storeId: randomUUID(), projectId: randomUUID(), controllerId: randomUUID(),
      sessionID: "ses_pin_planner", root: path.join(root, "private"), workRoot: path.join(root, "unused-source"),
      worktreeParent: path.join(root, "unused-areas"), repositoryId: randomUUID() }
    const taskReference = { family: "task-revisions", key: { projectId: s.projectId, taskId: randomUUID(), revision: 0 }, digest: "b".repeat(64) }
    const retained = { result: { task: taskReference,
        manifest: { family: "input-manifests", key: { projectId: s.projectId, id: randomUUID() }, digest: "c".repeat(64) },
        profile: { family: "profiles", key: { projectId: s.projectId, profileId: randomUUID(), revision: 0 } } }, dependencies: [] }
    await custody.retain("prepared-task",
      contextJSON([s.storeId, s.projectId, s.controllerId, s.sessionID, "task-a"]), contextJSON(retained))
    const commands: string[] = []
    const work = { scope: "controller" as const, projectID: s.projectId,
      send: async (route: string, raw: string) => {
        if (route === "reads") return '{"kind":"read"}'
        commands.push(raw)
        const frame = JSON.parse(raw)
        return JSON.stringify({ kind: "settled", outcome: { kind: "success",
          result: { key: { projectId: s.projectId, id: frame.payload.planId }, digest: "a".repeat(64) } } })
      } }
    const prep = new ProjectPreparation(s, custody, {} as unknown as LinuxGitWitness, {} as unknown as OpenCodeClient)
    const signal = new AbortController().signal
    const result = await prep.plan("graph", ["task-a"], [{ id: "node-test", safeRepeat: true, after: [] }], ["node-test"], work, signal)
    assert.equal(result.kind, "dispatch-prepared")
    assert.equal(result.planId, preparationIdentity(s, "graph", "dispatch-plan"))
    assert.equal(result.launchAuthorized, false, "a complete plan is not launch authorization")
    assert.match(result.next, /writhelm_request_launch_order/, "planner outcome asks the owner for execution order")
    assert.match(result.next, /owner/)
    // Custody round-trips numbers losslessly (LosslessNumber), so the exact reference comparison
    // goes through the canonical contextJSON bytes instead of deepEqual on number objects.
    assert.equal(contextJSON(result.tasks), contextJSON([taskReference]),
      "the exact retained task references (revision included) reach the plan")
    assert.deepEqual(result.checks, [{ checkId: "node-test", command: ["project-check-v1", "node-test"], safeRepeat: true, dependencies: [] }])
    assert.equal(commands.length, 1)
    const sent = JSON.parse(commands[0]!)
    assert.equal(sent.operation, "record_dispatch_plan")
    assert.equal(sent.payload.planId, result.planId)
    assert.equal(sent.payload.controllerId, s.controllerId)
    // Unresolved branches stay visibly held instead of being reported as complete.
    await assert.rejects(() => prep.plan("graph", ["missing-task"],
      [{ id: "node-test", safeRepeat: true, after: [] }], ["node-test"], work, signal), /TASK_NOT_PREPARED_IN_THIS_CHAT/)
    assert.equal(commands.length, 1, "a held branch sends no canonical command")
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("H1-11 pin: native hook registration binds only prompt, context, tool and model surfaces — never a Goal UI", async t => {
  if (process.platform !== "linux") return t.skip("Linux native adapter registration")
  const registered: string[] = [], disposed: string[] = []
  const hook = (domain: string) => (name: string, _callback: unknown) => {
    registered.push(domain + ":" + name)
    return Promise.resolve({ dispose: async () => { disposed.push(domain + ":" + name) } })
  }
  const contextFor = (version: string) => ({ app: { version },
    session: { hook: hook("session@" + version) }, tool: { hook: hook("tool@" + version) } }) as unknown as Plugin.Context
  const adapter = new NativeInitialAdapter(contextFor("2.4.2"), {} as unknown as OpenCodeClient,
    {} as unknown as NativeCredentialRegistry, {} as unknown as LinuxNativeCustody, {} as unknown as LinuxNativeCustody, "ses_pin_controller")
  try {
    const registration = await adapter.register()
    assert.deepEqual(registered, ["session@2.4.2:prompt", "session@2.4.2:context", "tool@2.4.2:execute.before", "session@2.4.2:model.request"],
      "the closed registration surface: native session prompts/context, tool execution and model requests")
    assert.ok(![...registered, ...disposed].some(name => /goal/i.test(name)), "no native Goal UI surface is ever registered")
    await assert.rejects(() => adapter.register(), /native runtime unavailable or forbidden/,
      "the same location target never re-registers")
    const second = await adapter.register(contextFor("2.2.5"))
    assert.equal(registered.length, 8, "a distinct location target registers its own hook set")
    await registration.dispose()
    assert.equal(disposed.length, 8, "disposal drains every registered hook of the adapter")
    await second.dispose()
    assert.equal(disposed.length, 8)
  } finally { await adapter.close() }
})

type PacketFrame = { assignmentId: string; executionGeneration: string; bindingJSON: string; profileRecordJSON: string; packet: string }
const packetEntries = [
  { key: "writhelm-task-contract", value: contextJSON({ kind: "task-contract", statement: "EXACT approved contract, no summary substitution" }) },
  { key: "writhelm-record-binding", value: contextJSON({ family: "assignment-bindings", key: { assignmentId: id(2) }, payload: { intendedExecution: { template: "executor-v1" } } }) }
]
const frameFor = (packet: string): PacketFrame => ({ assignmentId: id(2), executionGeneration: "0",
  bindingJSON: contextJSON({ scope: "assignment", assignmentId: id(2) }), profileRecordJSON: contextJSON({ family: "profiles" }), packet })

/** Isolated delivery lane: recorded puts, controllable installed/final instruction lists. The
 * first argument of deliverNativeAssignmentContext is the native session port {instructions}. */
function lane(frame: PacketFrame, installed: readonly { key: string; value: string }[],
  finalList?: readonly { key: string; value: string }[]) {
  const puts: { sessionID: string; key: string; value: string }[] = []
  let listCalls = 0
  const native = { instructions: { entry: {
    list: async () => {
      listCalls++
      if (listCalls >= 2 && finalList !== undefined) return finalList.map(entry => ({ ...entry }))
      return listCalls === 1 ? installed.map(entry => ({ ...entry })) : [...installed, ...puts].map(entry => ({ ...entry }))
    },
    put: async (entry: { sessionID: string; key: string; value: string }) => { puts.push({ ...entry }) } } } }
  const binding = { scope: "assignment", assignmentId: frame.assignmentId, executionGeneration: frame.executionGeneration }
  const registry = { inspect: async () => binding, assignmentContext: async () => frame }
  return { native: native as unknown as Parameters<typeof deliverNativeAssignmentContext>[0],
    registry: registry as unknown as Parameters<typeof deliverNativeAssignmentContext>[1], puts: () => puts }
}

test("H1-02 pin: assignment-context delivery is a routine planner action that installs only exact service packet entries and grants no execution", async () => {
  const packet = contextJSON(packetEntries)
  const good = lane(frameFor(packet), [])
  const result = await deliverNativeAssignmentContext(good.native, good.registry, "ses_pin_worker", new AbortController().signal)
  assert.equal(Object.isFrozen(result), true)
  assert.equal(result.executionGranted, false, "context delivery grants no execution")
  assert.equal(result.assignmentId, id(2)); assert.equal(result.executionGeneration, "0")
  assert.equal(result.entries, packetEntries.length)
  assert.equal(result.packetDigest, createHash("sha256").update(packet).digest("hex"))
  assert.deepEqual(good.puts(), packetEntries.map(entry => ({ sessionID: "ses_pin_worker", key: entry.key, value: entry.value })),
    "only the service's exact packet entries are written, nothing else on the session")
  // Negative with zero side effects: a non-assignment scope refuses before any packet read or write.
  const foreignRegistry = { inspect: async () => ({ scope: "controller" }),
    assignmentContext: async () => { throw Error("must not read a packet") } }
  const foreignNative = { instructions: { entry: { list: async () => [], put: async () => { throw Error("must not write") } } } }
  await assert.rejects(() => deliverNativeAssignmentContext(
    foreignNative as unknown as Parameters<typeof deliverNativeAssignmentContext>[0],
    foreignRegistry as unknown as Parameters<typeof deliverNativeAssignmentContext>[1], "ses_pin_worker", new AbortController().signal))
  // A pre-aborted signal refuses without touching native instructions.
  const abortedLane = lane(frameFor(packet), [])
  const controller = new AbortController(); controller.abort()
  await assert.rejects(() => deliverNativeAssignmentContext(abortedLane.native, abortedLane.registry, "ses_pin_worker", controller.signal))
  assert.equal(abortedLane.puts().length, 0)
})

test("H1-03 pin: workers receive the complete fixed service packet, never a transcript summary, a partial install or an invented entry", async () => {
  const packet = contextJSON(packetEntries)
  // Positive control: the honest fixed packet installs exactly.
  const good = lane(frameFor(packet), [])
  assert.equal((await deliverNativeAssignmentContext(good.native, good.registry, "ses_pin_worker", new AbortController().signal)).entries, 2)
  // A parent transcript summary key is refused before any write; workers get contracts only.
  const summary = lane(frameFor(contextJSON([{ key: "parent-transcript-summary", value: "planner chat transcript" }, ...packetEntries])), [])
  await assert.rejects(() => deliverNativeAssignmentContext(summary.native, summary.registry, "ses_pin_worker", new AbortController().signal))
  assert.equal(summary.puts().length, 0)
  // Duplicate packet keys refuse without writes.
  const duplicate = lane(frameFor(contextJSON([packetEntries[0]!, packetEntries[0]!])), [])
  await assert.rejects(() => deliverNativeAssignmentContext(duplicate.native, duplicate.registry, "ses_pin_worker", new AbortController().signal))
  assert.equal(duplicate.puts().length, 0)
  // An incompatible already-installed writhelm entry refuses before any write; unrelated native
  // instructions are never erased.
  const incompatible = lane(frameFor(packet), [{ key: packetEntries[0]!.key, value: "DIFFERENT retained bytes" }, { key: "user-notes", value: "unrelated native instruction" }])
  await assert.rejects(() => deliverNativeAssignmentContext(incompatible.native, incompatible.registry, "ses_pin_worker", new AbortController().signal))
  assert.equal(incompatible.puts().length, 0)
  // A service frame that changes mid-delivery refuses with zero new writes (first entry pre-installed).
  const first = packetEntries[0]!
  let reads = 0
  const shiftingPuts: { sessionID: string; key: string; value: string }[] = []
  const shiftingNative = { instructions: { entry: { list: async () => [first].slice(),
    put: async (entry: { sessionID: string; key: string; value: string }) => { shiftingPuts.push({ ...entry }) } } } }
  const shiftingRegistry = { inspect: async () => ({ scope: "assignment", assignmentId: id(2), executionGeneration: "0" }),
    assignmentContext: async () => (reads++ === 0 ? frameFor(packet) : frameFor(contextJSON([first]))) }
  await assert.rejects(() => deliverNativeAssignmentContext(
    shiftingNative as unknown as Parameters<typeof deliverNativeAssignmentContext>[0],
    shiftingRegistry as unknown as Parameters<typeof deliverNativeAssignmentContext>[1], "ses_pin_worker", new AbortController().signal))
  assert.equal(shiftingPuts.length, 0, "a changed packet never silently installs under the old observation")
  // A lying final instruction list (missing one delivered entry) refuses; only exact packet bytes were put.
  const lying = lane(frameFor(packet), [], [packetEntries[0]!])
  await assert.rejects(() => deliverNativeAssignmentContext(lying.native, lying.registry, "ses_pin_worker", new AbortController().signal))
  assert.deepEqual(lying.puts(), packetEntries.map(entry => ({ sessionID: "ses_pin_worker", key: entry.key, value: entry.value })),
    "the attempted install carried only exact packet entries, no invented bytes")
})

test("H1-01 pin (TS): the governed surface is an OpenCode V2 plugin entry with a closed work catalogue and no owner-decision primitive", () => {
  // Compile-time pin: the default export must remain the plugin effect surface that controls
  // native sessions/context. This structural binding fails to compile if the entry stops being
  // a plugin (for example a model-runtime replacement or a second normative corpus loader).
  const governedPluginEffect: { effect: (context: never) => unknown } = nativePrimaryPluginEffect
  assert.equal(typeof governedPluginEffect.effect, "function")
  assert.ok(connectedCommands instanceof Set)
  for (const command of connectedCommands) assert.match(command, /^[a-z_]+$/)
  // Writhelm owns canonical transitions; the model-facing work catalogue carries no owner-decision,
  // credential or registration primitive — those live on separate trusted surfaces (H1-01/H1-02).
  for (const forbidden of ["resolve_approval", "rotate_credential", "revoke_access", "register_controller", "goal"])
    assert.ok(!connectedCommands.has(forbidden), `the work catalogue must not carry ${forbidden}`)
  assert.ok(connectedCommands.has("create_task_revision") && connectedCommands.has("submit_result"))
  assert.ok(connectedReads instanceof Set)
  for (const read of connectedReads) assert.match(read, /^(read|list)_[a-z_]+$/)
  assert.ok(!connectedReads.has("read_credential"), "no credential-body read is model-facing")
})
