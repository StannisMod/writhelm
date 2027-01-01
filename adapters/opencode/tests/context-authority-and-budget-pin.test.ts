// SPDX-License-Identifier: AGPL-3.0-only
// Hook-only fixture: no service, provider, model call or installed-host qualification.
// Mutation pins for the CT-10 context-dispatcher admission authority and the CT-02/CT-07
// continuation-packet budget boundary. Every admission call runs inside the dispatcher's
// still-open host Scope: after Scope close `closed` refuses in runtime() and would mask the
// exact target gate, so no assertion here relies on a post-release admission path.
import test from "node:test"
import assert from "node:assert/strict"
import { Effect } from "effect"
import type { Plugin } from "@opencode/plugin/effect"
import { registerNativeContextDispatcher } from "../src/native-context-dispatch.js"
import { nativeContextAdmission } from "../src/native-context-reference.js"
import type { NativeContextRuntime } from "../src/native-runtime.js"
import type { NativeCredentialRegistry } from "../src/native-credentials.js"
import { NativeContextSources } from "../src/native-context-source.js"
import { NativeContextExtraction } from "../src/native-context-extraction.js"
import { decodeNativeContextPolicy } from "../src/native-context-policy.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { contextJSON } from "../src/native-context-codec.js"
import { exactJSON } from "../src/strict-json.js"
import * as fs from "node:fs/promises"
import path from "node:path"
import {nativeTestRoot} from "./native-test-root.js"

const nativeRefusal = (error: unknown): boolean =>
  error instanceof Error && error.message === "native runtime unavailable or forbidden"

/** Dispatcher admission fixture. Hooks are registered exactly like the installed plugin would
 * register them, and the runtime registry answers from mutable binding/identity state so each
 * test flips exactly ONE authority predicate between its leading positive control and its
 * negative assertion. The unrouted session keeps profileJSON undefined, so controllerContext,
 * workerContext, checkContextPolicy and admitTool are unreachable downstream gates: the target
 * `if` in authority() is the only refusal on the path (and nothing else throws when it is
 * replaced by `false`, which is what makes each mutant measurably killed). */
function dispatcherPin(root: string, work: string, controllerSessionID: string) {
  const config = { root, hostId: "00000000-0000-0000-0000-00000000000f", workRoot: work }
  const hooks = new Map<string, Array<(event: any) => Effect.Effect<void, unknown>>>()
  const hook = (name: string, callback: any) => Effect.acquireRelease(Effect.sync(() => {
    hooks.set(name, [...(hooks.get(name) ?? []), callback]); return { dispose: Effect.void }
  }), () => Effect.sync(() => hooks.set(name, (hooks.get(name) ?? []).filter(c => c !== callback))))
  const ctx = { app: { version: "2.2.5" },
    session: { get: () => Effect.succeed({ location: { directory: work } }), hook },
    tool: { hook: (name: string, callback: any) => hook("tool:" + name, callback) } } as unknown as Plugin.Context
  const binding: { workRoot: string; scope: "controller" | "assignment" } = { workRoot: work, scope: "controller" }
  const identity: { scope: "controller" | "assignment" } = { scope: "controller" }
  const downstream = { controllerContext: 0, workerContext: 0, policy: 0, admitTool: 0 }
  const runtime = { hostId: config.hostId, controllerSessionID, registry: {
      inspect: async () => ({ scope: binding.scope, hostId: config.hostId, workRoot: binding.workRoot }),
      sourceIdentity: async () => ({ scope: identity.scope }),
      controllerContext: async () => { downstream.controllerContext++; throw Error("pin fixture: controllerContext is unreachable while profileJSON is undefined") },
      workerContext: async () => { downstream.workerContext++; throw Error("pin fixture: workerContext is unreachable in controller scope") },
    }, checkContextPolicy: async () => { downstream.policy++ }, admitTool: async () => { downstream.admitTool++ } } as unknown as NativeContextRuntime
  return {
    hooks, binding, identity, downstream,
    register: () => registerNativeContextDispatcher(ctx, config, () => runtime),
    admission: () => nativeContextAdmission(root, config.hostId, work),
    event: (sessionID: string) => ({ sessionID, model: { providerID: "MOCK", id: "no-call" } }) as never,
  }
}

test("CT-10 admission authority refuses a context binding from another work root; matching control resolves", async () => {
  const pin = dispatcherPin("/MOCK-pin-dispatch-workroot", "/MOCK-pin-work-root", "ses_pin_controller")
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* pin.register()
    const admission = pin.admission()
    // Positive control on the exact target path: every predicate matches, so the same
    // admission.compaction call resolves to `return current`. Passes on pristine AND mutant.
    pin.binding.workRoot = "/MOCK-pin-work-root"
    yield* Effect.promise(() => admission.compaction(pin.event("ses_pin_controller")))
    // Negative: ONLY binding.workRoot differs from config.workRoot. Pristine refuses at
    // `binding.workRoot!==config.workRoot`; the `false` mutant reaches `return current`
    // without any other refusal, so this assert.rejects fails (Missing expected rejection).
    pin.binding.workRoot = "/MOCK-pin-work-root-other"
    yield* Effect.promise(() => assert.rejects(admission.compaction(pin.event("ses_pin_controller")), nativeRefusal))
    assert.equal(pin.downstream.controllerContext, 0)
    assert.equal(pin.downstream.workerContext, 0)
    assert.equal(pin.downstream.policy, 0)
    assert.equal(pin.downstream.admitTool, 0)
  })))
  assert.ok([...pin.hooks.values()].every(callbacks => callbacks.length === 0), "Scope close releases every hook")
})

