// SPDX-License-Identifier: AGPL-3.0-only
// H1-TUI-PARITY-001 T2: the terminal composition of the presentation core on stub TUI
// contexts — the gui-planner-registration harness pattern applied to the TUI surfaces
// (recorders for toast/dialog/keymap/slot/router/storage/data events). No installed TUI,
// serve, credential or model is claimed: the own-serve discovery is injected except in
// the default-entry test, which points XDG_STATE_HOME at a disposable state home whose
// registration names a loopback serve the test itself owns (the native-primary pattern).
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createRoot, createSignal, createEffect } from "solid-js"
import type { Plugin } from "@opencode/plugin/tui"
import { registerTuiPresentation, type TuiPresentation } from "../src/tui-presentation.js"
import entry from "../src/primary-tui.js"
import { LinuxNativeCustody } from "../src/native-runtime-custody.js"
import { ImportPresentation, PlannerRegistrationIpc } from "../src/contracts.js"

/** Bounded wait for a positive condition (the gui-planner-registration measurement
 * discipline: positive claims wait for their condition; negative claims wait a real-time
 * grace that covers the whole chain). */
const settle = async (condition: () => boolean, boundMs = 2000, what = "condition") => {
  const start = Date.now()
  while (!condition()) {
    assert.ok(Date.now() - start < boundMs, "bounded " + what + " timed out")
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
const grace = async (ms = 150) => { await new Promise(resolve => setTimeout(resolve, ms)) }
const refusedError = (code: string, message: string) => {
  const error = new Error("RPC call failed") as Error & { type?: string; data?: unknown }
  error.type = "REFUSED"; error.data = { code, message }
  return error
}
const pid = "00000000-0000-4000-a000-000000000002"
type RouteState = { type: "home" } | { type: "session"; sessionID: string }
type SessionFixture = { id: string; directory: string; created: number; projectID: string }
type RedeemMode = "ok" | "refused-forbidden" | "refused-unregistered"

interface TuiFixtureOptions {
  readonly version?: string
  readonly primaryRoot?: string
  readonly serve?: { url: string; password: string } | undefined
  readonly sessions?: SessionFixture[]
  readonly projects?: Array<{ id: string; canonical: string }>
  readonly register?: "ok" | "refused"
  readonly redeem?: RedeemMode
  readonly projectStatus?: "unregistered" | "registered"
  readonly location?: { directory: string }
  readonly route?: RouteState
}

/** A stub TUI context with recorders for every surface the composition touches. Storage
 * entries are solid signals behind proxies, so slot renders made inside a Solid root are
 * tracked exactly like the host tracks them — the reactive delivery witnesses (a banner
 * appearing or clearing with zero polling) are real effect re-runs, not manual
 * re-invocations. */
const tuiFixture = (options: TuiFixtureOptions) => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  const sessions: SessionFixture[] = (options.sessions ?? []).map(session => ({ ...session }))
  const projects = options.projects ?? []
  const workDirectory = options.location?.directory ?? projects[0]?.canonical ?? "/synthetic/tui-work"
  let redeemMode: RedeemMode = options.redeem ?? "ok"
  const [routeSignal, setRouteSignal] = createSignal<RouteState>(options.route ?? { type: "home" })
  const toasts: Array<{ variant?: string; title?: string; message: string }> = []
  const dialogs: Array<{ kind: string; options: unknown; resolve: (value: unknown) => void }> = []
  const slotClaims: Array<{ claim: { append?: string }; outputs: unknown[] }> = []
  const layers: Array<Record<string, unknown>> = []
  const navigations: unknown[] = []
  const sessionGets: string[] = []
  const eventHandlers = new Map<string, Array<(event: unknown) => void>>()
  const storeWrites = new Map<string, unknown[]>()
  const storeEntries = new Map<string, unknown>()
  const memoryEntries = new Map<string, unknown>()
  const rpcLog: Array<{ definition: string; method: string; input: unknown }> = []
  let admissionCalls = 0
  const openStore = (namespace: Map<string, unknown>, key: string, initial: unknown, durable: boolean) => {
    let opened = namespace.get(key)
    if (opened === undefined) {
      const [read, write] = createSignal(initial)
      const proxy = new Proxy({}, {
        get: (_target, field: string) => (read() as Record<string, unknown> | null)?.[field],
        set: () => false,
      })
      const apply = (mutation: (draft: never) => void) => {
        const next = { ...(read() as Record<string, unknown>) }
        mutation(next as never)
        write(next)
        const writes = storeWrites.get(key) ?? []
        writes.push(next); storeWrites.set(key, writes)
      }
      opened = [proxy, durable
        ? (async (mutation: (draft: never) => void) => { apply(mutation) }) as (mutation: (draft: never) => void) => Promise<void>
        : apply as unknown as (mutation: (draft: never) => void) => void]
      namespace.set(key, opened)
    }
    return opened as [unknown, (mutation: (draft: never) => void) => unknown]
  }
  const subscribers: Array<{ types: string[]; push: (event: unknown) => void }> = []
  const pushClientEvent = (event: { type: string; created?: number; data: Record<string, unknown> }) => {
    const envelope = { ...event, created: event.created ?? Date.now() }
    for (const subscriber of subscribers) subscriber.push(envelope)
    for (const handler of eventHandlers.get(event.type) ?? []) handler(envelope)
  }
  const registerInput = (input: unknown) => {
    rpcLog.push({ definition: "writhelm-planner-registration", method: "register", input })
    if (options.register === "refused") throw refusedError("SERVICE_UNAVAILABLE", "сервис Writhelm недоступен")
    const session = (input as { session: { id: string; directory: string } }).session
    return { kind: "planner-registered", sessionID: session.id, projectId: pid, directory: session.directory }
  }
  const redeemInput = (input: unknown) => {
    rpcLog.push({ definition: "writhelm-planner-registration", method: "redeem", input })
    if (redeemMode === "refused-forbidden") throw refusedError("FORBIDDEN", "отказ регистрации")
    if (redeemMode === "refused-unregistered") throw refusedError("PROJECT_UNREGISTERED", "проект не зарегистрирован")
    const session = (input as { session: { id: string; directory: string } }).session
    return { kind: "planner-registered", sessionID: session.id, projectId: pid, directory: session.directory }
  }
  const client = {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        sessionGets.push(sessionID)
        const found = sessions.find(session => session.id === sessionID)
        if (found === undefined) throw Error("MOCK unavailable native session")
        return { id: found.id, location: { directory: found.directory }, time: { created: found.created }, projectID: found.projectID }
      },
      create: async (input: { id: string; location: { directory: string } }) => {
        sessions.push({ id: input.id, directory: input.location.directory, created: Date.now() + 1000, projectID: projects[0]?.id ?? "proj_synthetic" })
        pushClientEvent({ type: "session.created", data: { sessionID: input.id, location: { directory: input.location.directory } } })
        return { id: input.id, location: input.location }
      },
    },
    project: { list: async () => projects.map(project => ({ id: project.id, canonical: project.canonical, sandboxes: [] })) },
    rpc: (definition: { id: string }) => {
      if (definition.id === "writhelm-client-admission")
        return { admitController: async () => { admissionCalls++; throw Object.assign(new Error("service is down"), { type: "rpc.unavailable" }) } }
      if (definition.id === "writhelm-planner-registration")
        return {
          register: registerInput,
          redeem: redeemInput,
          health: async () => ({ kind: "service-health", state: "healthy" }),
          projectStatus: async (input: { directory: string }) => {
            rpcLog.push({ definition: "writhelm-planner-registration", method: "projectStatus", input })
            const registered = options.projectStatus === "registered"
            return { kind: "project-status", registered, directory: input.directory, projectId: registered ? pid : null }
          },
          projectInit: async (input: { directory: string }) => {
            rpcLog.push({ definition: "writhelm-planner-registration", method: "projectInit", input })
            return { kind: "project-registered", projectId: pid, directory: input.directory }
          },
        }
      throw Error("MOCK unexpected rpc definition " + definition.id)
    },
    event: {
      subscribe: (subscribeOptions: { types: string[] }) => {
        const buffer: unknown[] = []
        const waiters: Array<() => void> = []
        subscribers.push({
          types: subscribeOptions.types,
          push: (event: unknown) => { buffer.push(event); for (const waiter of waiters.splice(0)) waiter() },
        })
        return {
          [Symbol.asyncIterator]() { return this },
          next: async () => {
            while (buffer.length === 0) await new Promise<void>(resolve => { waiters.push(resolve) })
            return { value: buffer.shift(), done: false } as IteratorResult<unknown>
          },
        }
      },
    },
  }
  const context = {
    app: { version: options.version ?? "2.2.5", channel: "stable" },
    options: {},
    location: options.location,
    client,
    data: {
      on: (type: string, handler: (event: unknown) => void) => {
        const handlers = eventHandlers.get(type) ?? []
        handlers.push(handler); eventHandlers.set(type, handlers)
        return () => { eventHandlers.set(type, (eventHandlers.get(type) ?? []).filter(entry => entry !== handler)) }
      },
      listen: () => () => {},
      session: {
        get: (sessionID: string) => sessions.find(session => session.id === sessionID),
        list: () => sessions.map(session => ({ id: session.id })),
      },
      project: { list: () => projects.map(project => ({ id: project.id, canonical: project.canonical })), get: (id: string) => projects.find(project => project.id === id) },
      location: { default: () => ({ directory: workDirectory }), sync: async () => {}, agent: { sync: async () => {} } },
    },
    storage: {
      store: (key: string, storeOptions: { initial: unknown }) => openStore(storeEntries, key, storeOptions.initial, true),
      memory: (key: string, memoryOptions: { initial: unknown }) => openStore(memoryEntries, key, memoryOptions.initial, false),
    },
    keymap: {
      layer: (factory: () => Record<string, unknown>) => { layers.push(factory()) },
      shortcuts: (id: string) => {
        for (const layer of layers)
          for (const command of (layer.commands as Array<{ id?: string; bind?: string }>) ?? [])
            if (command.id === id && typeof command.bind === "string") return [command.bind]
        return []
      },
      dispatch: () => {}, commands: () => [], pending: () => [], active: () => [],
      mode: { current: () => "base", push: () => () => {} },
    },
    ui: {
      dialog: {
        select: async (selectOptions: unknown) => new Promise(resolve => { dialogs.push({ kind: "select", options: selectOptions, resolve }) }),
        prompt: async (promptOptions: unknown) => new Promise(resolve => { dialogs.push({ kind: "prompt", options: promptOptions, resolve }) }),
        alert: async () => {}, confirm: async () => undefined, show: () => {}, set: () => {}, clear: () => {},
      },
      toast: { show: (toastOptions: { variant?: string; title?: string; message: string }) => { toasts.push(toastOptions) } },
      format: { path: (value: string) => value },
      router: {
        register: () => () => {},
        current: () => routeSignal(),
        navigate: (destination: unknown) => {
          navigations.push(destination)
          const route = destination as { type: string; sessionID?: string }
          if (route.type === "session" && typeof route.sessionID === "string") setRouteSignal(destination as RouteState)
        },
      },
      panel: { open: () => true, close: () => {}, current: () => undefined },
      tabs: { enabled: () => false, list: () => [], open: () => false, focus: () => false, move: () => false, close: () => false },
      model: { current: () => undefined, variant: { list: () => [], set: () => false } },
      slot: (claim: { append?: string; render: (input: unknown) => unknown }) => {
        const entry = { claim, outputs: [] as unknown[] }
        slotClaims.push(entry)
        if (claim.append === "session.composer.top")
          createEffect(() => {
            const route = routeSignal()
            entry.outputs.push(claim.render({ sessionID: route.type === "session" ? route.sessionID : "" }))
          })
        return () => {}
      },
    },
    attention: { notify: async () => ({ ok: true, notification: false, sound: false }) },
  } as unknown as Plugin.Context
  const compose = (): TuiPresentation | undefined =>
    registerTuiPresentation(context, {
      env: { primaryRoot: options.primaryRoot },
      discoverServe: options.serve === undefined ? async () => undefined : async () => options.serve,
    })
  const commandOf = (id: string): { id?: string; enabled?: () => boolean; run: () => void | Promise<void> } => {
    for (const layer of layers)
      for (const command of (layer.commands as Array<{ id?: string }>) ?? [])
        if (command.id === id) return command as { enabled?: () => boolean; run: () => void | Promise<void> }
    assert.fail(id + " command was not registered")
  }
  const bannerOutputs = (): unknown[] => {
    const claim = slotClaims.find(entry => entry.claim.append === "session.composer.top")
    return claim === undefined ? [] : claim.outputs
  }
  const visit = (sessionID: string) => {
    setRouteSignal({ type: "session", sessionID })
    pushClientEvent({ type: "session.viewed", data: { sessionID, idle: 0 } })
  }
  const storeValue = (key: string) => (storeWrites.get(key) ?? []).slice(-1)[0]
  return { context, compose, commandOf, bannerOutputs, visit, pushClientEvent, sessions, toasts, dialogs,
    layers, navigations, sessionGets, rpcLog, storeWrites, eventHandlers, storeValue,
    setRedeem: (mode: RedeemMode) => { redeemMode = mode },
    slotClaimCount: () => slotClaims.length,
    admissionCalls: () => admissionCalls }
}

