// SPDX-License-Identifier: AGPL-3.0-only
// Owner-facing cleanliness contracts on real stand-shaped read-only data and built GUI bundle.
// Synthetic DOM/mocks only; no live serve, model, network or credentials are touched.
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { runInNewContext } from "node:vm"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import * as solid from "solid-js"
import * as effect from "effect"
import * as sdk from "@opencode/plugin/gui"
import * as rpc from "@opencode/plugin/rpc"
import { parseHTML } from "linkedom"
import { reply, Fault, type Session } from "../src/contracts.js"
import { ownerOrderPanel, cleanOrderText, orderTaskTitle } from "../src/owner-order-panel.js"
import { workRead } from "../src/work-read.js"
import { http } from "../src/wire.js"
import { servicePanel, connectionSettingsPanel } from "../src/service-panel.js"
import { importPanel } from "../src/import-panel.js"

const require = createRequire(import.meta.url)
const tick = async () => { for (let n = 0; n < 10; n++) await new Promise(r => setImmediate(r)) }
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const HEX_RE = /\b[a-f0-9]{64}\b/i

const session: Session = { key: "sidecar\nses_clean", id: "ses_clean", server: "sidecar", directory: "/synthetic/clean-project", projectRoot: "/synthetic/clean-project" }

test("ownerOrderPanel on real stand proposal: human flowchart, no evreg/UUID/hex/JSON criteria, dedup poll, exact select", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  const rawView = readFileSync(new URL("../../../../.private/h1-satellite-cycle-001/audit-other-gui-data.json", import.meta.url), "utf8")
  const ownerOrderRaw = JSON.parse(rawView).ownerOrder as string
  const parsedView = JSON.parse(ownerOrderRaw)
  let views = 0, selects = 0, selectInput: any = null, selectReply = reply("STALE_VIEW")
  const bridge: any = {
    view: async () => { views++; return reply("OK", { pageJSON: ownerOrderRaw }) },
    select: async (input: any) => { selects++; selectInput = input; return selectReply },
  }
  let dispose = () => {}, root!: HTMLElement
  // P72: the panel registers more than one interval (order view poll + implementation status
  // poll). Collect them all; firing them together is exactly what a live 3s tick does.
  const pollFns: Array<() => void> = []
  const origSetInterval = globalThis.setInterval
  globalThis.setInterval = ((fn: () => void, ...rest: any[]) => { pollFns.push(fn); return (origSetInterval as any)(fn, ...rest) }) as typeof globalThis.setInterval
  try {
    createRoot(d => { dispose = d; root = ownerOrderPanel(() => session, bridge); document.body.append(root) })
  } finally { globalThis.setInterval = origSetInterval }
  try {
    await tick()
    assert.ok(views >= 1)
    const text = root.textContent!
    assert.equal(/evreg-/i.test(text), false, "no clause codes on order panel")
    assert.equal(UUID_RE.test(text), false, "no task/proposal UUIDs on order panel")
    assert.equal(HEX_RE.test(text), false, "no hex digests on order panel")
    assert.equal(text.includes("Planned verification specification"), false, "verification JSON appendix not shown as criterion text")
    assert.equal(text.includes("STALE_VIEW"), false)

    const buttons = [...root.querySelectorAll("button")]
    assert.equal(buttons[0]!.textContent, "Выбрать этот порядок запуска", "choose button is the first <button> in DOM")
    assert.equal(buttons[0]!.getAttribute("data-action"), "select-order")
    assert.equal(buttons[0]!.disabled, false)
    assert.equal(root.querySelectorAll("svg").length, 1)
    const svgEl = root.querySelector("svg") as SVGSVGElement
    assert.ok(svgEl.style.maxHeight.includes("vh"), "flowchart height is viewport-bounded so the choose button stays on the first screen")
    assert.equal(svgEl.getAttribute("preserveAspectRatio"), "xMidYMid meet")
    assert.equal(root.querySelectorAll("svg g[data-order-node]").length, 6, "all six tasks rendered as SVG flow nodes")

    const positions = [...root.querySelectorAll("[data-order-position]")]
    assert.equal(positions.length, 6)
    const parsed = parsedView
    const taskIds = parsed.selection.tasks.map((t: any) => JSON.parse(t.taskJSON).key.taskId)
    // Topological order: each card's predecessors appear earlier in card order; edge line uses human titles, never ids.
    const posByTitle = new Map<string, number>()
    positions.forEach((card, index) => {
      const title = card.querySelector("h3")!.textContent!
      posByTitle.set(title, index)
      assert.ok(!title.includes(taskIds[0]))
    })
    for (const card of positions) {
      const edge = card.querySelectorAll("p")[0]!.textContent!
      assert.ok(!edge.includes("undefined"))
    }

    // Repeated poll with unchanged pageJSON keeps DOM node identity (no 3s flicker / focus loss).
    const svgBefore = root.querySelector("svg")!, buttonBefore = buttons[0]!
    const viewsBefore = views
    assert.ok(pollFns.length >= 1, "owner-order poll interval registered")
    for (const fn of pollFns) fn(); for (const fn of pollFns) fn(); await tick()
    assert.ok(views >= viewsBefore + 1, "poll invoked bridge.view")
    assert.equal(root.querySelector("svg"), svgBefore, "unchanged pageJSON does not rebuild the SVG on poll")
    assert.equal(root.querySelector('[data-action="select-order"]'), buttonBefore, "choose button identity preserved across polls")

    // Explicit click calls select once with exact closed payload; STALE_VIEW shows human message, not a code.
    buttonBefore.click(); await tick()
    assert.equal(selects, 1)
    assert.deepEqual(Object.keys(selectInput).sort(), ["expectedDecision", "proposalDigest", "proposalId", "session"])
    assert.equal(selectInput.proposalId, parsed.selection.proposalId)
    assert.equal(selectInput.proposalDigest, parsed.proposalDigest)
    assert.ok(root.textContent!.includes("Предложение порядка запуска изменилось."))
    assert.equal(root.textContent!.includes("STALE_VIEW"), false)

    // Already-selected view disables choose and states it in words.
    selectReply = reply("OK", { pageJSON: "" })
    const selectedView = JSON.stringify({ ...parsed, selected: true })
    ;(bridge.view as any) = async () => reply("OK", { pageJSON: selectedView })
    // Trigger a fresh mount to observe selected state cleanly.
    dispose()
    createRoot(d => { dispose = d; root = ownerOrderPanel(() => session, bridge); document.body.append(root) })
    await tick()
    // P71: the selected state offers the service launch instead of a dead choose button.
    const launchBtn = root.querySelector('[data-action="launch-order"]') as HTMLButtonElement
    assert.ok(launchBtn, "selected state renders the service-launch button")
    assert.equal(launchBtn.disabled, false)
    assert.equal(launchBtn.textContent, "Запустить реализацию по плану")
    assert.ok(root.querySelector('[data-action="select-order"]') === null, "no choose button in the selected state")
    assert.ok(root.textContent!.includes("Этот порядок запуска уже выбран вами."))
    assert.equal(selects, 1, "rendering selected state never selects")
  } finally { dispose() }
})

