// SPDX-License-Identifier: AGPL-3.0-only
import { createEffect, onCleanup } from "solid-js"
import type { IpcClient } from "@opencode/plugin/gui"
import { ImportPresentation, type Session } from "./contracts.js"
import { exactJSON } from "./strict-json.js"

/** Human import surface. No mutation at mount/poll; only explicit owner clicks call start/answer/…
 * Source text is rendered as text, never markup. No raw engine UUIDs, hex digests or JSON dumps in UI. */

const PHASE_LABELS: Record<string, string> = {
  AWAITING_CONSENT: "ожидает вашего согласия на перенос",
  RECONSTRUCTING: "восстановление знаний в каноне",
  RECONCILING: "сверка фрагментов с исходными файлами",
  CLEANING: "очистка сверенных фрагментов",
  FINALIZING: "завершение переноса",
  COMPLETED: "перенос завершён",
}

const KIND_LABELS: Record<string, string> = {
  AMBIGUITY: "Неоднозначность в исходном файле",
  CONTRADICTION: "Противоречие между фрагментами",
  SOURCE_BOUNDARY: "Граница переносимого фрагмента",
  RULE_SCOPE: "Область действия правила",
  SCOPE: "Область действия правила",
}

const RUSSIAN_WARNING = "Перенос знаний сначала восстанавливает знания в каноне проекта и только затем удаляет сверенные агентские файлы или явно подтверждённые фрагменты. Исходная формулировка и защищённые оригиналы сохраняются. Закройте другие редакторы и агентов: операционная система не исключает внешнюю запись от других процессов, поэтому после проверок содержимого остаётся небольшой остаточный риск гонки записи. Обычная работа в этом проекте приостанавливается до завершения переноса. Импорт не создаёт Git в исходной папке."

function num(value: unknown): number {
  if (typeof value === "number") return value
  if (value && typeof value === "object" && typeof (value as { value?: unknown }).value === "string") return Number((value as { value: string }).value)
  return NaN
}

function decodeSourceBytes(content: unknown): Uint8Array {
  if (typeof content !== "string" || !content) return new Uint8Array(0)
  try {
    const binary = atob(content)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch { return new Uint8Array(0) }
}

function byteRangeText(bytes: Uint8Array, range: unknown): string {
  const start = num((range as { start?: unknown })?.start), end = num((range as { end?: unknown })?.end)
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > bytes.byteLength) return ""
  try { return new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(start, end)) } catch { return "" }
}

function targetKindLabel(target: unknown): string {
  const kind = (target as { kind?: unknown })?.kind
  if (kind === "clause") return "требование канона"
  if (kind === "context") return "контекст канона"
  return "запись канона"
}

function humanImportError(code: string): string {
  if (code === "STALE_VIEW" || code === "INCOMPLETE") return "Состояние импорта изменилось с момента открытия. Обновите экран и повторите только тот же выбор, не создавая новую операцию."
  if (code === "FORBIDDEN" || code === "UNAUTHENTICATED") return "Это действие недоступно из текущего чата или для текущей роли переноса."
  return "Сервис временно не подтвердил действие. Повторите только ту же операцию позже — не запускайте очистку заново."
}