/** A control-plane-only installation root (the planner-registration suite's prepare
 * pattern): a valid trusted bootstrap whose named native registration file is exactly
 * ENOENT — the marker that names this installation control-plane-only. */
const controlPlaneOnlyRoot = async (serveDirectory: string) => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  const area = await fs.mkdtemp(path.join(base, "tui-cpo-"))
  const root = path.join(area, "primary")
  await fs.mkdir(root, { mode: 0o700 })
  const custody = new LinuxNativeCustody(path.join(root, "bootstrap"), [await fs.realpath(serveDirectory)])
  await custody.initialize()
  await custody.retain("automatic-bootstrap", "current", JSON.stringify({
    formatVersion: 1, storeId: "00000000-0000-4000-a000-000000000001",
    serviceOrigin: "http://127.0.0.1:18672", nativeOrigin: "http://127.0.0.1:18673",
    nativeRegistrationFile: path.join(area, "registration.json"),
    enrollmentProof: Buffer.alloc(32, 7).toString("base64url"),
    clientPolicyFile: path.join(area, "profile/opencode.json"),
    schemas: { "work-command3": "explicit synthetic schema" },
  }))
  return root
}

test("the version gate is the one hard refusal: an unqualified host throws before any surface exists", () => {
  const fixture = tuiFixture({ version: "2.6.6", primaryRoot: "/synthetic/primary", serve: { url: "http://127.0.0.1:9", password: "pw" } })
  assert.throws(() => fixture.compose(), /version is not qualified/)
  assert.equal(fixture.layers.length, 0, "no keymap layer on an unqualified host")
  assert.equal(fixture.toasts.length, 0)
  assert.equal(fixture.dialogs.length, 0)
  assert.equal(fixture.slotClaimCount(), 0)
})

