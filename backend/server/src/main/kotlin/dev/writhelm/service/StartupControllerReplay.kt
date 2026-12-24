// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.service

import dev.writhelm.core.codec.JsonValue
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path

/** Startup replay of retained controller activations (H1-CONTROLLER-STARTUP-REPLAY-001,
 * owner-approved design 2026-12-24). The native-endpoint router is in-memory by design — its
 * entries are live routes (proof-selected request endpoints plus the reverse native-control
 * client), not persisted state — but until now only an enrollment/registration event ever created
 * them, so a service restart left every registered planner unreachable (measured 2026-12-24:
 * identity 403 with an empty router, plugin recovery held, model tools failing after ~26 s of
 * retries). This bridge re-runs the SAME canonical activation registration uses, from retained
 * custody only: the enrollment broker's own controller bindings plus each controller's retained
 * dispatch. No serve observation, no new credential, no permission or locator rewrite — the
 * activation's own idempotence rules (byte-identical dispatch/locator retention, unchanged
 * passive deployment) keep replay a no-op on retained bytes.
 *
 * A controller without a retained dispatch is skipped, never activated: its recovery path remains
 * an explicit re-registration (H1-PLANNER-REGISTRATION-001: an enrollment whose activation never
 * settled recovers by re-registration, not by startup inference). Per-controller failures are
 * reported through bounded, credential-free trace events and never block other controllers, the
 * HTTP server or service READY — a held controller is exactly as reachable as before this bridge,
 * and its hold is visible instead of silent. */
internal fun replayRetainedControllers(broker:LinuxTestClientEnrollment,privateRoot:Path,
    activation:(LinuxTestClientEnrollment.Controller)->JsonValue,event:(kind:String,detail:String)->Unit) {
    val retained=try {broker.retainedControllers()}
    catch(error:Throwable) {
        event("controller-replay","held reason=enrollment-custody-unreadable fault=${error.javaClass.simpleName}")
        return
    }
    retained.holds.forEach {hold ->event("controller-replay","held $hold")}
    for(binding in retained.bindings.sortedBy {it.controllerId.toString()}) {
        if(!Files.exists(privateRoot.resolve("controllers").resolve("${binding.controllerId}.dispatch"),LinkOption.NOFOLLOW_LINKS)) {
            event("controller-replay","skipped controller=${binding.controllerId} reason=no-retained-dispatch")
            continue
        }
        try {
            activation(binding)
            event("controller-replay","activated controller=${binding.controllerId}")
        }
        catch(fault:ServiceFault) {event("controller-replay","held controller=${binding.controllerId} code=${fault.code}")}
        catch(cancel:kotlinx.coroutines.CancellationException) {throw cancel}
        catch(error:Throwable) {event("controller-replay","held controller=${binding.controllerId} fault=${error.javaClass.simpleName}")}
    }
}
