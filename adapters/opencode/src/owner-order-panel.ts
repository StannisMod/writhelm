// SPDX-License-Identifier: AGPL-3.0-only
import { createEffect, createMemo, onCleanup, untrack } from "solid-js"
import type { IpcClient } from "@opencode/plugin/gui"
import { OwnerOrderPresentation, type Session } from "./contracts.js"
import { exactJSON } from "./strict-json.js"

/** Owner-facing launch-order surface: a topological flowchart and human task summaries.
 * No task UUIDs, proposal ids/digests, clause codes or canonical record fields are rendered.
 * No mutation at mount/poll: select runs only on the explicit owner order button, and selectModel
 * runs only on an explicit owner dropdown/checkbox change (persisting model preference in custody). */

const SVG_NS = "http://www.w3.org/2000/svg"
let graphInstanceCounter = 0

/** Strip internal clause codes (evreg-...) and tidy leftover punctuation without altering meaning. */
export function cleanOrderText(value: unknown): string {
  if (typeof value !== "string") return ""
  let text = value.replace(/\r\n/g, "\n")
  for (let pass = 0; pass < 4; pass++) {
    text = text.replace(/\([^()]*\bevreg-[^()]*\)/gi, "")
  }
  text = text
    .replace(/\bevreg-[a-z0-9][a-z0-9-]*(?:\s*[,–-]\s*(?:evreg-)?[a-z0-9][a-z0-9-]*)*/gi, "")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([,.;:])/g, "$1")
    .replace(/,\s*,+/g, ",")
    .replace(/\(\s*,+/g, "(")
    .replace(/,\s*\)+/g, ")")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  return text.replace(/^[,;:\s]+|[,;\s]+$/g, "").replace(/,\./g, ".").trim()
}

export function cutAtWord(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text
  const slice = text.slice(0, Math.max(1, maxLength - 1))
  const lastSpace = slice.lastIndexOf(" ")
  const cut = lastSpace >= Math.floor(maxLength * 0.55) ? slice.slice(0, lastSpace) : slice
  return cut.trimEnd() + "…"
}

/** Human task heading: explicit title when present, else a concise phrase from objective. */
export function orderTaskTitle(payload: Record<string, unknown> | undefined, fallbackIndex: number): string {
  const explicit = cleanOrderText(payload?.title)
  if (explicit) return cutAtWord(explicit.replace(/\s+/g, " "), 90)
  const objective = cleanOrderText(payload?.objective).replace(/\s+/g, " ")
  if (objective) {
    const colon = objective.indexOf(":")
    if (colon >= 12 && colon <= 105) return objective.slice(0, colon).trim()
    return cutAtWord(objective, 84)
  }
  return `Задача ${fallbackIndex + 1}`
}

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let current = ""
  for (const word of words) {
    const next = current ? current + " " + word : word
    if (next.length <= maxChars) { current = next; continue }
    if (current) lines.push(current)
    if (lines.length >= maxLines) break
    current = word.length > maxChars ? word.slice(0, maxChars - 1) + "…" : word
  }
  if (current && lines.length < maxLines) lines.push(current)
  const used = lines.join(" ").length
  if (used < text.length && lines.length) lines[lines.length - 1] = lines[lines.length - 1]!.replace(/[,.;]?$/, "…")
  return lines.length ? lines : ["Задача"]
}

function humanSelectError(code: string): string {
  if (code === "STALE_VIEW" || code === "INCOMPLETE" || code === "EXPIRED_VIEW")
    return "Предложение порядка запуска изменилось. Показываем актуальное состояние."
  if (code === "FORBIDDEN" || code === "UNAUTHENTICATED")
    return "Нет доступа к выбору порядка из этого чата. Проверьте, что открыт чат планировщика."
  if (code === "UNAVAILABLE" || code === "BUSY" || code === "RATE_LIMIT")
    return "Сервис сейчас занят или временно не ответил. Ваш выбор не записан — нажмите кнопку ещё раз."
  return "Сервис временно не подтвердил выбор. Порядок задач не изменён — повторите попытку позже."
}

/** P71 launch refusals: the recorded order is never changed by a refused launch, and the
 * texts never expose machine codes, UUIDs or digests. */
function launchFailureText(result: { code: string }): string {
  if (result.code === "STALE_VIEW" || result.code === "EXPIRED_VIEW")
    return "Предложение порядка запуска изменилось. Показ обновится — проверьте актуальный порядок и запустите его снова."
  if (result.code === "FORBIDDEN" || result.code === "UNAUTHENTICATED")
    return "Нет доступа к запуску из этого чата. Проверьте, что открыт чат планировщика."
  if (result.code === "UNCONFIGURED")
    return "Сервис Writhelm не настроен в этой установке — запуск недоступен."
  return "Сервис сейчас занят или не принял запуск. Порядок задач не изменён — нажмите кнопку ещё раз позже."
}

type PanelModelChoice = { providerID: string; id: string; variant: string | null }
type PanelModelOption = { choice: PanelModelChoice; label: string; vision: boolean; tools: boolean; contextTokens: number }
type PanelTaskModelState = {
  model: PanelModelChoice | null; effective: PanelModelChoice; requireVision: boolean
  vision: boolean | null; available: boolean; profileModel: PanelModelChoice | null
}
type PanelModelState = {
  available: boolean; plannerModel: PanelModelChoice | null; global: PanelModelChoice; globalAvailable: boolean
  options: PanelModelOption[]; digest: string; tasks: Record<string, PanelTaskModelState>; appliedToCurrentSelection: boolean
}