test("fail-closed without WRITHELM_PRIMARY_ROOT: the composition contributes no surface and never probes a serve", () => {
  let probed = false
  const fixture = tuiFixture({ primaryRoot: undefined, serve: { url: "http://127.0.0.1:9", password: "pw" } })
  const presentation = registerTuiPresentation(fixture.context, {
    env: { primaryRoot: undefined },
    discoverServe: async () => { probed = true; return { url: "http://127.0.0.1:9", password: "pw" } },
  })
  assert.equal(presentation, undefined, "O3: without the launcher-delivered root the composition is honestly absent")
  assert.equal(probed, false, "fail-closed never even discovers a serve")
  assert.equal(fixture.layers.length, 0, "no keymap layer")
  assert.equal(fixture.slotClaimCount(), 0, "no slot claim")
  assert.equal(fixture.toasts.length, 0)
  assert.equal(fixture.eventHandlers.size, 0, "no SDK event subscriptions")
  assert.equal(fixture.rpcLog.length, 0, "no client traffic at all")
})

test("fail-closed through the default entry: the host's own session.new stays the untouched path", async () => {
  const fixture = tuiFixture({ primaryRoot: undefined })
  const previous = process.env.WRITHELM_PRIMARY_ROOT
  delete process.env.WRITHELM_PRIMARY_ROOT
  try {
    const cleanup = await (entry as unknown as { setup: (context: unknown) => Promise<() => Promise<void>> }).setup(fixture.context)
    assert.equal(typeof cleanup, "function", "an absent surface still returns its cleanup")
    assert.equal(fixture.layers.length, 0, "neither the composition's nor the creation flow's session.new layer is registered")
    assert.equal(fixture.slotClaimCount(), 0)
    assert.equal(fixture.navigations.length, 0, "no startup creation is attempted without the root")
    assert.equal(fixture.rpcLog.length, 0)
    await cleanup()
  } finally {
    if (previous === undefined) delete process.env.WRITHELM_PRIMARY_ROOT
    else process.env.WRITHELM_PRIMARY_ROOT = previous
  }
})

