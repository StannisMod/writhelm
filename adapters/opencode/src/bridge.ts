// SPDX-License-Identifier: AGPL-3.0-only
import { Schema } from "effect"
import type { Ipc, IpcClient, IpcSpec } from "@opencode/plugin/gui"
import { Bridge, BridgeMethods, type BridgeEnvelope, type Reply } from "./contracts.js"

/** E-g-1 gui-side half of the single bridge channel (H1-PLANNER-REGISTRATION-001): ctx.main
 * (Bridge).call carries every former per-contract call as one versioned envelope. This wrapper
 * hands out the same per-contract facade shapes the panels and effects already use, so no call
 * site changes behavior — only the wire does: one Ipc id, one method, one string. Each payload
 * is validated here against the same BridgeMethods row the main-side dispatch validates with,
 * so drift fails loudly on both sides of the bridge instead of silently crossing. */
type MainContext = { main<S extends IpcSpec>(token: Ipc<S>): IpcClient<S> }
export const bridgeMain = (ctx: MainContext) => {
  const channel = ctx.main(Bridge)
  /** A bridge-level reject means the call never reached a handler: the SDK rejects while the
   * main entry is off or failed, or when the channel is gone — our main-side handlers themselves
   * never throw, they answer with Reply codes. The run-3 toast storm (2026-12-17) measured
   * exactly this class as transient startup-window rejects on a machine whose serve was still
   * booting, so the identical call is retried a bounded number of times with a short backoff
   * before the rejection surfaces; a settled Reply, ok or not, is never retried. */
  const send = async (envelope: BridgeEnvelope, options?: { signal?: AbortSignal }): Promise<Reply> => {
    for (let attempt = 0; ; ) {
      try { return await channel.call(envelope, options) } catch (error) {
        if (attempt >= 2 || options?.signal?.aborted) throw error
        await new Promise(resolve => setTimeout(resolve, 150 * ++attempt))
      }
    }
  }
  return <S extends IpcSpec>(contract: Ipc<S>): IpcClient<S> => {
    const token = contract.id.replace(/^writhelm-opencode\./, "")
    // No contract here uses Ipc state or events; the inert members keep the facade shape honest.
    const fixed = { state: () => undefined, on: () => () => {} } as unknown as IpcClient<S>
    return new Proxy(fixed, { get(target, key) {
      if (typeof key !== "string" || key === "state" || key === "on") return Reflect.get(target, key)
      return async (payload: unknown, options?: { signal?: AbortSignal }) => {
        const method = token + "." + key
        const input = BridgeMethods[method]
        if (input === undefined) throw Error("writhelm bridge: unknown method " + method)
        Schema.decodeUnknownSync(input)(payload)
        return send({ v: 1, method, payload }, options)
      }
    } })
  }
}
