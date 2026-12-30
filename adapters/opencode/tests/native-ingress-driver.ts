// SPDX-License-Identifier: AGPL-3.0-only
// Native-ingress driver (T8, H1-DISPATCH-REFUSAL-RECOVERY-001): runs the REAL
// NativeRuntimeClient against the REAL service admission over a socket, driven by
// NativeIngressDriverPinTest on the Kotlin side. Prints one bounded JSON line
// {"outcome":...,"calls":N} and exits 0; any unexpected failure exits nonzero.
// The counting fetcher only wraps the process's own fetch; no credentials are printed.
import { NativeRuntimeClient, NativeRuntimeReadHold } from "../src/native-runtime-client.js"

const id = "00000000-0000-0000-0000-000000000001"
const token = `wh1.${id}.${id}.${Buffer.alloc(32, 1).toString("base64url")}`
const proof = Buffer.alloc(32, 2).toString("base64url")
const origin = process.env.WRITHELM_INGRESS_ORIGIN
if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin)) throw Error("missing or non-loopback WRITHELM_INGRESS_ORIGIN")

let calls = 0
const client = new NativeRuntimeClient(origin, proof, id, id, id, id, (async (...args: Parameters<typeof fetch>) => {
  calls++
  return fetch(...args)
}) as typeof fetch)

let outcome = "unexpected"
try { await client.connectWorkerPreparation(token); outcome = "connected" }
catch (error) {
  if (error instanceof NativeRuntimeReadHold) outcome = "read-hold"
  else if (error instanceof Error && error.message === "native runtime unavailable or forbidden") outcome = "unavailable"
  else throw error
}
process.stdout.write(JSON.stringify({ outcome, calls }))