test("CT-10 admission authority refuses a source identity scope that differs from its binding; matching control resolves", async () => {
  const pin = dispatcherPin("/MOCK-pin-dispatch-scope", "/MOCK-pin-work-scope", "ses_pin_controller")
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* pin.register()
    const admission = pin.admission()
    // Positive control: sourceIdentity scope equals the binding scope, admission resolves.
    pin.binding.workRoot = "/MOCK-pin-work-scope"; pin.identity.scope = "controller"
    yield* Effect.promise(() => admission.compaction(pin.event("ses_pin_controller")))
    // Negative: ONLY sourceIdentity(sessionID).scope differs from binding.scope while the
    // binding itself stays a valid controller binding of this host and work root. Pristine
    // refuses at `if(identity.scope!==binding.scope)`; the `if(false)` mutant still enters
    // the controller branch (binding.scope), passes the controllerSessionID check with
    // profileJSON undefined and resolves, failing this assert.rejects.
    pin.identity.scope = "assignment"
    yield* Effect.promise(() => assert.rejects(admission.compaction(pin.event("ses_pin_controller")), nativeRefusal))
    assert.equal(pin.downstream.controllerContext, 0)
    assert.equal(pin.downstream.workerContext, 0)
    assert.equal(pin.downstream.policy, 0)
    assert.equal(pin.downstream.admitTool, 0)
  })))
  assert.ok([...pin.hooks.values()].every(callbacks => callbacks.length === 0), "Scope close releases every hook")
})

test("CT-10 controller-scope admission refuses a session that is not the current controller; matching control resolves", async () => {
  const pin = dispatcherPin("/MOCK-pin-dispatch-controller", "/MOCK-pin-work-controller", "ses_pin_actual_controller")
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* pin.register()
    const admission = pin.admission()
    // Positive control: the event session IS the runtime's controllerSessionID, resolves.
    pin.binding.workRoot = "/MOCK-pin-work-controller"; pin.identity.scope = "controller"
    yield* Effect.promise(() => admission.compaction(pin.event("ses_pin_actual_controller")))
    // Negative: binding and identity stay valid controller scope for this host/work root, but
    // the event session is a different chat. Pristine refuses at
    // `if(sessionID!==current.controllerSessionID)`; the `if(false)` mutant skips it, the
    // unrouted profileJSON stays undefined, lookup() still returns the same current runtime,
    // and the call resolves, failing this assert.rejects.
    yield* Effect.promise(() => assert.rejects(admission.compaction(pin.event("ses_pin_foreign_session")), nativeRefusal))
    assert.equal(pin.downstream.controllerContext, 0)
    assert.equal(pin.downstream.workerContext, 0)
    assert.equal(pin.downstream.policy, 0)
    assert.equal(pin.downstream.admitTool, 0)
  })))
  assert.ok([...pin.hooks.values()].every(callbacks => callbacks.length === 0), "Scope close releases every hook")
})