test("P2 on a stub context: session.created redemption projects registration.<sesID> into the TUI store with zero polls", async () => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  const area = await fs.mkdtemp(path.join(base, "tui-p2-"))
  const projectDirectory = path.join(area, "project")
  await fs.mkdir(projectDirectory)
  const fixture = tuiFixture({
    primaryRoot: path.join(area, "primary"),
    serve: { url: "http://127.0.0.1:9", password: "pw-tui-p2" },
    projects: [{ id: "proj_p2", canonical: projectDirectory }],
  })
  let disposeRoot = () => {}
  const presentation = createRoot(dispose => {
    disposeRoot = dispose
    return fixture.compose()
  })
  try {
    assert.ok(presentation)
    assert.ok(fixture.layers.length > 0, "the composition registers its surfaces synchronously")
    // The discovery promise resolves in microtasks; let the cache settle before the
    // watch's first event lands.
    await grace(30)
    fixture.pushClientEvent({ type: "session.created", data: { sessionID: "ses_p2", location: { directory: projectDirectory } } })
    await settle(() => fixture.storeValue("registration.ses_p2") !== undefined, 2000, "registration projection")
    assert.deepEqual(fixture.storeValue("registration.ses_p2"), { state: "planner" },
      "the watch's settled outcome lands in the same durable store key the banner reads")
    const redemption = fixture.rpcLog.find(entry => entry.method === "redeem")
    assert.ok(redemption, "exactly one redemption hop")
    assert.deepEqual((redemption!.input as { serve: unknown }).serve, { url: "http://127.0.0.1:9", password: "pw-tui-p2" },
      "the core names this process's discovered serve credentials")
    // Zero polls: the state crossed reactively — no status hop exists, and the client saw
    // no session reads for the delivery (the event carried the identity).
    assert.equal(fixture.rpcLog.filter(entry => entry.method === "sessionStatus").length, 0)
    assert.equal(fixture.sessionGets.length, 0, "the redemption delivery reads no session over the client")
    assert.equal(fixture.rpcLog.filter(entry => entry.method === "redeem").length, 1)
    await grace(150)
    assert.equal(fixture.rpcLog.filter(entry => entry.method === "redeem").length, 1, "no polling loop starts after the settle")
    // A settled planner chat stays silent: the banner's reactive outputs never show text.
    assert.ok(fixture.bannerOutputs().every(output => output === null || output === undefined),
      "a planner chat renders no banner")
  } finally { disposeRoot() }
})

