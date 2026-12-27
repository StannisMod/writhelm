// SPDX-License-Identifier: AGPL-3.0-only
import type { IpcClient } from "@opencode/plugin/gui"
import { Review, type PlannerServiceIpc, type Session } from "./contracts.js"

type Toast = (options: { title: string; description?: string; variant?: "default" | "success" | "error" }) => void

/** E-g-6 lifecycle section: human-readable service state and explicit owner actions.
 * Only the closed action enum crosses to main; no raw codes, hex digests or enum internals in UI. */
export function servicePanel(session: () => Session, bridge: IpcClient<typeof PlannerServiceIpc.spec>,
  toast: Toast): HTMLElement {
  const root = document.createElement("section")
  root.setAttribute("aria-label", "Writhelm service lifecycle")
  Object.assign(root.style, { display: "block", width: "100%", height: "100%", minHeight: "0", padding: "24px",
    overflowY: "auto", overflowX: "auto", whiteSpace: "normal", boxSizing: "border-box",
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", fontSize: "15px",
    lineHeight: "1.65", color: "inherit", userSelect: "text" })
  root.tabIndex = 0
  const status = document.createElement("p")
  status.setAttribute("role", "status")
  status.textContent = "Читается состояние сервиса Writhelm…"
  root.append(status)
  const table = document.createElement("table")
  Object.assign(table.style, { borderCollapse: "collapse", width: "100%", maxWidth: "76ch", marginInline: "auto" })
  const thead = document.createElement("thead")
  thead.innerHTML = "<tr><th scope=\"col\">Сервис</th><th scope=\"col\">Состояние</th><th scope=\"col\">Доступность</th><th scope=\"col\">Примечание</th></tr>"
  thead.querySelectorAll("th").forEach(th => { (th as HTMLElement).style.textAlign = "left"; (th as HTMLElement).style.padding = "8px"; (th as HTMLElement).style.border = "1px solid #7776" })
  table.append(thead)
  const tbody = document.createElement("tbody")
  table.append(tbody)
  root.append(table)
  const actions = document.createElement("div")
  Object.assign(actions.style, { display: "flex", flexWrap: "wrap", gap: "12px", maxWidth: "76ch", margin: "24px auto" })
  const button = (label: string, run: () => void) => {
    const element = document.createElement("button")
    element.type = "button"; element.textContent = label
    Object.assign(element.style, { padding: "8px 16px", borderRadius: "8px", border: "1px solid #7776", cursor: "pointer", maxWidth: "100%" })
    element.addEventListener("click", () => run())
    actions.append(element)
    return element
  }
  let cliManaged = true
  const busy = () => { status.textContent = "Выполняется…" }
  const applyActionVisibility = () => {
    retryButton.hidden = recoverButton.hidden = stopButton.hidden = !cliManaged
  }
  const refresh = async () => {
    busy()
    try {
      const bound = session()
      const result = await bridge.status({ directory: bound.projectRoot ?? bound.directory })
      if (!result.ok || !result.pageJSON) { status.textContent = "Состояние сервиса Writhelm временно недоступно. Повторите обновление."; tbody.textContent = ""; cliManaged = false; applyActionVisibility(); return }
      const view = JSON.parse(result.pageJSON) as { kind?: string; instances?: Array<{ id?: string; kind?: string; phase?: string; stage?: string; attempt?: number; problem?: string | null; health?: string; healthCause?: string | null; cliConfigured?: boolean }> }
      if (view?.kind !== "planner-service-status" || !Array.isArray(view.instances) || view.instances.length < 1) {
        status.textContent = "Состояние сервиса Writhelm временно недоступно."; cliManaged = false; applyActionVisibility(); return
      }
      status.textContent = "Сервис Writhelm этой установки:"
      cliManaged = view.instances.some(instance => instance.cliConfigured !== false)
      applyActionVisibility()
      tbody.textContent = ""
      for (const instance of view.instances) {
        const row = document.createElement("tr")
        const cell = (text: string) => { const td = document.createElement("td"); td.textContent = text; Object.assign(td.style, { border: "1px solid #7776", padding: "8px" }); row.append(td) }
        cell(instance.kind === "primary" || instance.id === "primary" ? "Основной сервис" : "Сервис установки")
        cell(instance.phase === "unknown"
          ? (instance.cliConfigured === false ? "запускается отдельно от службы (управление не настроено)" : "состояние запуска неизвестно")
          : (instance.phase ?? "неизвестно") + (typeof instance.attempt === "number" && instance.attempt > 0 ? " (попытка " + instance.attempt + ")" : ""))
        cell(instance.health === "healthy" ? "здоров" : instance.health === "unhealthy" ? "не отвечает" : "неизвестно")
        cell(instance.problem ? instance.problem : "—")
        tbody.append(row)
      }
    } catch {
      status.textContent = "Состояние сервиса Writhelm временно недоступно."
    }
  }
  const act = async (action: "stop" | "retry" | "recover") => {
    if (!cliManaged) return // no CLI supervisor configured: management controls are unavailable by construction
    busy()
    try {
      const result = await bridge.action({ action })
      if (!result.ok || !result.pageJSON) {
        toast({ variant: "error", title: "Действие с сервисом Writhelm не выполнено",
          description: "Не удалось передать действие. Состояние сервиса не изменилось — попробуйте позже." })
      } else {
        const view = JSON.parse(result.pageJSON) as { kind?: string; applied?: boolean }
        if (view?.kind === "planner-service-action" && view.applied === true)
          toast({ variant: "success", title: "Действие с сервисом Writhelm выполнено",
            description: "Запрос принят сервисом Writhelm." })
        else
          toast({ variant: "error", title: "Действие с сервисом Writhelm не выполнено",
            description: "Сервис отклонил действие; его состояние не изменилось." })
      }
    } catch {
      toast({ variant: "error", title: "Действие с сервисом Writhelm не выполнено",
        description: "Не удалось доставить действие. Состояние сервиса не изменилось." })
    }
    await refresh()
  }
  const refreshButton = button("Обновить состояние", () => { void refresh() })
  const retryButton = button("Повторить запуск", () => { void act("retry") })
  const recoverButton = button("Восстановить после сбоя", () => { void act("recover") })
  const stopButton = button("Остановить сервис", () => { void act("stop") })
  root.append(actions)
  void refresh()
  void refreshButton
  return root
}