test("CT-02 and CT-07 continuation packet exactly filling the byte envelope is retained complete; one byte more refuses without truncation", async () => {
  const base =nativeTestRoot()
  const area = await fs.mkdtemp(path.join(base, "pin-byte-envelope-"))
  try {
    const work = path.join(area, "work"); await fs.mkdir(work, { mode: 0o700 })
    const custody = new LinuxNativeCustody(path.join(area, "custody"), [work]); await custody.initialize()
    const id = "00000000-0000-0000-0000-000000000001", profileId = "00000000-0000-0000-0000-000000000002"
    const sessionID = "ses_pin_budget"
    // Real NativeContextSources.captureContext production path: currentScope reads, packet
    // comparison against native instruction entries, 1 MiB native observation bound, the
    // finite conservative byte envelope on the retained artifact, then custody retain+proof.
    const registry = {
      inspect: async () => ({ scope: "controller", hostId: id, workRoot: work, principalId: id, credentialId: id,
        epoch: "a".repeat(64), delegationId: null, assignmentId: null, executionGeneration: null, bindingJSON: null }),
      sourceIdentity: async () => ({ storeId: id, projectId: id, controllerId: id, principalId: id, credentialId: id,
        scope: "controller", delegationId: null, assignmentId: null, executionGeneration: null }) } as unknown as NativeCredentialRegistry
    const sources = new NativeContextSources(registry, custody)
    const profileJSON = contextJSON({ projectId: id, profileId, revision: 0 })
    const observation = { id: "msg_pin_budget", type: "user", text: "Exact pin observation", time: { created: 1 } }
    let filler = 8
    const entries = () => [
      { key: "writhelm-mandatory-task", value: "Exact mandatory task clause with the complete obligation set" },
      { key: "writhelm-obligation-1", value: "Exact obligation clause: preserve every mandatory item verbatim" },
      { key: "writhelm-zz-context-filler", value: "f".repeat(filler) }]
    const native = { session: { context: async () => [observation], instructions: { entry: { list: async () => entries() } } } }
    const event = { sessionID, model: { providerID: "MOCK", id: "no-call" }, system: [], messages: [{ id: observation.id }] }
    const capture = () => sources.captureContext(native as never, event as never, profileJSON, contextJSON(entries()))
    // Calibration through the REAL production path: a small packet is captured and retained.
    const calibration = await capture()
    // Only ASCII filler grows between captures, so the retained artifact grows exactly one
    // byte per filler character: calibrate the packet to the full conservative byte envelope
    // (contextJSON default maximum, the same envelope every retained continuation source and
    // protected custody record must fit).
    filler += 2 * 1024 * 1024 - Buffer.byteLength(contextJSON(calibration.artifact))
    const exact = await capture()
    const raw = contextJSON(exact.artifact)
    assert.equal(Buffer.byteLength(raw), 2 * 1024 * 1024, "exact-fit continuation packet sits exactly at the envelope")
    assert.equal(await custody.read("native-source", exact.artifact.locatorId), raw,
      "the complete packet is retained byte-exact, never truncated")
    assert.equal(JSON.parse(raw).packet, contextJSON(entries()), "every obligation entry survives at the envelope")
    assert.deepEqual(exactJSON(JSON.parse(raw).packet, () => { throw Error("invalid") }), entries(),
      "no mandatory item is dropped, shortened or paraphrased")
    // One byte over the SAME obligation composition (only the admissible context text grows):
    // explicit refusal inside captureContext, before custody.retain — refuse/replan, never a
    // compressed packet with silently discarded obligations.
    filler += 1
    await assert.rejects(capture(), nativeRefusal, "one byte over the envelope refuses rather than compress")
    assert.equal((await custody.scan("native-source")).length, 2,
      "the oversized packet retains nothing and publishes no truncated replacement")
  } finally { await fs.rm(area, { recursive: true, force: true }) }
})

test("CT-07 native compaction reserves exactly fitting the pinned context budget decode; one token more refuses", () => {
  const key = { projectId: "00000000-0000-0000-0000-000000000001", profileId: "00000000-0000-0000-0000-000000000002", revision: 0 }
  const profileRecordJSON = contextJSON({ family: "profiles", key, payload: { platform: "linux",
    compactionPolicyId: "pin-compaction-policy", nativeProfileId: "pin-native-profile", contextTokens: 1000 } })
  const policy = (keepTokens: number, bufferTokens: number) => contextJSON({ formatVersion: 1,
    profileKeyJSON: contextJSON(key), policyId: "pin-compaction-policy", nativeProfileId: "pin-native-profile",
    auto: true, background: false, keepTokens, bufferTokens })
  // keep+buffer is the largest reserve pair that still fits the pinned context budget.
  assert.deepEqual(decodeNativeContextPolicy(profileRecordJSON, policy(500, 499)), { keep: 500, buffer: 499 })
  // One token more (keep+buffer equals contextTokens) must refuse, never widen the budget.
  assert.throws(() => decodeNativeContextPolicy(profileRecordJSON, policy(500, 500)), nativeRefusal)
  assert.throws(() => decodeNativeContextPolicy(profileRecordJSON, policy(501, 499)), nativeRefusal)
})

test("CT-07 extraction profile reserves exactly matching the pinned token budget pass; one token less refuses", () => {
  const profile = { profileJSON: contextJSON({ projectId: "00000000-0000-0000-0000-000000000001",
      profileId: "00000000-0000-0000-0000-000000000002", revision: 0 }),
    model: { providerID: "MOCK", id: "no-call" }, baseURL: null, routeID: "pin-route", effortOptionKey: "effort",
    nativeOptions: { maxTokens: 64, effort: "bounded" } }
  const extraction = new NativeContextExtraction({ app: { version: "2.2.5" } } as never,
    { scopeKind: () => "assignment" } as never, profile)
  const record = (outputReserveTokens: number, compactionReserveTokens: number) => contextJSON({ family: "profiles",
    key: exactJSON(profile.profileJSON, () => { throw Error("invalid") }),
    payload: { route: "pin-route", effort: "bounded", model: { providerId: "MOCK", modelId: "no-call" },
      outputReserveTokens, compactionReserveTokens } })
  // Reserves exactly covering the pinned maxTokens output budget are accepted.
  extraction.assertProfile(record(64, 64))
  // One token short on either reserve must refuse rather than shrink the mandatory reserve.
  assert.throws(() => extraction.assertProfile(record(63, 64)), nativeRefusal)
  assert.throws(() => extraction.assertProfile(record(64, 63)), nativeRefusal)
})