test("a refused redemption surfaces the persistent banner; downgrade writes the store and a resolved retry clears it", async () => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  const area = await fs.mkdtemp(path.join(base, "tui-banner-"))
  const projectDirectory = path.join(area, "project")
  await fs.mkdir(projectDirectory)
  const fixture = tuiFixture({
    primaryRoot: path.join(area, "primary"),
    serve: { url: "http://127.0.0.1:9", password: "pw-tui-banner" },
    projects: [{ id: "proj_banner", canonical: projectDirectory }],
    redeem: "refused-forbidden",
    route: { type: "session", sessionID: "ses_banner" },
    sessions: [{ id: "ses_banner", directory: projectDirectory, created: Date.now() - 100000, projectID: "proj_banner" }],
  })
  let disposeRoot = () => {}
  const presentation = createRoot(dispose => {
    disposeRoot = dispose
    return fixture.compose()
  })
  try {
    assert.ok(presentation)
    await grace(30)
    fixture.pushClientEvent({ type: "session.created", data: { sessionID: "ses_banner", location: { directory: projectDirectory } } })
    await settle(() => fixture.storeValue("registration.ses_banner") !== undefined, 2000, "refused projection")
    assert.deepEqual(fixture.storeValue("registration.ses_banner"), { state: "error-unresolved" })
    await settle(() => fixture.bannerOutputs().some(output => typeof output === "string" && output.includes("Регистрация планировщика не решена")),
      2000, "banner appears reactively")
    const shownAt = fixture.bannerOutputs().length
    // The banner is persistent: no auto-dismiss and no additional traffic while the
    // state stays unresolved (D2: persistent until resolved or downgraded).
    const redeems = fixture.rpcLog.filter(entry => entry.method === "redeem").length
    await grace(150)
    assert.equal(fixture.rpcLog.filter(entry => entry.method === "redeem").length, redeems, "no retry storm while unresolved")
    const latest = fixture.bannerOutputs().slice(-1)[0]
    assert.ok(typeof latest === "string" && latest.includes("Повторить"), "the banner keeps rendering the persistent choice")
    // [Повторить] with the service healed: the same redemption hop, now ok — the core
    // records the settled planner outcome and the banner clears reactively.
    fixture.setRedeem("ok")
    await fixture.commandOf("writhelm-registration-retry").run()
    await settle(() => fixture.storeValue("registration.ses_banner") !== undefined &&
      (fixture.storeValue("registration.ses_banner") as { state?: string }).state === "planner", 2000, "resolved retry")
    await settle(() => { const last = fixture.bannerOutputs().slice(-1)[0]; return last === null || last === undefined },
      2000, "banner clears on resolve")
    assert.ok(fixture.bannerOutputs().length > shownAt, "the clears were reactive re-renders, not manual invocations")
    assert.ok(fixture.toasts.some(toast => toast.variant === "success" && toast.title === "Сессия зарегистрирована как планировщик Writhelm"),
      "the resolved retry surfaces the success toast")
    // A downgraded chat: the explicit [Продолжить без Writhelm] writes the durable store
    // and the banner stops rendering for that chat even while unresolved.
    fixture.setRedeem("refused-forbidden")
    fixture.pushClientEvent({ type: "session.created", data: { sessionID: "ses_down", location: { directory: projectDirectory } } })
    await settle(() => (fixture.storeValue("registration.ses_down") as { state?: string } | undefined)?.state === "error-unresolved",
      2000, "second refused projection")
    fixture.visit("ses_down")
    await settle(() => fixture.bannerOutputs().some(output => typeof output === "string"), 2000, "second banner")
    await fixture.commandOf("writhelm-registration-continue").run()
    await settle(() => fixture.storeValue("registration-choice.ses_down") !== undefined, 2000, "downgrade persisted")
    assert.deepEqual(fixture.storeValue("registration-choice.ses_down"), { downgraded: true },
      "the persistent choice writes the store")
    await settle(() => { const last = fixture.bannerOutputs().slice(-1)[0]; return last === null || last === undefined },
      2000, "banner clears on downgrade")
  } finally { disposeRoot() }
})

test("the seam serves the per-contract facades over the in-process dispatch (the T3 seam)", async () => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  const area = await fs.mkdtemp(path.join(base, "tui-seam-"))
  const projectDirectory = path.join(area, "project")
  await fs.mkdir(projectDirectory)
  const fixture = tuiFixture({
    primaryRoot: path.join(area, "primary"),
    serve: { url: "http://127.0.0.1:9", password: "pw-tui-seam" },
    projects: [{ id: "proj_seam", canonical: projectDirectory }],
    sessions: [{ id: "ses_seam", directory: projectDirectory, created: Date.now() - 100000, projectID: "proj_seam" }],
  })
  let disposeRoot = () => {}
  const presentation = createRoot(dispose => {
    disposeRoot = dispose
    return fixture.compose()
  })
  try {
    assert.ok(presentation)
    const seam = presentation!
    // The composition's own one-shot probe awaits the serve discovery before it asks;
    // a stub surface calling the facade directly waits for the same landing (the
    // discovery promise resolves in microtasks, while the facade's first hop is sync).
    await settle(() => fixture.storeWrites.has("automatic-registration-availability"), 2000, "availability probe")
    // A stub TUI surface (what T3's panels will be) calls the same facade a GUI panel
    // used, and the Bridge reply crosses the in-process dispatch unchanged.
    const availability = await seam.main(PlannerRegistrationIpc).availability({})
    assert.equal(availability.ok, true)
    assert.deepEqual(JSON.parse(availability.pageJSON), { kind: "planner-registration-availability", available: true })
    const status = await seam.main(PlannerRegistrationIpc).sessionStatus({ session: { id: "ses_seam", directory: projectDirectory } })
    assert.equal(status.ok, true)
    assert.equal(JSON.parse(status.pageJSON).kind, "planner-session-status")
    // The facade keeps the BridgeMethods discipline: a method without a table row fails
    // loudly instead of silently crossing.
    await assert.rejects((seam.main(PlannerRegistrationIpc) as unknown as { nonexistent: () => Promise<unknown> }).nonexistent(),
      /unknown method/)
    // The caller identity is the synthetic window the caller port owns, and the core
    // dispatch refuses a foreign window exactly like the desktop refused a dead one.
    assert.equal(seam.caller.window, 0)
    const refused = await seam.call({ v: 1, method: "planner-registration.availability", payload: {} },
      { window: 4242, signal: new AbortController().signal })
    assert.equal(refused.ok, false)
    assert.equal(refused.code, "FORBIDDEN")
    const session = await seam.sessionOf("ses_seam")
    assert.equal(session.id, "ses_seam")
    assert.equal(session.server, "tui-own-serve")
    assert.equal(session.key, "tui-own-serve\nses_seam")
    assert.equal(session.projectRoot, projectDirectory)
  } finally { disposeRoot() }
})