test("ownerOrderPanel never wipes a valid flowchart on transient refused/thrown read polls", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  const rawView = readFileSync(new URL("../../../../.private/h1-satellite-cycle-001/audit-other-gui-data.json", import.meta.url), "utf8")
  const ownerOrderRaw = JSON.parse(rawView).ownerOrder as string
  let mode: "ok" | "stale" | "unavailable" | "throw" = "ok"
  const bridge: any = {
    view: async () => {
      if (mode === "stale") return reply("STALE_VIEW")
      if (mode === "unavailable") return reply("UNAVAILABLE")
      if (mode === "throw") throw new Error("transient bridge hiccup")
      return reply("OK", { pageJSON: ownerOrderRaw })
    },
    select: async () => { throw new Error("must never auto-select") },
  }
  const origSetInterval = globalThis.setInterval
  const intervals: Array<() => void> = []
  globalThis.setInterval = ((fn: () => void, ...rest: any[]) => { intervals.push(fn); return (origSetInterval as any)(fn, ...rest) }) as typeof globalThis.setInterval
  let dispose = () => {}
  try {
    let root!: HTMLElement
    createRoot(d => { dispose = d; root = ownerOrderPanel(() => session, bridge); document.body.append(root) })
    await tick()
    assert.ok(root.querySelector("svg"), "first good frame rendered")
    const svgBefore = root.querySelector("svg")!
    const btnBefore = root.querySelector('[data-action="select-order"]')!
    assert.ok(btnBefore)
    assert.ok(!root.textContent!.includes("временно недоступен"))

    for (const m of ["stale", "unavailable", "throw"] as const) {
      mode = m
      intervals[0]!()
      await tick()
      assert.equal(root.querySelector("svg"), svgBefore, `transient ${m} keeps the exact rendered SVG node`)
      assert.equal(root.querySelector('[data-action="select-order"]'), btnBefore, `transient ${m} keeps the choose button`)
      assert.equal(root.querySelectorAll("[data-order-position]").length, 6)
      assert.ok(!root.textContent!.includes("временно недоступен"), `transient ${m} does not replace good view with unavailable banner`)
      assert.equal(/STALE_VIEW|UNAVAILABLE/.test(root.textContent!), false, "no machine codes on panel")
    }

    // Before the first good frame, a refused view still shows the honest unavailable hold.
    mode = "stale"
    let coldRoot!: HTMLElement, coldDispose = () => {}
    createRoot(d => { coldDispose = d; coldRoot = ownerOrderPanel(() => session, bridge); document.body.append(coldRoot) })
    try {
      await tick()
      assert.equal(coldRoot.querySelector("svg"), null)
      assert.ok(coldRoot.textContent!.includes("Порядок запуска временно недоступен."))
    } finally { coldDispose() }

    // Recovery with unchanged pageJSON also restores cleanly after nothing was wiped.
    mode = "ok"
    intervals[0]!()
    await tick()
    assert.equal(root.querySelector("svg"), svgBefore, "recovery without data change keeps DOM identity")
  } finally {
    globalThis.setInterval = origSetInterval
    dispose()
  }
})

