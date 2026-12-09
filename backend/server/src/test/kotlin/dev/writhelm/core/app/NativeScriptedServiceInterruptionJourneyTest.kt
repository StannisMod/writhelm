// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout

/** Mechanical partition of the scripted journey family for parallel execution
 * (H1-TEST-RUNTIME-001 item D). Tests are moved one-to-one from
 * NativeWorkerPreparationJourneyTest with no change; this pool holds the
 * interruption family: producer revocation and a plain service restart. */
class NativeScriptedServiceInterruptionJourneyTest {
    @Test @Timeout(2700) fun ordinaryScriptedJourneyRevokedProducerRetainsWorkWithoutEffects()=
        installedScriptedPreparationJourney(launchAfterOwner=true,publishResult=true,handoff=true,candidate=true,reviewReport=true,acceptResult=true,grouped=true,revokeProducer=true)
    @Test @Timeout(5400) fun ordinaryScriptedJourneySurvivesServiceRestartBeforeCandidateActivation()=
        installedScriptedPreparationJourney(launchAfterOwner=true,publishResult=true,handoff=true,candidate=true,reviewReport=true,acceptResult=true,grouped=true,restartService=true)
}