test("admitController=0 on a control-plane-only stub while the service is down: the import surface settles honestly", async () => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  const area = await fs.mkdtemp(path.join(base, "tui-cpo-flow-"))
  const serveDirectory = path.join(area, "serve")
  await fs.mkdir(serveDirectory, { mode: 0o700 })
  await fs.writeFile(path.join(serveDirectory, "keep"), "non-empty")
  const root = await controlPlaneOnlyRoot(serveDirectory)
  const fixture = tuiFixture({
    primaryRoot: root,
    serve: { url: "http://127.0.0.1:9", password: "pw-tui-cpo" },
    projects: [{ id: "proj_cpo", canonical: serveDirectory }],
    sessions: [{ id: "ses_cpo", directory: serveDirectory, created: Date.now() - 100000, projectID: "proj_cpo" }],
  })
  let disposeRoot = () => {}
  const presentation = createRoot(dispose => {
    disposeRoot = dispose
    return fixture.compose()
  })
  try {
    assert.ok(presentation)
    const session = await presentation!.sessionOf("ses_cpo")
    const view = await presentation!.main(ImportPresentation).view({ session })
    assert.equal(view.ok, false, "P1: a control-plane-only installation settles the import surface honestly")
    assert.equal(view.code, "UNAVAILABLE")
    assert.equal(fixture.admissionCalls(), 0,
      "the never-hostable admission RPC is never called — no 30s hammering of a service that is down")
    assert.equal(fixture.rpcLog.filter(entry => entry.definition === "writhelm-client-admission").length, 0)
    assert.equal(fixture.rpcLog.filter(entry => entry.method === "redeem" || entry.method === "register").length, 0,
      "no registration-family hop is made either")
  } finally { disposeRoot() }
})

test("the offer is a modal DialogSelect shown exactly once per session key, availability-gated", async () => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  const area = await fs.mkdtemp(path.join(base, "tui-offer-"))
  const projectDirectory = path.join(area, "project")
  await fs.mkdir(projectDirectory)
  await fs.writeFile(path.join(projectDirectory, "file"), "non-empty, so rule B needs the explicit consent")
  const fixture = tuiFixture({
    primaryRoot: path.join(area, "primary"),
    serve: { url: "http://127.0.0.1:9", password: "pw-tui-offer" },
    projects: [{ id: "proj_offer", canonical: projectDirectory }],
    route: { type: "session", sessionID: "ses_offer" },
    sessions: [{ id: "ses_offer", directory: projectDirectory, created: Date.now() + 5000, projectID: "proj_offer" }],
  })
  let disposeRoot = () => {}
  const presentation = createRoot(dispose => {
    disposeRoot = dispose
    return fixture.compose()
  })
  try {
    assert.ok(presentation)
    await settle(() => fixture.storeWrites.has("automatic-registration-availability"), 2000, "availability probe")
    assert.deepEqual(fixture.storeValue("automatic-registration-availability"), { available: true })
    fixture.visit("ses_offer")
    await settle(() => fixture.dialogs.some(dialog => dialog.kind === "select"), 2000, "offer dialog")
    assert.equal(fixture.dialogs.filter(dialog => dialog.kind === "select").length, 1,
      "the offer is presented exactly once for this session key")
    const dialog = fixture.dialogs.find(item => item.kind === "select")!
    const select = dialog.options as { title: string; options: Array<{ title: string; value: string }> }
    assert.equal(select.title, "Зарегистрировать как планировщика Writhelm?")
    assert.deepEqual(select.options.map(option => option.value), ["register", "dismiss"])
    // The same chat viewed again never offers twice (once per key).
    fixture.visit("ses_offer"); await grace(60)
    assert.equal(fixture.dialogs.filter(item => item.kind === "select").length, 1)
    // Declining never registers.
    dialog.resolve("dismiss")
    await grace(60)
    assert.equal(fixture.rpcLog.filter(entry => entry.method === "register").length, 0)
    // A chat the interface is not composing is never offered.
    fixture.pushClientEvent({ type: "session.viewed", data: { sessionID: "ses_other", idle: 0 } })
    await grace(60)
    assert.equal(fixture.dialogs.filter(item => item.kind === "select").length, 1)
  } finally { disposeRoot() }
  const fresh = tuiFixture({
    primaryRoot: path.join(area, "primary"),
    serve: { url: "http://127.0.0.1:9", password: "pw-tui-offer" },
    projects: [{ id: "proj_offer", canonical: projectDirectory }],
    route: { type: "session", sessionID: "ses_offer2" },
    sessions: [{ id: "ses_offer2", directory: projectDirectory, created: Date.now() + 5000, projectID: "proj_offer" }],
  })
  let disposeFresh = () => {}
  const second = createRoot(dispose => {
    disposeFresh = dispose
    return fresh.compose()
  })
  try {
    await settle(() => fresh.storeWrites.has("automatic-registration-availability"), 2000, "second availability probe")
    fresh.visit("ses_offer2")
    await settle(() => fresh.dialogs.some(dialog => dialog.kind === "select"), 2000, "second offer")
    fresh.dialogs.find(item => item.kind === "select")!.resolve("register")
    await settle(() => fresh.rpcLog.some(entry => entry.method === "register"), 2000, "register hop")
    const registration = fresh.rpcLog.find(entry => entry.method === "register")!
    assert.deepEqual((registration.input as { session: unknown }).session, { id: "ses_offer2", directory: projectDirectory })
    await settle(() => fresh.toasts.some(toast => toast.variant === "success" && toast.title === "Сессия зарегистрирована как планировщик Writhelm"),
      2000, "registration success toast (toasts=" + JSON.stringify(fresh.toasts.map(toast => toast.variant + ":" + toast.title + ":" + toast.message)) + ")")
    await settle(() => fresh.storeValue("registration.ses_offer2") !== undefined, 2000, "explicit registration projection")
    assert.deepEqual(fresh.storeValue("registration.ses_offer2"), { state: "planner" },
      "an explicitly registered session is settled the moment the registration succeeded")
  } finally { disposeFresh() }
})

