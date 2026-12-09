// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout

/** Mechanical partition of the scripted journey family for parallel execution
 * (H1-TEST-RUNTIME-001 item D). Tests are moved one-to-one from
 * NativeWorkerPreparationJourneyTest with no change; this pool holds the
 * service restart with worker-runtime recovery, the second heaviest pole. */
class NativeScriptedServiceRecoveryJourneyTest {
    @Test @Timeout(5400) fun ordinaryScriptedJourneyRestoresWorkerRuntimeAndAcceptsAfterServiceRestart()=
        installedScriptedPreparationJourney(launchAfterOwner=true,publishResult=true,handoff=true,candidate=true,reviewReport=true,acceptResult=true,grouped=true,restartService=true,recoverService=true)
}
