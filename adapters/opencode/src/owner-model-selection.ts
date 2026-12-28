// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { OpenCodeClient } from "@opencode/client"
import { contextJSON } from "./native-context-codec.js"
import { exactJSON } from "./strict-json.js"
import { closedObject, nativeUnavailable, uuidPattern } from "./native-runtime-client.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { exactLoopback } from "./strict-json.js"
import { validateExecutionBaseURL } from "./execution-base-url.js"
import { NativeOwnerOrder, OwnerOrderHold, type OwnerOrderScope } from "./native-owner-order.js"
import { provisionHarnessExecutionDeployment } from "./primary-bootstrap.js"
import { approvedKnowledgePackets, buildPreparedVerification,
  ProjectPreparationHold, requireInheritedDecision, type PreparationScope } from "./project-preparation.js"

export type OwnerModelChoice = Readonly<{ providerID: string; id: string; variant: string | null }>
export type OwnerTaskModelPreference = Readonly<{ model: OwnerModelChoice | null; requireVision: boolean }>
export type OwnerModelPreference = Readonly<{ global: OwnerModelChoice; tasks: Record<string, OwnerTaskModelPreference> }>

type ModelSurface = Pick<OpenCodeClient, "session" | "model" | "config">
type SelectionStore = Pick<LinuxNativeCustody, "read" | "retain" | "replace">
type CommandStore = Pick<LinuxNativeCustody, "read" | "retain">

export class OwnerModelHold extends Error {
  constructor(readonly code: string, readonly stale: boolean = false, readonly detailCode?: string) {
    super(OWNER_MODEL_MESSAGES[code] ?? OWNER_MODEL_MESSAGES.OWNER_MODEL_UNAVAILABLE!)
    this.name = "OwnerModelHold"
  }
}

/** Static Russian owner-facing messages: never interpolate IDs, digests, paths or credentials. */
export const OWNER_MODEL_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  OWNER_MODEL_UNAVAILABLE: "Не удалось применить выбор модели. Выбор порядка не записан — повторите попытку.",
  OWNER_MODEL_STALE: "Выбор модели на панели изменился. Обновляем панель — проверьте модели и нажмите кнопку ещё раз.",
  OWNER_ORDER_PROPOSAL_CHANGED: "Предложение порядка запуска изменилось. Показываем актуальное состояние.",
  OWNER_ORDER_PLAN_CHANGED: "План задач изменился. Показываем актуальное состояние — обновите панель.",
  MODEL_SESSION_UNAVAILABLE: "Не удалось определить текущую модель планировщика. Выбор не записан.",
  MODEL_INVENTORY_UNAVAILABLE: "Список доступных моделей OpenCode временно недоступен. Выбор не записан.",
  MODEL_UNAVAILABLE: "Выбранная модель сейчас отключена или недоступна в OpenCode. Выберите другую доступную модель — неподходящая модель не будет запущена.",
  MODEL_VARIANT_UNAVAILABLE: "Выбранный вариант (variant) модели недоступен в OpenCode. Выберите другой вариант или модель.",
  MODEL_TOOLS_UNSUPPORTED: "Выбранная модель не поддерживает инструменты (tools), необходимые воркеру для работы с задачей. Выберите модель с поддержкой tools.",
  MODEL_CAPABILITY_MISMATCH: "Выбранная модель не поддерживает vision (обработку изображений), а для задачи включено требование vision. Выберите vision-модель или снимите требование — несовместимая модель не будет запущена.",
  MODEL_LIMITS_UNSUPPORTED: "Лимиты контекста/ответа выбранной модели недостаточны для бюджетов исполнения воркера. Выберите другую модель.",
  MODEL_DEPLOYMENT_UNAVAILABLE: "Не удалось подготовить execution deployment для выбранной модели (настройки провайдера, baseURL, лимиты или foreground compaction). Выбор порядка не записан — несовместимая модель не будет запущена.",
  MODEL_BASE_URL_INVALID: "Адрес провайдера (baseURL) выбранной модели не проходит проверку допуска Writhelm. Выбор не записан.",
  MODEL_PROFILE_KEY_INVALID: "У задачи не задан корректный профиль исполнения. Сформируйте задачу заново через подготовку.",
  MODEL_ORDER_ALREADY_DISPATCHING: "Задачи этого плана уже зарезервированы или запущены. Смена модели возможна только до начала диспетча этой волны.",
  MODEL_RUNTIME_UNAVAILABLE: "Не удалось получить защищённую проекцию плана задач от сервиса. Выбор порядка не записан — повторите попытку.",
  MODEL_TASK_ORIGIN_UNAVAILABLE: "Не найдены сохранённые исходные условия подготовки задачи в этой сессии. Модель для этой задачи изменить нельзя без повторной подготовки задачи.",
  MODEL_VERIFICATION_PLAN_UNAVAILABLE: "Не удалось точно подтвердить существующий план проверок задачи. План проверок не переписывается — выбор порядка не записан.",
  MODEL_COMMAND_CUSTODY_UNAVAILABLE: "Не удалось сохранить защищённый оригинал команды выбора модели. Команда не отправлена.",
  MODEL_CANONICAL_REJECTED: "Сервис Writhelm отклонил публикацию профиля/задачи для выбранной модели. Выбор порядка не записан.",
  MODEL_COMMAND_HELD: "Публикация профиля/задачи для выбранной модели временно не подтверждена сервисом. Повторите нажатие — оригинальные идентификаторы сохранены.",
  MODEL_SERVICE_READ_HELD: "Сервис Writhelm временно не отдал данные задачи или профиля. Выбор порядка не записан — повторите попытку.",
  MODEL_TASK_READ_FORBIDDEN: "Нет доступа к записи задачи/профиля из этого чата. Выбор порядка не записан.",
})

const hash = (raw: string) => createHash("sha256").update(raw, "utf8").digest("hex")
const parse = (raw: string) => exactJSON(raw, nativeUnavailable)
const clone = <T>(value: T): T => JSON.parse(contextJSON(value)) as T
const same = (a: unknown, b: unknown) => contextJSON(a) === contextJSON(b)
const hex64 = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v)

