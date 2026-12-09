// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import type { SessionApi } from "@opencode/client/promise/api"
import { ConnectedNativeAdapter, type ConnectedNativeBridge, type RetainedConnectedEnvelope } from "../src/connected-native.js"

// Explicit SDK-shaped MOCK. No host/client constructor, inference, installed profile or network call.
function fixture(reviewer=false) {
  const rawJSON = '{"assignment":{"generation":9007199254740993},"opaque":"exact service bytes"}'
  let envelope: RetainedConnectedEnvelope = { key: "k", rawJSON, digest: createHash("sha256").update(rawJSON).digest("hex"), bindingJSON: "exact-binding-json",
    hostID: "host", sessionID: "ses_mock", messageID: "msg_mock", text: "Blocker B resolved; continue.",
    metadata: { continuationId: "condition", assignmentId: "assignment", executionGeneration: "9007199254740993" },
    instructions: [{ key: "writhelm-task", value: "exact assigned task" },...(reviewer?[{key:"writhelm-candidate-review-ticket-fixture",value:"explicit MOCK service-issued reviewer packet"}]:[])] }
  const hooks = new Map<string, (event: { sessionID: string;tool?:string }) => Promise<void>>()
  let payload: unknown, wakes = 0, claims = 0, state: "qualified-quiescent" | "active" | "held" = "qualified-quiescent"
  let loseReply = false, admitWithoutWake = false, badBody = false, interrupts = 0
  let pauseMode:"unknown"|"confirmed"|"wait-unknown"="unknown",waits=0
  let failBeforeAdmit = false, qualifiedAbsent = false
  let retainedReads = 0
  let instructions = [...envelope.instructions], puts = 0
  let forbidAuthorityReads = false
  const pauses = new Set<string>()
  let afterPauseClaim:undefined|(()=>Promise<void>)
  let nextCurrent: { enter: () => void; wait: Promise<void> } | undefined
  let observed!: () => void
  const boundary = new Promise<void>(resolve => { observed = resolve })
  const observations: string[] = []
  const bridge: ConnectedNativeBridge = {
    retained: async () => { retainedReads++; return envelope }, managed: sessionID => sessionID === envelope.sessionID,
    current: async () => {
      assert.equal(forbidAuthorityReads, false, "immutable reconciliation must not recapture service authority")
      const captured = state, pending = nextCurrent; nextCurrent = undefined
      if (pending) { pending.enter(); await pending.wait }
      return captured
    }, binding: async () => { assert.equal(forbidAuthorityReads, false, "immutable reconciliation must not recapture service binding"); return envelope.bindingJSON },
    retainObservation: async (_key, raw) => { observations.push(raw); if (raw.includes("held-boundary")) observed() },
    observations: async () => observations,
    claimDispatch: async () => { if (claims) return false; claims++; return true },
    claimPauseDispatch: async (_key, _digest, intent) => {
      assert.equal(state, "held"); assert.equal(intent, "exact-pause-intent")
      if (pauses.has(intent)) return false
      pauses.add(intent);await afterPauseClaim?.();return true
    },
    absentAndQuiescent: async () => qualifiedAbsent,
  }
  const ctx = {
    app: { version: "2.2.5" },
    session: {
      get: async () => ({ id: envelope.sessionID }),
      interrupt: async (input:unknown) => {
        assert.deepEqual(input,{sessionID:envelope.sessionID,resume:false},"Pause must explicitly disable native automatic resume")
        interrupts++
        if(pauseMode==="unknown")throw new Error("MOCK lost interrupt acknowledgement")
        return {interrupted:true}
      },
      wait:async()=>{waits++;if(pauseMode==="wait-unknown")throw new Error("MOCK unknown native wait")},
      instructions: { entry: { list: async () => instructions, put: async (entry: { key: string; value: string }) => {
        puts++; instructions = [...instructions.filter(i => i.key !== entry.key), { key: entry.key, value: entry.value }]
      } } },
      hook: async (name: string, callback: (event: { sessionID: string }) => Promise<void>) => { hooks.set(name, callback); return { dispose: async () => {} } },
      synthetic: async (input: Record<string, unknown>) => {
        if (failBeforeAdmit) throw new Error("MOCK original dispatch ended before admission")
        payload = { id: input.id, sessionID: input.sessionID, type: "synthetic", payload: { text: badBody ? "forged body" : input.text, metadata: input.metadata } }
        // Native ID admission dedup would NOT prevent another wake on another invocation.
        if (!admitWithoutWake) wakes++
        if (loseReply || admitWithoutWake) throw new Error("mock external acknowledgement lost")
        return payload
      },
    },
    tool: { hook: async (_name: string, callback: (event: { sessionID: string }) => Promise<void>) => { hooks.set("tool", callback); return { dispose: async () => {} } } },
  } as unknown as Plugin.Context
  const promoted=()=>{const p=payload as any;return p?{id:p.id,type:p.type,text:p.payload.text,metadata:p.payload.metadata,time:{created:1}}:undefined}
  const client = { inbox: { list: async () => payload ? [payload] : [] }, message: { get: async () => { if (!payload) throw new Error("absent"); return promoted() } }, context: async () => payload ? [promoted()] : [] } as unknown as Pick<SessionApi, "inbox" | "message" | "context">
  const adapter = new ConnectedNativeAdapter(ctx, client, bridge, "host")
  return { adapter, envelope, hooks, boundary, observations, get wakes() { return wakes },
    freshAdapter() { return new ConnectedNativeAdapter(ctx, client, bridge, "host") },
    get pauseClaims() { return pauses.size },
    afterPauseClaim(run:()=>Promise<void>){afterPauseClaim=run},
    get retainedReads() { return retainedReads },
    get interrupts() { return interrupts },
    get waits(){return waits},
    pauseMode(mode:"confirmed"|"wait-unknown"){pauseMode=mode},
    get puts() { return puts },
    successor(){
      const rawJSON=envelope.rawJSON+"\n"
      envelope={...envelope,key:"next",rawJSON,digest:createHash("sha256").update(rawJSON).digest("hex"),
        messageID:"msg_next",instructions:[{key:"writhelm-task",value:"new exact assigned task"}]}
      return envelope
    },
    emptyPacket() { instructions = [] }, changedPacket() { instructions = [{ key: "writhelm-task", value: "unexpected old source" }] },
    forbidAuthorityReads() { forbidAuthorityReads = true },
    suspendCurrent() {
      let enter!: () => void, resume!: () => void
      const entered = new Promise<void>(resolve => { enter = resolve }), wait = new Promise<void>(resolve => { resume = resolve })
      nextCurrent = { enter, wait }; return { entered, resume }
    },
    failBeforeAdmit() { failBeforeAdmit = true },
    qualifyAbsent() { assert.equal(payload, undefined); qualifiedAbsent = true },
    authorizeLinkedRetry() { assert.equal(qualifiedAbsent, true); assert.equal(payload, undefined); claims = 0; failBeforeAdmit = false },
    active() { state = "active" }, revoke() { state = "held" },
    qualified(){state="qualified-quiescent"},
    lose() { loseReply = true }, noWake() { admitWithoutWake = true }, forge() { badBody = true } }
}

