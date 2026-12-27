// SPDX-License-Identifier: AGPL-3.0-only
import { exactLoopback } from "./strict-json.js"
import { Fault, requireThat } from "./contracts.js"
import { contextJSON } from "./native-context-codec.js"
import { workResult } from "./work-wire.js"
export { mutableWorkFamilies, workResult } from "./work-wire.js"

const fail = (): never => { throw new Fault("INTEGRITY") }
/** Human main-process READ-only transport. The protected selected client owns the token; no
 * renderer/model argument chooses token, origin, project, operation or a command route. */
export async function workRead(origin: string, token: string, projectId: string, operation: string, subject: unknown,
  fetcher: typeof fetch, signal: AbortSignal) {
  exactLoopback(origin, fail)
  const body = contextJSON({ formatVersion: 2, projectId, operation, subject },16384)
  // Strictly a read-only transport: an HTTP 429 is an ingress refusal before admission (no external
  // effect). Recapture only 429 with paced jittered delay (native-runtime-client policy); never retry
  // transport errors, 503/fenced or other statuses, and honor caller abort.
  let response: Response
  for (let attempt = 0; ; attempt++) {
    response = await fetcher(origin + "/api/v1/reads", { method: "POST", redirect: "error", credentials: "omit",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body,
      signal: AbortSignal.any([signal,AbortSignal.timeout(10000)]) })
    if (response.status !== 429 || attempt >= 4) break
    await response.body?.cancel()
    await new Promise(resolve => setTimeout(resolve, Math.min(180 * (attempt + 1), 1000) + Math.floor(Math.random() * 120)))
    signal.throwIfAborted()
  }
  requireThat(response.body, "UNAVAILABLE")
  const chunks: Uint8Array[] = []; let size = 0
  const reader = response.body.getReader()
  try { for (;;) { const next = await reader.read(); if (next.done) break
    size += next.value.byteLength; requireThat(size <= 4*1024*1024,"UNAVAILABLE"); chunks.push(next.value)
  } } finally { reader.releaseLock() }
  const raw = new TextDecoder("utf-8",{ fatal: true }).decode(Buffer.concat(chunks))
  return { raw, value: workResult(raw,operation) }
}