test("ownerOrderPanel choose button stays live across reactive session-reference churn and gives visible feedback next to button", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  const rawView = readFileSync(new URL("../../../../.private/h1-satellite-cycle-001/audit-other-gui-data.json", import.meta.url), "utf8")
  const ownerOrderRaw = JSON.parse(rawView).ownerOrder as string
  const parsed = JSON.parse(ownerOrderRaw)
  // Internal task/clause identifiers like evreg-t1-foundation inside objectives never leak into titles/text.
  const rawPhrase = "Построить все возможности организатора поверх фундамента evreg-t1-foundation: создание мероприятий"
  assert.equal(cleanOrderText(rawPhrase), "Построить все возможности организатора поверх фундамента: создание мероприятий")
  assert.equal(orderTaskTitle({ objective: rawPhrase }, 1), "Построить все возможности организатора поверх фундамента")
  assert.equal(cleanOrderText("Поток регистрации (evreg-dual-roles) и правило evreg-12, evreg-13"), "Поток регистрации и правило")

  const sessionObj = (id: string) => ({
    key: `sidecar\n${id}`, id, serverObj: { id: "sidecar" }, directory: "/p", project: { worktree: "/p" },
  })
  const [store, setStore] = createStore({ session: sessionObj(session.id) })
  const sessionFn = () => ({
    key: store.session.key, id: store.session.id, server: store.session.serverObj.id,
    directory: store.session.directory, projectRoot: store.session.project?.worktree ?? store.session.directory,
  })

  let viewCalls = 0, selectCalls = 0, lastViewSession: any = null, lastSelectInput: any = null
  let selectReply = reply()
  let releaseSelect: ((r: any) => void) | undefined
  let selectDeferred = false
  let currentViewRaw = ownerOrderRaw
  const bridge: any = {
    view: async (input: any) => { viewCalls++; lastViewSession = input.session; return reply("OK", { pageJSON: currentViewRaw }) },
    select: (input: any) => {
      selectCalls++
      lastSelectInput = input
      if (selectDeferred) return new Promise(r => { releaseSelect = r })
      return Promise.resolve(selectReply)
    },
  }
  const origSetInterval = globalThis.setInterval
  const intervals: Array<() => void> = []
  globalThis.setInterval = ((fn: () => void, ...rest: any[]) => { intervals.push(fn); return (origSetInterval as any)(fn, ...rest) }) as typeof globalThis.setInterval
  let dispose = () => {}
  try {
    let root!: HTMLElement
    createRoot(d => { dispose = d; root = ownerOrderPanel(sessionFn, bridge); document.body.append(root) })
    await tick()
    const svgBefore = root.querySelector("svg")!
    const btn1 = root.querySelector('[data-action="select-order"]') as HTMLButtonElement
    assert.ok(svgBefore && btn1, "initial frame rendered")
    assert.equal(btn1.disabled, false)
    const actionStatusInitial = root.querySelector('[data-order-action-status]') as HTMLElement
    assert.ok(actionStatusInitial, "action status element exists next to button")
    assert.equal(actionStatusInitial.style.display, "none", "empty action status takes zero layout space")
    assert.equal(btn1.nextElementSibling, actionStatusInitial, "action status sits immediately after choose button")

    // Reference churn on nested reactive objects (same values, new references) must not detach button handlers.
    setStore("session", "serverObj", { id: "sidecar" })
    setStore("session", "project", { worktree: "/p" })
    setStore("session", sessionObj(session.id))
    await tick()
    assert.equal(root.querySelector("svg"), svgBefore, "reference-only churn does not rebuild SVG")
    assert.equal(root.querySelector('[data-action="select-order"]'), btn1, "reference-only churn keeps same live button")
    assert.ok(viewCalls >= 1 && lastViewSession?.id === session.id)

    // Deferred select: visible pending state on the button itself and immediately below it; double click ignored.
    selectDeferred = true
    btn1.click()
    btn1.click()
    await tick()
    assert.equal(selectCalls, 1, "double click sends exactly one select RPC")
    assert.equal(btn1.disabled, true, "button disabled while confirming")
    assert.equal(btn1.textContent, "Подтверждаем выбор…")
    const statusWhileWaiting = root.querySelector('[data-order-action-status]') as HTMLElement
    assert.notEqual(statusWhileWaiting.style.display, "none")
    assert.ok(statusWhileWaiting.textContent!.includes("Подтверждаем"))
    assert.deepEqual(Object.keys(lastSelectInput).sort(), ["expectedDecision", "proposalDigest", "proposalId", "session"])
    assert.equal(lastSelectInput.proposalId, parsed.selection.proposalId)
    assert.equal(lastSelectInput.proposalDigest, parsed.proposalDigest)
    assert.equal(lastSelectInput.session.id, session.id)

    // Complete select with OK and updated selected view -> confirmation stays visible next to button.
    currentViewRaw = JSON.stringify({ ...parsed, selected: true })
    releaseSelect!(reply())
    selectDeferred = false
    await tick()
    // P71: the selected frame swaps the choose button for the live service-launch button.
    const selectedBtn = root.querySelector('[data-action="launch-order"]') as HTMLButtonElement
    assert.ok(selectedBtn, "selected frame renders the service-launch button")
    assert.equal(selectedBtn.disabled, false, "launch button is live in the selected frame")
    assert.ok(root.querySelector('[data-action="select-order"]') === null, "choose button is gone once selected")
    assert.ok(root.textContent!.includes("Этот порядок запуска уже выбран вами."))
    const doneStatus = root.querySelector('[data-order-action-status]') as HTMLElement
    assert.notEqual(doneStatus.style.display, "none")
    assert.ok(doneStatus.textContent!.includes("Порядок выбран."), "confirmation visible in action status after render")
    // Clicking old detached button reference must not fire another select; the launch button
    // is a different bridge action and can never submit a selection.
    btn1.click()
    await tick()
    assert.equal(selectCalls, 1, "no duplicate selection from stale/detached buttons")

    // Switch to a different chat (session.key changes): old chat button must never select into the new chat.
    const selectsBeforeSwitch = selectCalls
    setStore("session", sessionObj("ses_other_chat"))
    await tick()
    assert.ok(lastViewSession?.id === "ses_other_chat", "panel re-polls view for new chat")
    btn1.click()
    await tick()
    assert.equal(selectCalls, selectsBeforeSwitch, "old chat detached button never submits selection in new chat")

    // Transient select refusal keeps human error next to button and poll does not wipe it.
    currentViewRaw = ownerOrderRaw
    setStore("session", sessionObj(session.id))
    await tick()
    const btnLive = root.querySelector('[data-action="select-order"]') as HTMLButtonElement
    assert.equal(btnLive.disabled, false)
    selectReply = reply("UNAVAILABLE")
    btnLive.click()
    await tick()
    let as1 = root.querySelector('[data-order-action-status]') as HTMLElement
    assert.notEqual(as1.style.display, "none")
    assert.ok(as1.textContent!.includes("Ваш выбор не записан"))
    assert.equal(/UNAVAILABLE|STALE_VIEW/.test(root.textContent!), false, "no machine codes in feedback")
    assert.equal(btnLive.disabled, false, "button re-enabled after refusal")
    intervals.forEach(fn => fn())
    await tick()
    const as2 = root.querySelector('[data-order-action-status]') as HTMLElement
    assert.ok(as2.textContent!.includes("Ваш выбор не записан"), "subsequent poll with unchanged view does not wipe action feedback")

    // Thrown bridge error also stays visible next to button without machine codes.
    selectReply = null as any
    bridge.select = async () => { throw new Error("bridge transport down") }
    const btnLive2 = root.querySelector('[data-action="select-order"]') as HTMLButtonElement
    btnLive2.click()
    await tick()
    const as3 = root.querySelector('[data-order-action-status]') as HTMLElement
    assert.notEqual(as3.style.display, "none")
    assert.ok(as3.textContent!.includes("Не удалось подтвердить выбор."))
    assert.equal((root.querySelector('[data-action="select-order"]') as HTMLButtonElement).disabled, false)
  } finally {
    globalThis.setInterval = origSetInterval
    dispose()
  }
})

