// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.app

import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout

/** Mechanical partition of the scripted journey family for parallel execution
 * (H1-TEST-RUNTIME-001 item D). Tests are moved one-to-one from
 * NativeWorkerPreparationJourneyTest with no change; this pool holds the
 * preparation-tool ladder (no candidate machinery). */
class NativeScriptedPreparationLadderJourneyTest {
    @Test @Timeout(240) fun ordinaryScriptedPromptUsesActualPreparationTool()=installedScriptedPreparationJourney()
    @Test @Timeout(240) fun ordinaryScriptedPromptLaunchesOnlyAfterSeparateTestOwnerSelection()=installedScriptedPreparationJourney(true)
    @Test @Timeout(240) fun ordinaryScriptedPromptDeliversFullServiceContextBeforeWorkerStart()=
        installedScriptedPreparationJourney(launchAfterOwner=true,contextOnly=true)
    @Test @Timeout(300) fun ordinaryScriptedPromptPublishesActualWorkerResult()=
        installedScriptedPreparationJourney(launchAfterOwner=true,publishResult=true)
    @Test @Timeout(420) fun ordinaryScriptedPromptPublishesFinishedWorkerHandoff()=
        installedScriptedPreparationJourney(launchAfterOwner=true,publishResult=true,handoff=true)
}
