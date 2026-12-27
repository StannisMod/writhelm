// SPDX-License-Identifier: AGPL-3.0-only
import path from "node:path"
import { Schema } from "effect"
import { Service } from "@opencode/client/service"
import type { Ipc, IpcClient, IpcSpec, Caller } from "@opencode/plugin/gui"
import type { Plugin } from "@opencode/plugin/tui"
import { createPresentationCore } from "./presentation-core.js"
import { bridgeMain } from "./bridge.js"
import { nativeSessionBindingRecord, type EnvPort, type FilePick, type FilePickerPort, type LifecyclePort, type LogPort, type PresentationPorts, type ServeCredentials, type StoragePort } from "./presentation-ports.js"
import { PlannerRegistrationIpc, RegistrationStates, requireThat, type BridgeEnvelope, type Reply, type Session } from "./contracts.js"

/** H1-TUI-PARITY-001 T2 (owner-approved design §1-§5, decisions D1/D2/D6): the terminal
 * composition of the transport-agnostic presentation core. The desktop entry (main.ts)
 * builds the core's ports out of the electron host context and hands its single dispatch
 * to ctx.provide(Bridge); the TUI SDK has no ctx.provide (W1), so this composition keeps
 * the core in-process and exposes its dispatch through the same bridgeMain facade the
 * desktop windows use — the documented T3 seam below. Everything the core needs arrives
 * through ports built honestly out of the TUI context: the SDK client behind a per-call
 * getter, the durable TUI storage behind the core's synchronous facade (schema-validated
 * writes, reactive reads), the own-serve discovery cached per process, the windowless
 * degeneration of the caller identity, dialog-prompt file pickers for the only two
 * electron-bound Review methods, stderr for the log sink, the WRITHELM_* environment and
 * a lifecycle that never fires window closes.
 *
 * The P2 surfaces this task adds on top of the core (owner decisions D1/D2): the
 * session.created redemption watch and the `registration.<sessionID>` projection already
 * live inside the core and run the moment it is composed; this module adds the one-shot
 * availability probe, the rule-B new-chat offer as a modal DialogSelect (exactly once
 * per session key), and the persistent registration choice as a `session.composer.top`
 * banner plus reactive keymap binds, with the downgrade written to a durable store. The
 * only hard refusal left anywhere in this entry is the version gate (D1): an
 * unqualified host version throws in setup, everything else settles honestly. */

/** The qualified host versions (the desktop gate's list, main.ts:16); the TUI context has
 * no platform field (SDK tui/context.d.ts:232-235), so the desktop's platform conjunct
 * degenerates and the version check stands alone. The serve side of the gate is the
 * discovery's own exact-version requirement: Service.discover({version}) refuses any
 * serve whose version differs, so a foreign or upgraded serve is never named. */
const qualifiedVersions = ["2.2.5", "2.4.2"]

/** This process's caller identity: the windowless degeneration of the desktop's
 * per-window Caller. One synthetic window id, alive exactly as long as the plugin —
 * ownsWindow accepts it and nothing else, so a foreign window number is refused exactly
 * like the desktop refuses a dead window's id. */
const TUI_OWN_WINDOW = 0
/** The server identity this composition stamps on every Session it builds. The desktop
 * read "sidecar" off its windows' server registry; the TUI has one client (its own serve)
 * and no server registry, so the field is this process's own constant — verify checks it
 * to keep the construction discipline the desktop's s.server === "sidecar" kept. */
const TUI_OWN_SERVER = "tui-own-serve"

