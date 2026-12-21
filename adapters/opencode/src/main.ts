// SPDX-License-Identifier: AGPL-3.0-only
import { dialog } from "electron"
import type { Plugin } from "@opencode/plugin/gui"
import { Bridge, requireThat, type Session } from "./contracts.js"
import { createPresentationCore } from "./presentation-core.js"
import { nativeSessionBindingRecord, type PresentationPorts } from "./presentation-ports.js"

/** H1-TUI-PARITY-001 T1 (owner-approved design §1): the desktop composition. Everything the
 * former monolithic entry ran — every bridge handler family, both watch drivers, the P1 import
 * gate, the P2 registration-state projection and the service health/CLI surface — lives in the
 * transport-agnostic presentation core (presentation-core.ts); this entry only builds the
 * core's ports out of the electron host context and provides the single bridge channel over
 * the core's dispatch. Zero behavior change by construction: each port body is the former
 * main-side code, statement-for-statement, behind the port the core calls it through. */
export const main: Plugin.MainSetup = async ctx => {
  requireThat(ctx.app.platform === "desktop" && ["2.2.5","2.4.2"].includes(ctx.app.version), "UNAVAILABLE")
  const primaryRoot = process.env.WRITHELM_PRIMARY_ROOT
  const verify = async (s: Session, window: number) => {
    requireThat(ctx.windows.get(window) && s.server === "sidecar", "FORBIDDEN")
    const actual = await ctx.client.session.get({ sessionID: s.id })
    requireThat(actual.id === s.id && actual.location.directory === s.directory && s.key === `${s.server}\n${s.id}`, "STALE_VIEW")
    const projects = await ctx.client.project.list()
    requireThat(projects.some(p => p.canonical === s.projectRoot || p.sandboxes.includes(s.projectRoot)), "FORBIDDEN")
    // A registered planning chat carries its enrollment-custody binding for the exact session id
    // (registration writes the same records admission did, H1-PLANNER-REGISTRATION-001): when one
    // exists it must still match this chat's directory and project root — a diverged or moved
    // chat is a stale view, never a panel target. A chat without a binding is ordinary user
    // space here; the deeper approval-client checks refuse it for actual owner actions.
    if (primaryRoot !== undefined) {
      const binding = await nativeSessionBindingRecord(primaryRoot, s.id)
      if (binding) requireThat(binding.directory === s.directory && binding.projectRoot === s.projectRoot, "STALE_VIEW")
    }
  }
  /** This app's own serve (the desktop sidecar) as the registration target: the endpoint the
    * windows use, with its Basic password read out of the authorization header the SDK documents
    * as already carrying it (ServerEndpoint.password is undefined for the app's own server). The
    * password never crosses to a window: the main process fills it into the registration RPC here,
    * and only the service's own re-read of the serve with these credentials can bind a planner. */
  const sidecarRegistrationServe = () => {
    const endpoint = ctx.serverEndpoints.get("sidecar")
    if (!endpoint) return undefined
    let password = endpoint.password
    if (password === undefined) {
      // An endpoint without a headers map (or without Basic material in it) simply has no
      // fillable credentials: availability reports not-available and register refuses; never a
      // crash-to-error for what is an ordinary absence.
      const authorization = endpoint.headers?.["authorization"] ?? endpoint.headers?.["Authorization"]
      if (typeof authorization === "string") {
        const basic = /^Basic +([A-Za-z0-9+/=]+)$/.exec(authorization)
        if (basic) {
          const decoded = Buffer.from(basic[1], "base64").toString("utf8"), separator = decoded.indexOf(":")
          if (separator >= 0) password = decoded.slice(separator + 1)
        }
      }
    }
    return typeof password === "string" && password.length > 0 ? { url: endpoint.url, password } : undefined
  }
  const ports: PresentationPorts = {
    client: () => ctx.client,
    storage: ctx.storage,
    serveDiscovery: sidecarRegistrationServe,
    caller: { verify, ownsWindow: window => !!ctx.windows.get(window) },
    filePicker: {
      openFile: (window, options) => dialog.showOpenDialog(ctx.windows.get(window)!, { properties: ["openFile"], title: options.title, filters: options.filters }),
      openDirectory: (window, title) => dialog.showOpenDialog(ctx.windows.get(window)!, { properties: ["openDirectory"], title }),
    },
    log: ctx.log,
    env: {
      primaryRoot,
      serviceCli: process.env.WRITHELM_SERVICE_CLI,
      redemptionRaceWindow: process.env.WRITHELM_REDEMPTION_RACE_WINDOW,
      redemptionRaceDelay: process.env.WRITHELM_REDEMPTION_RACE_DELAY,
    },
    lifecycle: { onWindowClose: handler => { ctx.windows.on("close", handler) } },
    javaRuntime: ctx.options.javaRuntime,
  }
  const { call, dispose } = createPresentationCore(ports)
  ctx.provide(Bridge, { call })
  return dispose
}