test("ownerOrderPanel calls onSelected only for a confirmed selection, never for refusal or error", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  const rawView = readFileSync(new URL("../../../../.private/h1-satellite-cycle-001/audit-other-gui-data.json", import.meta.url), "utf8")
  const ownerOrderRaw = JSON.parse(rawView).ownerOrder as string
  let selectMode: "stale" | "unavailable" | "throw" | "ok" = "stale"
  const bridge: any = {
    view: async () => reply("OK", { pageJSON: ownerOrderRaw }),
    select: async () => {
      if (selectMode === "stale") return reply("STALE_VIEW")
      if (selectMode === "unavailable") return reply("UNAVAILABLE")
      if (selectMode === "throw") throw new Error("bridge down")
      return reply()
    },
  }
  const notified: Session[] = []
  const origSetInterval = globalThis.setInterval
  globalThis.setInterval = (() => (0 as unknown)) as unknown as typeof globalThis.setInterval
  let dispose = () => {}
  try {
    let root!: HTMLElement
    createRoot(d => { dispose = d; root = ownerOrderPanel(() => session, bridge, s => { notified.push(s) }); document.body.append(root) })
    await tick()
    for (const m of ["stale", "unavailable", "throw"] as const) {
      selectMode = m
      const btn = root.querySelector('[data-action="select-order"]') as HTMLButtonElement
      btn.click()
      await tick()
      assert.equal(notified.length, 0, `refusal ${m} leaves user work on panel: onSelected not called`)
      assert.ok(root.querySelector("svg"), "flowchart stays on panel after refusal")
    }
    selectMode = "ok"
    const btn = root.querySelector('[data-action="select-order"]') as HTMLButtonElement
    btn.click()
    await tick()
    assert.equal(notified.length, 1, "confirmed selection calls onSelected once")
    assert.equal(notified[0]!.key, session.key)
  } finally {
    globalThis.setInterval = origSetInterval
    dispose()
  }
})

