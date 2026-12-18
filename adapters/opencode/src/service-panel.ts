// SPDX-License-Identifier: AGPL-3.0-only
import type { IpcClient } from "@opencode/plugin/gui"
import type { PlannerServiceIpc, Session } from "./contracts.js"

/** E-g-6 lifecycle section (owner-approved 2026-12-18): the Writhelm service panel. It reads the
 * installation's managed instances through the single bridge (status on open and on explicit
 * refresh — never a background poll), and its buttons are owner actions carrying exactly the
 * closed enum; the main process owns the pinned CLI path and the fixed argv. Results of the
 * owner's button presses toast (E-g-3 discipline); nothing here polls or toasts on its own. */
export function servicePanel(session: () => Session, bridge: IpcClient<typeof PlannerServiceIpc.spec>,
  toast: (options: { title: string; description?: string; variant?: "default" | "success" | "error" }) => void): HTMLElement {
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
  thead.innerHTML = "<tr><th scope=\"col\">Инстанс</th><th scope=\"col\">Состояние</th><th scope=\"col\">Здоровье</th><th scope=\"col\">Последняя ошибка</th></tr>"
  table.append(thead)
  const tbody = document.createElement("tbody")
  table.append(tbody)
  root.append(table)
  const actions = document.createElement("div")
  Object.assign(actions.style, { display: "flex", flexWrap: "wrap", gap: "12px", maxWidth: "76ch", margin: "24px auto" })
  const button = (label: string, run: () => void) => {
    const element = document.createElement("button")
    element.type = "button"; element.textContent = label
    Object.assign(element.style, { padding: "8px 16px", borderRadius: "8px", border: "1px solid #7776" })
    element.addEventListener("click", () => run())
    actions.append(element)
    return element
  }
  const busy = () => { status.textContent = "Выполняется…" }
  const refresh = async () => {
    busy()
    try {
      const bound = session()
      const result = await bridge.status({ directory: bound.projectRoot ?? bound.directory })
      if (!result.ok || !result.pageJSON) { status.textContent = "Состояние сервиса Writhelm недоступно (" + result.code + ")."; tbody.textContent = ""; return }
      const view = JSON.parse(result.pageJSON) as { kind?: string; instances?: Array<{ id?: string; kind?: string; phase?: string; stage?: string; attempt?: number; problem?: string | null; health?: string; healthCause?: string | null; cliConfigured?: boolean }> }
      if (view?.kind !== "planner-service-status" || !Array.isArray(view.instances) || view.instances.length < 1) {
        status.textContent = "Состояние сервиса Writhelm недоступно."; return }
      status.textContent = "Сервис Writhelm этой инсталляции:"
      tbody.textContent = ""
      for (const instance of view.instances) {
        const row = document.createElement("tr")
        const cell = (text: string) => { const td = document.createElement("td"); td.textContent = text; Object.assign(td.style, { border: "1px solid #7776", padding: "8px" }); row.append(td) }
        cell((instance.id ?? "?") + " · " + (instance.kind ?? "?"))
        cell(instance.phase === "unknown"
          ? (instance.cliConfigured === false ? "нет управляемого CLI инсталляции" : "неизвестно (нет управляемого сервиса)")
          : instance.phase + (instance.stage ? " · " + instance.stage : "") + (typeof instance.attempt === "number" ? " · попытка " + instance.attempt : ""))
        const healthCell = instance.health === "healthy" ? "здоров"
          : instance.health === "unhealthy" ? "недоступен (" + (instance.healthCause ?? "неизвестная причина") + ")"
          : "неизвестно"
        cell(healthCell)
        cell(instance.problem ?? "—")
        tbody.append(row)
      }
    } catch { status.textContent = "Состояние сервиса Writhelm недоступно."; tbody.textContent = "" }
  }
  const act = async (action: "stop" | "retry" | "recover") => {
    busy()
    try {
      const result = await bridge.action({ action })
      if (!result.ok || !result.pageJSON) {
        toast({ variant: "error", title: "Действие с сервисом Writhelm не выполнено",
          description: "Код: " + result.code + ". Состояние инсталляции не изменено." })
      } else {
        const view = JSON.parse(result.pageJSON) as { kind?: string; applied?: boolean; action?: string }
        if (view?.kind === "planner-service-action" && view.applied === true)
          toast({ variant: "success", title: "Действие с сервисом Writhelm выполнено",
            description: "Команда «" + action + "» передана управляемому сервису." })
        else
          toast({ variant: "error", title: "Действие с сервисом Writhelm не выполнено",
            description: "Управляемый сервис отказался; состояние инсталляции не изменено." })
      }
    } catch {
      toast({ variant: "error", title: "Действие с сервисом Writhelm не выполнено",
        description: "Внутренняя ошибка доставки; состояние инсталляции не изменено." })
    }
    await refresh()
  }
  button("Обновить состояние", () => { void refresh() })
  button("Повторить запуск", () => { void act("retry") })
  button("Восстановить после сбоя", () => { void act("recover") })
  button("Остановить сервис", () => { void act("stop") })
  root.append(actions)
  void refresh()
  return root
}