test("confirmed later-generation continuation restores without another wake, interrupt or packet mutation",async()=>{
  const f=fixture()
  await f.adapter.register();await f.adapter.prepare("k");await f.adapter.deliver("k");f.active()
  const restored=f.freshAdapter()
  try{
    assert.equal(await restored.restoreActive("ses_mock",["k"]),true)
    await restored.admitTool("ses_mock","read")
    assert.equal(await restored.restoreActive("ses_mock",["k"]),true)
    assert.equal(f.wakes,1);assert.equal(f.interrupts,0);assert.equal(f.puts,0)
    await assert.rejects(restored.restoreActive("ses_foreign",["k"]))
    await assert.rejects(restored.restoreActive("ses_mock",["k","k"]))
    f.revoke()
    assert.equal(await restored.restoreActive("ses_mock",["k"]),false)
    await assert.rejects(restored.admitTool("ses_mock","read"))
    assert.equal(f.wakes,1)
  }finally{await restored.close(true);await f.adapter.close(true)}
})

test("MOCK exact service packet installs only behind qualified hold; changed source is not overwritten", async () => {
  const f = fixture(); await f.adapter.register(); f.emptyPacket()
  assert.equal(await f.adapter.prepare("k"), true); assert.equal(f.puts, 1)
  assert.equal(await f.adapter.prepare("k"), true); assert.equal(f.puts, 1)
  await f.adapter.deliver("k"); f.active(); await f.adapter.release("k"); f.changedPacket()
  await assert.rejects(f.hooks.get("tool")!({ sessionID: "ses_mock" }), /managed tool admission held/)
  await f.adapter.close()
  const bad = fixture(); await bad.adapter.register(); bad.changedPacket()
  await assert.rejects(bad.adapter.prepare("k"), /unknown or changed mandatory/)
  assert.equal(bad.puts, 0); assert.equal(bad.wakes, 0)
  await bad.adapter.close()
  const held = fixture(); await held.adapter.register(); held.emptyPacket(); held.revoke()
  assert.equal(await held.adapter.prepare("k"), false); assert.equal(held.puts, 0)
  await held.adapter.close()
})

