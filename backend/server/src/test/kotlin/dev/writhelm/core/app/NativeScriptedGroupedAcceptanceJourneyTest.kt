// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout

/** Mechanical partition of the scripted journey family for parallel execution
 * (H1-TEST-RUNTIME-001 item D). Tests are moved one-to-one from
 * NativeWorkerPreparationJourneyTest with no change; this pool holds the
 * grouped multi-producer acceptance journey, the heaviest single green pole. */
class NativeScriptedGroupedAcceptanceJourneyTest {
    @Test @Timeout(5400) fun ordinaryScriptedJourneyJoinsIndependentProducersThroughExactAcceptance()=
        installedScriptedPreparationJourney(launchAfterOwner=true,publishResult=true,handoff=true,candidate=true,reviewReport=true,acceptResult=true,grouped=true,replayDelivery=true)
}
