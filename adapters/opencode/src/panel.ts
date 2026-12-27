// SPDX-License-Identifier: AGPL-3.0-only
import { createEffect, onCleanup } from "solid-js"
import type { IpcClient } from "@opencode/plugin/gui"
import { Review, ReviewDrafts, reply, MAX_REVIEW_COMMENTS, type Session, type Reply } from "./contracts.js"
import { serviceResult, completeBundle, feedbackAllowed, referenceKey, type Json } from "./wire.js"
import { selectReviewDisplay, displaySourceLanguage, ReviewDisplayPending } from "./review-display.js"

import type { ExactLink } from "./link.js"
export { exactLink, type ExactLink } from "./link.js"

function cleanItemHeading(value: string): string {
  return value
    .replace(/^﻿/, "")
    .replace(/^\s*evreg-\d+\s*[—–-]\s*/i, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^\*\*(.*?)\*\*$/, "$1")
    .replace(/\bevreg-\d+\b/gi, "")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[—–\-:,\s]+|[—–\-:,\s]+$/g, "")
    .trim()
}

function humanReviewError(code: string): string {
  if (code === "STALE_VIEW" || code === "EXPIRED_VIEW" || code === "INCOMPLETE")
    return "Состояние запроса изменилось или текст ещё готовится. Обновите документ перед решением."
  if (code === "FORBIDDEN" || code === "UNAUTHENTICATED")
    return "Доступ к этому запросу изменился. Откройте запрос в исходном чате планировщика."
  if (code === "BUSY" || code === "UNAVAILABLE")
    return "Сервис временно недоступен. Подождите несколько секунд и обновите страницу."
  if (code === "PROTECTION_FAILED" || code === "INTEGRITY")
    return "Документ не прошёл проверку целостности. Решение не отправлено."
  return "Действие пока не подтверждено. Проверьте текущее состояние запроса перед повтором."
}

function cutTopic(text: string, maxLength = 170): string {
  const oneLine = text.replace(/\s+/g, " ").trim()
  if (oneLine.length <= maxLength) return oneLine
  return oneLine.slice(0, maxLength - 1).replace(/\s+\S*$/, "") + "…"
}