/** Deterministic RFC4122 v4-shaped UUID from a content seed and purpose. */
export function ownerModelId(seed: string, purpose: string): string {
  const bytes = Buffer.from(hash(seed + ":" + purpose).slice(0, 32), "hex")
  bytes[6] = (bytes[6]! & 15) | 80
  bytes[8] = (bytes[8]! & 63) | 128
  const h = bytes.toString("hex")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export function normalizeModelChoice(value: unknown): OwnerModelChoice {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new OwnerModelHold("MODEL_UNAVAILABLE")
  const v = value as Record<string, unknown>
  if (typeof v.providerID !== "string" || !v.providerID || v.providerID.length > 256 ||
    typeof v.id !== "string" || !v.id || v.id.length > 256 ||
    [...v.providerID, ...v.id].some(ch => (ch.codePointAt(0) ?? 0) < 32)) throw new OwnerModelHold("MODEL_UNAVAILABLE")
  let variant: string | null = null
  if (v.variant !== null && v.variant !== undefined) {
    if (typeof v.variant !== "string" || !v.variant.length || v.variant.length > 128 ||
      [...v.variant].some(ch => (ch.codePointAt(0) ?? 0) < 32)) throw new OwnerModelHold("MODEL_VARIANT_UNAVAILABLE")
    variant = v.variant === "default" ? null : v.variant
  }
  return { providerID: v.providerID, id: v.id, variant }
}

export const modelChoiceKey = (choice: OwnerModelChoice) => contextJSON(choice)
export const sameModelChoice = (a: unknown, b: unknown): boolean => {
  try { return same(normalizeModelChoice(a), normalizeModelChoice(b)) } catch { return false }
}
export const choiceFromWProfileModel = (model: unknown): OwnerModelChoice => {
  const m = model as { providerId?: unknown; modelId?: unknown; variant?: unknown } | undefined
  return normalizeModelChoice({ providerID: m?.providerId, id: m?.modelId, variant: m?.variant ?? null })
}
export const wProfileModelFromChoice = (choice: OwnerModelChoice) => ({
  providerId: choice.providerID, modelId: choice.id, variant: choice.variant,
})

function modelHasVision(m: any): boolean {
  return Array.isArray(m?.capabilities?.input) && m.capabilities.input.includes("image")
}

function choiceInInventory(choice: OwnerModelChoice, inventory: readonly any[], opts: { requireVision?: boolean } = {}) {
  const model = inventory.find(m => m && m.enabled === true && m.providerID === choice.providerID && m.id === choice.id)
  if (!model) throw new OwnerModelHold("MODEL_UNAVAILABLE")
  const variant = choice.variant ?? "default"
  const override = model.variants?.find((v: any) => v?.id === variant)
  if (variant !== "default" && !override) throw new OwnerModelHold("MODEL_VARIANT_UNAVAILABLE")
  if (model.capabilities?.tools !== true) throw new OwnerModelHold("MODEL_TOOLS_UNSUPPORTED")
  if (opts.requireVision && !modelHasVision(model)) throw new OwnerModelHold("MODEL_CAPABILITY_MISMATCH")
  const context = model.limit?.context, outputLimit = model.limit?.output
  if (typeof context !== "number" || !Number.isSafeInteger(context) || context < 1024 ||
    typeof outputLimit !== "number" || !Number.isSafeInteger(outputLimit) || outputLimit < 1)
    throw new OwnerModelHold("MODEL_LIMITS_UNSUPPORTED")
  const reserve = Math.min(8192, outputLimit, Math.floor(context / 8))
  if (reserve < 1 || 3 * reserve >= context) throw new OwnerModelHold("MODEL_LIMITS_UNSUPPORTED")
  const settings = { ...(model.settings ?? {}), ...(override?.settings ?? {}) } as Record<string, any>
  try { validateExecutionBaseURL(settings.baseURL ?? null) }
  catch { throw new OwnerModelHold("MODEL_BASE_URL_INVALID") }
  return { model, context, reserve, settings }
}

export async function plannerModelChoice(native: ModelSurface, sessionID: string, workRoot: string): Promise<OwnerModelChoice | undefined> {
  try {
    const before = await native.session.get({ sessionID })
    if (before.id !== sessionID || before.revert) return undefined
    const selected = before.model ?? await native.model.default({ location: { directory: workRoot } })
      .then(r => r.data ? { providerID: r.data.providerID, id: r.data.id } : undefined)
    if (!selected || typeof selected.providerID !== "string" || typeof selected.id !== "string") return undefined
    return normalizeModelChoice({ providerID: selected.providerID, id: selected.id,
      variant: (selected as { variant?: string }).variant ?? null })
  } catch (error) {
    if (error instanceof OwnerModelHold) throw error
    return undefined
  }
}

function cleanLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()
  return (cleaned || fallback).slice(0, 120)
}

export type OwnerModelOption = Readonly<{
  choice: OwnerModelChoice
  label: string
  vision: boolean
  tools: boolean
  contextTokens: number
}>

/** Deterministic flattened enabled-model inventory: one entry per model/variant. */
export function modelInventoryOptions(inventory: readonly any[], plannerChoice?: OwnerModelChoice): OwnerModelOption[] {
  const byKey = new Map<string, OwnerModelOption>()
  for (const m of inventory) {
    if (!m || m.enabled !== true || typeof m.providerID !== "string" || typeof m.id !== "string") continue
    const variants: Array<string | null> = [null]
    if (Array.isArray(m.variants)) for (const v of m.variants) if (v && typeof v.id === "string") variants.push(v.id === "default" ? null : v.id)
    const seen = new Set<string>()
    for (const variant of variants) {
      let choice: OwnerModelChoice
      try { choice = normalizeModelChoice({ providerID: m.providerID, id: m.id, variant }) } catch { continue }
      const key = modelChoiceKey(choice)
      if (seen.has(key)) continue
      seen.add(key)
      const variantLabel = variant ? ` (${cleanLabel(variant, variant)})` : ""
      const label = cleanLabel(`${cleanLabel(m.name, m.id)}${variantLabel} · ${choice.providerID}`, `${choice.providerID} / ${choice.id}`)
      byKey.set(key, {
        choice, label,
        vision: modelHasVision(m),
        tools: m.capabilities?.tools === true,
        contextTokens: typeof m.limit?.context === "number" && Number.isSafeInteger(m.limit.context) ? m.limit.context : 0,
      })
    }
  }
  return [...byKey.values()].sort((a, b) => {
    const ak = modelChoiceKey(a.choice), bk = modelChoiceKey(b.choice)
    return ak < bk ? -1 : ak > bk ? 1 : 0
  }).slice(0, 512)
}

/** Protected owner-order model preference store: immutable decisions + CAS current pointer. */
export class NativeOwnerModelSelection {
  constructor(private readonly store: SelectionStore, private readonly scope: OwnerOrderScope) {
    if (![scope.storeId, scope.projectId, scope.controllerId].every(id => uuidPattern.test(id)) ||
      !/^ses_[A-Za-z0-9_-]{1,240}$/.test(scope.sessionID)) nativeUnavailable()
  }
  private key() { return contextJSON(this.scope) }

  private validatePreference(value: unknown): OwnerModelPreference {
    if (!value || typeof value !== "object" || Array.isArray(value)) nativeUnavailable()
    const v = value as Record<string, unknown>
    if (Object.keys(v).sort().join(",") !== "global,tasks") nativeUnavailable()
    const global = normalizeModelChoice(v.global)
    if (!v.tasks || typeof v.tasks !== "object" || Array.isArray(v.tasks)) nativeUnavailable()
    const entries = Object.entries(v.tasks as Record<string, unknown>)
    if (entries.length > 256) nativeUnavailable()
    const tasks: Record<string, OwnerTaskModelPreference> = {}
    for (const [taskId, pref] of entries) {
      if (!uuidPattern.test(taskId) || !pref || typeof pref !== "object" || Array.isArray(pref)) nativeUnavailable()
      const p = pref as Record<string, unknown>
      if (Object.keys(p).sort().join(",") !== "model,requireVision" || typeof p.requireVision !== "boolean") nativeUnavailable()
      tasks[taskId] = { model: p.model === null ? null : normalizeModelChoice(p.model), requireVision: p.requireVision }
    }
    const canonical: OwnerModelPreference = { global, tasks }
    if (contextJSON(canonical) !== contextJSON(v)) nativeUnavailable()
    return canonical
  }

  private decodeCurrent(raw: string): { preference: OwnerModelPreference; digest: string } {
    const p = closedObject(parse(raw), ["formatVersion", "scope", "preference"])
    if (p.formatVersion?.value !== "1" || contextJSON(p.scope) !== contextJSON(this.scope)) nativeUnavailable()
    return { preference: this.validatePreference(p.preference), digest: hash(raw) }
  }

  async read(): Promise<{ preference: OwnerModelPreference; digest: string } | undefined> {
    const raw = await this.store.read("current", this.key())
    if (raw === undefined) return undefined
    const decoded = this.decodeCurrent(raw)
    if (await this.store.read("decision", decoded.digest) !== raw) nativeUnavailable()
    return decoded
  }