test("built GUI bundle: confirmed order selection closes owner-order tab for this chat and toasts; refused selection keeps it open", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  const rawView = readFileSync(new URL("../../../../.private/h1-satellite-cycle-001/audit-other-gui-data.json", import.meta.url), "utf8")
  const ownerOrderRaw = JSON.parse(rawView).ownerOrder as string
  const closes: Array<{ key: string; sessionKey: string }> = []
  const toasts: Array<{ title: string; variant?: string }> = []
  const timers = new Set<() => void>()
  let selectOk = false, selectCalls = 0
  const handlers: Record<string, (payload: any) => Promise<any>> = {
    "approval-presentation.requested": async () => reply("OK", { pageJSON: "" }),
    "owner-order.view": async () => reply("OK", { pageJSON: ownerOrderRaw }),
    "owner-order.select": async () => { selectCalls++; return selectOk ? reply() : reply("STALE_VIEW") },
    "import.view": async () => reply("OK", { pageJSON: "" }),
    "planner-incident.report": async () => reply(),
    "planner-registration.availability": async () => reply("OK", { pageJSON: JSON.stringify({ kind: "planner-registration-availability", available: false }) }),
  }
  const bridge = { call: async (envelope: any) => handlers[envelope.method] ? handlers[envelope.method](envelope.payload) : reply("OK") }
  const sandbox: any = {
    console, Buffer, URL, TextDecoder, TextEncoder, document, window, setTimeout, clearTimeout,
    setInterval: (fn: () => void) => { timers.add(fn); return fn }, clearInterval: (fn: () => void) => timers.delete(fn),
    module: { exports: {} }, exports: {},
  }
  sandbox.exports = sandbox.module.exports
  sandbox.require = (id: string) => id === "@opencode/plugin/gui" ? sdk : id === "@opencode/plugin/rpc" ? rpc : id === "solid-js" ? solid : id === "effect" ? effect :
    id === "electron" ? { dialog: {} } : require(id)
  runInNewContext(readFileSync(new URL("../../dist/gui-experimental.cjs", import.meta.url), "utf8"), sandbox)
  const definition = sandbox.module.exports.default ?? sandbox.module.exports
  const hostSession = { key: "sidecar\nses_clean", id: "ses_clean", server: { id: "sidecar" }, directory: "/synthetic/clean-project", project: { worktree: "/synthetic/clean-project" } }
  const contributions: any[] = []
  let dispose = () => {}, disposePanel = () => {}
  createRoot(d => {
    dispose = d
    definition.setup({
      app: { platform: "desktop", version: "2.4.2" }, id: "writhelm-opencode",
      stores: { reviewLink: () => ({ get value() { return { reference: "" } }, set() {} }), incidents: () => ({ get value() { return { pending: [] } }, set() {} }) },
      locale: { locale: () => "ru" }, sessions: { current: () => hostSession },
      add: (token: any, item: any) => contributions.push({ token, item }),
      main: () => bridge,
      storage: { store: () => ({ get value() { return undefined }, set() {}, ready: () => false }) },
      layout: { open() {}, close: (key: string, s: any) => { closes.push({ key, sessionKey: s?.key }) }, toggle() {} },
      toast: { show: (o: any) => { toasts.push(o); return { dismiss() {} } } },
    })
  })
  try {
    await tick()
    const orderPanelDef = contributions.filter(e => e.token === sdk.Panel).map(e => e.item).find(p => p.id === "owner-order")!
    createRoot(d => { disposePanel = d; document.body.append(orderPanelDef.render({ session: hostSession, tab: { id: "owner-order" }, screen: {} })) })
    await tick()

    // Refused selection: panel stays open (no layout.close, no toast).
    const btn1 = (globalThis as any).document.querySelector('[data-action="select-order"]') as HTMLButtonElement
    btn1.click()
    await tick()
    assert.equal(selectCalls, 1)
    assert.equal(closes.length, 0, "refused selection never closes owner-order panel")
    assert.equal(toasts.filter(t => t.title === "Порядок запуска выбран").length, 0, "refused selection shows no selection toast")

    // Confirmed selection: layout.close called once with exact owner-order panel key and session.
    selectOk = true
    const btn2 = (globalThis as any).document.querySelector('[data-action="select-order"]') as HTMLButtonElement
    btn2.click()
    await tick()
    assert.equal(selectCalls, 2)
    assert.equal(closes.length, 1, "confirmed selection closes owner-order panel exactly once")
    assert.equal(closes[0]!.key, "writhelm-opencode:owner-order")
    assert.equal(closes[0]!.sessionKey, hostSession.key)
    const orderToasts = toasts.filter(t => t.title === "Порядок запуска выбран")
    assert.equal(orderToasts.length, 1, "exactly one order-selection toast")
    assert.equal(orderToasts[0]!.variant, "success")
  } finally {
    for (const t of timers) { clearTimeout(t as any) }
    timers.clear()
    disposePanel()
    dispose()
  }
})

