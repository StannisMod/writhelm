// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout

/** Mechanical partition of the scripted journey family for parallel execution
 * (H1-TEST-RUNTIME-001 item D). Tests are moved one-to-one from
 * NativeWorkerPreparationJourneyTest with no change; this pool holds the
 * candidate/review chain up to lineage acceptance. */
class NativeScriptedCandidateJourneyTest {
    @Test @Timeout(420) fun ordinaryScriptedPromptStartsActualCandidateReviewer()=
        installedScriptedPreparationJourney(launchAfterOwner=true,publishResult=true,handoff=true,candidate=true)
    @Test @Timeout(480) fun ordinaryScriptedPromptPublishesIndependentCandidateReport()=
        installedScriptedPreparationJourney(launchAfterOwner=true,publishResult=true,handoff=true,candidate=true,reviewReport=true)
    @Test @Timeout(900) fun ordinaryScriptedJourneyAcceptsExactNativeCandidateThroughLineage()=
        installedScriptedPreparationJourney(launchAfterOwner=true,publishResult=true,handoff=true,candidate=true,reviewReport=true,acceptResult=true)
}
