# H1-OWN-SERVE-DISCOVERY-SINGLE-FLIGHT-001

Revision 1, 2026-12-30. **DESIGN APPROVED BY OWNER 2026-12-30 (in chat): quoting the
H1-TIMING-FLAKE-ROOT-CAUSE-001 residual («the product-level I/O race of two
Service.discover probes … remains by-design») — «и это фиксим».**
Origin: the measured product-level residual of the timing-flake investigation — in
`registerAutomaticClientUI`, the restored-route registration (`initial`) and an explicit
`create()` each call `ownServe()` → `Service.discover` within microseconds; two concurrent
probes of the same serve (SDK: service.json fs read + one loopback HTTP probe each, no
dedup) raced — measured 9/200 = 4.5% of executions the first-issued probe completed second
(evidence: `.private/flake-root-cause-2026-12-30/`, `flake-repro-ui.mjs`,
`ui-instrumented-flips.log`). The H1-TIMING-FLAKE-ROOT-CAUSE-001 test-side fix removed the
test's dependence on the race; this task closes the race itself.

## Objective

One in-flight serve discovery per UI instance: concurrent `ownServe()` calls join the same
`Service.discover` promise instead of racing duplicate probes. No endpoint caching across
sequential registrations — once a discovery settles, the next call probes fresh serve
state (a restarted serve with a new registration is always named from the current file).

## Read/write/decision scope

- Write: `adapters/opencode/src/primary-tui.ts` (`ownServe` single-flight only), this task
  doc, post-fix measurements appended to `.private/flake-root-cause-2026-12-30/README.md`.
- Read: the investigation evidence above.
- Decision scope: none beyond the approved fix; any deviation escalates.

## Constraints

- No behavior change for a lone registration: it still probes exactly once and holds on
  unavailable credentials exactly as before.
- The joined discovery result is the same probe outcome shared by the concurrent callers;
  failures propagate to every joiner (no poisoned slot — the flight is cleared on settle).
- No ordering promise is added to the product contract; the dedup merely removes the
  duplicate probe and with it the measured reordering window.
- Local commit only, no push; explicit-path `git add`; staged scan.

## Acceptance criteria

1. Post-fix repro (`flake-repro-ui.mjs`, the original unawaited pattern that flipped 9/200):
   0 flips over ≥200 trials.
2. Mutation spot check: reverting the single-flight in the built JS restores the flip rate;
   restored build is clean.
3. `native-primary.test.ts` full file green; the H1-TIMING-FLAKE-ROOT-CAUSE-001 fixed test
   still green.
4. Canonical TS gate: only the three pre-existing env-gated baseline file failures.
5. Gradle gate: rc=0 (the adapter build changed).

## Verification results (2026-12-30)

All numbers below are measured outcomes; receipts under
`.private/contract-test-audit-001/env-runs/`:

- Repro post-fix (`flake-repro-ui.mjs`, the original unawaited pattern that flipped 9/200
  pre-fix): 0 flips over 200 trials.
- Mutation spot check: reverting the single-flight in the built JS restores the race
  (17/200 = 8.5% under the same machine state); restored build is clean (0/200 again).
- `native-primary.test.ts` full file: 45/45 green (including the
  H1-TIMING-FLAKE-ROOT-CAUSE-001 fixed test).
- Canonical TS gate `canonical-ts-h1os001.log`: 735 tests, 729 pass, 3 fail — exactly the
  three pre-existing env-gated baseline file failures (`link-route`, `native`,
  `retention-regression`).
- Gradle gate `gradle-test-h1os001.log` (second run): rc=0, BUILD SUCCESSFUL in 11 m 26 s,
  1945 tests, 0 failures/errors, 3 skipped. The first run of this gate (same build,
  receipt overwritten) failed one repetition of the pre-existing pure-JVM
  `ConcurrentRecoveryOwnershipTest` ("No retained management owner reached its explicit
  recovery hold" — a 20 s wall-clock deadline in a 4-process ownership race): no code-path
  overlap with this task's diff (children run `RecoveryOwnershipChild` on the Gradle test
  classpath; no adapter build, no node), the same suite passed it in the h1dr001-final and
  h1tf001 full gates, and 9/9 repetitions were green in three isolated targeted runs
  (1 m 31 s each). Root cause of that one-off is not established — the gate script deletes
  the per-test /dev/shm root (including the failed repetition's child logs), so the failing
  run left no evidence; flagged open, not attributed to this change.

## Expected output

Implementation as scoped, one local commit with this task doc, gate receipts under
`.private/contract-test-audit-001/env-runs/`, post-fix measurements appended to
`.private/flake-root-cause-2026-12-30/README.md`, and a report separating
implemented/verified/unverified.
