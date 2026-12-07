// SPDX-License-Identifier: AGPL-3.0-only
package dev.writhelm.core.work

/** Versioned preparation procedure carried by existing canonical task terms, not a new wire field.
 * Historical unmarked tasks/packets retain their exact construction and identities. */
internal object ContractVerificationProcedure {
    const val marker="Verification procedure profile: contract-coverage-v1"
    const val testAdequacy="Assess implementation AND adequacy of relevant changed and baseline/unchanged tests against the contract: " +
        "independent expected-outcome/oracle provenance, ordinary/boundary/negative scenarios, omitted obligations, " +
        "actual execution boundary and evidence applicability. Record covered and uncovered criteria/cases, actual run references, findings and limits. " +
        "A green summary, report existence or source association is not semantic coverage proof."
    const val workerDelivery="Deliver exact produced bytes and actual check/run outcomes against the planned criterion/case/test obligations. " +
        "Identify missing, failed, unexecuted or later-stage coverage explicitly. Planned cases are not executed evidence. " +
        "Consumer readiness is not independent review, acceptance or integration."
}