/** What the composing entry (and T3's surface modules) receive from this composition. */
export interface TuiPresentation {
  /** The core's single E-g-1 dispatch — exactly what the desktop entry handed to
   * ctx.provide(Bridge). TUI surfaces call it in-process with this process's caller. */
  readonly call: (envelope: BridgeEnvelope, caller: Caller) => Promise<Reply>
  /** The T3 seam: the same per-contract facade bridgeMain gives the desktop windows
   * (bridge.ts is transport-agnostic — its only dependency is the MainContext shape),
   * bound here to the in-process channel. A T3 panel calls `main(Review).status(...)`
   * exactly like a GUI panel's call site; payloads are validated against the same
   * BridgeMethods rows on both sides, and the bridge-level reject class cannot exist
   * (the core answers with Reply codes and never rejects after setup). */
  readonly main: <S extends IpcSpec>(token: Ipc<S>) => IpcClient<S>
  /** The contracts Session for a chat of this TUI's own serve, built from the
   * authoritative session read; the caller-port verify re-checks every field of it. */
  readonly sessionOf: (sessionID: string) => Promise<Session>
  /** This process's caller identity (see TUI_OWN_WINDOW). */
  readonly caller: Caller
  /** D1 (owner 2026-12-21): the soft replacement for the desktop-era hard hold. A
   * creation or restored-registration failure surfaces through the persistent choice —
   * for a restored chat by re-driving the redemption (the retry that records its
   * outcome, so the banner lights from the projection), for a created chat by
   * navigating to the ordinary chat it minted and pointing at the banner the watch's
   * recorded outcome renders. Never throws: a hold that rejected would fail plugin
   * setup, and the soft model's whole point is that a failure is a surface, not an
   * exit. */
  readonly softCreationFailure: (stage: string) => Promise<void>
  /** The composition's teardown: the core's dispose (watch drivers, custody handles). */
  readonly dispose: () => Promise<void>
}

/** The adapter/test injection point. Production passes nothing: the environment is read
 * from process.env once and the own serve is discovered through the SDK's
 * Service.discover. Tests inject fixtures so no real XDG state home, serve or process
 * environment is ever read — the same discipline the gui-planner-registration harness
 * applies to the desktop surfaces. */
export interface TuiCompositionInject {
  /** Explicit environment overrides; a field present here (even as undefined) wins over
   * process.env, so a test can state "no primary root" exactly. */
  readonly env?: Partial<EnvPort>
  /** The own-serve discovery stand-in. Production uses Service.discover (below). */
  readonly discoverServe?: (context: Plugin.Context) => Promise<ServeCredentials | undefined>
}

/** The WRITHELM_* environment, read once by the composing entry (the launcher delivers
 * it; D3 keeps the plugin fail-closed without it). */
const readEnv = (inject?: TuiCompositionInject): EnvPort => {
  const override = inject?.env ?? {}
  const read = (key: string, field: keyof EnvPort): string | undefined =>
    field in override ? override[field] : process.env[key]
  return {
    primaryRoot: read("WRITHELM_PRIMARY_ROOT", "primaryRoot"),
    serviceCli: read("WRITHELM_SERVICE_CLI", "serviceCli"),
    redemptionRaceWindow: read("WRITHELM_REDEMPTION_RACE_WINDOW", "redemptionRaceWindow"),
    redemptionRaceDelay: read("WRITHELM_REDEMPTION_RACE_DELAY", "redemptionRaceDelay"),
  }
}

/** This TUI's own serve, from the local service registration the serve itself wrote (the
 * XDG state home service.json the CLI manages — SDK Service.discover, the precedent the
 * creation flow's ownServe set). Discovery probes the serve and enforces the exact app
 * version, so a dead, foreign or unregistered serve is never named; a serve without
 * Basic credentials cannot be named to the service either — registration holds rather
 * than guessing. Fail-closed (O3): this only ever runs after the primary-root gate, so
 * an unqualified deployment never even probes a serve. */
const discoverOwnServe = async (context: Plugin.Context): Promise<ServeCredentials | undefined> => {
  const endpoint = await Service.discover({ version: context.app.version })
  if (endpoint === undefined || endpoint.auth?.type !== "basic" ||
    typeof endpoint.auth.password !== "string" || endpoint.auth.password.length === 0) return undefined
  return { url: endpoint.url, password: endpoint.auth.password }
}