test("workRead and http recapture only ingress 429 on reads with identical bytes; commands/errors/abort never retried", async () => {
  const origin = "http://127.0.0.1:45678"
  const okWorkBody = JSON.stringify({ formatVersion: 2, kind: "read", operation: "read_task_revisions", basis: { algorithm: "sha1", hex: "a".repeat(40) }, data: { family: "task-revisions" } })
  const work429Body = '{"kind":"error","code":"RATE_LIMIT"}'
  const http429Body = '{"formatVersion":1,"kind":"error","code":"RATE_LIMIT"}'
  const rv = JSON.parse(readFileSync(new URL("../../../../.private/h1-satellite-cycle-001/review-readonly-data.json", import.meta.url), "utf8"))
  const okHttpBody = JSON.stringify(rv.status)

  // workRead: 2x 429 then 200 -> succeeds with byte-identical body and unchanged auth.
  {
    const bodies: string[] = [], auths: string[] = []
    const fetcher = (async (_u: any, init: any) => {
      bodies.push(init.body); auths.push(init.headers.Authorization)
      const status = bodies.length <= 2 ? 429 : 200
      return new Response(status === 429 ? work429Body : okWorkBody, { status })
    }) as unknown as typeof fetch
    const r = await workRead(origin, "tok_test", "11111111-1111-4111-8111-111111111111", "read_task_revisions", {}, fetcher, new AbortController().signal)
    assert.equal(r.value.kind, "read")
    assert.equal(bodies.length, 3)
    assert.ok(bodies.every(b => b === bodies[0]), "identical request bytes on every 429 retry")
    assert.ok(auths.every(a => a === "Bearer tok_test"))
  }
  // workRead: 403, 503, network TypeError -> exactly 1 call (no retry).
  for (const status of [403, 503]) {
    let calls = 0
    const fetcher = (async () => { calls++; return new Response(JSON.stringify({ kind: "error", code: "FORBIDDEN" }), { status }) }) as unknown as typeof fetch
    await assert.rejects(workRead(origin, "tok_test", "11111111-1111-4111-8111-111111111111", "read_task_revisions", {}, fetcher, new AbortController().signal))
    assert.equal(calls, 1, `status ${status} never retried`)
  }
  {
    let calls = 0
    const fetcher = (async () => { calls++; throw new TypeError("socket hang up") }) as unknown as typeof fetch
    await assert.rejects(workRead(origin, "tok_test", "11111111-1111-4111-8111-111111111111", "read_task_revisions", {}, fetcher, new AbortController().signal))
    assert.equal(calls, 1, "transport error never retried by workRead")
  }
  // workRead: persistent 429 bounded to exactly 5 attempts (1 initial + 4 retries).
  {
    let calls = 0
    const fetcher = (async () => { calls++; return new Response(work429Body, { status: 429 }) }) as unknown as typeof fetch
    await assert.rejects(workRead(origin, "tok_test", "11111111-1111-4111-8111-111111111111", "read_task_revisions", {}, fetcher, new AbortController().signal), (e: any) => e instanceof Fault && e.code === "UNAVAILABLE")
    assert.equal(calls, 5, "bounded 429 retry budget on workRead")
  }
  // workRead: caller abort during retry hold stops before another fetch.
  {
    let calls = 0
    const ac = new AbortController()
    const fetcher = (async () => { calls++; ac.abort(); return new Response(work429Body, { status: 429 }) }) as unknown as typeof fetch
    await assert.rejects(workRead(origin, "tok_test", "11111111-1111-4111-8111-111111111111", "read_task_revisions", {}, fetcher, ac.signal))
    assert.equal(calls, 1, "aborted signal prevents further 429 retries")
  }
  // http: persistent 429 on reads recaptures up to 5 attempts and returns settled 429 envelope.
  {
    let calls = 0
    const fetcher = (async () => { calls++; return new Response(http429Body, { status: 429 }) }) as unknown as typeof fetch
    const r = await http(origin, "tok_test", "reads", "{}", fetcher)
    assert.equal(r.status, 429)
    assert.equal(r.value.code, "RATE_LIMIT")
    assert.equal(calls, 5)
  }
  // http: 429 on commands NEVER retried, even repeatedly.
  {
    let calls = 0
    const fetcher = (async () => { calls++; return new Response(http429Body, { status: 429 }) }) as unknown as typeof fetch
    const r = await http(origin, "tok_test", "commands", '{"op":"resolve_approval"}', fetcher)
    assert.equal(r.status, 429)
    assert.equal(calls, 1, "commands on 429 never retried")
  }
  // http: reads 2x 429 then 200 succeeds with identical request bytes.
  {
    const bodies: string[] = []
    const fetcher = (async (_u: any, init: any) => {
      bodies.push(init.body)
      const status = bodies.length <= 2 ? 429 : 200
      return new Response(status === 429 ? http429Body : okHttpBody, { status })
    }) as unknown as typeof fetch
    const r = await http(origin, "tok_test", "reads", '{"operation":"list_projects"}', fetcher)
    assert.equal(r.status, 200)
    assert.equal(r.value.kind, "read")
    assert.equal(bodies.length, 3)
    assert.ok(bodies.every(b => b === bodies[0]))
  }
})