/** Localized host-neutral equivalent (keeps pure DOM imports in tests). */
export function nativePanel(session: () => Session, bridge: IpcClient<typeof Review.spec>, linked: () => ExactLink | undefined,
  onLoaded?: (session: Session, ref: ExactLink) => Promise<void>, drafts?: IpcClient<typeof ReviewDrafts.spec>,
  language?: () => string, onResolved?: (session: Session, ref: ExactLink, message: string) => Promise<void> | void,
  onFault?: (session: Session, code: string) => Promise<void>): HTMLElement {
  const root = document.createElement("section"); root.setAttribute("aria-label", "Writhelm exact native review")
  const fit = (element: HTMLElement) => Object.assign(element.style, { minWidth: "0", maxWidth: "100%", boxSizing: "border-box", overflowWrap: "anywhere" })
  fit(root); Object.assign(root.style, { display: "block", width: "100%", height: "100%", minHeight: "0", padding: "20px 20px 0", overflowY: "auto", overflowX: "auto", whiteSpace: "normal",
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", fontSize: "15px", lineHeight: "1.65", color: "inherit", userSelect: "text" })
  root.tabIndex = 0 // Native wheel/keyboard scrolling; never intercept text/radio navigation keys.
  const visibility = document.createElement("style")
  visibility.textContent = 'section[aria-label="Writhelm exact native review"] [hidden]{display:none!important}'
  root.append(visibility)

  let epoch = 0, current = session(), handle = "", bundle: Json, project = "", cursor = ""
  const fault = (bound: Session, code: string) => {
    void onFault?.(bound, code)?.catch?.(() => {
      status.setAttribute("role", "alert")
      status.textContent += " Не удалось уведомить планировщика — решение всё равно не отправлено."
    })
  }
  const status = document.createElement("p"); status.setAttribute("role", "status")
  fit(status); Object.assign(status.style, { maxWidth: "76ch", margin: "0 auto 10px", fontWeight: "600" })
  const decisionStatus = document.createElement("p")
  decisionStatus.setAttribute("role", "status"); decisionStatus.setAttribute("aria-live", "polite")
  decisionStatus.dataset.decisionStatus = "true"; decisionStatus.hidden = true
  Object.assign(decisionStatus.style, { maxWidth: "76ch", margin: "12px auto", padding: "12px", border: "1px solid #7776", borderRadius: "8px", fontWeight: "600" })
  let submittedChoice = "", connectionTimer: ReturnType<typeof setTimeout> | undefined
  const decisionMessage = (text: string) => { decisionStatus.textContent = text; decisionStatus.hidden = !text }
  const pending = document.createElement("section"), content = document.createElement("section"), choices = document.createElement("fieldset")
  fit(pending); fit(content); fit(choices)
  Object.assign(content.style, { maxWidth: "76ch", marginInline: "auto", marginBottom: "170px" })
  Object.assign(choices.style, { maxWidth: "76ch", margin: "16px auto 0", padding: "10px 16px 10px", border: "1px solid rgba(127,127,127,.5)", borderRadius: "12px",
    position: "sticky", bottom: "0", zIndex: "5", background: "var(--background-base, rgba(30,30,36,0.97))", boxShadow: "0 -10px 24px rgba(0,0,0,.28)" })
  Object.assign(choices.style, { minInlineSize: "0", minWidth: "0", width: "100%", boxSizing: "border-box", maxWidth: "100%" })
  choices.hidden = true
  const comments = new Map<string, HTMLTextAreaElement>()
  let closePointMenu = () => {}, removePointMenu = () => {}, flushDraft: () => Promise<void> = async () => {}, queueChange: () => void = () => {}

  const button = (label: string, action: () => Promise<void> | void, writeAction = false) => {
    const b = document.createElement("button"); b.type = "button"; b.textContent = label
    fit(b); Object.assign(b.style, { display: "block", whiteSpace: "normal", marginBlock: "0.5rem", padding: "10px 16px", border: "1px solid #7776", borderRadius: "8px", font: "inherit", cursor: "pointer" })
    b.onclick = () => {
      const bound = session()
      Promise.resolve().then(action).catch(() => {
        status.setAttribute("role", "alert")
        status.textContent = humanReviewError("UNAVAILABLE")
        if (writeAction) fault(bound, "UNAVAILABLE")
      })
    }
    return b
  }
  function paragraph(label: string, value: string, target: HTMLElement = content, prose = true) {
    const h = document.createElement("h3"); h.textContent = label
    fit(h); Object.assign(h.style, { fontFamily: "inherit", fontSize: "18px", fontWeight: "650", lineHeight: "1.35", margin: "24px 0 10px" })
    const p = document.createElement(prose ? "div" : "pre")
    p.dataset.prose = "true"
    fit(p); Object.assign(p.style, { whiteSpace: "pre-wrap", wordBreak: "normal", overflowWrap: "anywhere", fontFamily: prose ? "inherit" : "monospace", fontSize: prose ? "inherit" : "12px", margin: "0 0 16px" })
    if (prose) {
      for (const text of value.match(/[^.!?\n]+(?:[.!?]+(?:\s+|$)|\n+|$)|[.!?\n]+/gu) ?? [value]) {
        const block = document.createElement("span"); block.textContent = text
        Object.assign(block.style, { display: "block", marginBottom: "10px" }); p.append(block)
      }
      if (p.textContent !== value) p.textContent = value
    } else p.textContent = value
    target.append(h, p)
    return p
  }

  let setEditableButtons: () => void = () => {}
  function reset() {
    if (connectionTimer) { clearTimeout(connectionTimer); connectionTimer = undefined }
    closePointMenu(); removePointMenu(); removePointMenu = () => {}
    void flushDraft(); flushDraft = async () => {}; queueChange = () => {}; setEditableButtons = () => {}
    ++epoch; handle = ""; bundle = undefined; submittedChoice = ""; decisionMessage("")
    comments.clear(); content.replaceChildren(); choices.replaceChildren()
    choices.disabled = false; choices.hidden = true
    choices.style.position = "sticky"; choices.style.boxShadow = "0 -10px 24px rgba(0,0,0,.28)"; choices.style.margin = "16px auto 0"; choices.style.bottom = "0"
    content.style.marginBottom = "170px"; delete choices.dataset.resolvedCloseBar
    pending.hidden = true; pending.replaceChildren(); more.hidden = true; retry.hidden = true
    status.textContent = ""; status.setAttribute("role", "status")
  }

  async function finishDecision(result: Reply, mine: number, ref: ExactLink, bound: Session) {
    if (mine !== epoch || !result.ok || result.pending || !result.resultJSON) return
    let receipt: Json
    try { receipt = serviceResult(result.resultJSON) } catch {
      decisionMessage("Ответ не подтверждает сохранение решения. Проверьте статус отправки перед повтором.")
      return
    }
    // Exact verified canonical receipt of this very request — never close on generic transport OK.
    if (receipt.kind !== "settled" || receipt.identity?.operation !== "resolve_approval" ||
      receipt.identity.projectId !== ref.project || receipt.outcome?.kind !== "success" || receipt.outcome.result !== ref.requestId) {
      decisionMessage("Ответ не подтверждает решение именно по этому запросу. Повторно отправлять его нельзя до проверки исходной команды.")
      return
    }
    const message = submittedChoice === "approve" ? "Контракт утверждён." : submittedChoice === "changes-required" ?
      "Запрос возвращён с замечаниями." : submittedChoice === "reject" ? "Запрос отклонён." : "Решение сохранено."
    try { await onResolved?.(bound, ref, message) } catch { decisionMessage(message + " Решение сохранено — окно можно закрыть вручную.") }
  }

  function outcome(r: Reply, isWrite: boolean) {
    // Planner incidents for genuinely unresolved write commands only; read/display hiccups stay local to UI.
    if (isWrite && (!r.ok || r.pending)) fault(current, r.code)
    retry.hidden = !r.pending
    status.setAttribute("role", r.ok ? "status" : "alert")
    status.textContent = r.pending
      ? "Решение принято к обработке, подтверждение ещё идёт. Проверьте результат перед повтором."
      : !r.ok ? humanReviewError(r.code) : ""
    if (r.pending) decisionMessage("Отправка решения ещё подтверждается. Проверьте результат; повторно нажимать решение не нужно.")
    else if (!r.ok && isWrite) decisionMessage(humanReviewError(r.code) + " Решение не отправлено повторно.")
  }

  const more = button("Следующая страница списка", async () => {
    const bound = current, mine = epoch
    await loadInboxPage(mine, bound)
  }); more.hidden = true

  const retry = button("Проверить отправку решения", async () => {
    const mine = epoch, ref = linked() ?? undefined, bound = current
    const result = await bridge.reconcile({ session: bound }).catch(() => reply("UNAVAILABLE"))
    if (mine !== epoch) return
    outcome(result, true)
    if (ref) await finishDecision(result, mine, ref, bound); else setEditableButtons()
  }); retry.hidden = true

  async function loadInboxPage(mine: number, bound: Session) {
    const r = await bridge.pending({ session: bound, cursor }).catch(() => reply("UNAVAILABLE"))
    if (mine !== epoch) return
    outcome(r, false)
    if (!r.ok || !r.pageJSON) return
    let page: Json
    try { page = serviceResult(r.pageJSON).data } catch {
      status.setAttribute("role", "alert"); status.textContent = "Не удалось прочитать список запросов. Обновите попытку позже."
      return
    }
    if (page.complete !== (page.nextCursor === null)) { status.setAttribute("role", "alert"); status.textContent = "Список запросов загружен не полностью. Обновите его вручную."; return }
    const topics = new Map<string, string>()
    try {
      const extra = r.resultJSON ? JSON.parse(r.resultJSON) : undefined
      if (extra?.kind === "inbox-topics" && Array.isArray(extra.topics))
        for (const t of extra.topics) if (t && typeof t.requestId === "string" && typeof t.question === "string" && t.question.trim()) topics.set(t.requestId, t.question)
    } catch { /* optional human labels; exact selectors come from validated pageJSON */ }

    if (cursor === "" || !pending.querySelector("[data-inbox-list]")) {
      pending.replaceChildren()
      const header = document.createElement("h2")
      header.textContent = "Запросы на утверждение"
      fit(header); Object.assign(header.style, { fontSize: "20px", margin: "8px 0 12px" })
      const refreshButton = button("Обновить список", async () => { await refresh() })
      const list = document.createElement("section"); list.setAttribute("data-inbox-list", "true")
      pending.append(header, refreshButton, list)
    }
    const list = pending.querySelector("[data-inbox-list]")!
    if (!page.items.length && !list.children.length) {
      const empty = document.createElement("p")
      empty.setAttribute("data-inbox-empty", "true")
      empty.textContent = "Сейчас нет запросов, ожидающих вашего решения."
      fit(empty); Object.assign(empty.style, { fontSize: "16px", margin: "14px 0", opacity: "0.88" })
      list.appendChild(empty)
    }
    const items = page.items as Json[]
    items.forEach((item, index) => {
      const rawTopic = topics.get(item.id)
      const label = rawTopic ? cutTopic(rawTopic) : (items.length > 1 || cursor !== "" ? `Запрос на утверждение № ${index + 1}` : "Запрос на утверждение")
      const itemRef: ExactLink = { project, requestId: item.id, requestDigest: item.requestDigest, packetDigest: item.packetDigest }
      const itemButton = button(label, async () => { await open(itemRef) })
      Object.assign(itemButton.style, { width: "100%", textAlign: "left", padding: "12px 14px", boxSizing: "border-box", maxWidth: "100%" })
      list.appendChild(itemButton)
    })
    cursor = page.nextCursor ?? ""; more.hidden = !cursor
  }

  async function refresh(attempt = 0) {
    reset(); const mine = epoch, bound = current
    const r = await bridge.status({ session: bound }).catch(() => reply("UNAVAILABLE")); if (mine !== epoch) return; outcome(r, false)
    if (!r.ok && r.code === "UNAVAILABLE" && !r.pending && attempt < 4) {
      status.textContent = "Подключаюсь к сервису…"
      connectionTimer = setTimeout(() => { if (mine === epoch) void refresh(attempt + 1) }, 500)
      return
    }
    if (!r.ok || !r.pageJSON) return
    let projects: Json
    try { projects = serviceResult(r.pageJSON).data } catch {
      status.setAttribute("role", "alert"); status.textContent = "Не удалось прочитать сведения о проекте. Обновите попытку позже."
      return
    }
    if (projects.complete !== true || projects.items.length !== 1) { status.setAttribute("role", "alert"); status.textContent = "Не удалось определить проект для утверждения. Обновите список позже."; return }
    project = projects.items[0].projectId // internal binding only — never rendered
    const link = linked()
    if (link) {
      if (link.project !== project) { status.setAttribute("role", "alert"); status.textContent = "Эта ссылка относится к другому проекту. Откройте её в исходном чате."; return }
      await open(link); return
    }
    cursor = ""; pending.hidden = false; pending.replaceChildren()
    await loadInboxPage(mine, bound)
  }

  async function open(ref: ExactLink, displayRetries = 0) {
    reset() // Controller.open invalidates the old handle atomically; no delayed dismiss race.
    const mine = epoch, bound = current
    const r = await bridge.open({ session: bound, requestId: ref.requestId, requestDigest: ref.requestDigest, packetDigest: ref.packetDigest }).catch(() => reply("UNAVAILABLE"))
    if (mine !== epoch) return
    outcome(r, false); if (!r.ok) return
    const activeHandle = r.handle
    const discardHandle = async () => {
      handle = ""
      await bridge.dismiss({ session: bound, handle: activeHandle }).catch(() => undefined)
    }
    let b: Json
    try { b = completeBundle(r.bundleJSON, ref.requestId, ref.requestDigest, ref.packetDigest, ref.project) } catch {
      await discardHandle()
      status.setAttribute("role", "alert"); status.textContent = humanReviewError("INTEGRITY")
      return
    }

    if (!b.actionable && !b.resolution) {
      await discardHandle()
      choices.hidden = true; status.setAttribute("role", "alert")
      status.textContent = "Этот запрос пока нельзя утвердить — он подготовлен не полностью."
      paragraph("Запрос не готов к решению",
        "Это ошибка подготовки запроса, а не вопрос к вам. Решение не отправлено. Планировщик получит информацию, что запрос нужно исправить перед утверждением.", content, true)
      content.appendChild(button("Обновить", async () => { await open(ref) }))
      return
    }

    const p = b.request.payload.packet, isResolved = !!b.resolution
    const requestedLanguage = language?.()
    let presentation: Json, sourceLanguageLabel: string | undefined
    try {
      if (!requestedLanguage) throw new ReviewDisplayPending()
      const sourceLanguage = displaySourceLanguage(r.pageJSON, { projectId: ref.project, sessionID: bound.id,
        requestId: ref.requestId, requestDigest: ref.requestDigest, packetDigest: ref.packetDigest })
      const display = selectReviewDisplay(p, requestedLanguage, sourceLanguage)
      presentation = display.kind === "presentation" ? display.presentation : undefined
      sourceLanguageLabel = display.kind === "source" ? display.sourceLanguage : undefined
    } catch (error) {
      choices.hidden = true
      if (error instanceof ReviewDisplayPending) {
        // Transient presentation preparation: never publish raw source or ack shown, but keep the
        // handle alive so the owner can retry (bounded auto-retry + explicit Refresh button).
        handle = activeHandle
        status.textContent = "Текст на вашем языке ещё готовится. Решение не отправлено."
        paragraph("Документ готовится к показу",
          "Мы не показываем непереведённую версию вместо нужной. Как только текст будет готов, он появится здесь автоматически, либо нажмите «Обновить».", content, true)
        content.appendChild(button("Обновить", async () => { await open(ref) }))
        if (displayRetries < 3) connectionTimer = setTimeout(() => { if (mine === epoch) void open(ref, displayRetries + 1) }, 2000)
        return
      }
      await discardHandle()
      status.setAttribute("role", "alert")
      status.textContent = "Не удалось подготовить документ на языке интерфейса. Решение не отправлено — попробуйте открыть запрос ещё раз."
      content.appendChild(button("Обновить", async () => { await open(ref) }))
      return
    }
    void sourceLanguageLabel

    // Everything below renders exact verified human content. handle tracked for cleanup/dismiss.
    handle = activeHandle; bundle = b; choices.hidden = false; choices.disabled = false

    const scopeNote = document.createElement("p"), commentCount = document.createElement("p")
    commentCount.dataset.commentCount = "true"
    const legend = document.createElement("legend"); legend.textContent = "Твоё решение"
    fit(legend); fit(scopeNote); fit(commentCount)
    const reason = document.createElement("textarea")
    fit(reason); reason.setAttribute("aria-label", "Причина отклонения"); reason.placeholder = "Почему отклоняется этот пакет?"; reason.maxLength = 4096
    reason.value = ""
    Object.assign(reason.style, { display: "block", width: "100%", minHeight: "80px", font: "inherit", padding: "10px", resize: "vertical" })
    reason.hidden = true
    const actions = document.createElement("div")
    Object.assign(actions.style, { display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center", margin: "4px 0 2px" })
    const approve = button("Утвердить", () => send("approve"), true),
      reject = button("Отклонить", () => send("reject"), true),
      changes = button("Вернуть с замечаниями", () => send("changes-required"), true)
    for (const b of [approve, reject, changes]) Object.assign(b.style, { display: "inline-block", margin: "2px 0", padding: "8px 14px" })
    approve.style.fontWeight = "650"; approve.style.borderColor = "rgba(110,168,254,.65)"; approve.style.background = "rgba(110,168,254,.2)"
    actions.append(approve, reject, changes)

    // Close control is always present in the DOM while a packet is open.
    const dismiss = button("Закрыть без решения", async () => {
      const h = handle, s = current
      reset()
      const mine = epoch
      if (h) await bridge.dismiss({ session: s, handle: h }).catch(() => undefined)
      if (mine !== epoch || current !== s) return
      cursor = ""; pending.hidden = false; pending.replaceChildren()
      await loadInboxPage(mine, s)
    })
    dismiss.dataset.action = "dismiss"
    Object.assign(dismiss.style, { display: "inline-block", margin: "2px 0 0", padding: "5px 10px", fontSize: "13px", opacity: "0.88" })

    choices.append(legend, scopeNote, commentCount, reason, actions, dismiss)
    fit(legend); Object.assign(legend.style, { padding: "0 6px", fontWeight: "650", fontSize: "15px" })
    if (isResolved) {
      legend.hidden = scopeNote.hidden = commentCount.hidden = reason.hidden = actions.hidden = true
      dismiss.textContent = "Закрыть"
      choices.hidden = false
    } else {
      legend.hidden = scopeNote.hidden = commentCount.hidden = false
      dismiss.textContent = "Закрыть без решения"
      scopeNote.style.cssText = "display:inline-block;margin:2px 10px 4px 0;font-size:13px;opacity:.88;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere"
      commentCount.style.cssText = "display:inline-block;margin:2px 0 4px;font-size:13px;font-weight:600;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere"
      scopeNote.textContent = `Решение по всему пакету целиком (пунктов: ${p.items.length})`
      commentCount.textContent = "Замечаний к пунктам: 0"
    }

    const sourceActionable = !!b.actionable && !r.pending && !isResolved
    const canFeedback = feedbackAllowed(b) && !r.pending && !isResolved
    let submitting = false, draftReady = !drafts || isResolved

    function updateActions() {
      const annotated = [...comments.values()].some(a => !!a.value.trim())
      approve.hidden = reject.hidden = annotated; changes.hidden = !annotated
      if (annotated) reason.hidden = true
    }
    const setEditable = () => {
      if (mine !== epoch || isResolved) return
      const nonBlank = [...comments.values()].filter(a => !!a.value.trim()).length
      const draftPending = !!drafts && !draftReady
      // Per-button disabled state only: fieldset stays enabled so approve is never suppressed by canFeedback/draft errors.
      choices.disabled = submitting
      approve.disabled = !sourceActionable || submitting || r.pending
      reject.disabled = !canFeedback || submitting || r.pending
      changes.disabled = !canFeedback || submitting || r.pending
      reason.disabled = !canFeedback || submitting || r.pending
      for (const area of comments.values()) area.disabled = !canFeedback || submitting || r.pending || draftPending
      commentCount.textContent = `Замечаний к пунктам: ${nonBlank}`
      updateActions()
    }

    const send = async (choice: "approve" | "reject" | "changes-required") => {
      if (!handle || !(choice === "approve" ? sourceActionable : canFeedback) || r.pending || submitting || isResolved) return
      const anchored = [...comments].filter(([, a]) => a.value.trim()).map(([itemId, a]) => ({ itemId, text: a.value }))
      if (choice !== "changes-required" && anchored.length) return
      if (choice === "changes-required" && !anchored.length) { decisionMessage("Добавьте замечание к нужному пункту, чтобы вернуть пакет на доработку."); return }
      if (choice === "reject" && !reason.value.trim()) {
        reason.hidden = false; reason.focus()
        decisionMessage("Напишите причину отклонения ниже и нажмите «Отклонить» ещё раз.")
        reason.scrollIntoView?.({ block: "nearest" })
        return
      }
      const preparedEpoch = epoch; submitting = true; submittedChoice = choice
      decisionMessage("Сохраняю и отправляю решение…"); setEditable()
      try { await flushDraft() } catch { /* bridge.answer retains exact command durably before network */ }
      if (preparedEpoch !== epoch) return
      const result = await bridge.answer({ session: current, handle, choice, comments: anchored, ...(choice === "reject" ? { reason: reason.value } : {}) }).catch(() => reply("UNAVAILABLE"))
      if (preparedEpoch === epoch) {
        submitting = false; outcome(result, true)
        setEditable()
        await finishDecision(result, preparedEpoch, ref, bound)
      }
    }
    setEditableButtons = setEditable

    // Re-approval context (human text only).
    if (b.followup) {
      const answer = b.followup.resolution.payload.answer
      if (answer.kind === "reject-with-reason") paragraph("Причина предыдущего отклонения", answer.reason, content, true)
      paragraph("Повторное согласование", "Открыты изменённые и новые пункты. Неизменённые пункты, всё ещё требующие решения, доступны ниже и входят в это согласование.", content, true)
    }

    if (isResolved) {
      const answer = b.resolution.payload.answer
      const banner = document.createElement("div")
      banner.setAttribute("data-resolution-banner", "true")
      Object.assign(banner.style, { padding: "12px 14px", border: "1px solid #7776", borderRadius: "10px", margin: "4px 0 16px", fontWeight: "600" })
      banner.textContent = answer.kind === "approve"
        ? "Статус: контракт утверждён. Показан сохранённый результат — повторное решение не требуется."
        : answer.kind === "changes-required"
          ? "Статус: запрос возвращён с замечаниями. Показаны сохранённые замечания."
          : "Статус: запрос отклонён. Показан сохранённый результат."
      content.appendChild(banner)
      choices.style.position = "relative"; choices.style.boxShadow = "none"; choices.style.margin = "0 0 12px"
      choices.style.border = "none"; choices.style.background = "transparent"; choices.style.padding = "0"
      content.style.marginBottom = "16px"; choices.style.bottom = "auto"
      content.insertBefore(choices, banner.nextSibling)
      if (answer.kind === "reject-with-reason" && answer.reason) paragraph("Причина отклонения", answer.reason, content, true)
    }

    // Question and scope are immediately visible at the top (never hidden behind a fold).
    paragraph("Вопрос", p.question, content, true)
    if (p.scope) paragraph("Область решения", p.scope, content, true)

    const context = document.createElement("details")
    const contextTitle = document.createElement("summary")
    contextTitle.textContent = "Причины, последствия и альтернативы"
    fit(contextTitle); Object.assign(contextTitle.style, { cursor: "pointer", fontWeight: "600", margin: "10px 0", padding: "6px 0" })
    context.append(contextTitle)
    if (p.rationale) paragraph("Причины предложения", p.rationale, context, true)
    paragraph("Последствия для продукта", p.consequences.join("\n") || "Дополнительные последствия не заявлены.", context, true)
    paragraph("Содержательные альтернативы", p.alternatives.join("\n") || "Содержательные альтернативы не заявлены.", context, true)
    if (p.uncertainties.length) paragraph("Что ещё не определено", p.uncertainties.join("\n"), context, true)
    content.appendChild(context)

    const unchanged = document.createElement("details")
    const unchangedTitle = document.createElement("summary"); unchangedTitle.textContent = "Неизменённые пункты, входящие в решение"
    fit(unchangedTitle); unchanged.append(unchangedTitle)
    unchanged.hidden = !p.followup?.items.some((c: Json) => c.disposition === "unchanged")
    if (b.followup) content.append(unchanged)

    // Single clean document plane: toolbar with filter and language switch (translation vs original).
    const toolbar = document.createElement("div")
    fit(toolbar); Object.assign(toolbar.style, { margin: "18px 0 10px", display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" })
    const listTitle = document.createElement("strong")
    listTitle.textContent = "Пункты контракта"
    fit(listTitle); Object.assign(listTitle.style, { maxWidth: "100%", fontSize: "16px", marginRight: "8px" })
    toolbar.appendChild(listTitle)

    const filterAll = button("Все пункты", () => { onlyMarked = false; applyFilter() })
    const filterMarked = button("С замечаниями", () => { onlyMarked = true; applyFilter() })
    for (const fb of [filterAll, filterMarked]) { fb.style.display = "inline-block"; fb.style.margin = "0 6px 0 0"; fb.style.padding = "6px 10px" }
    filterMarked.hidden = isResolved
    filterAll.hidden = isResolved
    let onlyMarked = false

    const showLanguageToggle = !!presentation
    let showOriginal = false
    const langOriginal = button("Оригинал", () => { showOriginal = true; applyLanguage() })
    const langTranslated = button("Перевод", () => { showOriginal = false; applyLanguage() })
    for (const lb of [langOriginal, langTranslated]) { lb.style.display = "inline-block"; lb.style.margin = "0"; lb.style.padding = "6px 10px" }
    toolbar.append(filterAll, filterMarked)
    if (showLanguageToggle) toolbar.append(langTranslated, langOriginal)
    content.appendChild(toolbar)

    const itemsSection = document.createElement("section")
    fit(itemsSection)
    content.appendChild(itemsSection)

    const pointMenu = document.createElement("div")
    pointMenu.setAttribute("role", "menu"); pointMenu.setAttribute("aria-label", "Действие с пунктом")
    pointMenu.setAttribute("popover", "manual")
    Object.assign(pointMenu.style, { position: "fixed", zIndex: "10000", padding: "4px", border: "1px solid #777",
      inset: "auto", margin: "0", width: "max-content", minWidth: "120px", whiteSpace: "nowrap", overflowWrap: "normal",
      borderRadius: "6px", background: "var(--background-base, Canvas)", color: "var(--text-base, CanvasText)", boxShadow: "0 4px 16px #0004" })
    pointMenu.hidden = true
    let menuArea: HTMLTextAreaElement | undefined
    const object = button("возразить", () => {
      if (!menuArea || menuArea.disabled) return
      const area = menuArea
      closePointMenu(); area.hidden = false; area.focus()
    })
    object.setAttribute("role", "menuitem"); object.style.margin = "0"
    pointMenu.append(object); content.append(pointMenu)
    closePointMenu = () => {
      if (typeof pointMenu.hidePopover === "function" && pointMenu.isConnected) pointMenu.hidePopover()
      pointMenu.hidden = true; menuArea = undefined
    }
    const dismissMenu = (event: Event) => { if (!pointMenu.contains(event.target as Node)) closePointMenu() }
    const escapeMenu = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pointMenu.hidden) {
        event.preventDefault(); const area = menuArea; closePointMenu(); area?.closest<HTMLElement>("[data-item-id]")?.focus()
      }
    }
    document.addEventListener("pointerdown", dismissMenu)
    root.addEventListener("keydown", escapeMenu)
    removePointMenu = () => { document.removeEventListener("pointerdown", dismissMenu); root.removeEventListener("keydown", escapeMenu) }

    type CardBinding = { point: HTMLElement; heading: HTMLElement; body: HTMLElement; area: HTMLTextAreaElement; bodyTexts: { source: string[]; translated?: string }; sourceHeading: string; translatedHeading?: string }
    const cards: CardBinding[] = []

    const applyLanguage = () => {
      for (const c of cards) {
        c.heading.textContent = (!showOriginal && c.translatedHeading) ? c.translatedHeading : c.sourceHeading
        const text = (!showOriginal && c.bodyTexts.translated !== undefined) ? c.bodyTexts.translated : c.bodyTexts.source.join("\n\n")
        c.body.textContent = text
        c.area.setAttribute("aria-label", "Замечание к пункту: " + c.heading.textContent)
      }
      langOriginal.hidden = showOriginal; langTranslated.hidden = !showOriginal
    }

    const applyFilter = () => {
      for (const c of cards) {
        const area = comments.get(c.point.getAttribute("data-item-id")!)!
        c.point.hidden = onlyMarked && !area.value.trim()
      }
    }

    for (const item of p.items) {
      const change = p.followup?.items.find((c: Json) => c.itemId === item.id)
      const previousItem = b.followup?.request.payload.packet.items.find((i: Json) => i.id === change?.previousItemId)
      const point = document.createElement("section"); point.setAttribute("data-item-id", item.id)
      fit(point); point.tabIndex = 0
      Object.assign(point.style, { border: "1px solid var(--border-base, rgba(127,127,127,.32))", borderRadius: "10px", padding: "12px 14px", marginBottom: "12px", background: "var(--background-surface, rgba(127,127,127,.05))", userSelect: "text" })

      const exactMaterial = b.materials.find((m: Json) => referenceKey(m.reference) === referenceKey(item.target))
      if (!exactMaterial) throw new Error("Exact point material unavailable")
      const rawFirstLine = exactMaterial.fragments[0]?.text.split(/\r?\n/u, 1)[0] ?? ""
      const strippedFirst = rawFirstLine.replace(/^﻿/, "").trim()
      const tagPrefix = new RegExp(`^${(item.target.clauseId ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[—–-]\\s*`, "u")
      const hasTagLine = exactMaterial.fragments.length > 0 && (
        /^\s*evreg-\d+\s*[—–-]\s*/i.test(strippedFirst) || (!!item.target.clauseId && tagPrefix.test(strippedFirst)))

      const itemNumber = p.items.indexOf(item) + 1
      const sourceHeading = (() => {
        const fromLine = hasTagLine ? cleanItemHeading(strippedFirst.replace(tagPrefix, "")) : cleanItemHeading(strippedFirst)
        if (fromLine && fromLine.length <= 120) return fromLine
        return `Пункт ${itemNumber}`
      })()
      const sourceBodies: string[] = exactMaterial.fragments.map((fragment: Json, index: number) => {
        if (index === 0 && hasTagLine) {
          const nl = fragment.text.search(/\r?\n/)
          return nl < 0 ? "" : fragment.text.slice(nl).replace(/^\r?\n/, "")
        }
        return fragment.text
      })
      const translated = presentation?.items.find((entry: Json) => entry.itemId === item.id)
      const sourceHeadingClean = cleanItemHeading(sourceHeading) || `Пункт ${p.items.indexOf(item) + 1}`
      const translatedHeading = translated ? cleanItemHeading(translated.title) : undefined

      const heading = document.createElement("h3")
      heading.textContent = translatedHeading ?? sourceHeadingClean
      fit(heading); Object.assign(heading.style, { margin: "0 0 8px", fontSize: "17px", lineHeight: "1.35" })
      point.append(heading)

      if (change) paragraph("Ответ автора · " + ({ revised: "изменён", added: "добавлен", unchanged: "без изменений" } as Record<string, string>)[change.disposition],
        change.explanation, point, true)
      const oldComment = b.followup?.resolution.payload.answer.comments?.find((c: Json) => c.itemId === change?.previousItemId)
      if (oldComment) paragraph("Замечание к предыдущей версии", oldComment.text, point, true)

      // Resolution comments on an already decided bundle (read-only view).
      if (isResolved && b.resolution.payload.answer.kind === "changes-required") {
        const rc = b.resolution.payload.answer.comments?.find((c: Json) => c.itemId === item.id)
        if (rc?.text) paragraph("Замечание при возврате", rc.text, point, true)
      }

      const bodyHost = document.createElement("div"); fit(bodyHost)
      bodyHost.textContent = translated ? translated.text : sourceBodies.join("\n\n")
      Object.assign(bodyHost.style, { whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text", marginBottom: "10px" })
      bodyHost.dataset.canonicalText = "true"
      point.append(bodyHost)

      const oldRef = previousItem?.target ?? item.before
      if (oldRef && change?.disposition !== "unchanged") {
        const previous = document.createElement("details"), title = document.createElement("summary")
        title.textContent = "Предыдущая формулировка пункта"; fit(title); previous.append(title)
        const material = [...b.materials, ...(b.followup?.materials ?? [])].find((m: Json) => referenceKey(m.reference) === referenceKey(oldRef))
        if (!material) throw new Error("Exact previous material unavailable")
        for (const fragment of material.fragments) paragraph("Было", fragment.text, previous, true)
        point.append(previous)
      }

      const area = document.createElement("textarea")
      const labelForArea = () => "Замечание к пункту: " + (heading.textContent || sourceHeadingClean)
      area.setAttribute("aria-label", labelForArea()); area.placeholder = "Ваше замечание к этому пункту"
      area.hidden = true; area.maxLength = 4096; area.value = ""; comments.set(item.id, area); point.append(area)
      fit(area); Object.assign(area.style, { display: "block", width: "100%", resize: "vertical", font: "inherit", padding: "10px", minHeight: "72px" })
      area.oninput = () => { setEditable(); applyFilter(); queueChange() }

      if (!isResolved) {
        const noteButton = button("Замечание", () => { area.hidden = false; area.focus() })
        noteButton.style.display = "inline-block"; noteButton.style.marginTop = "4px"; noteButton.style.padding = "6px 12px"
        point.appendChild(noteButton)
      }

      const showMenu = (x: number, y: number) => {
        if (isResolved || area.disabled) { status.textContent = "Замечания сейчас недоступны для этого запроса."; return }
        closePointMenu(); menuArea = area; pointMenu.hidden = false
        if (typeof pointMenu.showPopover === "function") pointMenu.showPopover()
        const bounds = pointMenu.getBoundingClientRect()
        pointMenu.style.left = Math.max(0, Math.min(x, (window.innerWidth || 1024) - bounds.width)) + "px"
        pointMenu.style.top = Math.max(0, Math.min(y, (window.innerHeight || 768) - bounds.height)) + "px"
        object.focus()
      }
      point.oncontextmenu = event => {
        if (isResolved || event.target === area) return
        // Never hijack native copy menu when the owner has selected text to copy.
        try {
          const sel = typeof window !== "undefined" && typeof window.getSelection === "function" ? window.getSelection() : null
          if (sel && !sel.isCollapsed && sel.toString().length > 0) return
        } catch { /* selection API unavailable in synthetic DOM: fall through to objection menu */ }
        event.preventDefault(); event.stopPropagation(); showMenu(event.clientX, event.clientY)
      }
      point.onkeydown = event => {
        if (isResolved || event.target !== point) return
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault(); const bounds = heading.getBoundingClientRect(); showMenu(bounds.left, bounds.bottom)
        }
      }

      cards.push({
        point, heading, body: bodyHost, area,
        bodyTexts: { source: sourceBodies, translated: translated?.text },
        sourceHeading: sourceHeadingClean, translatedHeading,
      })
      ;(change?.disposition === "unchanged" ? unchanged : itemsSection).append(point)
    }

    if (showLanguageToggle) applyLanguage()

    if (b.followup) {
      const outside = document.createElement("details"), title = document.createElement("summary")
      title.textContent = "Сохранённые и исключённые пункты предыдущего запроса"; fit(title)
      outside.append(title)
      outside.hidden = !p.followup.items.some((c: Json) => !c.itemId)
      for (const change of p.followup.items.filter((c: Json) => !c.itemId)) {
        paragraph(change.disposition === "retained" ? "Сохранён ранее утверждённый пункт предыдущей редакции" : "Исключён из предложения пункт предыдущей редакции",
          change.explanation, outside, true)
        const comment = b.followup.resolution.payload.answer.comments?.find((c: Json) => c.itemId === change.previousItemId)
        if (comment) paragraph("Предыдущее замечание", comment.text, outside, true)
      }
      content.append(outside)
    }

    if (drafts && !isResolved) {
      const note = document.createElement("p"); note.setAttribute("role", "status"); note.textContent = "Загружаю сохранённый черновик…"
      fit(note); Object.assign(note.style, { fontSize: "13px", opacity: "0.85", margin: "14px auto", maxWidth: "76ch" })
      const retrySave = button("Повторить сохранение черновика", async () => { await flushDraft() }); retrySave.hidden = true
      content.append(note, retrySave)
      const selector = { session: bound, requestId: ref.requestId, requestDigest: ref.requestDigest, packetDigest: ref.packetDigest }
      const areas = new Map(comments)
      draftReady = false
      let digest = "", timer: ReturnType<typeof setTimeout> | undefined, queue = Promise.resolve(), last = "", draftFailed = false
      const snapshot = () => ({ comments: [...areas].filter(([, area]) => area.value !== "").map(([itemId, area]) => ({ itemId, text: area.value })), reason: reason.value })
      const persist = () => {
        const value = snapshot(), serialized = JSON.stringify(value)
        queue = queue.then(async () => {
          if (serialized === last && !draftFailed) return
          try {
            const saved = await drafts.save({ ...selector, expectedDigest: digest, ...value })
            if (!saved.ok) throw Error(saved.code)
            const result = JSON.parse(saved.pageJSON)
            if (typeof result.digest !== "string" || !/^[a-f0-9]{64}$/.test(result.digest)) throw Error("INTEGRITY")
            digest = result.digest; last = serialized; draftFailed = false
            if (mine === epoch) { note.textContent = "Черновик сохранён. Решение ещё не отправлено."; retrySave.hidden = true; setEditable() }
          } catch {
            draftFailed = true
            if (mine === epoch) { note.textContent = "Автосохранение черновика временно недоступно. Ваш текст остаётся в полях и будет отправлен вместе с решением."; retrySave.hidden = false; setEditable() }
          }
        })
        return queue
      }
      flushDraft = () => {
        if (timer) { clearTimeout(timer); timer = undefined }
        if (!draftReady) return queue
        return persist()
      }
      queueChange = () => {
        if (!draftReady || !canFeedback) return
        note.textContent = "Сохраняю черновик…"
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => { timer = undefined; void persist() }, 300)
      }
      reason.oninput = queueChange

      try {
        const loaded = await drafts.load(selector)
        if (mine !== epoch) return
        if (!loaded.ok) throw Error(loaded.code)
        const value = JSON.parse(loaded.pageJSON)
        if (typeof value.digest !== "string" || !/^([a-f0-9]{64})?$/.test(value.digest) || typeof value.reason !== "string" ||
          !Array.isArray(value.comments) || value.comments.length > MAX_REVIEW_COMMENTS || new Set(value.comments.map((c: any) => c.itemId)).size !== value.comments.length ||
          value.comments.some((c: any) => !areas.has(c.itemId) || typeof c.text !== "string")) throw Error("INTEGRITY")
        digest = value.digest; reason.value = value.reason
        for (const comment of value.comments) { const area = areas.get(comment.itemId)!; area.value = comment.text; area.hidden = comment.text === "" }
        last = JSON.stringify(snapshot()); draftReady = true; updateActions()
        if (reason.value.trim() && ![...areas.values()].some(a => a.value.trim())) reason.hidden = false
        note.textContent = digest ? "Восстановлен сохранённый черновик. Решение ещё не отправлено." : "Черновик сохраняется только для этого запроса и его версии."
        setEditable()
      } catch {
        // A failed draft read never blocks an owner decision: comments typed now live in textareas
        // and are sent directly by bridge.answer with its own durable command retention.
        draftFailed = true; draftReady = true
        note.textContent = "Не удалось загрузить ранее сохранённый черновик. Вы можете заполнить решение сейчас — оно будет отправлено напрямую."
        retrySave.hidden = true; setEditable()
      }
      setEditable()
    } else {
      setEditable()
    }

    if (!isResolved) {
      try { await onLoaded?.(bound, ref) } catch {
        fault(bound, "DISPLAY_ACK_FAILED")
        // Notification loss cannot rewrite the canonical view or turn a complete panel into assent.
        if (mine === epoch) { status.setAttribute("role", "alert"); status.textContent = "Ошибка подтверждения показа запроса. Документ загружен, но показ не подтверждён. Решение не отправлено." }
      }
    }
  }

  root.append(status, decisionStatus, pending, content, choices, more, retry)

  let mounted = false, previousLink = "", previousLanguage = ""
  createEffect(() => {
    const next = session(), link = JSON.stringify(linked()), nextLanguage = language?.() ?? ""
    if (mounted && next.key === current.key && next.directory === current.directory && next.projectRoot === current.projectRoot && link === previousLink && nextLanguage === previousLanguage) return
    const previous = current, h = handle; reset(); current = next; mounted = true; previousLink = link; previousLanguage = nextLanguage
    if (h) void bridge.dismiss({ session: previous, handle: h })
    void refresh().catch(() => { status.setAttribute("role", "alert"); status.textContent = "Не удалось открыть список утверждения. Попробуйте обновить." })
  })
  onCleanup(() => { const h = handle, s = current; reset(); if (h) void bridge.dismiss({ session: s, handle: h }) })
  return root
}