function panelModelChoice(value: unknown): PanelModelChoice | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  if (typeof v.providerID !== "string" || !v.providerID || v.providerID.length > 256 ||
    typeof v.id !== "string" || !v.id || v.id.length > 256) return null
  if (v.variant !== null && typeof v.variant !== "string") return null
  const variant = v.variant === "default" ? null : (v.variant as string | null)
  if (variant !== null && (!variant.length || variant.length > 128)) return null
  return { providerID: v.providerID, id: v.id, variant }
}

function samePanelChoice(a: PanelModelChoice | null | undefined, b: PanelModelChoice | null | undefined): boolean {
  return Boolean(a && b && a.providerID === b.providerID && a.id === b.id && (a.variant ?? null) === (b.variant ?? null))
}

/** Strip internal codes/UUIDs/digests from model display labels without altering meaning. */
function cleanModelLabel(value: unknown): string {
  return cleanOrderText(value)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "")
    .replace(/\b[a-f0-9]{64}\b/gi, "")
    .replace(/\b(STALE_VIEW|UNAVAILABLE|DOMAIN_REJECTED)\b/g, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 140)
}

function parsePanelModelState(raw: unknown): PanelModelState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (r.available !== true) return undefined
  const global = panelModelChoice(r.global)
  if (!global || !Array.isArray(r.options)) return undefined
  const options: PanelModelOption[] = []
  for (const item of r.options) {
    if (!item || typeof item !== "object") continue
    const o = item as Record<string, unknown>
    const choice = panelModelChoice(o.choice)
    const label = cleanModelLabel(o.label)
    if (!choice || !label) continue
    options.push({
      choice, label, vision: o.vision === true, tools: o.tools !== false,
      contextTokens: typeof o.contextTokens === "number" && Number.isSafeInteger(o.contextTokens) ? o.contextTokens : 0,
    })
  }
  const tasks: Record<string, PanelTaskModelState> = {}
  if (r.tasks && typeof r.tasks === "object" && !Array.isArray(r.tasks)) {
    for (const [taskId, rawTask] of Object.entries(r.tasks)) {
      const t = rawTask as Record<string, unknown> | null
      if (!t || typeof t !== "object") continue
      const effective = panelModelChoice(t.effective)
      if (!effective) continue
      tasks[taskId] = {
        model: t.model === null ? null : panelModelChoice(t.model),
        effective, requireVision: t.requireVision === true,
        vision: typeof t.vision === "boolean" ? t.vision : null,
        available: t.available !== false,
        profileModel: t.profileModel ? panelModelChoice(t.profileModel) : null,
      }
    }
  }
  return {
    available: true, plannerModel: r.plannerModel ? panelModelChoice(r.plannerModel) : null,
    global, globalAvailable: r.globalAvailable !== false, options,
    digest: typeof r.digest === "string" && /^[a-f0-9]{64}$/.test(r.digest) ? r.digest : "",
    tasks, appliedToCurrentSelection: r.appliedToCurrentSelection !== false,
  }
}

function formatContextTokens(value: number): string {
  if (!Number.isSafeInteger(value) || value <= 0) return ""
  return value >= 1000 ? `${Math.round(value / 1000)}k` : String(value)
}

function selectedOptionValue(select: HTMLSelectElement): string {
  for (let i = 0; i < select.options.length; i++) {
    const option = select.options[i]!
    if (option.selected) return option.getAttribute("value") ?? ""
  }
  return ""
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  // Clear non-matches first and set the match LAST: setting option.selected=false must never clear
  // an already-selected option (linkedom's select setter does that; browsers tolerate either order).
  for (let i = 0; i < select.options.length; i++) {
    if (select.options[i]!.getAttribute("value") !== value) select.options[i]!.selected = false
  }
  for (let i = 0; i < select.options.length; i++) {
    if (select.options[i]!.getAttribute("value") === value) { select.options[i]!.selected = true; break }
  }
  try { (select as HTMLSelectElement & { value?: string }).value = value } catch { /* linkedom uses option.selected */ }
}

/** Sanitize a main-process model message without truncating static sentences (labels cap at 140). */
function cleanModelMessage(value: unknown): string {
  return cleanOrderText(value)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "")
    .replace(/\b[a-f0-9]{64}\b/gi, "")
    .replace(/\b(STALE_VIEW|UNAVAILABLE|DOMAIN_REJECTED|MODEL_[A-Z_]+|OWNER_[A-Z_]+)\b/g, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 400)
}

function selectFailureText(result: { code: string; resultJSON?: string }): string {
  if (result.resultJSON) {
    try {
      const parsed = JSON.parse(result.resultJSON)
      if (typeof parsed?.message === "string") {
        const clean = cleanModelMessage(parsed.message)
        if (clean) return clean
      }
    } catch { /* fall back to code mapping */ }
  }
  return humanSelectError(result.code)
}