  async readApplied(): Promise<{ decisionDigest: string } | undefined> {
    const raw = await this.store.read("applied", this.key())
    if (raw === undefined) return undefined
    const v = closedObject(parse(raw), ["formatVersion", "scope", "decisionDigest"])
    if (v.formatVersion?.value !== "1" || contextJSON(v.scope) !== contextJSON(this.scope) || !hex64(v.decisionDigest)) nativeUnavailable()
    return { decisionDigest: v.decisionDigest }
  }

  /** Explicit owner RPC write with exact expected digest CAS (null when no record existed). */
  async apply(expectedDigest: string | null, preference: OwnerModelPreference): Promise<{ digest: string }> {
    if (expectedDigest !== null && !hex64(expectedDigest)) throw new OwnerModelHold("OWNER_MODEL_STALE", true)
    const nextPref = this.validatePreference(preference)
    const previous = await this.store.read("current", this.key())
    if ((previous === undefined ? null : hash(previous)) !== expectedDigest) throw new OwnerModelHold("OWNER_MODEL_STALE", true)
    const raw = contextJSON({ formatVersion: 1, scope: this.scope, preference: nextPref })
    await this.store.retain("decision", hash(raw), raw)
    try {
      if (previous === undefined) await this.store.retain("current", this.key(), raw)
      else await this.store.replace("current", this.key(), hash(previous), raw)
    } catch {
      throw new OwnerModelHold("OWNER_MODEL_STALE", true)
    }
    if (await this.store.read("current", this.key()) !== raw) throw new OwnerModelHold("OWNER_MODEL_STALE", true)
    return { digest: hash(raw) }
  }

  /** Main-internal CAS loop for rekeying task preferences after derived task publication. */
  async updatePreference(mutate: (current: OwnerModelPreference | undefined) => OwnerModelPreference): Promise<{ digest: string }> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = await this.read()
      try { return await this.apply(current?.digest ?? null, mutate(current?.preference)) }
      catch (error) { if (!(error instanceof OwnerModelHold) || error.code !== "OWNER_MODEL_STALE") throw error }
    }
    throw new OwnerModelHold("OWNER_MODEL_STALE", true)
  }

  async markApplied(decisionDigest: string): Promise<void> {
    if (!hex64(decisionDigest)) nativeUnavailable()
    const raw = contextJSON({ formatVersion: 1, scope: this.scope, decisionDigest })
    for (let attempt = 0; attempt < 4; attempt++) {
      const previous = await this.store.read("applied", this.key())
      if (previous === raw) return
      try {
        if (previous === undefined) await this.store.retain("applied", this.key(), raw)
        else await this.store.replace("applied", this.key(), hash(previous), raw)
        if (await this.store.read("applied", this.key()) === raw) return
      } catch { /* bounded CAS retry */ }
    }
    nativeUnavailable()
  }
}

export type OwnerModelPorts = Readonly<{
  native: ModelSurface
  selectionStore: NativeOwnerModelSelection
  commandStore: CommandStore
  storeId: string
  projectId: string
  controllerId: string
  sessionID: string
  workRoot: string
  origin: string
  token: string
  deploymentRoot: string
  service?: { dispatchContext(token: string, planId: string, signal?: AbortSignal): Promise<Record<string, any>> }
  forbidden: readonly string[]
  fetcher?: typeof fetch
}>

type PendingView = NonNullable<Awaited<ReturnType<NativeOwnerOrder["pending"]>>>

type HttpPorts = Pick<OwnerModelPorts, "origin" | "token" | "projectId" | "fetcher">
type CommandPorts = HttpPorts & Pick<OwnerModelPorts, "commandStore">

/** Closed, secret-free HTTP read against the local service. Never logs token. */
async function serviceRead(ports: HttpPorts, bodyObj: unknown, signal?: AbortSignal): Promise<Record<string, any>> {
  exactLoopback(ports.origin, () => { throw new OwnerModelHold("MODEL_SERVICE_READ_HELD") })
  const fetcher = ports.fetcher ?? fetch
  const body = contextJSON(bodyObj, 1024 * 1024)
  for (let attempt = 0; ; attempt++) {
    const response = await fetcher(ports.origin + "/api/v1/reads", {
      method: "POST", redirect: "error", credentials: "omit",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + ports.token },
      body, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    })
    if (!response.body) throw new OwnerModelHold("MODEL_SERVICE_READ_HELD")
    const reader = response.body.getReader(), parts: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 4 * 1024 * 1024) { await reader.cancel(); throw new OwnerModelHold("MODEL_SERVICE_READ_HELD") }
        parts.push(value)
      }
    } finally { reader.releaseLock() }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))
    let value: any
    try { value = parse(raw) } catch { throw new OwnerModelHold("MODEL_SERVICE_READ_HELD") }
    if (response.status === 429 && value?.kind === "error" && value?.code === "RATE_LIMIT" && attempt < 4) {
      await delay(180 * (attempt + 1), undefined, signal ? { signal } : undefined)
      continue
    }
    return value as Record<string, any>
  }
}

function requireReadable(result: Record<string, any>, operation: string, family?: string): any {
  if (result?.kind === "read" && result.operation === operation && result.data &&
    (family === undefined || result.data.family === family)) return result.data
  if (result?.kind === "error" && (result.code === "FORBIDDEN" || result.code === "UNAUTHENTICATED"))
    throw new OwnerModelHold("MODEL_TASK_READ_FORBIDDEN")
  throw new OwnerModelHold("MODEL_SERVICE_READ_HELD")
}

async function rawExactRead(ports: HttpPorts, operation: string, subject: unknown, signal?: AbortSignal): Promise<Record<string, any>> {
  return serviceRead(ports, { formatVersion: 2, projectId: ports.projectId, operation, subject }, signal)
}

async function v1KnowledgeRead(ports: HttpPorts, operation: string, subject: unknown, signal?: AbortSignal): Promise<any> {
  return serviceRead(ports, { formatVersion: 1, projectId: ports.projectId, operation, subject }, signal)
}

async function findImmutableDigests(ports: HttpPorts, family: "profiles", wantedKeys: readonly unknown[], signal?: AbortSignal): Promise<Map<string, string>> {
  const wanted = new Map<string, true>()
  for (const key of wantedKeys) wanted.set(contextJSON(key), true)
  const found = new Map<string, string>()
  let cursor: string | null = null
  const seenCursors = new Set<string>()
  for (let pageIndex = 0; pageIndex < 64 && wanted.size > found.size; pageIndex++) {
    const page = await rawExactRead(ports, "list_work_records", { family, taskId: null, cursor, pageSize: 32 }, signal)
    if (page.kind !== "read" || !Array.isArray(page.data?.items) || typeof page.data?.nextCursor !== "string" && page.data?.nextCursor !== null)
      throw new OwnerModelHold("MODEL_SERVICE_READ_HELD")
    for (const item of page.data.items) {
      if (item?.family !== family || item.key?.projectId !== ports.projectId || typeof item.digest !== "string" || !hex64(item.digest)) continue
      const k = contextJSON(item.key)
      if (wanted.has(k)) found.set(k, item.digest)
    }
    cursor = page.data.nextCursor
    if (cursor === null) break
    if (typeof cursor !== "string" || !uuidPattern.test(cursor) || seenCursors.has(cursor)) throw new OwnerModelHold("MODEL_SERVICE_READ_HELD")
    seenCursors.add(cursor)
  }
  for (const k of wanted.keys()) if (!found.has(k)) throw new OwnerModelHold("MODEL_SERVICE_READ_HELD")
  return found
}

