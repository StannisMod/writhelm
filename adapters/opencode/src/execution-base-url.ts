// SPDX-License-Identifier: AGPL-3.0-only
export const NATIVE_EXECUTION_BASE_URL_REFUSED_CODE = "NATIVE_EXECUTION_BASE_URL_REFUSED" as const

/** Specific, secret-free refusal of a model provider baseURL. Never a generic nativeUnavailable(). */
export class NativeExecutionBaseUrlRefused extends Error {
  readonly code = NATIVE_EXECUTION_BASE_URL_REFUSED_CODE
  constructor(reason: string) {
    super(`${NATIVE_EXECUTION_BASE_URL_REFUSED_CODE}: ${reason}. No execution profile provisioned.`)
    this.name = "NativeExecutionBaseUrlRefused"
  }
}

/** Single shared model-provider baseURL policy (owner gate G1, approved 2026-12-27).
 * Admits null, https: and http: (loopback and non-loopback) URLs. Refuses non-strings, malformed
 * URLs, other schemes, userinfo (username/password), query strings and fragments. Messages never
 * echo the URL itself, so credentials/tokens embedded in a refused URL cannot leak into diagnostics.
 * Exact endpoint-to-profile binding (event.baseURL === profile.baseURL) and nativeOptions secret-key
 * filtering are enforced separately by the callers and are not relaxed here. */
export function validateExecutionBaseURL(baseURL: unknown): string | null {
  if (baseURL === null) return null
  if (typeof baseURL !== "string" || !baseURL.length || baseURL.trim() !== baseURL)
    throw new NativeExecutionBaseUrlRefused("execution model baseURL must be a non-empty URL string or null")
  let url: URL
  try { url = new URL(baseURL) }
  catch { throw new NativeExecutionBaseUrlRefused("execution model baseURL is not a valid URL") }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new NativeExecutionBaseUrlRefused("execution model baseURL scheme must be http: or https:")
  if (url.username || url.password)
    throw new NativeExecutionBaseUrlRefused("execution model baseURL must not contain username or password")
  if (url.search || baseURL.includes("?"))
    throw new NativeExecutionBaseUrlRefused("execution model baseURL must not contain a query string")
  if (url.hash || baseURL.includes("#"))
    throw new NativeExecutionBaseUrlRefused("execution model baseURL must not contain a fragment")
  return baseURL
}