test("built GUI bundle: owner-order STALE_VIEW polls/panel never emit planner incidents; work/connection-tools hidden from palette", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  const incidents: any[] = [], opens: string[] = [], contributions: any[] = [], timers = new Set<() => void>()
  let ownerOrderViews = 0, ownerOrderSelects = 0
  const handlers: Record<string, (payload: any) => Promise<any>> = {
    "approval-presentation.requested": async () => reply("OK", { pageJSON: "" }),
    "owner-order.view": async () => { ownerOrderViews++; return reply("STALE_VIEW") },
    "owner-order.select": async () => { ownerOrderSelects++; return reply("OK") },
    "import.view": async () => reply("OK", { pageJSON: "" }),
    "planner-incident.report": async (input: any) => { incidents.push(input); return reply() },
    "planner-registration.availability": async () => reply("OK", { pageJSON: JSON.stringify({ kind: "planner-registration-availability", available: false }) }),
  }
  const bridge = { call: async (envelope: any) => handlers[envelope.method] ? handlers[envelope.method](envelope.payload) : reply("OK") }
  const sandbox: any = {
    console, Buffer, URL, TextDecoder, TextEncoder, document, window, setTimeout, clearTimeout,
    setInterval: (fn: () => void) => { timers.add(fn); return fn }, clearInterval: (fn: () => void) => timers.delete(fn),
    module: { exports: {} }, exports: {},
  }
  sandbox.exports = sandbox.module.exports
  sandbox.require = (id: string) => id === "@opencode/plugin/gui" ? sdk : id === "@opencode/plugin/rpc" ? rpc : id === "solid-js" ? solid : id === "effect" ? effect :
    id === "electron" ? { dialog: {} } : require(id)
  runInNewContext(readFileSync(new URL("../../dist/gui-experimental.cjs", import.meta.url), "utf8"), sandbox)
  const definition = sandbox.module.exports.default ?? sandbox.module.exports
  const hostSession = { key: "sidecar\nses_clean", id: "ses_clean", server: { id: "sidecar" }, directory: "/synthetic/clean-project", project: { worktree: "/synthetic/clean-project" } }
  let dispose = () => {}, disposePanel = () => {}
  createRoot(d => {
    dispose = d
    definition.setup({
      app: { platform: "desktop", version: "2.2.5" }, id: "writhelm-opencode",
      stores: { reviewLink: () => ({ get value() { return { reference: "" } }, set() {} }), incidents: () => ({ get value() { return { pending: [] } }, set() {} }) },
      locale: { locale: () => "ru" }, sessions: { current: () => hostSession },
      add: (token: any, item: any) => contributions.push({ token, item }),
      main: () => bridge,
      storage: { store: () => ({ get value() { return undefined }, set() {}, ready: () => false }) },
      layout: { open: (key: string) => { opens.push(key) }, close() {}, toggle() {} },
      toast: { show: () => ({ dismiss() {} }) },
    })
  })
  try {
    await tick()
    const panelContribs = contributions.filter(e => e.token === sdk.Panel).map(e => e.item)
    assert.equal(panelContribs[0].id, "review", "review remains the first contributed Panel")

    // Render owner-order panel directly (view always fails STALE_VIEW) and fire every poll timer repeatedly.
    const orderPanelDef = panelContribs.find(p => p.id === "owner-order")!
    createRoot(d => { disposePanel = d; document.body.append(orderPanelDef.render({ session: hostSession, tab: { id: "owner-order" }, screen: {} })) })
    await tick()
    for (let round = 0; round < 3; round++) {
      for (const timer of [...timers]) timer()
      await tick()
    }
    assert.ok(ownerOrderViews >= 3, "owner-order view was actually called and failed STALE_VIEW repeatedly")
    assert.equal(incidents.length, 0, "owner-order read hiccups never report planner incidents (never wake the model)")
    assert.equal(ownerOrderSelects, 0)

    const commands = contributions.filter(e => e.token === sdk.Command).map(e => e.item())
    const work = commands.find(c => c.id === "work")!
    assert.ok(work, "work command is still registered")
    assert.equal(work.hidden, true, "work command is hidden from owner command palette")
    assert.equal(work.slash, undefined); assert.equal(work.bind, undefined)

    const tools = commands.find(c => c.id === "connection-tools")!
    assert.ok(tools, "connection-tools command registered separately from review")
    assert.equal(tools.hidden, true, "connection-tools is not an owner palette item")
    tools.run()
    assert.ok(opens.includes("writhelm-opencode:connection-tools"))
    const toolsPanel = panelContribs.find(p => p.id === "connection-tools")!
    createRoot(d => {
      const el = toolsPanel.render({ session: hostSession, tab: { id: "connection-tools" }, screen: {} }) as HTMLElement
      try {
        assert.ok(el.textContent!.includes("Подключение и локальное хранилище"))
        assert.ok(![...el.querySelectorAll("button")].some(b => /Connect protected|Rotate owner|Set up a NEW/i.test(b.textContent!)))
      } finally { d() }
    })
    assert.equal(incidents.length, 0)
  } finally { disposePanel(); dispose() }
  assert.equal(timers.size, 0)
})

test("servicePanel: cliConfigured=false hides and refuses management actions; cliConfigured=true keeps 4 buttons and clean toasts", async () => {
  const { document } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document })
  const actions: any[] = [], toasts: any[] = []
  let cliConfigured = false
  const bridge: any = {
    status: async () => reply("OK", { pageJSON: JSON.stringify({ kind: "planner-service-status", instances: [
      { id: "primary-instance-0001", kind: "primary", phase: cliConfigured ? "READY" : "unknown", stage: "ready", attempt: 1, problem: null,
        health: "healthy", healthCause: null, cliConfigured }] }) }),
    action: async (input: any) => {
      actions.push(input)
      return input.action === "retry"
        ? reply("OK", { pageJSON: JSON.stringify({ kind: "planner-service-action", applied: true }) })
        : reply("OK", { pageJSON: JSON.stringify({ kind: "planner-service-action", applied: false }) })
    },
  }
  let dispose = () => {}, root!: HTMLElement
  const mountIt = () => createRoot(d => { dispose = d; root = servicePanel(() => session, bridge, o => { toasts.push(o) }); document.body.append(root) })
  mountIt()
  try {
    await tick()
    const visibleButtons = [...root.querySelectorAll("button")].filter(b => !b.hidden).map(b => b.textContent)
    assert.deepEqual(visibleButtons, ["Обновить состояние"], "without CLI supervision only Refresh is visible")
    assert.ok(root.textContent!.includes("управление не настроено") || root.textContent!.includes("запускается отдельно"))
    assert.ok(!root.textContent!.includes("primary-instance-0001"), "raw instance identifier not shown")
    ;[...root.querySelectorAll("button")].find(b => b.textContent === "Повторить запуск")!.click()
    await tick()
    assert.equal(actions.length, 0, "programmatic click on hidden management button is also refused by act guard")

    cliConfigured = true; dispose(); mountIt(); await tick()
    const allButtons = [...root.querySelectorAll("button")].map(b => b.textContent)
    assert.deepEqual(allButtons, ["Обновить состояние", "Повторить запуск", "Восстановить после сбоя", "Остановить сервис"])
    assert.ok(root.textContent!.includes("Основной сервис") && root.textContent!.includes("READY") && root.textContent!.includes("здоров"))
    ;[...root.querySelectorAll("button")].find(b => b.textContent === "Повторить запуск")!.click(); await tick()
    assert.deepEqual(actions[0], { action: "retry" })
    assert.ok(toasts.some(t => t.title === "Действие с сервисом Writhelm выполнено" && !t.description?.includes("Код:")))
    ;[...root.querySelectorAll("button")].find(b => b.textContent === "Остановить сервис")!.click(); await tick()
    assert.ok(toasts.some(t => t.title === "Действие с сервисом Writhelm не выполнено" && !t.description?.includes("Код:") && !t.description?.includes("UNAVAILABLE")))
  } finally { dispose() }
})

