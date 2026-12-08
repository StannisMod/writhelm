// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto"
import type { OpenCodeClient } from "@opencode/client"
import type { Plugin } from "@opencode/plugin"
import { exactLoopback } from "./strict-json.js"
import { nativeUnavailable } from "./native-runtime-client.js"
import { LinuxNativeCustody } from "./native-runtime-custody.js"
import { NativeRuntimeClient } from "./native-runtime-client.js"
import { NativeCredentialRegistry, type NativeCredentialContext } from "./native-credentials.js"
import { LinuxWorkRequestCustody } from "./connected-tools.js"

/** Compatibility-only observation. The legacy digest parameter is ignored: executable bytes,
 * PID and hostname are not authority. The returned connection label is not an OS incarnation. */
export async function linuxHostEpoch(info: Awaited<ReturnType<OpenCodeClient["server"]["info"]>>,
  nativeOrigin: string, _historicalExecutableDigest: string): Promise<string> {
  exactLoopback(nativeOrigin, nativeUnavailable)
  if (!["2.2.5","2.4.2"].includes(info.version) || !info.urls.some(url => new URL(url).origin === nativeOrigin)) nativeUnavailable()
  return createHash("sha256").update(JSON.stringify(["native-connection-v2",nativeOrigin])).digest("hex")
}

/** Authenticated logical-host bootstrap. No owner-profile loading, working-profile installation
 * or model dispatch. Version compatibility is separate from identity; no executable attestation. */
export async function createNativeCredentialRegistry(ctx: NativeCredentialContext, native: OpenCodeClient, nativeOrigin: string,
  custody: LinuxNativeCustody, service: NativeRuntimeClient, serviceOrigin: string, requests: LinuxWorkRequestCustody) {
  if (!["2.2.5","2.4.2"].includes(ctx.app.version)) nativeUnavailable()
  await linuxHostEpoch(await native.server.info(), nativeOrigin, "")
  // Stable logical host scope survives an ordinary native restart or listener-port change.
  const epoch = createHash("sha256").update(JSON.stringify(["native-logical-host-v2",
    service.storeId,service.projectId,service.hostId])).digest("hex")
  await custody.initialize()
  // Receivers live in their own native worktree location. Resolve their exact
  // session through the authenticated host client, not a location-scoped plugin
  // capability belonging to the controller's source directory.
  return new NativeCredentialRegistry(ctx,custody, service, serviceOrigin, requests, epoch,
    {get:input=>native.session.get(input)})
}