test("MOCK original-effect reconciliation does not reenter service current-authority monitor", async () => {
  const f = fixture(); await f.adapter.register(); await f.adapter.hold("k")
  assert.equal(await f.adapter.deliver("k"), "matched-wake")
  f.forbidAuthorityReads()
  assert.equal(await f.adapter.reconcile("k"), "matched-wake")
  // Immutable observation grants no new effect: delivery still attempts current authorization.
  await assert.rejects(f.adapter.deliver("k"), /must not recapture service binding/)
  assert.equal(f.wakes, 1)
  await f.adapter.close()
})

test("MOCK pinned synthetic path: original admission+wake, atomic no-repeat claim, active release", async () => {
  const f = fixture(); await f.adapter.register(); assert.equal(await f.adapter.hold("k"), true)
  await assert.rejects(f.hooks.get("tool")!({ sessionID: "ses_mock" }))
  assert.equal(await f.adapter.deliver("k"), "matched-wake")
  await assert.rejects(f.adapter.deliver("k"), /reconcile original dispatch/)
  assert.equal(f.wakes, 1)
  await assert.rejects(f.adapter.release("k"), /canonical active/)
  f.active(); await f.adapter.release("k"); await f.hooks.get("tool")!({ sessionID: "ses_mock" })
  assert.equal(f.envelope.metadata.executionGeneration, "9007199254740993")
  assert.match(f.envelope.rawJSON, /9007199254740993/)
  f.revoke(); await assert.rejects(f.hooks.get("tool")!({ sessionID: "ses_mock" }))
  await f.adapter.close()
})
test("MOCK released ACTIVE rehold precedes exact pause; lost interrupt reply cannot confirm or replay", async () => {
  const f = fixture(); await f.adapter.register(); await f.adapter.hold("k")
  await f.adapter.deliver("k"); f.active(); await f.adapter.release("k")
  await f.hooks.get("tool")!({ sessionID: "ses_mock" })
  await assert.rejects(f.adapter.hold("k"), /cannot silently reclose/)
  f.revoke(); await f.adapter.rehold("k")
  await assert.rejects(f.hooks.get("tool")!({ sessionID: "ses_mock" }))
  await f.adapter.pause("k", "exact-pause-intent"); await f.adapter.pause("k", "exact-pause-intent")
  assert.equal(f.interrupts, 1); assert.equal(f.wakes, 1)
  assert.ok(f.observations.some(v => v.includes("pause-outcome-unknown")))
  await assert.rejects(f.adapter.release("k"), /canonical active/)
  await f.adapter.close()
})
test("MOCK pause claim is not proof of native invocation; original unknown witness distinguishes caught failure",async()=>{
  for(const beforeCall of [true,false]){
    const f=fixture();await f.adapter.register();f.active()
    const rawJSON='{"kind":"binding"}'
    const target={key:"binding-target",rawJSON,digest:createHash("sha256").update(rawJSON).digest("hex"),
      bindingJSON:f.envelope.bindingJSON,hostID:"host",sessionID:"ses_mock"}
    await f.adapter.reholdBinding(target);f.revoke()
    if(beforeCall)f.afterPauseClaim(()=>f.adapter.close())
    if(beforeCall)await assert.rejects(f.adapter.pauseBinding(target,"exact-pause-intent"))
    else await f.adapter.pauseBinding(target,"exact-pause-intent")
    assert.equal(f.pauseClaims,1)
    assert.equal(f.interrupts,beforeCall?0:1)
    assert.equal(f.observations.some(raw=>JSON.parse(raw).kind==="binding-pause-outcome-unknown"),!beforeCall)
    assert.equal(await f.adapter.cooperativePauseHeld(target,"exact-pause-intent"),false)
    for(let recovery=0;recovery<2;recovery++){
      const fresh=f.freshAdapter()
      await fresh.reholdBinding(target)
      await fresh.pauseBinding(target,"exact-pause-intent")
      assert.equal(f.interrupts,beforeCall?0:1,"An existing claim never authorizes replay")
      assert.equal(await fresh.cooperativePauseHeld(target,"exact-pause-intent"),false)
      await fresh.close()
    }
  }
})
test("MOCK cooperative pause requires original interrupt and completed native wait; restart cannot adopt a stale witness",async()=>{
  for(const mode of ["confirmed","wait-unknown"] as const){
    const f=fixture();await f.adapter.register();f.active();f.pauseMode(mode)
    const rawJSON='{"kind":"binding"}'
    const target={key:"binding-target",rawJSON,digest:createHash("sha256").update(rawJSON).digest("hex"),
      bindingJSON:f.envelope.bindingJSON,hostID:"host",sessionID:"ses_mock"}
    await f.adapter.reholdBinding(target);f.revoke()
    assert.equal(await f.adapter.cooperativePauseHeld(target,"exact-pause-intent"),false)
    await f.adapter.pauseBinding(target,"exact-pause-intent")
    assert.equal(await f.adapter.sameBindingCooperativelyPaused(target.sessionID,target.bindingJSON),mode==="confirmed")
    if(mode==="confirmed"){
      f.qualified()
      assert.equal(await f.adapter.hold("k"),true)
      assert.equal(await f.adapter.sameBindingCooperativelyPaused(target.sessionID,target.bindingJSON),true,
        "Exact continuation preparation preserves the original pause witness behind its closed gate")
      assert.equal(await f.adapter.sameBindingCooperativelyPaused(target.sessionID,"other-binding"),false)
    }
    f.forbidAuthorityReads()
    assert.equal(await f.adapter.cooperativePauseHeld(target,"exact-pause-intent"),mode==="confirmed")
    assert.equal(await f.adapter.cooperativePauseHeld(target,"other-intent"),false)
    assert.equal(f.interrupts,1);assert.equal(f.waits,1);assert.equal(f.wakes,0)
    await f.adapter.close()
    const fresh=f.freshAdapter()
    assert.equal(await fresh.cooperativePauseHeld(target,"exact-pause-intent"),false)
    await fresh.close()
  }
})
test("MOCK successor replaces only known exact instructions behind a cooperative same-binding pause",async()=>{
  for(const unknown of [false,true]){
    const f=fixture();await f.adapter.register()
    assert.equal(await f.adapter.prepare("k"),true)
    const rawJSON='{"kind":"binding"}'
    const target={key:"binding-target",rawJSON,digest:createHash("sha256").update(rawJSON).digest("hex"),
      bindingJSON:f.envelope.bindingJSON,hostID:"host",sessionID:"ses_mock"}
    await f.adapter.reholdBinding(target);f.revoke();f.pauseMode("confirmed")
    await f.adapter.pauseBinding(target,"exact-pause-intent")
    f.qualified();const next=f.successor()
    if(unknown){
      f.changedPacket()
      await assert.rejects(f.adapter.prepare(next.key),/unknown mandatory instruction/)
      assert.equal(f.puts,0)
    }else{
      assert.equal(await f.adapter.prepare(next.key),true)
      assert.equal(await f.adapter.continuedPacketMatches(next.sessionID,next.bindingJSON),true)
      f.changedPacket()
      assert.equal(await f.adapter.continuedPacketMatches(next.sessionID,next.bindingJSON),false)
    }
    assert.equal(f.wakes,0);await f.adapter.close()
  }
})
test("MOCK first ACTIVE blocker reholds and pauses an actual binding with no retained continuation", async () => {
  const f = fixture(); await f.adapter.register(); f.active()
  const rawJSON = '{"kind":"binding","generation":9007199254740993}'
  const target = { key: "binding-target", rawJSON, digest: createHash("sha256").update(rawJSON).digest("hex"),
    bindingJSON: f.envelope.bindingJSON, hostID: "host", sessionID: "ses_mock" }
  await assert.rejects(f.adapter.reholdBinding({ ...target, hostID: "wrong" }))
  await assert.rejects(f.adapter.reholdBinding({ ...target, bindingJSON: "stale-generation" }))
  await assert.rejects(f.adapter.pauseBinding(target, "exact-pause-intent"))
  await f.adapter.reholdBinding(target)
  for (const hook of ["tool", "context"]) await assert.rejects(f.hooks.get(hook)!({ sessionID: "ses_mock" }), /held without continuation/)
  f.revoke()
  await f.adapter.pauseBinding(target, "exact-pause-intent")
  await f.adapter.pauseBinding(target, "exact-pause-intent")
  assert.equal(f.pauseClaims, 1); assert.equal(f.interrupts, 1); assert.equal(f.wakes, 0)
  assert.equal(f.retainedReads, 0, "no historical envelope lookup")
  assert.ok(f.observations.every(raw => !raw.includes("messageID") && !raw.includes("continuationId")))
  assert.ok(f.observations.some(raw => raw.includes("binding-pause-outcome-unknown")))
  assert.equal(await f.adapter.hold("k"), false, "interrupt acknowledgement is not qualified quiescence")
  await f.adapter.close()
  const fresh = f.freshAdapter(); await fresh.register(); await fresh.reholdBinding(target)
  await fresh.pauseBinding(target, "exact-pause-intent")
  assert.equal(f.interrupts, 1); assert.equal(f.wakes, 0)
  await fresh.close()
})
test("MOCK lost reply needs actual held-boundary evidence, not inbox equality", async () => {
  const f = fixture(); f.lose(); await f.adapter.register(); await f.adapter.hold("k")
  assert.equal(await f.adapter.deliver("k"), "unknown")
  assert.equal(await f.adapter.reconcile("k"), "unknown")
  const pending = f.hooks.get("context")!({ sessionID: "ses_mock" })
  await f.boundary
  assert.equal(await f.adapter.reconcile("k"), "matched-wake")
  f.active(); await f.adapter.release("k"); await pending
  assert.equal(f.wakes, 1); await assert.rejects(f.adapter.deliver("k"))
  await f.adapter.close()
})
test("MOCK rehold invalidates in-flight tool and context admissions even when old current read returns active", async () => {
  for (const hook of ["tool", "context"]) {
    const f = fixture(); await f.adapter.register(); await f.adapter.hold("k")
    await f.adapter.deliver("k"); f.active(); await f.adapter.release("k")
    const cut = f.suspendCurrent(), admission = f.hooks.get(hook)!({ sessionID: "ses_mock" })
    const rejected = assert.rejects(admission)
    await cut.entered; f.revoke(); await f.adapter.rehold("k"); cut.resume(); await rejected
    assert.equal(f.wakes, 1); await f.adapter.close()
  }
})
test("MOCK admit-before-wake crash holds; same-ID wrong body conflicts; neither proves wake", async () => {
  const f = fixture(); f.noWake(); await f.adapter.register(); await f.adapter.hold("k")
  assert.equal(await f.adapter.deliver("k"), "unknown"); assert.equal(await f.adapter.reconcile("k"), "unknown")
  assert.equal(f.wakes, 0); await assert.rejects(f.adapter.deliver("k")); await f.adapter.close()
  const g = fixture(); g.forge(); await g.adapter.register(); await g.adapter.hold("k")
  assert.equal(await g.adapter.deliver("k"), "conflict"); assert.equal(await g.adapter.reconcile("k"), "conflict")
  await g.adapter.close()
})
test("MOCK positive not-performed requires qualified original quiescence before linked new-attempt dispatch", async () => {
  const f = fixture(); f.failBeforeAdmit(); await f.adapter.register(); await f.adapter.hold("k")
  assert.equal(await f.adapter.deliver("k"), "unknown")
  assert.equal(await f.adapter.reconcile("k"), "unknown")
  await assert.rejects(f.adapter.deliver("k"), /reconcile original dispatch/)
  f.qualifyAbsent(); assert.equal(await f.adapter.reconcile("k"), "not-performed")
  f.authorizeLinkedRetry() // protected MOCK bridge changes its canonical current armed-attempt claim
  assert.equal(await f.adapter.deliver("k"), "matched-wake"); assert.equal(f.wakes, 1)
  await assert.rejects(f.adapter.deliver("k"), /reconcile original dispatch/)
  await f.adapter.close()
})
test("MOCK fresh adapter rebuilds local gate from retained receiver and protected original-dispatch facts", async () => {
  const f = fixture(); await f.adapter.register(); await f.adapter.hold("k")
  assert.equal(await f.adapter.deliver("k"), "matched-wake"); await f.adapter.close()
  const fresh = f.freshAdapter(); await fresh.register(); assert.equal(await fresh.hold("k"), true)
  assert.equal(await fresh.reconcile("k"), "matched-wake")
  await assert.rejects(fresh.deliver("k"), /reconcile original dispatch/)
  f.active(); await fresh.release("k"); assert.equal(f.wakes, 1)
  await fresh.close()
})
test("MOCK restored connected reviewer refuses cached tools using its exact service-bound mandatory packet",async()=>{
  const f=fixture(true);await f.adapter.register();await f.adapter.hold("k")
  assert.equal(await f.adapter.deliver("k"),"matched-wake");await f.adapter.close()
  const fresh=f.freshAdapter();await fresh.register();await fresh.hold("k")
  try{
    f.active();await fresh.release("k")
    for(const tool of ["edit","shell","execute","subagent","codemode","plugin_write"])
      await assert.rejects(f.hooks.get("tool")!({sessionID:"ses_mock",tool}),/reviewer tool execution forbidden/)
    await f.hooks.get("tool")!({sessionID:"ses_mock",tool:"writhelm_work_command"})
    f.changedPacket();await assert.rejects(f.hooks.get("tool")!({sessionID:"ses_mock",tool:"read"}))
    assert.equal(f.wakes,1)
  }finally{await fresh.close()}
})