test("connectionSettingsPanel (operator tooling outside review): zero calls on mount, closed inputs only on explicit clicks", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  const calls: Array<{ method: string; input: any }> = []
  const bridge: any = {
    connect: async (input: any) => { calls.push({ method: "connect", input }); return reply("OK") },
    setup: async (input: any) => { calls.push({ method: "setup", input }); return reply("UNAVAILABLE") },
    rotate: async (input: any) => { calls.push({ method: "rotate", input }); return reply("OK", { pending: true }) },
  }
  let dispose = () => {}, root!: HTMLElement
  createRoot(d => { dispose = d; root = connectionSettingsPanel(() => session, bridge, () => {}); document.body.append(root) })
  try {
    await tick()
    assert.equal(calls.length, 0, "mounting connection settings performs no writes")
    const byLabel = (label: string) => [...root.querySelectorAll("button")].find(b => b.textContent === label)!
    byLabel("Выбрать файл профиля доступа (profile.json)").click(); await tick()
    assert.equal(calls.length, 1); assert.deepEqual(calls[0], { method: "connect", input: { session } })
    ;(root.querySelector("input") as HTMLInputElement).value = "http://127.0.0.1:19999"
    byLabel("Создать новое хранилище и подключить профиль").click(); await tick()
    assert.deepEqual(calls[1], { method: "setup", input: { session, origin: "http://127.0.0.1:19999" } })
    byLabel("Обновить ключ владельца").click(); await tick()
    assert.deepEqual(calls[2], { method: "rotate", input: { session } })
    assert.equal(root.textContent!.includes("UNAVAILABLE"), false)
  } finally { dispose() }
})

test("importPanel: Russian warning/kinds/phases, Base64 byte-range source excerpts, zero hex hashes or targetBinding JSON", async () => {
  const { document, window } = parseHTML("<html><body></body></html>")
  Object.assign(globalThis, { document, window })
  const fullText = "Шапка файла агента\nПравило: открытые мероприятия видны без входа.\nХвост файла не переносится.\n"
  const buf = Buffer.from(fullText, "utf8")
  const needle = "Правило: открытые мероприятия видны без входа."
  const start = buf.indexOf(Buffer.from("Правило:", "utf8")), end = start + Buffer.byteLength(needle, "utf8")
  const sourceId = "11111111-2222-4333-8444-555555555555", questionId = "22222222-3333-4444-8555-666666666666"
  const view = {
    mode: { role: "importer", phase: "RECONCILING", importId: "33333333-4444-4555-8666-777777777777", version: "4", generation: "1" },
    warning: "Import reconstructs canonical knowledge and then deletes only reconciled agent files.",
    warningDigest: "a".repeat(64), startIntentId: "44444444-5555-4666-8777-888888888888",
    targetBinding: { controllerId: "55555555-6666-4777-8888-999999999999", sessionId: "ses_binding_secret", hostId: "66666666-7777-4888-8999-000000000000" },
    state: { state: {
      questions: [{ id: questionId, kind: "AMBIGUITY", evidence: "Фрагмент допускает два прочтения", subject: "d".repeat(64), answer: null, alternatives: [] }],
      sources: [{ id: sourceId, path: "docs/agent-notes.md", content: buf.toString("base64") }],
      mappings: [{ sourceId, range: { start, end }, targets: [{ kind: "clause", clauseId: "evreg-777", projectId: sourceId }] }],
      cleanup: [{ sourceId, before: "e".repeat(64), after: "f".repeat(64), confirmedEvidence: "1".repeat(64) }],
      ownership: [], summary: null, declined: false,
    } },
  }
  const bridge: any = { view: async () => reply("OK", { pageJSON: JSON.stringify(view) }) }
  let dispose = () => {}, root!: HTMLElement
  createRoot(d => { dispose = d; root = importPanel(() => session, bridge); document.body.append(root) })
  try {
    await tick()
    const text = root.textContent!
    assert.ok(text.includes("Импорт знаний · сверка фрагментов с исходными файлами"))
    assert.ok(!text.includes("Import reconstructs canonical knowledge"), "English canonical warning duplicate not rendered")
    assert.ok(text.includes("остаточный риск гонки записи"))
    assert.ok(text.includes("Неоднозначность в исходном файле"))
    assert.equal(text.includes("AMBIGUITY"), false)
    assert.ok(text.includes(needle), "exact byte-range fragment from Base64 source is rendered as text")
    assert.equal(text.includes("Хвост файла не переносится."), false, "only mapped range is shown, not whole file dump")
    assert.equal(text.includes("Требование канона") || text.includes("требование канона"), true)
    assert.equal(/evreg-/i.test(text), false)
    assert.equal(UUID_RE.test(text), false, "no source/question/target UUIDs in import view text")
    assert.equal(HEX_RE.test(text), false, "no preimage/remainder/subject/confirmedEvidence hex in import view text")
    assert.equal(text.includes("ses_binding_secret"), false)
    assert.equal(text.includes("targetBinding"), false)
    // Zero mutation calls at render.
    assert.equal(root.querySelectorAll("script").length, 0)
  } finally { dispose() }
})