/** Retain exact command bytes before dispatch; retry reuses the retained original bytes and requestKey. */
async function serviceCommand(ports: CommandPorts, seed: string, purpose: string, operation: string,
  payload: unknown, signal?: AbortSignal): Promise<Record<string, any>> {
  const requestKey = ownerModelId(seed, "request:" + purpose)
  let raw = contextJSON({ formatVersion: 3, projectId: ports.projectId, requestKey, operation, payload })
  try { await ports.commandStore.retain("command", requestKey, raw) } catch { /* verify retained below */ }
  const retained = await ports.commandStore.read("command", requestKey)
  if (retained === undefined) throw new OwnerModelHold("MODEL_COMMAND_CUSTODY_UNAVAILABLE")
  raw = retained
  exactLoopback(ports.origin, () => { throw new OwnerModelHold("MODEL_COMMAND_HELD") })
  const fetcher = ports.fetcher ?? fetch
  const response = await fetcher(ports.origin + "/api/v1/commands", {
    method: "POST", redirect: "error", credentials: "omit",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + ports.token },
    body: raw, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
  })
  if (!response.body) throw new OwnerModelHold("MODEL_COMMAND_HELD")
  const reader = response.body.getReader(), parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 4 * 1024 * 1024) { await reader.cancel(); throw new OwnerModelHold("MODEL_COMMAND_HELD") }
      parts.push(value)
    }
  } finally { reader.releaseLock() }
  let reply: Record<string, any>
  try { reply = parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))) as Record<string, any> }
  catch { throw new OwnerModelHold("MODEL_COMMAND_HELD") }
  if (reply.kind === "settled" && reply.outcome?.kind === "success") return reply
  if (reply.kind === "settled" && reply.outcome?.kind === "rejected") {
    const code = typeof reply.outcome.code === "string" && /^[A-Z][A-Z0-9_]{2,63}$/.test(reply.outcome.code) ? reply.outcome.code : undefined
    throw new OwnerModelHold("MODEL_CANONICAL_REJECTED", false, code)
  }
  throw new OwnerModelHold("MODEL_COMMAND_HELD")
}

/** Validate a panel selectModel RPC input against fresh native inventory and persist to custody. */
export async function selectOwnerModelPreference(
  ports: Pick<OwnerModelPorts, "native" | "selectionStore" | "workRoot" | "sessionID">,
  pending: PendingView | undefined,
  input: Readonly<{
    proposalDigest: string; expectedModelDigest: string; scope: "global" | "task"
    taskId?: string; model: OwnerModelChoice | null; requireVision?: boolean
  }>,
): Promise<{ digest: string }> {
  if (!pending || pending.proposalDigest !== input.proposalDigest)
    throw new OwnerModelHold("OWNER_ORDER_PROPOSAL_CHANGED", true)
  const taskIds = new Set(pending.selection.tasks.map(t => {
    const ref = parse(t.taskJSON)
    if (ref.family !== "task-revisions" || typeof ref.key?.taskId !== "string") nativeUnavailable()
    return ref.key.taskId as string
  }))
  const current = await ports.selectionStore.read()
  let planner: OwnerModelChoice | undefined
  if (!current) planner = await plannerModelChoice(ports.native, ports.sessionID, ports.workRoot)
  const global = current?.preference.global ?? planner
  if (!global) throw new OwnerModelHold("MODEL_SESSION_UNAVAILABLE")

  let nextGlobal = global
  let nextTasks: Record<string, OwnerTaskModelPreference> = { ...(current?.preference.tasks ?? {}) }

  let inventory: readonly any[]
  try { inventory = (await ports.native.model.list({ location: { directory: ports.workRoot } })).data }
  catch { throw new OwnerModelHold("MODEL_INVENTORY_UNAVAILABLE") }

  if (input.scope === "global") {
    if (input.model === null || input.taskId !== undefined || input.requireVision !== undefined)
      throw new OwnerModelHold("MODEL_UNAVAILABLE")
    const choice = normalizeModelChoice(input.model)
    choiceInInventory(choice, inventory, {})
    nextGlobal = choice
    for (const [tid, pref] of Object.entries(nextTasks)) {
      if (!taskIds.has(tid)) continue // stale task preferences from an earlier derived wave do not block global choice
      if (pref.requireVision && pref.model === null)
        choiceInInventory(nextGlobal, inventory, { requireVision: true })
    }
  } else {
    if (typeof input.taskId !== "string" || !uuidPattern.test(input.taskId) || !taskIds.has(input.taskId))
      throw new OwnerModelHold("MODEL_UNAVAILABLE")
    const taskModel = input.model === null ? null : normalizeModelChoice(input.model)
    if (taskModel !== null) choiceInInventory(taskModel, inventory, {})
    const previousRequireVision = nextTasks[input.taskId]?.requireVision ?? false
    const requireVision = input.requireVision ?? previousRequireVision
    const effective = taskModel ?? nextGlobal
    choiceInInventory(effective, inventory, { requireVision })
    nextTasks = { ...nextTasks, [input.taskId]: { model: taskModel, requireVision } }
  }
  return ports.selectionStore.apply(input.expectedModelDigest || null, { global: nextGlobal, tasks: nextTasks })
}

/** Panel view model state. Pure read: no custody writes, no canonical effects, no model calls. */
export async function buildOwnerModelPanelState(
  ports: Pick<OwnerModelPorts, "native" | "selectionStore" | "workRoot" | "sessionID" | "projectId" | "fetcher"> & {
    contextProvider?: () => Promise<{ origin: string; token: string }>
  },
  order: Pick<NativeOwnerOrder, "current">,
  pending: PendingView | undefined,
  records: readonly string[],
) {
  if (!pending) return undefined
  const plannerChoice = await plannerModelChoice(ports.native, ports.sessionID, ports.workRoot)
  const inventory = (await ports.native.model.list({ location: { directory: ports.workRoot } })).data
  const options = modelInventoryOptions(inventory, plannerChoice)
  const stored = await ports.selectionStore.read()
  const globalChoice = stored?.preference.global ?? plannerChoice
  if (!globalChoice) return { available: false as const }

  let currentDecision: string | undefined
  try { currentDecision = (await order.current()).decisionDigest } catch (error) {
    if (!(error instanceof OwnerOrderHold) || error.code !== "OWNER_ORDER_REQUIRED") throw error
  }
  const applied = await ports.selectionStore.readApplied()
  const appliedToCurrentSelection = Boolean(pending.selected && currentDecision && applied?.decisionDigest === currentDecision)

  const findInventoryModel = (choice: OwnerModelChoice) =>
    inventory.find(m => m && m.enabled === true && m.providerID === choice.providerID && m.id === choice.id)

  // Optional current task profile display; one refused profile read disables further probes so
  // restricted/mocked environments never fail or stall owner-order.view.
  let profileReadsAllowed = true
  let profileDigests: Map<string, string> | undefined
  const profileModelCache = new Map<string, OwnerModelChoice | null>()
  const taskRecords = pending.selection.tasks.map((_, i) => {
    const w = typeof records[i] === "string" ? parse(records[i]) : undefined
    return w?.data ?? w
  })
  const readProfileModel = async (taskRecord: any): Promise<OwnerModelChoice | null> => {
    const profileKey = taskRecord?.payload?.executionProfile
    if (!profileReadsAllowed || !profileKey || typeof profileKey !== "object") return null
    const keyString = contextJSON(profileKey)
    if (profileModelCache.has(keyString)) return profileModelCache.get(keyString)!
    try {
      if (!ports.contextProvider) { profileModelCache.set(keyString, null); return null }
      const auth = await ports.contextProvider()
      const httpPorts: HttpPorts = { origin: auth.origin, token: auth.token, projectId: ports.projectId, fetcher: ports.fetcher }
      if (!profileDigests) {
        const keys = taskRecords.map(t => t?.payload?.executionProfile).filter(k => k && typeof k === "object")
        profileDigests = await findImmutableDigests(httpPorts, "profiles", keys, undefined)
      }
      const digest = profileDigests.get(keyString)
      if (!digest) { profileModelCache.set(keyString, null); return null }
      const data = requireReadable(await rawExactRead(httpPorts, "read_profiles", { key: profileKey, digest }), "read_profiles", "profiles")
      const model = choiceFromWProfileModel(data.payload?.model)
      profileModelCache.set(keyString, model)
      return model
    } catch { profileReadsAllowed = false; profileModelCache.set(keyString, null); return null }
  }

  const tasks: Record<string, unknown> = {}
  for (let i = 0; i < pending.selection.tasks.length; i++) {
    const row = pending.selection.tasks[i]!
    const ref = parse(row.taskJSON)
    const taskId = String(ref.key.taskId)
    const taskPref = stored?.preference.tasks[taskId]
    const effective = taskPref?.model ?? globalChoice
    const effectiveModel = findInventoryModel(effective)
    const profileModel = await readProfileModel(taskRecords[i])
    tasks[taskId] = {
      model: taskPref?.model ?? null,
      effective,
      requireVision: taskPref?.requireVision ?? false,
      vision: effectiveModel ? modelHasVision(effectiveModel) : null,
      available: Boolean(effectiveModel),
      profileModel,
    }
  }
  const globalAvailable = Boolean(findInventoryModel(globalChoice)) && options.some(o => sameModelChoice(o.choice, globalChoice))
  return {
    available: true as const,
    plannerModel: plannerChoice ?? null,
    global: globalChoice,
    globalAvailable,
    options,
    digest: stored?.digest ?? "",
    tasks,
    appliedToCurrentSelection,
  }
}