/** Operator-only manual profile connection surface (moved out of the contract approval panel).
 * Uses the unchanged closed Review IPC contract; renders only human Russian messages. */
export function connectionSettingsPanel(session: () => Session, bridge: IpcClient<typeof Review.spec>, toast: Toast): HTMLElement {
  const root = document.createElement("section")
  root.setAttribute("aria-label", "Writhelm connection settings")
  root.style.cssText = "padding:20px;height:100%;overflow:auto;box-sizing:border-box;font-family:system-ui,sans-serif;font-size:14px;line-height:1.6;color:inherit"
  const h = document.createElement("h2"); h.textContent = "Подключение и локальное хранилище"; h.style.marginTop = "0"
  const intro = document.createElement("p")
  intro.textContent = "Служебные действия для ручного подключения профиля доступа или создания нового локального хранилища. При обычной зарегистрированной работе планировщика они не нужны."
  const status = document.createElement("p"); status.setAttribute("role", "status"); status.style.fontWeight = "600"
  root.append(h, intro, status)

  const note = (text: string) => { status.textContent = text }

  const connect = document.createElement("button"); connect.type = "button"; connect.textContent = "Выбрать файл профиля доступа (profile.json)"
  connect.onclick = async () => {
    connect.disabled = true
    try {
      const r = await bridge.connect({ session: session() })
      note(r.ok ? "Профиль доступа подключён." : "Профиль не подключён: выбор отменён или файл профиля не подходит для этой установки.")
      toast({ variant: r.ok ? "success" : "error", title: r.ok ? "Профиль подключён" : "Профиль не подключён" })
    } catch { note("Не удалось подключить профиль. Попробуйте ещё раз.") }
    finally { connect.disabled = false }
  }

  const setupBox = document.createElement("section"); setupBox.style.cssText = "margin:20px 0;padding-top:14px;border-top:1px solid #7776"
  const label = document.createElement("label"); label.textContent = "Адрес локального сервиса Writhelm"; label.style.cssText = "display:block;margin-bottom:6px"
  const origin = document.createElement("input"); origin.type = "text"; origin.placeholder = "http://127.0.0.1:порт"
  origin.setAttribute("aria-label", "Адрес локального сервиса Writhelm")
  origin.style.cssText = "display:block;width:100%;box-sizing:border-box;padding:8px;margin-bottom:10px"
  label.htmlFor = "writhelm-service-origin-input"; origin.id = "writhelm-service-origin-input"
  const setup = document.createElement("button"); setup.type = "button"; setup.textContent = "Создать новое хранилище и подключить профиль"
  setup.onclick = async () => {
    setup.disabled = true
    try {
      const r = await bridge.setup({ session: session(), origin: origin.value })
      note(r.ok ? "Новое хранилище создано и подключено." : "Новое хранилище не подключено. Если выбор папок отменён или адрес неверен, ничего не изменилось.")
      toast({ variant: r.ok ? "success" : "error", title: r.ok ? "Хранилище подключено" : "Хранилище не подключено" })
    } catch { note("Не удалось завершить создание хранилища. Проверьте выбранные папки и адрес.") }
    finally { setup.disabled = false }
  }
  setupBox.append(label, origin, setup)

  const rotateBox = document.createElement("section"); rotateBox.style.cssText = "margin-top:20px;padding-top:14px;border-top:1px solid #7776"
  const rotateNote = document.createElement("p")
  rotateNote.textContent = "Повторный выпуск ключа владельца: замена ключа сначала сохраняется, затем передаётся сервису."
  const rotate = document.createElement("button"); rotate.type = "button"; rotate.textContent = "Обновить ключ владельца"
  rotate.onclick = async () => {
    rotate.disabled = true
    try {
      const r = await bridge.rotate({ session: session() })
      note(r.ok ? (r.pending ? "Обновление ключа передано и ожидает подтверждения сервиса." : "Ключ владельца обновлён.") : "Ключ не обновлён — доступная операция сейчас недоступна из этого окна.")
      toast({ variant: r.ok ? "success" : "error", title: r.ok ? "Запрос на обновление ключа принят" : "Обновление ключа не выполнено" })
    } catch { note("Не удалось подтвердить обновление ключа.") }
    finally { rotate.disabled = false }
  }
  rotateBox.append(rotateNote, rotate)
  root.append(connect, setupBox, rotateBox)
  return root
}