test("no offer without an available installation and no offer for a chat created before this process", async () => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  const area = await fs.mkdtemp(path.join(base, "tui-offer-gates-"))
  const projectDirectory = path.join(area, "project")
  await fs.mkdir(projectDirectory)
  await fs.writeFile(path.join(projectDirectory, "file"), "non-empty")
  const unavailable = tuiFixture({
    primaryRoot: path.join(area, "primary"),
    serve: undefined,
    projects: [{ id: "proj_g", canonical: projectDirectory }],
    route: { type: "session", sessionID: "ses_g1" },
    sessions: [{ id: "ses_g1", directory: projectDirectory, created: Date.now() + 5000, projectID: "proj_g" }],
  })
  let disposeFirst = () => {}
  createRoot(dispose => { disposeFirst = dispose; void unavailable.compose() })
  try {
    await settle(() => unavailable.storeWrites.has("automatic-registration-availability"), 2000, "probe answered not-available")
    assert.deepEqual(unavailable.storeValue("automatic-registration-availability"), { available: false })
    unavailable.visit("ses_g1"); await grace(80)
    assert.equal(unavailable.dialogs.length, 0, "an installation whose probe answered not-available never offers")
    // The honest unavailable banner shows instead (the Layer B state map).
    await settle(() => unavailable.bannerOutputs().some(output => typeof output === "string" && output.includes("serve приложения недоступен")),
      2000, "unavailable banner")
  } finally { disposeFirst() }
  const restored = tuiFixture({
    primaryRoot: path.join(area, "primary"),
    serve: { url: "http://127.0.0.1:9", password: "pw-tui-g" },
    projects: [{ id: "proj_g", canonical: projectDirectory }],
    route: { type: "session", sessionID: "ses_old" },
    sessions: [{ id: "ses_old", directory: projectDirectory, created: Date.now() - 100000, projectID: "proj_g" }],
  })
  let disposeSecond = () => {}
  createRoot(dispose => { disposeSecond = dispose; void restored.compose() })
  try {
    await settle(() => restored.storeWrites.has("automatic-registration-availability"), 2000, "probe answered available")
    restored.visit("ses_old"); await grace(80)
    assert.equal(restored.dialogs.length, 0, "a chat created before this process started is never offered")
  } finally { disposeSecond() }
})

test("a restored chat's failed startup registration softens through the redemption retry that records the outcome", async () => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  const area = await fs.mkdtemp(path.join(base, "tui-restored-"))
  const projectDirectory = path.join(area, "project")
  await fs.mkdir(projectDirectory)
  const fixture = tuiFixture({
    primaryRoot: path.join(area, "primary"),
    serve: { url: "http://127.0.0.1:9", password: "pw-tui-restored" },
    projects: [{ id: "proj_r", canonical: projectDirectory }],
    route: { type: "session", sessionID: "ses_restored" },
    sessions: [{ id: "ses_restored", directory: projectDirectory, created: Date.now() - 100000, projectID: "proj_r" }],
    redeem: "refused-forbidden",
  })
  let disposeRoot = () => {}
  const presentation = createRoot(dispose => {
    disposeRoot = dispose
    return fixture.compose()
  })
  try {
    assert.ok(presentation)
    await grace(30)
    await presentation!.softCreationFailure("restored-session")
    await settle(() => fixture.storeValue("registration.ses_restored") !== undefined, 2000, "restored re-drive projection")
    assert.deepEqual(fixture.storeValue("registration.ses_restored"), { state: "error-unresolved" },
      "the soft hold re-drives the redemption through the hop that records its outcome")
    await settle(() => fixture.bannerOutputs().some(output => typeof output === "string" && output.includes("Регистрация планировщика не решена")),
      2000, "restored banner")
    assert.equal(fixture.toasts.length, 0, "the restored path surfaces through the banner, not a transient toast")
  } finally { disposeRoot() }
})