/** Shared reference JSON identical to NativeLaunchAdmission's reference(raw). */
function referenceOfRecord(rawOrRecord: string | Record<string, unknown>): string {
  const r = typeof rawOrRecord === "string" ? parse(rawOrRecord) : rawOrRecord
  return contextJSON({ family: r.family, key: r.key, digest: hash(contextJSON(r)) })
}
const taskRecordOf = (entry: { taskJSON: string; closedJSON?: string | null }) =>
  entry.closedJSON ? parse(entry.closedJSON).taskJSON as string : entry.taskJSON

/** Verify original verification plan via exact deterministic preparation reconstruction and read
 * the authoritative server record. Never synthesizes replacement gates. */
async function authoritativeOriginalVerification(ports: OwnerModelPorts, taskRecord: any, signal?: AbortSignal) {
  let custody: Pick<LinuxNativeCustody, "scan">
  try {
    const c = new LinuxNativeCustody(path.join(ports.deploymentRoot, "native"), [...ports.forbidden])
    await c.initialize()
    custody = c
  } catch { throw new OwnerModelHold("MODEL_TASK_ORIGIN_UNAVAILABLE") }
  let prepRows: Awaited<ReturnType<typeof custody.scan>>, preparedRows: Awaited<ReturnType<typeof custody.scan>>
  try { [prepRows, preparedRows] = await Promise.all([custody.scan("task-preparation"), custody.scan("prepared-task")]) }
  catch { throw new OwnerModelHold("MODEL_TASK_ORIGIN_UNAVAILABLE") }

  const taskKeyString = contextJSON(taskRecord.key)
  const matches: Array<{ intentId: string; raw: string }> = []
  for (const preparedRow of preparedRows) {
    const prepared = parse(preparedRow.raw)
    if (contextJSON(prepared?.result?.task) !== taskKeyString) continue
    for (const prepRow of prepRows) {
      if (prepRow.keyDigest !== preparedRow.keyDigest) continue
      const input = parse(prepRow.raw)
      if (typeof input?.intentId !== "string" || !input.intentId.length || input.intentId.length > 128) continue
      const keyString = contextJSON([ports.storeId, ports.projectId, ports.controllerId, ports.sessionID, input.intentId])
      if (hash(keyString) !== prepRow.keyDigest || contextJSON(input) !== prepRow.raw) continue
      matches.push({ intentId: input.intentId, raw: prepRow.raw })
    }
  }
  if (matches.length !== 1) throw new OwnerModelHold("MODEL_TASK_ORIGIN_UNAVAILABLE")
  const input = parse(matches[0]!.raw)
  if (input.intentId !== matches[0]!.intentId) nativeUnavailable()

  const scope: Pick<PreparationScope, "storeId" | "projectId" | "controllerId" | "sessionID"> = {
    storeId: ports.storeId, projectId: ports.projectId, controllerId: ports.controllerId, sessionID: ports.sessionID,
  }
  let selection: { references: any[]; packets: Map<string, readonly any[]> }
  try {
    selection = await approvedKnowledgePackets(async (operation, subject) => {
      const r = await v1KnowledgeRead(ports, operation, subject, signal)
      if (r?.kind !== "read") throw new ProjectPreparationHold("REQUIRED_APPROVAL_UNAVAILABLE")
      return r
    }, ports.projectId, input.approvalRequestIds)
  } catch { throw new OwnerModelHold("MODEL_VERIFICATION_PLAN_UNAVAILABLE") }

  const inherited: any[] = []
  for (const reference of input.inheritedDecisionReferences ?? []) {
    try { inherited.push(requireInheritedDecision(await v1KnowledgeRead(ports, "read_approval_trace", reference, signal), reference)) }
    catch { throw new OwnerModelHold("MODEL_VERIFICATION_PLAN_UNAVAILABLE") }
  }

  let built: ReturnType<typeof buildPreparedVerification>
  try { built = buildPreparedVerification(scope, input, selection, inherited, taskRecord.key) }
  catch { throw new OwnerModelHold("MODEL_VERIFICATION_PLAN_UNAVAILABLE") }
  if (contextJSON(built.verificationKey) !== contextJSON(taskRecord.payload?.verificationPlan) ||
    contextJSON(built.approved) !== contextJSON(taskRecord.payload?.approvedDesign) ||
    contextJSON(built.criteria) !== contextJSON(taskRecord.payload?.criteria))
    throw new OwnerModelHold("MODEL_VERIFICATION_PLAN_UNAVAILABLE")

  const originalRecord = { formatVersion: 1, family: "verification-plans", key: built.verificationKey, payload: built.verification }
  const digest = hash(contextJSON(originalRecord))
  const read = await rawExactRead(ports, "read_verification_plans", { key: built.verificationKey, digest }, signal)
  if (read.kind !== "read" || read.data?.family !== "verification-plans" || contextJSON(read.data.key) !== contextJSON(built.verificationKey) ||
    !read.data.payload || read.data.payload.lineage !== null && read.data.payload.lineage !== undefined)
    throw new OwnerModelHold("MODEL_VERIFICATION_PLAN_UNAVAILABLE")
  return clone(read.data.payload)
}

async function ensureImmutable(ports: OwnerModelPorts, spec: {
  family: "profiles" | "task-revisions" | "input-manifests"
  readOperation: "read_profiles" | "read_task_revisions" | "read_input_manifests"
  commandOperation: "create_profile" | "create_task_revision" | "pin_input_manifest"
  key: any; payload: any; extraPayload?: Record<string, unknown>
  seed: string; purpose: string
}, signal?: AbortSignal) {
  const candidate = { formatVersion: 1, family: spec.family, key: spec.key, payload: spec.payload }
  const digest = hash(contextJSON(candidate))
  const existing = await rawExactRead(ports, spec.readOperation, { key: spec.key, digest }, signal)
  if (existing.kind === "read" && existing.data?.family === spec.family && contextJSON(existing.data.key) === contextJSON(spec.key) &&
    hash(contextJSON(existing.data)) === digest) return { record: existing.data, ref: { family: spec.family, key: spec.key, digest } }

  await serviceCommand(ports, spec.seed, spec.purpose, spec.commandOperation,
    { key: spec.key, data: spec.payload, ...(spec.extraPayload ?? {}), bodies: [] }, signal)
  const after = await rawExactRead(ports, spec.readOperation, { key: spec.key, digest }, signal)
  if (after.kind !== "read" || after.data?.family !== spec.family || contextJSON(after.data.key) !== contextJSON(spec.key) ||
    hash(contextJSON(after.data)) !== digest) throw new OwnerModelHold("MODEL_COMMAND_HELD")
  return { record: after.data, ref: { family: spec.family, key: spec.key, digest } }
}