export function importPanel(session: () => Session, bridge: IpcClient<typeof ImportPresentation.spec>) {
  const root = document.createElement("section"), status = document.createElement("p"), body = document.createElement("div")
  root.style.cssText = "height:100%;overflow:auto;padding:16px 18px;overflow-wrap:anywhere;box-sizing:border-box;font-family:system-ui,sans-serif;font-size:14px;line-height:1.6;color:inherit"
  status.style.cssText = "font-weight:600;margin:0 0 10px"
  root.append(status, body)
  let epoch = 0

  const styleButton = (b: HTMLButtonElement) => {
    b.style.cssText = "display:block;max-width:100%;box-sizing:border-box;padding:8px 14px;margin:8px 0;border-radius:8px;border:1px solid #7776;font:inherit;cursor:pointer"
    return b
  }
  const makeButton = (label: string, onClick: () => Promise<void>) => {
    const b = styleButton(document.createElement("button")); b.type = "button"; b.textContent = label
    b.onclick = () => { void onClick() }
    return b
  }
  const makeP = (text: string, bold = false) => {
    const p = document.createElement("p"); p.textContent = text
    if (bold) p.style.fontWeight = "600"
    return p
  }

  createEffect(() => {
    const bound = session(), mine = ++epoch
    let closed = false, busy = false, rendered = ""
    const refresh = async () => {
      if (closed || busy) return
      busy = true
      try {
        const reply = await bridge.view({ session: bound })
        if (closed || mine !== epoch) return
        if (!reply.ok) { status.textContent = "Состояние импорта временно недоступно. Показ обновится автоматически."; body.replaceChildren(); rendered = ""; return }
        const view = exactJSON(reply.pageJSON, () => { throw Error("Invalid import view") })
        status.textContent = "Импорт знаний · " + (PHASE_LABELS[view.mode.phase] ?? (view.mode.phase ? "идёт перенос" : "не начат"))
        if (rendered === reply.pageJSON) return
        rendered = reply.pageJSON; body.replaceChildren()

        body.appendChild(makeP(RUSSIAN_WARNING))

        if (view.mode.role === "planner" && (view.mode.importId === null || view.state?.state?.declined) ||
          view.mode.role === "awaiting-consent") {
          const label = document.createElement("label")
          label.style.cssText = "display:block;margin:12px 0 4px"
          const check = document.createElement("input")
          check.type = "checkbox"; check.style.marginRight = "8px"
          label.append(check, document.createTextNode("Другие редакторы и агенты закрыты; я понимаю перенос с последующим удалением сверенных фрагментов и остаточный риск."))
          const start = styleButton(document.createElement("button")); start.type = "button"
          start.textContent = "Начать импорт с последующей сверенной очисткой"; start.disabled = true
          check.onchange = () => { start.disabled = !check.checked }
          start.onclick = async () => {
            start.disabled = true
            try {
              const result = await bridge.start({ session: bound, intentId: view.startIntentId, warningDigest: view.warningDigest, editorsClosed: check.checked })
              if (closed || mine !== epoch) return
              status.textContent = result.ok ? "Импорт начат; продолжайте работу в этом чате." : humanImportError(result.code)
              if (!result.ok) start.disabled = !check.checked
              rendered = ""
            } catch { if (!closed && mine === epoch) { status.textContent = "Исход не подтверждён. Повторите только тот же выбор, не создавая новую операцию."; start.disabled = !check.checked } }
          }
          const startSection = document.createElement("section")
          startSection.append(label, start)
          body.appendChild(startSection)
          if (view.mode.role === "awaiting-consent") {
            const decline = makeButton("Не импортировать сейчас — продолжить работу с планировщиком", async () => {
              decline.disabled = true
              try {
                const result = await bridge.decline({ session: bound, warningDigest: view.warningDigest, version: view.mode.version })
                if (closed || mine !== epoch) return
                status.textContent = result.ok ? "Отказ сохранён. Исходные файлы не изменены; планировщик доступен." : humanImportError(result.code)
                if (!result.ok) decline.disabled = false
                rendered = ""
              } catch { if (!closed && mine === epoch) { status.textContent = "Исход выбора не подтверждён. Проверьте состояние перед повтором."; decline.disabled = false } }
            })
            body.append(decline)
          }
        }

        const state = view.state?.state
        const transfer = state?.ownership?.at(-1)
        if (view.mode.role === "importer" || view.mode.role === "awaiting-consent") {
          const details = document.createElement("details")
          details.style.cssText = "margin:16px 0;padding:10px 12px;border:1px solid rgba(127,127,127,.35);border-radius:10px"
          const summary = document.createElement("summary")
          summary.textContent = "Служебная передача импортёра в другой чат"
          summary.style.cssText = "cursor:pointer;font-weight:600"
          details.appendChild(summary)

          const description = makeP("Передача владения импортёром в другой чат: сначала заморозка текущего владельца, затем подтверждение в целевом чате. Незавершённые операции сохраняются, очистка сама не возобновляется. Данные ниже заполняются только для явной передачи оператором.")
          const controllerLabel = makeP("Управляющий идентификатор целевого чата"), chatLabel = makeP("Идентификатор целевой сессии"), hostLabel = makeP("Идентификатор хоста целевого чата")
          for (const l of [controllerLabel, chatLabel, hostLabel]) l.style.cssText = "margin:8px 0 2px;font-size:13px"
          const controller = document.createElement("input"), chat = document.createElement("input"), host = document.createElement("input")
          for (const input of [controller, chat, host]) {
            input.style.cssText = "display:block;width:100%;max-width:100%;box-sizing:border-box;padding:8px;margin:0 0 6px;font:inherit"
          }
          controller.placeholder = "Управляющий контроллер целевого чата"
          controller.setAttribute("aria-label", "Управляющий контроллер целевого чата")
          chat.placeholder = "Сессия целевого чата"
          chat.setAttribute("aria-label", "Сессия целевого чата")
          host.placeholder = "Хост целевого чата"
          host.setAttribute("aria-label", "Хост целевого чата")
          const freeze = makeButton("Заморозить и передать указанному чату", async () => {
            freeze.disabled = true
            try {
              const result = await bridge.freeze({ session: bound, version: view.mode.version, targetControllerId: controller.value, targetSessionId: chat.value, hostId: host.value })
              if (closed || mine !== epoch) return
              status.textContent = result.ok ? "Владение заморожено. Продолжите явную передачу в целевом чате." : humanImportError(result.code)
              if (!result.ok) freeze.disabled = false
              rendered = ""
            } catch { if (!closed && mine === epoch) { status.textContent = "Исход заморозки не подтверждён. Повторите только ту же передачу; очистку не запускайте."; freeze.disabled = false } }
          })
          const freezeSection = document.createElement("section")
          freezeSection.append(description, controllerLabel, controller, chatLabel, chat, hostLabel, host, freeze)
          details.appendChild(freezeSection)
          body.appendChild(details)
        }

        if (view.mode.role === "held") {
          if (transfer?.fence !== null) {
            body.appendChild(makeP("Передача импорта в этот чат пока не завершена: ожидается подтверждение в целевом чате. Обычная работа в этом чате удерживается до завершения передачи."))
          } else {
            body.appendChild(makeP("Передача ожидает подтверждения в целевом чате. Незавершённая активность записи в репозитории удерживает передачу; по истечении времени ожидания блокировка не снимается."))
          }
        }
        if (view.mode.role === "held" && transfer?.fence === null) {
          const activate = makeButton("В целевом чате: подтвердить приём и активировать владельца", async () => {
            activate.disabled = true
            try {
              const result = await bridge.activate({ session: bound, version: view.mode.version })
              if (closed || mine !== epoch) return
              status.textContent = result.ok ? "Новый владелец активирован. Восстановление каждой незавершённой операции — отдельное действие." : "Передача удерживается — состояние пока не позволяет активировать этого владельца. Подождите и повторите тот же шаг."
              if (!result.ok) activate.disabled = false
              rendered = ""
            } catch { if (!closed && mine === epoch) { status.textContent = "Передача удерживается — исход передачи не подтверждён. Повторите исходный шаг; очистку не запускайте."; activate.disabled = false } }
          })
          body.appendChild(activate)
        }

        for (const question of state?.questions ?? []) {
          const section = document.createElement("section")
          section.style.cssText = "margin:14px 0;padding:12px 14px;border:1px solid rgba(127,127,127,.3);border-radius:10px"
          const kindTitle = document.createElement("h3"); kindTitle.textContent = KIND_LABELS[question.kind] ?? "Вопрос по переносу знаний"
          kindTitle.style.cssText = "margin:0 0 8px;font-size:15px"
          section.appendChild(kindTitle)
          section.appendChild(makeP(question.evidence))
          if (Array.isArray(question.alternatives) && question.alternatives.length) {
            section.appendChild(makeP("Предложенные варианты ответа (нажмите, чтобы подставить в поле):", true))
          }
          if (question.answer !== null) {
            section.appendChild(makeP("Сохранённый ответ: " + question.answer, true))
          } else {
            const input = document.createElement("textarea")
            input.maxLength = 8192
            input.setAttribute("aria-label", "Ответ на вопрос импорта")
            input.style.cssText = "display:block;width:100%;box-sizing:border-box;min-height:80px;margin:8px 0;padding:8px;font:inherit;resize:vertical"
            if (Array.isArray(question.alternatives)) {
              for (const alt of question.alternatives) {
                if (typeof alt !== "string" || !alt.trim()) continue
                const chip = makeButton(alt.length > 80 ? alt.slice(0, 79) + "…" : alt, async () => { input.value = alt; input.focus() })
                chip.style.cssText = "display:inline-block;width:auto;margin:0 6px 4px 0;padding:4px 10px;font-size:13px"
                section.appendChild(chip)
              }
            }
            const requestKey = crypto.randomUUID() // one idempotency key per rendered question form, reused on retry
            const answer = makeButton("Подтвердить этот ответ", async () => {
              if (!input.value.trim()) { status.textContent = "Введите непустой ответ перед подтверждением."; return }
              answer.disabled = true
              try {
                const result = await bridge.answer({ session: bound, requestKey, importId: view.mode.importId, version: view.mode.version,
                  generation: view.mode.generation, questionId: question.id, subject: question.subject, answer: input.value })
                if (closed || mine !== epoch) return
                status.textContent = result.ok ? "Ответ сохранён." : humanImportError(result.code)
                if (result.ok) rendered = ""
                else answer.disabled = false
              } catch { if (!closed && mine === epoch) { status.textContent = "Исход ответа не подтверждён; отправленный вариант не подменён. Повторите проверку."; answer.disabled = false } }
            })
            section.append(input, answer)
          }
          body.appendChild(section)
        }

        if (state?.summary) body.appendChild(makeP("Итог переноса: " + state.summary))

        for (const source of state?.sources ?? []) {
          const section = document.createElement("section")
          section.style.cssText = "margin:14px 0;padding:12px 14px;border:1px solid rgba(127,127,127,.3);border-radius:10px"
          const title = document.createElement("h3"); title.textContent = source.path; title.style.cssText = "margin:0 0 8px;font-size:15px"
          section.appendChild(title)
          const sourceBytes = decodeSourceBytes(source.content)
          const mappings = (state.mappings ?? []).filter((v: { sourceId?: string }) => v.sourceId === source.id)
          for (const mapping of mappings) {
            const rangeBox = document.createElement("div")
            rangeBox.style.cssText = "margin:8px 0;padding:8px 10px;border-left:3px solid rgba(110,168,254,.6);white-space:pre-wrap;background:rgba(127,127,127,.06)"
            const frag = byteRangeText(sourceBytes, mapping.range)
            rangeBox.textContent = frag ? "Переносимый фрагмент:\n" + frag : "Переносимый фрагмент из выбранного диапазона файла."
            section.appendChild(rangeBox)
            const targets: unknown[] = Array.isArray(mapping.targets) ? mapping.targets : []
            const kinds = new Set<string>(targets.map(targetKindLabel))
            const targetText = targets.length
              ? "Куда переносится: " + [...kinds].join(", ") + ` (${targets.length})`
              : "Цель переноса пока уточняется."
            section.appendChild(makeP(targetText))
          }
          const item = (state.cleanup ?? []).find((v: { sourceId?: string }) => v.sourceId === source.id)
          if (item) {
            const effect = makeP(item.confirmedEvidence
              ? "Очистка подтверждена: сверенные фрагменты уже удалены из файла."
              : "Подготовлена очистка: " + (item.after === null ? "предполагается удаление всего содержимого файла" : "будут удалены только подтверждённые диапазоны") + ". Файл не будет изменён без отдельного действия.")
            section.appendChild(effect)
            if (view.mode.role === "importer" && view.mode.phase === "CLEANING" && !item.confirmedEvidence)
              for (const recover of [false, true]) {
                const label = recover ? "Восстановить прежний запрос очистки после сбоя" : "Очистить этот сверенный источник"
                let cleanupBtn: HTMLButtonElement
                cleanupBtn = makeButton(label, async () => {
                  cleanupBtn.disabled = true
                  try {
                    const result = await bridge.cleanup({ session: bound, sourceId: source.id, version: view.mode.version, recover })
                    if (closed || mine !== epoch) return
                    status.textContent = result.ok
                      ? (recover ? "Проверка завершена. Очистка подтверждена для этого источника." : "Очистка подтверждена для этого источника. Чужие изменения не затронуты.")
                      : (recover ? "Очистка пока не подтверждена сервисом (проверка восстановления не завершена). Повторите позже." : "Очистка пока не подтверждена сервисом. Не удаляйте файл вручную — проверьте восстановление после сбоя.")
                    if (!result.ok) cleanupBtn.disabled = false
                    rendered = ""
                  } catch {
                    if (!closed && mine === epoch) {
                      status.textContent = "Очистка пока не подтверждена сервисом — исход неизвестен. Не повторяйте удаление вручную: сначала проверьте восстановление после сбоя."
                      cleanupBtn.disabled = false
                    }
                  }
                })
                section.appendChild(cleanupBtn)
              }
          }
          body.appendChild(section)
        }

        if (view.mode.role === "importer" && view.mode.phase === "FINALIZING") {
          for (const recover of [false, true]) {
            const label = recover ? "Отдельно восстановить исходный Git checkpoint после сбоя" : "Зафиксировать только очистку в существующем Git / подтвердить отсутствие Git"
            let cpBtn: HTMLButtonElement
            cpBtn = makeButton(label, async () => {
              cpBtn.disabled = true
              try {
                const result = await (recover ? bridge.recoverCheckpoint({ session: bound, version: view.mode.version }) : bridge.checkpoint({ session: bound, version: view.mode.version }))
                if (closed || mine !== epoch) return
                status.textContent = result.ok ? "Точка фиксации сохранена. Чужие изменения не включены; незавершённые правки удерживают завершение." : humanImportError(result.code)
                if (!result.ok) cpBtn.disabled = false
                rendered = ""
              } catch { if (!closed && mine === epoch) { status.textContent = "Исход фиксации не подтверждён. Автоматического повторного коммита нет — проверьте состояние перед повтором."; cpBtn.disabled = false } }
            })
            body.appendChild(cpBtn)
          }
        }
      } catch { if (!closed && mine === epoch) { status.textContent = "Состояние импорта временно недоступно; работа не разблокирована. Показ обновится автоматически."; body.replaceChildren(); rendered = "" } }
      finally { busy = false }
    }
    void refresh(); const timer = setInterval(() => void refresh(), 3000)
    onCleanup(() => { closed = true; clearInterval(timer) })
  })
  return root
}