export function ownerOrderPanel(session: () => Session, bridge: IpcClient<typeof OwnerOrderPresentation.spec>,
  onSelected?: (session: Session) => void | Promise<void>): HTMLElement {
  const root = document.createElement("section")
  root.setAttribute("data-owner-order-panel", "true")
  root.style.cssText = "height:100%;overflow:auto;padding:1rem 1.25rem;overflow-wrap:anywhere;box-sizing:border-box;color:inherit;font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:14px;line-height:1.55"
  const status = document.createElement("p")
  status.setAttribute("role", "status")
  status.style.cssText = "margin:0 0 12px;font-weight:600"
  const body = document.createElement("div")
  root.append(status, body)

  let epoch = 0, rendered = "", forceRender = false
  const parse = (s: string) => exactJSON(s, () => { throw new Error("Invalid exact owner-order view") })

  function renderGraph(order: number[], levels: number[][], titles: string[], summaries: string[], preds: number[][]): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, "svg")
    svg.setAttribute("data-order-graph", "true")
    svg.setAttribute("role", "img")
    svg.setAttribute("aria-label", "Блок-схема порядка запуска задач")
    svg.style.cssText = "width:100%;height:auto;display:block;max-width:100%;max-height:54vh;margin:4px 0 2px"
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet")

    const nodeW = 300, nodeH = 76, gapX = 40, gapY = 30
    const pos = new Map<number, { x: number; y: number; cx: number }>()
    let width = 340
    for (const level of levels) {
      const rowW = level.length * nodeW + (level.length - 1) * gapX
      width = Math.max(width, rowW + 32)
    }
    const startXs = levels.map(level => {
      const rowW = level.length * nodeW + (level.length - 1) * gapX
      return (width - rowW) / 2
    })
    levels.forEach((level, l) => {
      level.forEach((taskIndex, k) => {
        const x = startXs[l]! + k * (nodeW + gapX)
        const y = 16 + l * (nodeH + gapY)
        pos.set(taskIndex, { x, y, cx: x + nodeW / 2 })
      })
    })
    const height = 16 + levels.length * nodeH + Math.max(0, levels.length - 1) * gapY + 16
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`)

    const markerId = `oo-arrow-${++graphInstanceCounter}`
    const defs = document.createElementNS(SVG_NS, "defs")
    const marker = document.createElementNS(SVG_NS, "marker")
    marker.setAttribute("id", markerId)
    marker.setAttribute("viewBox", "0 0 10 10")
    marker.setAttribute("refX", "8.5")
    marker.setAttribute("refY", "5")
    marker.setAttribute("markerWidth", "6.5")
    marker.setAttribute("markerHeight", "6.5")
    marker.setAttribute("orient", "auto")
    const arrowShape = document.createElementNS(SVG_NS, "path")
    arrowShape.setAttribute("d", "M 0 0 L 10 5 L 0 10 z")
    arrowShape.style.fill = "var(--text-muted, #9aa4b2)"
    marker.appendChild(arrowShape); defs.appendChild(marker); svg.appendChild(defs)

    // Edges first (beneath node cards).
    for (const taskIndex of order) {
      const target = pos.get(taskIndex)!
      for (const pred of preds[taskIndex] ?? []) {
        const source = pos.get(pred)
        if (!source) continue
        const path = document.createElementNS(SVG_NS, "path")
        const y1 = source.y + nodeH, y2 = target.y - 3
        const bend = Math.max(16, (y2 - y1) / 2)
        path.setAttribute("d", `M ${source.cx} ${y1} C ${source.cx} ${y1 + bend}, ${target.cx} ${y2 - bend}, ${target.cx} ${y2}`)
        path.setAttribute("fill", "none")
        path.setAttribute("stroke-width", "1.7")
        path.setAttribute("marker-end", `url(#${markerId})`)
        path.style.stroke = "var(--text-muted, #9aa4b2)"
        svg.appendChild(path)
      }
    }

    for (const taskIndex of order) {
      const p = pos.get(taskIndex)!
      const group = document.createElementNS(SVG_NS, "g")
      group.setAttribute("data-order-node", String(order.indexOf(taskIndex) + 1))
      group.style.cursor = "pointer"
      const tooltip = document.createElementNS(SVG_NS, "title")
      tooltip.textContent = summaries[taskIndex] || titles[taskIndex]!
      const rect = document.createElementNS(SVG_NS, "rect")
      rect.setAttribute("x", String(p.x))
      rect.setAttribute("y", String(p.y))
      rect.setAttribute("width", String(nodeW))
      rect.setAttribute("height", String(nodeH))
      rect.setAttribute("rx", "11")
      rect.setAttribute("stroke-width", "1.6")
      rect.style.fill = "var(--background-surface, #262a33)"
      rect.style.stroke = "var(--accent-base, #6ea8fe)"
      group.append(tooltip, rect)

      const lines = wrapLines(titles[taskIndex]!, 28, 3)
      const text = document.createElementNS(SVG_NS, "text")
      text.setAttribute("x", String(p.x + 14))
      text.setAttribute("y", String(p.y))
      text.setAttribute("font-size", "13")
      text.setAttribute("font-weight", "600")
      text.style.fill = "var(--text-base, #e8e8e8)"
      text.style.fontFamily = "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
      const startDy = lines.length === 1 ? 44 : lines.length === 2 ? 32 : 24
      lines.forEach((line, i) => {
        const tspan = document.createElementNS(SVG_NS, "tspan")
        tspan.setAttribute("x", String(p.x + 14))
        tspan.setAttribute("dy", i === 0 ? String(startDy) : "19")
        tspan.textContent = line
        text.appendChild(tspan)
      })
      group.appendChild(text)
      svg.appendChild(group)
    }
    return svg
  }

  // Only the chat key string drives effect restarts. Callers pass session() closures reading
  // reactive OpenCode store objects whose references (session/server/project) can be replaced
  // without changing the chat; memo equality on the key string plus untrack prevents those
  // reference-only updates from detaching event handlers from an unchanged rendered DOM.
  const currentSessionKey = createMemo(() => session().key)

  createEffect(() => {
    currentSessionKey()
    const bound = untrack(session), mine = ++epoch
    let closed = false, busy = false, modelBusy = false
    let actionNotice = ""
    let lastProposalDigest = ""
    let activeFrame: { proposalId: string; proposalDigest: string; expectedDecision: string } | null = null
    // An effect restart here means session.key itself changed: never leave another chat's frame
    // or choose button in the DOM.
    rendered = ""
    forceRender = false
    status.textContent = "Загружаем порядок запуска…"
    body.replaceChildren()

    const refresh = async () => {
      if (busy || closed) return
      busy = true
      try {
        const result = await bridge.view({ session: bound })
        if (closed || mine !== epoch) return
        if (!result.ok || !result.pageJSON) {
          if (result.ok) {
            status.textContent = "Сейчас нет предложенного порядка запуска."
            rendered = ""
            actionNotice = ""
            lastProposalDigest = ""
            activeFrame = null
            body.replaceChildren()
          } else if (!rendered) {
            // Only before a first good frame is shown: a transient refused read poll must not erase
            // an already displayed flowchart or its choose button.
            status.textContent = "Порядок запуска временно недоступен. Показ обновится автоматически."
          }
          return
        }
        if (rendered === result.pageJSON && !forceRender) return
        const view = parse(result.pageJSON)
        const tasks: any[] = Array.isArray(view.selection?.tasks) ? view.selection.tasks : []
        const records: string[] = Array.isArray(view.records) ? view.records : []
        if (!tasks.length || records.length !== tasks.length) {
          if (!rendered) status.textContent = "Порядок запуска временно недоступен. Показ обновится автоматически."
          return
        }

        const payloads: Array<Record<string, unknown> | undefined> = []
        const titles: string[] = [], summaries: string[] = [], taskIdsByIndex: string[] = []
        const indexByTaskId = new Map<string, number>()
        for (let i = 0; i < tasks.length; i++) {
          const ref = parse(tasks[i].taskJSON)
          const record = parse(records[i])
          const payload = record?.data?.payload
          const taskId = typeof ref?.key?.taskId === "string" ? ref.key.taskId : ""
          taskIdsByIndex.push(taskId)
          if (taskId && !indexByTaskId.has(taskId)) indexByTaskId.set(taskId, i)
          payloads.push(payload)
          titles.push(orderTaskTitle(payload, i))
          summaries.push(cleanOrderText(payload?.objective))
        }

        const preds: number[][] = tasks.map(t => {
          const after = Array.isArray(t.after) ? t.after : []
          const out: number[] = []
          for (const id of after) {
            if (typeof id !== "string") continue
            const idx = indexByTaskId.get(id)
            if (idx !== undefined && !out.includes(idx)) out.push(idx)
          }
          return out
        })

        // Topological depth per task (cycle-safe).
        const depth = new Array<number>(tasks.length).fill(0), mark = new Array<number>(tasks.length).fill(0)
        const computeDepth = (i: number): number => {
          if (mark[i] === 2) return depth[i]!
          if (mark[i] === 1) return 0 // cycle guard: never loop forever on malformed input
          mark[i] = 1
          let d = 0
          for (const p of preds[i]!) if (p !== i) d = Math.max(d, computeDepth(p) + 1)
          mark[i] = 2; depth[i] = d
          return d
        }
        for (let i = 0; i < tasks.length; i++) computeDepth(i)
        const maxDepth = Math.max(0, ...depth)
        const levels: number[][] = Array.from({ length: maxDepth + 1 }, () => [])
        for (let i = 0; i < tasks.length; i++) levels[depth[i]!]!.push(i)
        const order = levels.flat()

        if (lastProposalDigest !== view.proposalDigest) {
          lastProposalDigest = view.proposalDigest
          actionNotice = ""
        }
        const myFrame = {
          proposalId: String(view.selection.proposalId ?? ""),
          proposalDigest: String(view.proposalDigest ?? ""),
          expectedDecision: view.expectedDecision ?? "",
        }
        const cardByTask = new Map<number, HTMLElement>()
        body.replaceChildren()

        const note = document.createElement("p")
        note.style.cssText = "margin:0 0 8px;color:inherit;opacity:.88;font-size:13px;line-height:1.45"
        note.textContent = "Стрелка означает: задача запускается после старта указанной задачи (не обязательно после её завершения). Задачи на одном уровне без связей друг с другом можно выполнять параллельно. Утверждённые контракты и проверки допуска остаются обязательными."
        body.appendChild(note)

        const modelState = parsePanelModelState(view.modelState)
        const choiceDisplayLabel = (choice: PanelModelChoice): string => {
          const match = modelState?.options.find(o => samePanelChoice(o.choice, choice))
          if (match) return cleanModelLabel(match.label)
          return cleanModelLabel(`${choice.id} (${choice.providerID})`)
        }
        const optionIndexFor = (choice: PanelModelChoice | null | undefined): number =>
          modelState && choice ? modelState.options.findIndex(o => samePanelChoice(o.choice, choice)) : -1

        let globalModelSelect: HTMLSelectElement | undefined
        if (modelState) {
          const box = document.createElement("section")
          box.setAttribute("data-order-model-global", "true")
          box.style.cssText = "border:1px solid var(--border-base, rgba(127,127,127,.32));border-radius:10px;padding:10px 12px;margin:0 0 12px;box-sizing:border-box;max-width:100%"
          const label = document.createElement("label")
          label.style.cssText = "display:block;font-size:13px;font-weight:600;margin-bottom:6px"
          label.textContent = "Модель для воркеров по умолчанию (по умолчанию — текущая модель планировщика)"
          globalModelSelect = document.createElement("select")
          globalModelSelect.setAttribute("data-action", "select-global-model")
          globalModelSelect.style.cssText = "width:100%;max-width:100%;box-sizing:border-box;padding:6px 8px;border-radius:7px;border:1px solid var(--border-base, rgba(127,127,127,.4));background:var(--background-surface, #262a33);color:inherit;font:inherit;font-size:13px"
          modelState.options.forEach((opt, index) => {
            const option = document.createElement("option")
            option.setAttribute("value", `m${index}`)
            const caps = [opt.vision ? "vision" : null, opt.tools ? "tools" : "без tools", formatContextTokens(opt.contextTokens)].filter(Boolean).join(" · ")
            option.textContent = cleanModelLabel(`${opt.label} — ${caps}`)
            globalModelSelect!.appendChild(option)
          })
          const globalIdx = optionIndexFor(modelState.global)
          if (globalIdx >= 0) setSelectValue(globalModelSelect, `m${globalIdx}`)
          else {
            const missing = document.createElement("option")
            missing.setAttribute("value", "__unavailable__")
            missing.textContent = "Выбранная модель сейчас недоступна"
            globalModelSelect.appendChild(missing)
            setSelectValue(globalModelSelect, "__unavailable__")
          }
          box.append(label, globalModelSelect)
          const hint = document.createElement("div")
          hint.style.cssText = "margin-top:6px;font-size:12px;opacity:.82;line-height:1.4"
          const plannerLabel = modelState.plannerModel ? choiceDisplayLabel(modelState.plannerModel) : ""
          hint.textContent = (modelState.globalAvailable ? "" : "Выбранная модель временно недоступна в списке — перед запуском потребуется выбрать доступную. ") +
            (plannerLabel && !samePanelChoice(modelState.global, modelState.plannerModel)
              ? `Текущая модель планировщика: ${plannerLabel}. ` : "") +
            "Для каждой задачи ниже можно выбрать свою модель или оставить общую."
          box.appendChild(hint)
          body.appendChild(box)
        }

        const graphWrap = document.createElement("div")
        graphWrap.style.cssText = "max-width:100%;overflow-x:auto"
        const svg = renderGraph(order, levels, titles, summaries, preds)
        graphWrap.appendChild(svg)
        body.appendChild(graphWrap)

        // Choose button: the first and primary action directly under the graph. When the order
        // is already the owner's confirmed decision (and no model changes are pending), the
        // primary action becomes the P71 service-launch button instead — a dead disabled
        // "already selected" marker helps nobody when the owner's real question is "start it".
        const modelsDirty = Boolean(view.selected && modelState && modelState.appliedToCurrentSelection === false)
        const alreadySelected = Boolean(view.selected) && !modelsDirty
        const idleButtonLabel = modelsDirty ? "Применить модели и порядок" : "Выбрать этот порядок запуска"
        const choose = document.createElement("button")
        choose.type = "button"
        choose.setAttribute("data-action", "select-order")
        choose.textContent = idleButtonLabel
        choose.style.cssText = "display:block;max-width:100%;box-sizing:border-box;white-space:normal;overflow-wrap:anywhere;margin:10px 0 6px;padding:9px 18px;border-radius:8px;border:1px solid #6ea8fe88;font:inherit;font-weight:650;cursor:pointer;background:rgba(110,168,254,.16);color:inherit"
        const actionStatus = document.createElement("p")
        actionStatus.setAttribute("data-order-action-status", "true")
        actionStatus.setAttribute("aria-live", "polite")
        actionStatus.style.cssText = "margin:0 0 16px;font-size:13px;font-weight:600;line-height:1.4;color:inherit;overflow-wrap:anywhere"
        const idleNotice = actionNotice || (alreadySelected
          ? "Порядок уже выбран владельцем. Реализацию начинает сервис — кнопка ниже передаёт ему запуск; его проверки допуска остаются обязательными."
          : modelsDirty ? "Модели на панели изменены — нажмите кнопку выше, чтобы применить их к выбранному порядку запуска." : "")
        actionStatus.textContent = idleNotice
        actionStatus.style.display = idleNotice ? "block" : "none"
        const showNotice = (text: string) => {
          actionNotice = text
          actionStatus.textContent = text
          actionStatus.style.display = text ? "block" : "none"
        }
        choose.onclick = async () => {
          if (choose.disabled || closed) return
          // Never select from a button of a superseded chat or a superseded frame. For a live
          // button in the current DOM activeFrame === myFrame always holds (set together below).
          if (untrack(currentSessionKey) !== bound.key || activeFrame !== myFrame) return
          choose.disabled = true
          choose.textContent = "Подтверждаем выбор…"
          choose.style.opacity = "0.65"
          choose.style.cursor = "progress"
          status.textContent = "Подтверждаем ваш выбор порядка запуска…"
          showNotice("Подтверждаем ваш выбор порядка запуска…")
          let timeoutId: ReturnType<typeof setTimeout> | undefined
          try {
            const answer = await Promise.race([
              bridge.select({
                session: bound, proposalId: myFrame.proposalId,
                proposalDigest: myFrame.proposalDigest, expectedDecision: myFrame.expectedDecision,
              }),
              new Promise<never>((_, reject) => { timeoutId = setTimeout(() => reject(new Error("select-wait-timeout")), 15000) }),
            ])
            if (closed) return
            if (answer.ok) {
              showNotice("Порядок выбран. Запуск задач потребует текущего допуска сервиса.")
              status.textContent = "Порядок выбран. Запуск задач потребует текущего допуска сервиса."
              // Owner choice leaves no further user work on this panel: the host closes it on a
              // confirmed selection (as the contract approval panel does). Refusals/errors stay open.
              if (onSelected) {
                try { await onSelected(bound) } catch { /* confirmation remains if host close failed */ }
                if (closed) return
              }
            } else {
              showNotice(selectFailureText(answer))
              choose.disabled = false
              choose.textContent = idleButtonLabel
              choose.style.opacity = "1"
              choose.style.cursor = "pointer"
              status.textContent = actionNotice
            }
            // Refresh underlying state; render keeps actionNotice and re-attaches a live button.
            forceRender = true
            await refresh()
          } catch {
            if (closed) return
            showNotice("Не удалось подтвердить выбор. Проверьте состояние порядка и при необходимости нажмите кнопку ещё раз.")
            choose.disabled = false
            choose.textContent = idleButtonLabel
            choose.style.opacity = "1"
            choose.style.cursor = "pointer"
            status.textContent = actionNotice
            forceRender = true
            await refresh()
          } finally {
            if (timeoutId !== undefined) clearTimeout(timeoutId)
          }
        }
        if (!alreadySelected) body.appendChild(choose)
        // P71 launch button: rendered only when this exact order is already the owner's
        // confirmed decision. The click pins the rendered proposal id/digest; the main
        // boundary re-reads the fresh view, and the serve-side wake re-validates everything
        // before any worker starts. Re-pressing is a harmless re-nudge of the same service
        // loop, and a refusal never changes the recorded order.
        if (alreadySelected) {
          const launch = document.createElement("button")
          launch.type = "button"
          launch.setAttribute("data-action", "launch-order")
          launch.textContent = "Запустить реализацию по плану"
          launch.style.cssText = "display:block;max-width:100%;box-sizing:border-box;white-space:normal;overflow-wrap:anywhere;margin:10px 0 6px;padding:9px 18px;border-radius:8px;border:1px solid #6ebe8288;font:inherit;font-weight:650;cursor:pointer;background:rgba(110,190,130,.16);color:inherit"
          launch.onclick = async () => {
            if (launch.disabled || closed) return
            // Never launch from a button of a superseded chat or a superseded frame — the same
            // live-frame guard the choose button uses.
            if (untrack(currentSessionKey) !== bound.key || activeFrame !== myFrame) return
            launch.disabled = true
            launch.textContent = "Передаём запуск сервису…"
            launch.style.opacity = "0.65"
            launch.style.cursor = "progress"
            showNotice("Передаём запуск сервису…")
            let timeoutId: ReturnType<typeof setTimeout> | undefined
            try {
              const answer = await Promise.race([
                bridge.launch({ session: bound, proposalId: myFrame.proposalId, proposalDigest: myFrame.proposalDigest }),
                new Promise<never>((_, reject) => { timeoutId = setTimeout(() => reject(new Error("launch-wait-timeout")), 15000) }),
              ])
              if (closed) return
              if (answer.ok) {
                showNotice("Запуск передан сервису. Задачи начнутся после его проверок допуска; если сервис был занят, можно нажать кнопку ещё раз.")
              } else {
                showNotice(launchFailureText(answer))
              }
            } catch {
              if (closed) return
              showNotice("Не удалось передать запуск сервису. Порядок задач не изменён — проверьте соединение и повторите попытку.")
            } finally {
              if (timeoutId !== undefined) clearTimeout(timeoutId)
              if (!closed) {
                launch.disabled = false
                launch.textContent = "Запустить реализацию по плану"
                launch.style.opacity = "1"
                launch.style.cursor = "pointer"
              }
            }
          }
          body.appendChild(launch)
        }
        body.appendChild(actionStatus)

        const runSelectModel = async (
          payload: { scope: "global"; model: PanelModelChoice } | { scope: "task"; taskId: string; model: PanelModelChoice | null; requireVision: boolean },
          controls: Array<{ disabled: boolean }>,
        ) => {
          if (modelBusy || closed || untrack(currentSessionKey) !== bound.key || activeFrame !== myFrame) return
          modelBusy = true
          for (const c of controls) c.disabled = true
          showNotice("Сохраняем выбор модели…")
          try {
            const common = { session: bound, proposalDigest: myFrame.proposalDigest, expectedModelDigest: modelState?.digest ?? "" }
            const result = await bridge.selectModel(payload.scope === "global"
              ? { ...common, scope: "global", model: payload.model }
              : { ...common, scope: "task", taskId: payload.taskId, model: payload.model, requireVision: payload.requireVision })
            if (closed) return
            if (!result.ok) showNotice(selectFailureText(result))
            else showNotice("Модель сохранена. Она будет применена при подтверждении порядка запуска.")
            forceRender = true
            await refresh()
          } catch {
            if (closed) return
            showNotice("Не удалось сохранить выбор модели. Проверьте соединение и повторите попытку.")
            forceRender = true
            await refresh()
          } finally {
            modelBusy = false
            for (const c of controls) c.disabled = false
          }
        }

        if (globalModelSelect && modelState) {
          const select = globalModelSelect
          select.onchange = () => {
            const value = selectedOptionValue(select)
            if (!value.startsWith("m") || value === "__unavailable__") return
            const index = Number(value.slice(1))
            const option = Number.isInteger(index) ? modelState.options[index] : undefined
            if (option) void runSelectModel({ scope: "global", model: option.choice }, [select])
          }
        }

        const cards = document.createElement("section")
        cards.style.cssText = "display:flex;flex-direction:column;gap:12px"
        order.forEach((taskIndex, position) => {
          const t = tasks[taskIndex], payload = payloads[taskIndex]
          const card = document.createElement("section")
          card.setAttribute("data-order-position", String(position + 1))
          card.style.cssText = "border:1px solid var(--border-base, rgba(127,127,127,.32));border-radius:10px;padding:12px 14px;box-sizing:border-box;max-width:100%"

          const h = document.createElement("h3")
          h.style.cssText = "margin:0 0 6px;font-size:16px;line-height:1.35"
          h.textContent = titles[taskIndex]!
          card.appendChild(h)

          const edge = document.createElement("p")
          edge.style.cssText = "margin:0 0 8px;font-size:13px;opacity:.85"
          const predTitles = (preds[taskIndex] ?? []).map(p => titles[p]!)
          edge.textContent = predTitles.length
            ? "Стартует после запуска: " + predTitles.join("; ")
            : "Стартует сразу (без ограничений по порядку запуска)"
          card.appendChild(edge)

          if (modelState) {
            const taskId = taskIdsByIndex[taskIndex] ?? ""
            const tm = modelState.tasks[taskId] ?? {
              model: null, effective: modelState.global, requireVision: false,
              vision: null, available: true, profileModel: null,
            }
            const modelBox = document.createElement("div")
            modelBox.setAttribute("data-order-task-model", "true")
            modelBox.style.cssText = "margin:0 0 10px;padding:8px 10px;border-radius:8px;background:rgba(127,127,127,.08);box-sizing:border-box"

            const taskLabel = document.createElement("label")
            taskLabel.style.cssText = "display:block;font-size:12px;font-weight:600;margin-bottom:4px;opacity:.92"
            taskLabel.textContent = "Модель воркера для этой задачи"

            const taskSelect = document.createElement("select")
            taskSelect.setAttribute("data-action", "select-task-model")
            taskSelect.style.cssText = "width:100%;max-width:100%;box-sizing:border-box;padding:5px 7px;border-radius:7px;border:1px solid var(--border-base, rgba(127,127,127,.4));background:var(--background-surface, #262a33);color:inherit;font:inherit;font-size:13px"
            const inheritOption = document.createElement("option")
            inheritOption.setAttribute("value", "__inherit__")
            inheritOption.textContent = cleanModelLabel("Общая модель панели: " + choiceDisplayLabel(modelState.global))
            taskSelect.appendChild(inheritOption)
            modelState.options.forEach((opt, index) => {
              const option = document.createElement("option")
              option.setAttribute("value", `m${index}`)
              const caps = [opt.vision ? "vision" : null, opt.tools ? "tools" : "без tools", formatContextTokens(opt.contextTokens)].filter(Boolean).join(" · ")
              option.textContent = cleanModelLabel(`${opt.label} — ${caps}`)
              taskSelect.appendChild(option)
            })
            if (tm.model === null) setSelectValue(taskSelect, "__inherit__")
            else {
              const idx = optionIndexFor(tm.model)
              if (idx >= 0) setSelectValue(taskSelect, `m${idx}`)
              else {
                const missing = document.createElement("option")
                missing.setAttribute("value", "__task_unavailable__")
                missing.textContent = "Выбранная для задачи модель сейчас недоступна"
                taskSelect.appendChild(missing)
                setSelectValue(taskSelect, "__task_unavailable__")
              }
            }

            const effectiveDiv = document.createElement("div")
            effectiveDiv.style.cssText = "margin-top:5px;font-size:12px;line-height:1.4;opacity:.88"
            const effectiveLabel = choiceDisplayLabel(tm.model ?? modelState.global)
            const capText = tm.vision === true ? "vision: да" : tm.vision === false ? "vision: нет" : ""
            effectiveDiv.textContent = cleanModelLabel("Модель для этой задачи: " + effectiveLabel) +
              (capText ? ` · ${capText}` : "") + (!tm.available ? " · недоступна" : "") +
              (tm.profileModel && !samePanelChoice(tm.profileModel, tm.effective)
                ? cleanModelLabel(" · сейчас в профиле задачи: " + choiceDisplayLabel(tm.profileModel)) : "")

            const visionLabel = document.createElement("label")
            visionLabel.style.cssText = "display:flex;align-items:center;gap:6px;margin-top:6px;font-size:12px;cursor:pointer;flex-wrap:wrap"
            const visionCheckbox = document.createElement("input")
            visionCheckbox.type = "checkbox"
            visionCheckbox.setAttribute("data-action", "toggle-task-vision")
            visionCheckbox.checked = tm.requireVision
            if (tm.requireVision) visionCheckbox.setAttribute("checked", "")
            const visionText = document.createElement("span")
            visionText.textContent = "Требуется vision (обработка изображений)"
            visionLabel.append(visionCheckbox, visionText)

            taskSelect.onchange = () => {
              const value = selectedOptionValue(taskSelect)
              if (value === "__inherit__") {
                void runSelectModel({ scope: "task", taskId, model: null, requireVision: tm.requireVision }, [taskSelect, visionCheckbox])
                return
              }
              if (!value.startsWith("m")) return
              const index = Number(value.slice(1))
              const option = Number.isInteger(index) ? modelState.options[index] : undefined
              if (option) void runSelectModel({ scope: "task", taskId, model: option.choice, requireVision: tm.requireVision }, [taskSelect, visionCheckbox])
            }
            visionCheckbox.onchange = () => {
              void runSelectModel({ scope: "task", taskId, model: tm.model, requireVision: visionCheckbox.checked === true }, [taskSelect, visionCheckbox])
            }

            modelBox.append(taskLabel, taskSelect, effectiveDiv, visionLabel)
            card.appendChild(modelBox)
          }

          const summary = summaries[taskIndex]!
          if (summary && summary !== titles[taskIndex]) {
            const p = document.createElement("p")
            p.style.cssText = "margin:0 0 10px"
            p.textContent = summary
            card.appendChild(p)
          }

          const criteriaRaw = Array.isArray((payload as any)?.criteria) ? (payload as any).criteria : []
          const criteria: string[] = []
          for (const c of criteriaRaw) {
            const statement = typeof c?.statement === "string" ? c.statement : ""
            if (!statement) continue
            const firstParagraph = statement.split(/\n\s*\n/)[0] ?? ""
            const cleaned = cleanOrderText(firstParagraph).replace(/\s+/g, " ")
            if (cleaned && !criteria.includes(cleaned)) criteria.push(cleaned)
          }
          if (criteria.length) {
            const label = document.createElement("p")
            label.style.cssText = "margin:8px 0 4px;font-weight:600;font-size:13px"
            label.textContent = "Что должна обеспечить задача:"
            card.appendChild(label)
            const makeList = (items: string[]) => {
              const ul = document.createElement("ul")
              ul.style.cssText = "margin:4px 0 6px;padding-left:20px"
              for (const item of items) {
                const li = document.createElement("li")
                li.style.cssText = "margin-bottom:4px"
                li.textContent = item
                ul.appendChild(li)
              }
              return ul
            }
            if (criteria.length <= 6) card.appendChild(makeList(criteria))
            else {
              card.appendChild(makeList(criteria.slice(0, 6)))
              const more = document.createElement("details")
              const sum = document.createElement("summary")
              sum.style.cssText = "cursor:pointer;font-size:13px;opacity:.85"
              sum.textContent = `Остальные критерии (ещё ${criteria.length - 6})`
              more.append(sum, makeList(criteria.slice(6)))
              card.appendChild(more)
            }
          }

          const expected = cleanOrderText((payload as any)?.expectedOutput)
          if (expected) {
            const out = document.createElement("p")
            out.style.cssText = "margin:8px 0 0;font-size:13px;opacity:.9"
            out.textContent = "Ожидаемый результат: " + cutAtWord(expected.replace(/\s+/g, " "), 380)
            card.appendChild(out)
          }

          cardByTask.set(taskIndex, card)
          cards.appendChild(card)
        })
        body.appendChild(cards)

        // Clicking a graph node focuses its human card below (never submits anything).
        svg.querySelectorAll("[data-order-node]").forEach(g => {
          const labelPos = Number(g.getAttribute("data-order-node")) - 1
          const taskIndex = order[labelPos]
          if (taskIndex === undefined) return
          g.addEventListener("click", () => {
            const card = cardByTask.get(taskIndex)
            card?.scrollIntoView?.({ block: "nearest", behavior: "smooth" })
          })
        })

        status.textContent = alreadySelected
          ? "Этот порядок запуска уже выбран вами."
          : modelsDirty
            ? "Выбранные модели сохранены в панели — подтвердите применение к порядку запуска."
            : "Выберите порядок запуска, чтобы планировщик мог его использовать. Это не запуск задач."
        rendered = result.pageJSON; activeFrame = myFrame; forceRender = false
      } catch {
        if (closed || mine !== epoch) return
        if (!rendered) status.textContent = "Порядок запуска временно недоступен. Показ обновится автоматически."
      } finally { busy = false }
    }

    void refresh()
    const timer = setInterval(() => void refresh(), 3000)
    onCleanup(() => { closed = true; clearInterval(timer) })
  })
  return root
}