async function ensureDerivedTaskHead(ports: CommandPorts, oldTaskId: string, newTaskKey: any, fallbackTitle: string,
  seed: string, signal?: AbortSignal) {
  const readHead = async (taskId: string) => {
    const page = await rawExactRead(ports, "list_work_records",
      { family: "task-heads", taskId, cursor: null, pageSize: 32 }, signal)
    if (page.kind !== "read" || !Array.isArray(page.data?.items)) throw new OwnerModelHold("MODEL_SERVICE_READ_HELD")
    const item = page.data.items.find((row: any) => row?.key?.taskId === taskId)
    if (!item) return undefined
    const head = await rawExactRead(ports, "read_task_heads", { key: item.key, generation: item.generation }, signal)
    if (head.kind !== "read" || !head.data?.payload) throw new OwnerModelHold("MODEL_SERVICE_READ_HELD")
    return head.data.payload
  }
  const existing = await readHead(newTaskKey.taskId)
  if (existing?.executable && contextJSON(existing.executable) === contextJSON(newTaskKey)) return
  const oldHead = await readHead(oldTaskId)
  const rawTitle = typeof oldHead?.title === "string" && oldHead.title.trim() ? oldHead.title.trim() : fallbackTitle
  const title = rawTitle.slice(0, 256) || "Задача"
  await serviceCommand(ports, seed, "task-head:" + newTaskKey.taskId, "set_task_head", {
    key: { projectId: ports.projectId, taskId: newTaskKey.taskId },
    expectedGeneration: existing ? existing.generation : null,
    title, draft: null, executable: newTaskKey, bodies: [],
  }, signal)
}

/** Called by the owner-only order select handler. When stored preferences already match each
 * task's canonical profile, no canonical artifact is created. Otherwise derives immutable
 * profiles, fresh-taskId task revisions (manifest/verification/profile matching), a fresh plan
 * and a derived owner-order proposal preserving `after` edges. */
export async function applyOwnerModelPreference(
  ports: OwnerModelPorts,
  order: NativeOwnerOrder,
  pending: PendingView,
  records: readonly string[],
  signal?: AbortSignal,
): Promise<
  | Readonly<{ mode: "direct" }>
  | Readonly<{
      mode: "derived"; proposalId: string; proposalDigest: string; expectedDecision: string | null
      global: OwnerModelChoice; taskPreferences: Record<string, { model: OwnerModelChoice; requireVision: boolean }>
    }>