export const registerTuiPresentation = (context: Plugin.Context, inject?: TuiCompositionInject): TuiPresentation | undefined => {
  // D1: the one hard refusal. The desktop gate (main.ts:16) required the desktop platform
  // and a qualified version; the TUI context carries only {version, channel}, so the
  // version check stands alone and throws — a version-unqualified host must fail loudly,
  // before any surface exists.
  if (!qualifiedVersions.includes(context.app.version))
    throw Error("Writhelm test-client UI version is not qualified")
  const env = readEnv(inject)
  if (env.primaryRoot === undefined) {
    // O3 fail-closed (owner 2026-12-21: stand-ops, not a product decision): without the
    // launcher-delivered custody root this composition contributes nothing at all — no
    // core, no keymap, no slots, no dialogs, no offer, no banner and not even a serve
    // discovery probe. Honest absence of surface; never a guessed custody path.
    return undefined
  }
  /** The serve-credential cache: the desktop re-read its server registry per call, but
   * the TUI's discovery is an async probe of the serve, so the design fixes a per-process
   * cache (§1). The initial discovery starts now; surfaces that can wait await it, and
   * the core's internal watch treats an unsettled cache as an honest unavailable outcome
   * that a later attempt recovers (the session stays unmarked). */
  let serveCredentials: ServeCredentials | undefined
  const serveReady: Promise<ServeCredentials | undefined> = (inject?.discoverServe ?? discoverOwnServe)(context)
    .then(credentials => { serveCredentials = credentials; return credentials })
    .catch(() => { serveCredentials = undefined; return undefined })
  /** Best-effort log sink: the TUI SDK has no host log surface (W1 — Context carries no
   * log), so the honest Node-process sink is stderr (design §1). The note() wrapper the
   * core wraps around it never lets a sink failure break a background observer. */
  const log: LogPort = {
    write: (level, message, data) => {
      try { process.stderr.write(JSON.stringify({ level, message, data }) + "\n") } catch { /* never fatal */ }
    },
  }
  /** The core's synchronous storage facade over the SDK's durable store tuple
   * [Store, update(draft) => Promise] (tui/context.d.ts:6-22). The initial value is the
   * same schema-typed initial the core passes; every write validates against the same
   * schema HERE (the design's adapter-side validation) and then fires the durable update
   * — a write failure is logged and swallowed, because a projection failure must never
   * change the outcome itself. The value read is the live solid store the SDK hands out,
   * so a surface reading it inside a render reacts without any polling. */
  const storage: StoragePort = {
    store: (key, options) => {
      const [store, update] = context.storage.store<Record<string, unknown>>(key, { initial: options.initial as Record<string, unknown> })
      return {
        get value() { return store as unknown as typeof options.initial },
        set(next) {
          Schema.decodeUnknownSync(options.schema as Parameters<typeof Schema.decodeUnknownSync>[0])(next)
          void update(draft => { Object.assign(draft, next as Record<string, unknown>) }).catch(error => {
            log.write("warn", "tui durable store write failed",
              { key, error: String((error as { message?: unknown })?.message ?? error).slice(0, 200) })
          })
        },
      }
    },
  }
  /** The windowless degeneration of the desktop caller port (main.ts:18-33): the
   * window-liveness gate collapses to this process's own synthetic identity (a
   * single-process host proves itself by being composed), while every client and disk
   * check keeps its meaning — the session is real on this TUI's own serve, its project
   * is one this serve knows, and an enrollment-custody binding, where one exists, still
   * matches the chat's directory and project root (the shared custody reader). */
  const verify = async (session: Session, window: number): Promise<void> => {
    requireThat(window === TUI_OWN_WINDOW && session.server === TUI_OWN_SERVER, "FORBIDDEN")
    const actual = await context.client.session.get({ sessionID: session.id })
    requireThat(actual.id === session.id && actual.location?.directory === session.directory &&
      session.key === `${TUI_OWN_SERVER}\n${session.id}`, "STALE_VIEW")
    const projects = await context.client.project.list()
    requireThat(projects.some(project => project.canonical === session.projectRoot ||
      project.sandboxes.includes(session.projectRoot)), "FORBIDDEN")
    const binding = await nativeSessionBindingRecord(env.primaryRoot, session.id)
    if (binding) requireThat(binding.directory === session.directory && binding.projectRoot === session.projectRoot, "STALE_VIEW")
  }
  /** The only two electron-bound Review methods (design §2, row 11) become path prompts:
   * ctx.ui.dialog.prompt (tui/context.d.ts:291-296, 336) returns the entered string, or
   * undefined on cancel. The core keeps every validation around the picked path — the
   * profile.json basename, the protection fences — unchanged, so this adapter is purely
   * an input surface; an empty or cancelled prompt answers the same FilePick shape a
   * cancelled native chooser did. */
  const pickFromPrompt = (entered: string | undefined): FilePick => {
    const trimmed = typeof entered === "string" ? entered.trim() : ""
    return trimmed.length === 0 ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [trimmed] }
  }
  const filePicker: FilePickerPort = {
    openFile: async (_window, options) => pickFromPrompt(await context.ui.dialog.prompt({
      title: options.title,
      description: "Введите абсолютный путь к файлу и нажмите Enter (Esc — отмена).",
    })),
    openDirectory: async (_window, title) => pickFromPrompt(await context.ui.dialog.prompt({
      title,
      description: "Введите абсолютный путь к каталогу и нажмите Enter (Esc — отмена).",
    })),
  }
  /** A windowless host never fires a window-close notification (the port's documented
   * degeneration): the adapter registers nothing, and the entry's Cleanup disposes. */
  const lifecycle: LifecyclePort = { onWindowClose: () => {} }
  const ports: PresentationPorts = {
    // Per-call getter (SDK BaseContext.client: the host swaps the client object when the
    // app's own server restarts, so the core re-reads it where it calls it).
    client: () => context.client,
    storage,
    serveDiscovery: () => serveCredentials,
    caller: { verify, ownsWindow: window => window === TUI_OWN_WINDOW },
    filePicker,
    log,
    env,
    lifecycle,
    // The host option the core's own closed-shape validation checks (desktop: ctx.options).
    javaRuntime: context.options?.javaRuntime,
  }
  const core = createPresentationCore(ports)
  // The in-process dispatch (D6/W2: bridge.ts's only dependency is the MainContext
  // shape, so the facade is reused unchanged). The channel answers with Reply codes and
  // never rejects, so bridgeMain's bounded bridge-level retry never triggers — the
  // desktop's "main off / channel gone" reject class cannot exist after setup (§5).
  const neverAbort = new AbortController()
  const caller: Caller = { window: TUI_OWN_WINDOW, signal: neverAbort.signal }
  const call = core.call
  const main = bridgeMain({
    main: (<S extends IpcSpec>(_token: Ipc<S>): IpcClient<S> =>
      ({ call: (envelope: BridgeEnvelope) => call(envelope, caller) }) as unknown as IpcClient<S>),
  })
  /** The contracts Session for a chat of this TUI's own serve: the authoritative session
   * read supplies the directory, the serve's project list supplies the project root, and
   * the identity fields are stamped with this process's own constants — exactly what a
   * desktop window built from its session registry props (gui.ts:255-257). */
  const sessionOf = async (sessionID: string): Promise<Session> => {
    const info = await context.client.session.get({ sessionID })
    requireThat(typeof info?.id === "string" && info.id === sessionID &&
      typeof info.location?.directory === "string" && path.isAbsolute(info.location.directory), "STALE_VIEW")
    const projects = await context.client.project.list()
    const project = projects.find(candidate => candidate.id === info.projectID)
    const directory = info.location.directory
    return { key: `${TUI_OWN_SERVER}\n${sessionID}`, id: sessionID, server: TUI_OWN_SERVER,
      directory, projectRoot: project?.canonical ?? directory }
  }
  /** The live memory store carrying the one-shot availability answer: null until the
   * probe lands, then the core boundary's honest yes/no. Memory (not durable) because
   * availability is a property of this process's own serve discovery; the banner reads
   * it inside its render, so the answer re-renders every dependent surface the moment it
   * lands — no polling anywhere. */
  const [availabilityStore, setAvailability] = context.storage.memory<{ available: boolean | null }>(
    "automatic-registration-availability", { initial: { available: null } })
  const registrationAvailable = () => availabilityStore.available === true
  const bindHint = (id: string): string => {
    try { return context.keymap.shortcuts(id)[0] ?? "" } catch { return "" }
  }
  const registrationFailureToast = (detail: string): void => {
    const retry = bindHint("writhelm-registration-retry")
    context.ui.toast.show({ variant: "error", title: "Регистрация не выполнена",
      message: (detail.includes("no-sidecar-serve-credentials")
        ? "Учётные данные сервиса приложения недоступны; повторная регистрация сейчас невозможна."
        : "Регистрация не выполнена. Повторная попытка безопасна.") +
        (retry.length > 0 ? " Повторить: " + retry + " или /writhelm_register." : " Повторить: /writhelm_register.") })
  }
  /** GUI parity (gui.ts registerPlanner): one invocation is one registration intent —
   * the boundary names only the chat's id and directory, the core fills this process's
   * own serve credentials, and a settled refusal surfaces as the honest error toast with
   * the retry affordance, never a silent second attempt. */
  const registerSession = async (session: { id: string; directory: string }): Promise<void> => {
    const result = await main(PlannerRegistrationIpc).register({ session })
    if (!result.ok) { registrationFailureToast(result.code + ":" + (result.pageJSON || "")); return }
    const view = JSON.parse(result.pageJSON) as { kind?: unknown; projectId?: unknown }
    if (view?.kind !== "planner-registered" || typeof view.projectId !== "string") {
      registrationFailureToast("UNAVAILABLE"); return
    }
    context.ui.toast.show({ variant: "success", title: "Сессия зарегистрирована как планировщик Writhelm",
      message: "Проект «" + folderOf(session.directory) + "» зарегистрирован. Дальнейшая работа — в чате." })
  }
  /** The rule-B offer (D2: a modal DialogSelect, exactly once per session key). The
   * desktop drove this from its reactive current-chat signal; the TUI's documented
   * reactive carriers are the SDK's event surface, so the offer considers a chat on
   * session.viewed and on session.created (both filtered to the chat this interface is
   * actually composing — the router check keeps a background event from another TUI
   * instance honest), plus the startup route once. Freshness, membership and the
   * projectOpen gate are the desktop's exact rule B (gui.ts:333-373). */
  const offered = new Set<string>()
  const baseline = Date.now()
  const folderOf = (directory: string): string => directory.split(/[\\/]/).filter(Boolean).pop() ?? directory
  const considerOffer = (sessionID: unknown): void => {
    if (typeof sessionID !== "string" || sessionID.length === 0) return
    if (!registrationAvailable()) return
    const route = context.ui.router.current()
    if (route.type !== "session" || route.sessionID !== sessionID) return
    if (offered.has(sessionID)) return
    if (offered.size >= 128) offered.clear()
    offered.add(sessionID)
    void (async () => {
      const info = await context.client.session.get({ sessionID }).catch(() => undefined)
      if (info === undefined || typeof info.time?.created !== "number" || info.time.created < baseline) return
      const directory = info.location?.directory
      if (typeof directory !== "string" || directory.length === 0) return
      const result = await main(PlannerRegistrationIpc).projectOpen({ directory })
      if (!result.ok || !result.pageJSON) return
      const view = JSON.parse(result.pageJSON) as { kind?: string; registered?: boolean; initialized?: boolean }
      if (view?.kind !== "project-open") return
      if (context.data.session.get(sessionID) === undefined) return
      if (view.registered === true) {
        // E2: an empty project the boundary just retained silently gets its progress
        // notification here, never an offer.
        if (view.initialized === true)
          context.ui.toast.show({ variant: "success", title: "Проект зарегистрирован как планировщик Writhelm",
            message: "Пустой проект (" + folderOf(directory) + ") зарегистрирован; этот чат уже работает как планировщик." })
        return
      }
      const choice = await context.ui.dialog.select<string>({
        title: "Зарегистрировать как планировщика Writhelm?",
        options: [
          { title: "Зарегистрировать", value: "register",
            description: "Проект (" + folderOf(directory) + ") не зарегистрирован; этот чат можно сделать планировщиком Writhelm, проект будет зарегистрирован." },
          { title: "Не сейчас", value: "dismiss" },
        ],
      })
      if (choice === "register") await registerSession({ id: sessionID, directory })
    })().catch(() => { /* a failed offer check simply does not offer; the observer never rejects */ })
  }
  /** The persistent registration choice (D2: banner + binds). The banner renders inside
   * the documented reactive slot input (session.composer.top carries the composed
   * session's id — W1), reading the SAME durable store key the core's P2 projection
   * writes (`registration.<sessionID>`), the per-session downgrade store and the live
   * availability answer: the state settles, the banner appears or clears, with zero
   * polling — the store IS the delivery vehicle (the desktop's Layer B, unchanged). */
  type RegistrationStore = { state: (typeof RegistrationStates)[number] }
  const registrationStores = new Map<string, readonly [RegistrationStore, (mutation: (draft: RegistrationStore) => void) => Promise<void>]>()
  const registrationStateOf = (sessionID: string): RegistrationStore => {
    let opened = registrationStores.get(sessionID)
    if (opened === undefined) {
      opened = context.storage.store<RegistrationStore>("registration." + sessionID, { initial: { state: "unknown" } })
      registrationStores.set(sessionID, opened)
      while (registrationStores.size > 1024) {
        const oldest = registrationStores.keys().next().value
        if (oldest === undefined) break
        registrationStores.delete(oldest)
      }
    }
    return opened[0]
  }
  /** The downgrade is the explicit D1 choice, and on the TUI it is durable (the task's
   * persistent-choice store): `registration-choice.<sessionID>` in the SDK's durable
   * store, live-synced across this installation's running TUI instances. The desktop
   * kept the downgrade per-window and honestly re-asked after a restart; the TUI's
   * store survives restarts, which the owner's D1/D2 parity for this surface accepts —
   * a healed service can still redeem the session, the [Повторить] bind and the command
   * remain the path, and only a settled planner state ends the question silently. */
  type ChoiceStore = { downgraded: boolean }
  const choiceStores = new Map<string, readonly [ChoiceStore, (mutation: (draft: ChoiceStore) => void) => Promise<void>]>()
  const downgradeOf = (sessionID: string): readonly [ChoiceStore, (mutation: (draft: ChoiceStore) => void) => Promise<void>] => {
    let opened = choiceStores.get(sessionID)
    if (opened === undefined) {
      opened = context.storage.store<ChoiceStore>("registration-choice." + sessionID, { initial: { downgraded: false } })
      choiceStores.set(sessionID, opened)
      while (choiceStores.size > 1024) {
        const oldest = choiceStores.keys().next().value
        if (oldest === undefined) break
        choiceStores.delete(oldest)
      }
    }
    return opened
  }
  /** The banner's effective state for one chat — the desktop's exact Layer B state map
   * (gui.ts:444-465): a settled planner or a never-attempted chat stays silent; unknown
   * plus a not-available installation keeps the honest unavailable surface; an
   * unregistered chat holds until the one-shot probe lands, and a fresh chat of an
   * available installation is the offer's informed chat (never the banner's). */
  const effectiveRegistrationState = (sessionID: string): (typeof RegistrationStates)[number] | undefined => {
    if (downgradeOf(sessionID)[0].downgraded === true) return undefined
    const settled = registrationStateOf(sessionID).state
    const availability = availabilityStore.available
    if (settled === undefined || settled === "unknown")
      return availability === false ? "unavailable" : undefined
    if (settled === "planner") return undefined
    if (settled === "unregistered") {
      if (availability === null) return undefined
      const created = context.data.session.get(sessionID)?.time?.created
      if (typeof created === "number" && created >= baseline && availability === true) return undefined
    }
    return settled
  }
  const bannerFor = (sessionID: string): string | null => {
    const state = effectiveRegistrationState(sessionID)
    if (state === undefined) return null
    const retry = bindHint("writhelm-registration-retry"), downgrade = bindHint("writhelm-registration-continue")
    const parts: string[] = []
    if (state === "unregistered") {
      parts.push("Этот чат работает без Writhelm: проект не зарегистрирован; регистрация привяжет этот чат как планировщика Writhelm.")
      const register = bindHint("writhelm-register")
      if (register.length > 0) parts.push("[" + register + "] Зарегистрировать")
    } else parts.push(state === "unavailable"
      ? "Регистрация планировщика не решена: собственный serve приложения недоступен; привязка чата к Writhelm не завершена. Чат работает без Writhelm, пока регистрация не решена."
      : "Регистрация планировщика не решена: привязка чата к Writhelm не завершилась. Чат работает без Writhelm, пока регистрация не решена.")
    if (retry.length > 0) parts.push("[" + retry + "] Повторить")
    if (downgrade.length > 0) parts.push("[" + downgrade + "] Продолжить без Writhelm")
    return parts.join(" ")
  }
  const currentSessionID = (): string | undefined => {
    const route = context.ui.router.current()
    return route.type === "session" ? route.sessionID : undefined
  }
  const effectiveRegistrationStateOf = (): (typeof RegistrationStates)[number] | undefined => {
    const sessionID = currentSessionID()
    if (sessionID === undefined) return undefined
    return effectiveRegistrationState(sessionID)
  }
  /** The registration actions the banner's binds drive — the desktop persistent choice's
   * buttons, as reactive keymap commands (D2). enabled() re-reads the same reactive
   * stores the banner renders, so the binds are live exactly while the banner is; the
   * run handlers re-read fresh state at click time, so correctness never depends on the
   * hint's freshness. */
  const registrationSessionOf = async (sessionID: string): Promise<{ id: string; directory: string } | undefined> => {
    const info = await context.client.session.get({ sessionID }).catch(() => undefined)
    const directory = info?.location?.directory
    return info !== undefined && info.id === sessionID && typeof directory === "string" && directory.length > 0
      ? { id: sessionID, directory } : undefined
  }
  const redeemCurrent = async (): Promise<void> => {
    const sessionID = currentSessionID()
    if (sessionID === undefined) return
    const session = await registrationSessionOf(sessionID)
    if (session === undefined) return
    // The [Повторить] affordance (gui.ts retryRedemption): the same redemption path the
    // watch used, race window included, returning the settled outcome — which the core
    // records, so the banner re-renders honestly from the projection.
    const result = await main(PlannerRegistrationIpc).redeemRetry({ session })
    if (!result.ok || !result.pageJSON) return
    const view = JSON.parse(result.pageJSON) as { kind?: string; state?: string }
    if (view?.kind !== "planner-redeem-retry" || typeof view.state !== "string") return
    if (view.state === "planner")
      context.ui.toast.show({ variant: "success", title: "Сессия зарегистрирована как планировщик Writhelm",
        message: "Повторная привязка выполнена. Дальнейшая работа — в чате." })
    // Every other settled state re-renders the banner from the recorded projection.
  }
  const registerCurrent = async (): Promise<void> => {
    const sessionID = currentSessionID()
    if (sessionID === undefined) return
    const session = await registrationSessionOf(sessionID)
    if (session !== undefined) await registerSession(session)
  }
  const downgradeCurrent = (): void => {
    const sessionID = currentSessionID()
    if (sessionID === undefined) return
    downgradeOf(sessionID)[1](draft => { draft.downgraded = true })
  }
  // The banner itself: an additive claim on session.composer.top (D2). The render reads
  // only reactive stores, so it is a pure function of the settled state — and a plain
  // string is a valid OpenTUI text node (the measured JSX.Element union), which is how
  // T2 renders without JSX syntax; T3's panels revisit the render layer (O1).
  const offSlot = context.ui.slot({ append: "session.composer.top", render: input => {
    try { return bannerFor(input.sessionID) } catch { return null } // a render must never throw into the host's loop
  } })
  context.keymap.layer(() => ({ mode: "global", priority: 50, commands: [
    { id: "writhelm-registration-retry", title: "Повторить регистрацию Writhelm", group: "Writhelm", bind: "<leader>wr",
      description: "Повторная привязка текущего чата к Writhelm (то же окно гонки, что у фоновой регистрации).",
      enabled: () => { try { const state = effectiveRegistrationStateOf()
        return state === "error-unresolved" || state === "unavailable" } catch { return false } },
      run: () => { void redeemCurrent() } },
    { id: "writhelm-registration-continue", title: "Продолжить без Writhelm", group: "Writhelm", bind: "<leader>wc",
      description: "Явный отказ от регистрации этого чата: баннер скрывается, регистрация остаётся доступной командой.",
      enabled: () => { try { const state = effectiveRegistrationStateOf()
        return state === "error-unresolved" || state === "unavailable" || state === "unregistered" } catch { return false } },
      run: () => { downgradeCurrent() } },
    { id: "writhelm-register", title: "Зарегистрировать как планировщика Writhelm", group: "Writhelm", bind: "<leader>wq",
      description: "Регистрирует текущий чат как планировщика Writhelm на собственном serve этого приложения.",
      palette: true, slash: { name: "writhelm_register" },
      enabled: () => { try { return currentSessionID() !== undefined } catch { return false } },
      run: () => { void registerCurrent() } },
  ] }))
  // The one-shot availability probe (map row 6): the core's own boundary answer — the
  // trusted root plus this process's own serve credentials — through the same in-process
  // channel every other surface uses, awaited on the discovery so the answer is real,
  // then cached in the live memory store the banner and the offer read. An unanswered
  // probe keeps null: the offer never opens and the unregistered banner holds.
  void (async () => {
    await serveReady
    const result = await main(PlannerRegistrationIpc).availability({})
    if (result.ok && result.pageJSON) {
      const view = JSON.parse(result.pageJSON) as { kind?: string; available?: boolean }
      if (view?.kind === "planner-registration-availability")
        setAvailability(draft => { draft.available = view.available === true })
    }
  })().catch(() => { /* an unanswered probe keeps the honest null answer */ })
  // The offer triggers: the startup route once, then the SDK's session lifecycle events
  // (session.created for a chat this interface is composing the moment it appears,
  // session.viewed for every chat it visits). Both carry the durable stream's own
  // freshness bounds; considerOffer re-checks freshness authoritatively.
  const startupRoute = context.ui.router.current()
  if (startupRoute.type === "session") considerOffer(startupRoute.sessionID)
  const offCreated = context.data.on("session.created", event => {
    try {
      if (event.data.parentID !== undefined) return
      considerOffer(event.data.sessionID)
    } catch { /* an event handler must never throw into the host */ }
  })
  const offViewed = context.data.on("session.viewed", event => {
    try { considerOffer(event.data.sessionID) } catch { /* same never-throw discipline */ }
  })
  let closed = false
  const softCreationFailure = async (stage: string): Promise<void> => {
    // D1: the soft hold. Never throws (a rejecting hold would fail plugin setup — the
    // opposite of the soft model), never exits the process, and never leaves an
    // unmanaged chat silent: a restored chat's failed startup registration is re-driven
    // through the redemption retry that RECORDS its outcome (the banner lights from the
    // projection), and a created chat is navigated to its ordinary self, where the
    // watch's recorded outcome renders the banner. The error toast only points there.
    try {
      if (closed) return
      if (stage === "restored-session") { await redeemCurrent(); return }
      registrationFailureToast(stage)
      const [intent] = context.storage.memory<{ pending: { sessionID: string } | null }>(
        "automatic-session-action-v2", { initial: { pending: null } })
      const pendingSession = intent.pending?.sessionID
      if (typeof pendingSession === "string" && pendingSession.length > 0)
        context.ui.router.navigate({ type: "session", sessionID: pendingSession })
    } catch { /* the soft hold never rejects: a failure to present is still not a process exit */ }
  }
  const dispose = async (): Promise<void> => {
    if (closed) return
    closed = true
    for (const off of [offSlot, offCreated, offViewed]) {
      try { off() } catch { /* teardown is best-effort */ }
    }
    await core.dispose()
  }
  return { call, main, sessionOf, caller, softCreationFailure, dispose }
}