test("the default entry composes the soft model: a failed registration navigates to the ordinary chat and the banner takes over", async () => {
  const base = process.env.WRITHELM_NATIVE_TEST_ROOT; assert.ok(base)
  const area = await fs.mkdtemp(path.join(base, "tui-default-"))
  const projectDirectory = path.join(area, "project")
  await fs.mkdir(projectDirectory)
  await fs.writeFile(path.join(projectDirectory, "file"), "non-empty")
  const root = path.join(area, "primary")
  await fs.mkdir(root, { mode: 0o700 })
  // The default path discovers the own serve through the SDK's Service.discover: point
  // the XDG state home at a disposable state home whose registration names a loopback
  // serve this test owns (the native-primary ownServeEnvironment pattern).
  const state = await fs.mkdtemp(path.join(base, "tui-default-state-"))
  const previousState = process.env.XDG_STATE_HOME
  const previousRoot = process.env.WRITHELM_PRIMARY_ROOT
  process.env.XDG_STATE_HOME = state
  process.env.WRITHELM_PRIMARY_ROOT = root
  const { createServer } = await import("node:http")
  const server = createServer((request, response) => {
    response.setHeader("connection", "close")
    if (request.url !== "/api/info") { response.statusCode = 404; response.end(); return }
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify({ version: "2.2.5", pid: Math.trunc(process.pid * 1.5) + 1 }))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address !== null && typeof address === "object" && typeof address.port === "number")
  await fs.mkdir(path.join(state, "opencode"))
  await fs.writeFile(path.join(state, "opencode", "service.json"), JSON.stringify(
    { id: "00000000-0000-4000-8000-000000000001", version: "2.2.5",
      url: `http://127.0.0.1:${address.port}`, pid: Math.trunc(process.pid * 1.5) + 1, password: "pw-tui-default" }))
  let disposeRoot = () => {}
  try {
    const fixture = tuiFixture({
      primaryRoot: root,
      register: "refused",
      redeem: "refused-forbidden",
      location: { directory: projectDirectory },
      projects: [{ id: "proj_d", canonical: projectDirectory }],
    })
    let cleanup: (() => Promise<void>) | undefined
    const setupPromise: Promise<() => Promise<void>> = createRoot(dispose => {
      disposeRoot = dispose
      return (entry as unknown as { setup: (context: unknown) => Promise<() => Promise<void>> }).setup(fixture.context)
    })
    cleanup = await setupPromise
    // The startup home route auto-created the chat, the explicit registration refused,
    // and the soft hold navigated to the ordinary chat instead of exiting the process.
    await settle(() => fixture.navigations.length > 0, 2000, "soft navigation")
    assert.ok(fixture.navigations.every(destination => (destination as { type?: string }).type === "session"),
      "the created chat is navigated to, never an exit")
    assert.ok(fixture.toasts.some(toast => toast.variant === "error" && toast.title === "Регистрация не выполнена"),
      "the failure surfaces as the honest error toast")
    // The composition's watch redeemed the session.created event the creation pushed
    // and recorded the refused outcome, so the banner is the persistent choice.
    await settle(() => fixture.bannerOutputs().some(output => typeof output === "string" && output.includes("Регистрация планировщика не решена")),
      2000, "watch projection of the created chat")
    // The session.new command stays retryable through the wrapper (the flow's internal
    // held latch never resets — pinned — but create() is idempotent via the retained
    // intent), and only this plugin's surface commands exist: the governed-only tool
    // family is never registered on the TUI (owner decision).
    const ids = fixture.layers.flatMap(layer => ((layer.commands as Array<{ id?: string }>) ?? []).map(command => command.id))
    assert.ok(ids.includes("session.new"))
    assert.ok(ids.includes("writhelm-register"))
    assert.ok(ids.includes("writhelm-registration-retry"))
    assert.ok(ids.includes("writhelm-registration-continue"))
    for (const id of ids)
      assert.ok(!/^writhelm_(request_launch_order|recovery_status|prepare_)/.test(String(id)),
        "governed-only tools are not registered on the TUI entry")
    const toastsBefore = fixture.toasts.length
    await fixture.commandOf("session.new").run()
    await settle(() => fixture.toasts.length > toastsBefore, 2000, "explicit retry presented its failure again")
    assert.ok(fixture.toasts.length > toastsBefore, "the session.new command never died: an explicit retry is always possible")
    await cleanup!()
  } finally {
    if (previousState === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = previousState
    if (previousRoot === undefined) delete process.env.WRITHELM_PRIMARY_ROOT
    else process.env.WRITHELM_PRIMARY_ROOT = previousRoot
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections() })
    disposeRoot()
  }
})