> {
  const stored = await ports.selectionStore.read()
  // Never-used model UI keeps the exact historical select path (zero extra dependencies).
  if (stored === undefined) return { mode: "direct" }

  const globalChoice = stored.preference.global
  let inventory: readonly any[]
  try { inventory = (await ports.native.model.list({ location: { directory: ports.workRoot } })).data }
  catch { throw new OwnerModelHold("MODEL_INVENTORY_UNAVAILABLE") }

  const tasksInfo: Array<{
    index: number; oldTaskId: string; ref: any; taskRecord: any; profileRecord: any
    desired: OwnerModelChoice; requireVision: boolean; needsOverride: boolean
    reserve: number; context: number
  }> = []
  const profileKeys: unknown[] = []
  for (let i = 0; i < pending.selection.tasks.length; i++) {
    const row = pending.selection.tasks[i]!
    const ref = parse(row.taskJSON)
    const wrapper = parse(records[i] ?? "")
    const taskRecord = wrapper?.data ?? wrapper
    if (ref.family !== "task-revisions" || taskRecord?.family !== "task-revisions" ||
      contextJSON(taskRecord.key) !== contextJSON(ref.key) || hash(contextJSON(taskRecord)) !== ref.digest)
      throw new OwnerModelHold("OWNER_ORDER_PROPOSAL_CHANGED", true)
    const profileKey = taskRecord.payload?.executionProfile
    if (!profileKey || typeof profileKey !== "object" || profileKey.projectId !== ports.projectId)
      throw new OwnerModelHold("MODEL_PROFILE_KEY_INVALID")
    profileKeys.push(profileKey)
    tasksInfo.push({ index: i, oldTaskId: String(ref.key.taskId), ref, taskRecord, profileRecord: undefined,
      desired: undefined as unknown as OwnerModelChoice, requireVision: false, needsOverride: false, reserve: 0, context: 0 })
  }

  const profileDigests = await findImmutableDigests(ports, "profiles", profileKeys, signal)
  for (const info of tasksInfo) {
    const profileKey = info.taskRecord.payload.executionProfile
    const digest = profileDigests.get(contextJSON(profileKey))!
    const read = await rawExactRead(ports, "read_profiles", { key: profileKey, digest }, signal)
    const profileRecord = requireReadable(read, "read_profiles", "profiles")
    const taskPref = stored.preference.tasks[info.oldTaskId]
    const desired = normalizeModelChoice(taskPref?.model ?? globalChoice)
    const requireVision = taskPref?.requireVision ?? false
    const checked = choiceInInventory(desired, inventory, { requireVision })
    const currentProfileChoice = choiceFromWProfileModel(profileRecord.payload.model)
    const currentModel = inventory.find(m => m && m.enabled === true && m.providerID === currentProfileChoice.providerID && m.id === currentProfileChoice.id)
    const currentProfileFitsVision = !requireVision || Boolean(currentModel && modelHasVision(currentModel))
    info.profileRecord = profileRecord
    info.desired = desired
    info.requireVision = requireVision
    info.context = checked.context
    info.reserve = checked.reserve
    info.needsOverride = !sameModelChoice(currentProfileChoice, desired) || !currentProfileFitsVision
  }

  if (!tasksInfo.some(t => t.needsOverride)) return { mode: "direct" }

  if (!ports.service) throw new OwnerModelHold("MODEL_RUNTIME_UNAVAILABLE")
  const planRef = parse(pending.selection.planRefJSON)
  if (planRef.family !== "dispatch-plans" || planRef.key?.projectId !== ports.projectId || typeof planRef.key?.id !== "string")
    throw new OwnerModelHold("MODEL_RUNTIME_UNAVAILABLE")
  const planId: string = planRef.key.id
  let frame: Awaited<ReturnType<NonNullable<OwnerModelPorts["service"]>["dispatchContext"]>>
  try { frame = await ports.service.dispatchContext(ports.token, planId, signal) }
  catch { throw new OwnerModelHold("MODEL_RUNTIME_UNAVAILABLE") }
  if (typeof frame.planJSON !== "string" || !Array.isArray(frame.entries) || !Array.isArray(frame.attemptsJSON) ||
    !Array.isArray(frame.activeAssignments)) throw new OwnerModelHold("MODEL_RUNTIME_UNAVAILABLE")
  if (referenceOfRecord(frame.planJSON) !== contextJSON(planRef)) throw new OwnerModelHold("OWNER_ORDER_PLAN_CHANGED", true)
  if (frame.attemptsJSON.length > 0 || frame.activeAssignments.length > 0)
    throw new OwnerModelHold("MODEL_ORDER_ALREADY_DISPATCHING")

  const planRecord = parse(frame.planJSON)
  const planPayload = planRecord.payload
  if (planPayload?.controllerId !== ports.controllerId) throw new OwnerModelHold("MODEL_RUNTIME_UNAVAILABLE")
  const planEntries: any[] = Array.isArray(planPayload.entries) ? planPayload.entries : []
  if (planEntries.length !== tasksInfo.length || planEntries.length < 1)
    throw new OwnerModelHold("MODEL_RUNTIME_UNAVAILABLE")
  const usedTaskIds = new Set(planEntries.map(e => String(e.task?.taskId)))

  // Deterministic pre-pass over ALL override keys before any publication, so producer task keys
  // can be remapped regardless of entry ordering and partial-failure retries reproduce exact keys.
  type PlannedOverride = {
    info: (typeof tasksInfo)[number]; profileKey: any; profilePayload: any; profileSeed: string
    taskSeed: string; newTaskKey: any; newVerificationKey: any; manifestKey: any
  }
  const plannedByOldTaskId = new Map<string, PlannedOverride>()
  const planEntryByOldTaskId = new Map<string, any>()
  for (const info of tasksInfo) {
    const pe = planEntries.find(e => contextJSON(e.task) === contextJSON(info.ref.key))
    if (!pe || planEntryByOldTaskId.has(info.oldTaskId)) throw new OwnerModelHold("MODEL_RUNTIME_UNAVAILABLE")
    planEntryByOldTaskId.set(info.oldTaskId, pe)
    if (!info.needsOverride) continue

    const baseProfile = info.profileRecord
    const wModel = wProfileModelFromChoice(info.desired)
    const profilePayload = {
      ...clone(baseProfile.payload),
      model: wModel,
      route: `native:${wModel.providerId}:${wModel.modelId}`,
      contextTokens: info.context,
      outputReserveTokens: info.reserve,
      toolReserveTokens: info.reserve,
      compactionReserveTokens: info.reserve,
    }
    const profileSeed = hash(contextJSON({
      kind: "owner-model-profile-v1", projectId: ports.projectId, baseProfileKey: baseProfile.key,
      model: profilePayload.model, effort: profilePayload.effort, contextTokens: profilePayload.contextTokens,
      reserves: [profilePayload.outputReserveTokens, profilePayload.toolReserveTokens, profilePayload.compactionReserveTokens],
    }))
    const profileKey = { projectId: ports.projectId, profileId: ownerModelId(profileSeed, "profile"), revision: 0 }
    const taskSeed = hash(contextJSON({
      kind: "owner-model-task-v1", projectId: ports.projectId, oldTaskKey: info.taskRecord.key,
      profileKey, requireVision: info.requireVision,
    }))
    let newTaskId = ownerModelId(taskSeed, "task")
    for (let salt = 0; usedTaskIds.has(newTaskId); salt++) newTaskId = ownerModelId(taskSeed, "task:" + salt)
    usedTaskIds.add(newTaskId)
    plannedByOldTaskId.set(info.oldTaskId, {
      info, profileKey, profilePayload, profileSeed, taskSeed,
      newTaskKey: { projectId: ports.projectId, taskId: newTaskId, revision: 0 },
      newVerificationKey: { projectId: ports.projectId, id: ownerModelId(taskSeed, "verification"), revision: 0 },
      manifestKey: { projectId: ports.projectId, id: ownerModelId(taskSeed, "manifest") },
    })
  }

  const remapProducer = (producer: any): any => {
    if (!producer || typeof producer !== "object") return producer
    const p = plannedByOldTaskId.get(String(producer.taskId))
    if (p && contextJSON(p.info.taskRecord.key) === contextJSON(producer)) return clone(p.newTaskKey)
    return clone(producer)
  }

  let deploymentCustody: LinuxNativeCustody
  try {
    deploymentCustody = new LinuxNativeCustody(path.join(ports.deploymentRoot, "bootstrap"), [...ports.forbidden])
    await deploymentCustody.initialize()
  } catch { throw new OwnerModelHold("MODEL_DEPLOYMENT_UNAVAILABLE") }

  // Preflight phase: ALL local deployment provisioning, task-origin/verification reconstruction and
  // manifest reads happen BEFORE the first canonical command so a preflight hold never leaves partial
  // canonical artifacts on the server.
  const preflightByOldTaskId = new Map<string, {
    selection: any; originalVerification?: any; originalManifest?: any
  }>()

  for (const info of tasksInfo) {
    const pe = planEntryByOldTaskId.get(info.oldTaskId)!
    const frameEntry = frame.entries.find(e => contextJSON(parse(taskRecordOf(e)).key) === contextJSON(info.ref.key))
    if (!frameEntry) throw new OwnerModelHold("MODEL_RUNTIME_UNAVAILABLE")
    const selection = parse(frameEntry.closedJSON ? parse(frameEntry.closedJSON).selectionJSON : frameEntry.selectionJSON)
    if (!same(selection.task, info.ref.key) || !same(selection.profile, pe.profile))
      throw new OwnerModelHold("MODEL_RUNTIME_UNAVAILABLE")

    if (!info.needsOverride) {
      if (await deploymentCustody.read("execution-profile", contextJSON(selection.profile)) === undefined) {
        try {
          await provisionHarnessExecutionDeployment({
            root: ports.deploymentRoot, projectId: ports.projectId, forbiddenAreas: [...ports.forbidden],
            sessionID: ports.sessionID, workRoot: ports.workRoot, profileRecordJSON: contextJSON(info.profileRecord),
          }, ports.native)
        } catch { throw new OwnerModelHold("MODEL_DEPLOYMENT_UNAVAILABLE") }
      }
      preflightByOldTaskId.set(info.oldTaskId, { selection })
      continue
    }

    const planned = plannedByOldTaskId.get(info.oldTaskId)!
    const profileRecordCandidate = { formatVersion: 1, family: "profiles", key: planned.profileKey, payload: planned.profilePayload }
    try {
      await provisionHarnessExecutionDeployment({
        root: ports.deploymentRoot, projectId: ports.projectId, forbiddenAreas: [...ports.forbidden],
        sessionID: ports.sessionID, workRoot: ports.workRoot, profileRecordJSON: contextJSON(profileRecordCandidate),
      }, ports.native)
    } catch { throw new OwnerModelHold("MODEL_DEPLOYMENT_UNAVAILABLE") }

    const originalVerification = await authoritativeOriginalVerification(ports, info.taskRecord, signal)
    const manifestRead = await rawExactRead(ports, "read_input_manifests",
      { key: selection.manifest.key, digest: selection.manifest.digest }, signal)
    const originalManifest = requireReadable(manifestRead, "read_input_manifests", "input-manifests")
    if (!Array.isArray(originalManifest.payload?.knownGaps) || originalManifest.payload.knownGaps.length > 0)
      throw new OwnerModelHold("MODEL_CANONICAL_REJECTED", false, "BLOCKED_INPUT")
    preflightByOldTaskId.set(info.oldTaskId, { selection, originalVerification, originalManifest })
  }

  // Canonical publication phase.
  type DerivedEntrySpec = {
    info: (typeof tasksInfo)[number]
    taskKey: any; manifestRef: any; profileKey: any
  }
  const derivedByOldTaskId = new Map<string, DerivedEntrySpec>()
  const provisionedProfiles = new Map<string, { record: any; key: any }>()

  for (const info of tasksInfo) {
    const preflight = preflightByOldTaskId.get(info.oldTaskId)!
    if (!info.needsOverride) {
      derivedByOldTaskId.set(info.oldTaskId, {
        info, taskKey: preflight.selection.task, manifestRef: preflight.selection.manifest, profileKey: preflight.selection.profile,
      })
      continue
    }

    const planned = plannedByOldTaskId.get(info.oldTaskId)!
    const { profileKey, profilePayload, profileSeed, taskSeed, newTaskKey, newVerificationKey } = planned
    const profileKeyString = contextJSON(profileKey)
    if (!provisionedProfiles.has(profileKeyString)) {
      const ensured = await ensureImmutable(ports, {
        family: "profiles", readOperation: "read_profiles", commandOperation: "create_profile",
        key: profileKey, payload: profilePayload, seed: profileSeed, purpose: "create-profile",
      }, signal)
      provisionedProfiles.set(profileKeyString, { record: ensured.record, key: profileKey })
    }

    const newVerificationData = { ...clone(preflight.originalVerification), task: newTaskKey, previous: null }
    const rawDependencies = Array.isArray(info.taskRecord.payload?.dependencies) ? info.taskRecord.payload.dependencies : []
    const dependencies = rawDependencies.map((d: any) =>
      d && typeof d === "object" && d.selectedResult === null && d.producer
        ? { ...clone(d), producer: remapProducer(d.producer) } : clone(d))
    const newTaskPayload = {
      ...clone(info.taskRecord.payload),
      dependencies,
      executionProfile: profileKey,
      verificationPlan: newVerificationKey,
    }
    const taskEnsured = await ensureImmutable(ports, {
      family: "task-revisions", readOperation: "read_task_revisions", commandOperation: "create_task_revision",
      key: newTaskKey, payload: newTaskPayload,
      extraPayload: { newVerificationPlan: { key: newVerificationKey, data: newVerificationData } },
      seed: taskSeed, purpose: "create-task",
    }, signal)

    const manifestEnsured = await ensureImmutable(ports, {
      family: "input-manifests", readOperation: "read_input_manifests", commandOperation: "pin_input_manifest",
      key: planned.manifestKey, payload: { ...clone(preflight.originalManifest.payload), task: newTaskKey },
      seed: taskSeed, purpose: "pin-inputs",
    }, signal)

    await ensureDerivedTaskHead(ports, info.oldTaskId, newTaskKey, String(info.taskRecord.payload?.objective ?? "Задача"), taskSeed, signal)

    derivedByOldTaskId.set(info.oldTaskId, {
      info, taskKey: taskEnsured.record.key, manifestRef: manifestEnsured.ref, profileKey,
    })
  }

  const planSeed = hash(contextJSON({
    kind: "owner-model-dispatch-plan-v2", projectId: ports.projectId, basePlan: planRef.key,
    tasks: tasksInfo.map(t => {
      const d = derivedByOldTaskId.get(t.oldTaskId)!
      return { oldTask: t.ref.key, newTask: d.taskKey, manifest: d.manifestRef, profile: d.profileKey }
    }),
  }))
  const derivedPlanId = ownerModelId(planSeed, "dispatch-plan")

  const hasAnyFuture = planEntries.some(e => Array.isArray(e.futureDependencies) && e.futureDependencies.length > 0)
  const derivedEntries = planEntries.map(pe => {
    const d = derivedByOldTaskId.get(String(pe.task.taskId))!
    const resources = (pe.resources as any[]).map((r, ri) => ({
      projectId: ports.projectId,
      resourceId: ownerModelId(planSeed, `resource:${pe.task.taskId}:${ri}`),
    }))
    const future = (Array.isArray(pe.futureDependencies) ? pe.futureDependencies : []).map((fd: any) => ({
      ...clone(fd), producer: remapProducer(fd.producer),
    }))
    const baseEntry: Record<string, unknown> = {
      task: d.taskKey, manifest: d.manifestRef, profile: d.profileKey, resources,
      preparationId: ownerModelId(planSeed, `preparation:${pe.task.taskId}`),
      startId: ownerModelId(planSeed, `start:${pe.task.taskId}`),
      futureDependencies: future,
    }
    return baseEntry
  })
  const checks = Array.isArray(planPayload.candidateChecks) ? planPayload.candidateChecks : []
  const hasFuture = derivedEntries.some(e => Array.isArray(e.futureDependencies) && (e.futureDependencies as unknown[]).length > 0)
  const version = checks.length ? 3 : hasFuture ? 2 : 1
  for (const e of derivedEntries) if (version === 1) delete e.futureDependencies
  const derivedPlanPayload: Record<string, unknown> = {
    formatVersion: version, projectId: ports.projectId, planId: derivedPlanId,
    controllerId: ports.controllerId, entries: derivedEntries,
    ...(version === 3 ? { candidateChecks: clone(checks) } : {}),
  }
  await serviceCommand(ports, planSeed, "record-plan", "record_dispatch_plan", derivedPlanPayload, signal)

  let derivedFrame: Awaited<ReturnType<NonNullable<OwnerModelPorts["service"]>["dispatchContext"]>>
  try { derivedFrame = await ports.service.dispatchContext(ports.token, derivedPlanId, signal) }
  catch { throw new OwnerModelHold("MODEL_COMMAND_HELD") }
  if (!Array.isArray(derivedFrame.entries) || derivedFrame.entries.length !== derivedEntries.length ||
    typeof derivedFrame.planJSON !== "string") throw new OwnerModelHold("MODEL_COMMAND_HELD")

  const idMap = new Map<string, string>()
  for (const t of tasksInfo) idMap.set(t.oldTaskId, derivedByOldTaskId.get(t.oldTaskId)!.taskKey.taskId)
  const derivedFrameByTaskId = new Map<string, (typeof derivedFrame.entries)[number]>()
  for (const entry of derivedFrame.entries) derivedFrameByTaskId.set(String(parse(entry.taskJSON).key.taskId), entry)

  const orderTasks = tasksInfo.map(info => {
    const d = derivedByOldTaskId.get(info.oldTaskId)!
    const entry = derivedFrameByTaskId.get(String(d.taskKey.taskId))
    if (!entry) throw new OwnerModelHold("MODEL_COMMAND_HELD")
    const closed = Boolean(entry.closedJSON)
    const sel = parse(closed ? parse(entry.closedJSON!).selectionJSON : entry.selectionJSON)
    if (!closed && (contextJSON(sel.task) !== contextJSON(d.taskKey) || contextJSON(sel.profile) !== contextJSON(d.profileKey) ||
      contextJSON(sel.manifest) !== contextJSON(d.manifestRef))) throw new OwnerModelHold("MODEL_COMMAND_HELD")
    const row = pending.selection.tasks[info.index]!
    return {
      taskJSON: referenceOfRecord(taskRecordOf(entry)),
      after: row.after.map(id => idMap.get(id) ?? id),
    }
  })
  const orderTaskIds = new Set(orderTasks.map(t => parse(t.taskJSON).key.taskId))
  if (orderTaskIds.size !== orderTasks.length || new Set(pending.selection.tasks.map(t => parse(t.taskJSON).key.taskId)).size !== orderTasks.length)
    throw new OwnerModelHold("MODEL_COMMAND_HELD")

  const derivedProposalId = ownerModelId(planSeed, "proposal")
  const planRefJSON = referenceOfRecord(derivedFrame.planJSON)
  await order.propose({ proposalId: derivedProposalId, planRefJSON, tasks: orderTasks })
  const derivedPending = await order.pending()
  if (!derivedPending || derivedPending.selection.proposalId !== derivedProposalId)
    throw new OwnerModelHold("OWNER_MODEL_UNAVAILABLE")

  const taskPreferences: Record<string, { model: OwnerModelChoice; requireVision: boolean }> = {}
  for (const t of tasksInfo) {
    const d = derivedByOldTaskId.get(t.oldTaskId)!
    taskPreferences[String(d.taskKey.taskId)] = { model: t.desired, requireVision: t.requireVision }
  }
  return {
    mode: "derived", proposalId: derivedProposalId, proposalDigest: derivedPending.proposalDigest,
    expectedDecision: derivedPending.expectedDecision, global: globalChoice, taskPreferences,
  }
}
